import { createHash } from 'node:crypto';
import { fromBufferPromise } from 'yauzl';
import { z } from 'zod';
import { BadRequestError } from '../../utils/errors.js';
import type { ImportEntity, ImportSource } from './import-data.js';
import { validArchivedMimeType } from '../storage.js';

const MiB = 1024 * 1024;
export const ARCHIVE_LIMIT = 64 * MiB;
const id = z.string().trim().min(1).max(255);
const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
const sourceItem = z.object({
  recordId: id,
  id,
  author: z.string().min(1).max(500),
  occurredAt: timestamp,
  internal: z.boolean(),
  restricted: z.boolean().optional(),
  sourceData: z.record(z.string(), z.unknown()).optional(),
});
const scalar = z.union([z.string().max(100_000), z.number(), z.boolean(), z.null()]);
const event = sourceItem
  .extend({
    kind: z.enum(['comment', 'work_note', 'field', 'event']),
    body: z.string().max(100_000).optional(),
    field: z.string().min(1).max(255).optional(),
    fromValue: scalar.optional(),
    toValue: scalar.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.kind === 'field' ? !value.field || !('fromValue' in value) || !('toValue' in value) : !value.body
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Field changes require field, fromValue and toValue. Other events require a body.',
      });
    }
    if (value.kind === 'work_note' && !value.internal)
      ctx.addIssue({ code: 'custom', message: 'Work notes must be internal.' });
  });
const printable = (value: string) => Array.from(value).every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
const safePath = (value: string) =>
  value.startsWith('files/') &&
  value.split('/').every((p) => p && p !== '.' && p !== '..') &&
  !/[\\:]/.test(value) && printable(value);
const file = sourceItem
  .extend({
    path: z.string().max(512).refine(safePath, 'Expected a relative files/ path.'),
    filename: z
      .string()
      .min(1)
      .max(255)
      .refine(value=>printable(value) && !/[\\/]/.test(value) && value!=='.' && value!=='..','Expected a plain filename.'),
    mimeType: z.string().refine(validArchivedMimeType, 'Invalid attachment MIME type.'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z
      .number()
      .int()
      .min(0)
      .max(50 * MiB),
  })
  .strict();
const manifestShape = z
  .object({
    version: z.literal(1),
    sourceSystem: z.string(),
    entityType: z.string(),
    records: z.enum(['records.csv', 'records.json', 'records.xml']),
    history: z.array(z.unknown()).max(25_000),
    attachments: z.array(z.unknown()).max(1000),
  })
  .strict();
export type LegacyEvent = z.infer<typeof event>;
export type LegacyFile = z.infer<typeof file> & { bytes: Buffer };
export interface Supplemental {
  history: LegacyEvent[];
  attachments: LegacyFile[];
  errors: string[];
}
const empty = (): Supplemental => ({ history: [], attachments: [], errors: [] });
function fail(message: string): never {
  throw new BadRequestError(message);
}
export const isArchive = (file: Buffer) => file[0] === 0x50 && file[1] === 0x4b;

/** Read bounded archive members in memory. Export paths are never resolved on disk. */
async function members(content: Buffer) {
  if (content.length > ARCHIVE_LIMIT) fail('ZIP packages may contain up to 64 MiB.');
  const zip = await fromBufferPromise(content, {
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: true,
  });
  const result = new Map<string, Buffer>();
  let total = 0;
  try {
    if (zip.entryCount > 1100) fail('Too many ZIP entries.');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (entry.isEncrypted() || ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000)
        fail('Encrypted entries and symbolic links are unsupported.');
      if (name.endsWith('/')) continue;
      if (
        result.has(name) ||
        (!['manifest.json', 'records.csv', 'records.json', 'records.xml'].includes(name) && !safePath(name))
      )
        fail('Unexpected or duplicate ZIP entry.');
      const limit = name.startsWith('files/') ? 50 * MiB : name === 'manifest.json' ? 8 * MiB : 2 * MiB;
      total += entry.uncompressedSize;
      if (entry.uncompressedSize > limit || total > ARCHIVE_LIMIT)
        fail('ZIP exceeds the expanded size limit.');
      const stream = await zip.openReadStreamPromise(entry);
      let read = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        read += chunk.length;
        if (read > entry.uncompressedSize || read > limit) {
          stream.destroy();
          fail('ZIP entry exceeds its declared size.');
        }
        chunks.push(chunk);
      }
      if (read !== entry.uncompressedSize) fail('Truncated ZIP entry.');
      result.set(name, Buffer.concat(chunks, read));
    }
  } finally {
    zip.close();
  }
  return result;
}

export async function unpackImport(content: Buffer, source: ImportSource, entity: ImportEntity) {
  const supplements = new Map<string, Supplemental>();
  try {
    const files = await members(content);
    const raw = files.get('manifest.json');
    if (!raw) fail('Include manifest.json at the root of the ZIP.');
    const parsed = manifestShape.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    if (!parsed.success) fail('Invalid version 1 import manifest.');
    const manifest = parsed.data;
    if (manifest.sourceSystem !== source || manifest.entityType !== entity)
      fail('The package source or record type differs from the selected import.');
    const records = files.get(manifest.records);
    if (!records) fail('The package record export is missing.');
    const used = new Set(['manifest.json', manifest.records]);
    const ids = new Set<string>();
    function item(value: unknown, index: number, kind: 'history' | 'attachment') {
      const recordId = z.object({ recordId: id }).safeParse(value);
      if (!recordId.success) fail(kind + ' ' + (index + 1) + ' needs the source record ID.');
      const parent = recordId.data.recordId;
      const group = supplements.get(parent) ?? empty();
      supplements.set(parent, group);
      const result = (kind === 'history' ? event : file).safeParse(value);
      // Track even invalid declared file references so valid parent rows may still commit.
      if (
        kind === 'attachment' &&
        value &&
        typeof value === 'object' &&
        'path' in value &&
        typeof value.path === 'string'
      )
        used.add(value.path);
      if (!result.success) {
        group.errors.push(kind + ' ' + (index + 1) + ': ' + result.error.issues[0].message);
        return;
      }
      const v = result.data;
      const identity = JSON.stringify([parent, kind, v.id]);
      if (ids.has(identity)) {
        group.errors.push('Duplicate ' + kind + ' source ID ' + v.id);
        return;
      }
      ids.add(identity);
      if ('path' in v) {
        const bytes = files.get(v.path);
        if (
          !bytes ||
          bytes.length !== v.size ||
          createHash('sha256').update(bytes).digest('hex') !== v.sha256
        ) {
          group.errors.push('Missing or altered attachment ' + v.id);
          return;
        }
        group.attachments.push({ ...v, bytes });
      } else group.history.push(v);
    }
    manifest.history.forEach((v, i) => item(v, i, 'history'));
    manifest.attachments.forEach((v, i) => item(v, i, 'attachment'));
    if ([...files.keys()].some((name) => !used.has(name)))
      fail('Unreferenced ZIP member. Map every file in the manifest.');
    return { records, supplements };
  } catch (error) {
    if (error instanceof BadRequestError) throw error;
    throw new BadRequestError('The ZIP or manifest could not be read.');
  }
}
