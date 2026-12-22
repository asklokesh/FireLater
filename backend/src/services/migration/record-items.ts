import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../../config/database.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';
import { tenantService } from '../tenant.js';
import { storageService } from '../storage.js';
import type { Supplemental } from './archive.js';
import { nativeType, nativeTable, type ImportEntity } from './import-data.js';

export async function importRecordItems(
  client: PoolClient,
  parent: {
    trackingId: string;
    target: string;
    source: string;
    tenant: string;
    job: string;
    entity: ImportEntity;
    actor: string;
  },
  group: Supplemental,
  onStored: (key: string) => void,
) {
  const existing = await client.query(
    'SELECT item_type,source_id,fingerprint FROM public.migration_record_items WHERE imported_record_id=$1',
    [parent.trackingId],
  );
  const fingerprints = new Map(
    existing.rows.map((r) => [JSON.stringify([r.item_type, r.source_id]), r.fingerprint]),
  );
  let historyImported = 0,
    attachmentsImported = 0;
  for (const item of [...group.history, ...group.attachments]) {
    const type = 'bytes' in item ? 'attachment' : 'history';
    // Hash only canonical, validated provenance and immutable content. ZIP paths can change on repack.
    const data =
      'bytes' in item
        ? {
            id: item.id,
            recordId: item.recordId,
            author: item.author,
            occurredAt: item.occurredAt,
            internal: item.internal,
            restricted: item.restricted,
            sourceData: item.sourceData,
            filename: item.filename,
            mimeType: item.mimeType,
            sha256: item.sha256,
            size: item.size,
          }
        : item;
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify(data, (_key, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((k) => [k, value[k]]),
              )
            : value,
        ),
      )
      .digest('hex');
    const prev = fingerprints.get(JSON.stringify([type, item.id]));
    if (prev && prev !== fingerprint)
      throw new BadRequestError('Previously imported ' + type + ' ' + item.id + ' has changed.');
    if (prev) continue;
    let attachmentId: string | null = null;
    if ('bytes' in item) {
      const stored = await storageService.upload(
        {
          tenantSlug: parent.tenant,
          entityType: nativeType[parent.entity],
          entityId: parent.target,
          filename: item.filename,
          content: item.bytes,
          mimeType: item.mimeType,
          uploadedBy: parent.actor,
          metadata: {
            legacyImport: {
              source: parent.source,
              sourceRecordId: item.recordId,
              sourceId: item.id,
              author: item.author,
              occurredAt: item.occurredAt,
              internal: item.internal,
              restricted: item.restricted,
            },
          },
        },
        { client, occurredAt: item.occurredAt, onStored },
      );
      attachmentId = stored.id;
      attachmentsImported++;
    } else historyImported++;
    await client.query(
      `INSERT INTO public.migration_record_items(imported_record_id,migration_job_id,item_type,source_id,fingerprint,occurred_at,internal,data,attachment_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
      [
        parent.trackingId,
        parent.job,
        type,
        item.id,
        fingerprint,
        item.occurredAt,
        item.internal,
        JSON.stringify(data),
        attachmentId,
      ],
    );
  }
  return { historyImported, attachmentsImported };
}

export async function getImportedHistory(
  tenant: string,
  entity: ImportEntity,
  id: string,
  internal: boolean,
  admin: boolean,
) {
  const schema = tenantService.getSchemaName(tenant);
  const table = nativeTable[entity];
  if (!(await pool.query('SELECT id FROM ' + schema + '.' + table + ' WHERE id=$1', [id])).rowCount)
    throw new NotFoundError('Record', id);
  const result = await pool.query(
    `SELECT i.id, j.source_system AS source, i.source_id AS "sourceId", i.data->>'kind' AS kind,
    i.data->>'field' AS field, i.data->'fromValue' AS "fromValue",i.data->'toValue' AS "toValue",
    CASE WHEN $5 THEN i.data->'sourceData' END AS "sourceData", i.data->>'body' AS body,i.data->>'author' AS author,i.occurred_at AS "occurredAt",i.internal,coalesce((i.data->>'restricted')::boolean,false) AS restricted
    FROM public.migration_record_items i JOIN public.migration_imported_records r ON r.id=i.imported_record_id
    JOIN public.migration_jobs j ON j.id=i.migration_job_id AND j.tenant_id=r.tenant_id
    JOIN public.tenants t ON t.id=r.tenant_id
    WHERE t.slug=$1 AND r.entity_type=$2 AND r.target_id=$3 AND i.item_type='history' AND ($4 OR NOT i.internal) AND ($5 OR NOT coalesce((i.data->>'restricted')::boolean,false))
    ORDER BY i.occurred_at,i.source_id,i.id`,
    [tenant, entity, id, internal, admin],
  );
  return { events: result.rows };
}
