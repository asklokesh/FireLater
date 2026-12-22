import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { scimSchemas } from '../services/directory/discovery.js';
import { BadRequestError, UnauthorizedError, NotFoundError } from '../utils/errors.js';
import {
  createResource,
  directoryTx,
  errorUrn,
  resource,
  retire,
  revision,
  saveGroup,
  saveUser,
  userUrn,
  groupUrn,
  enterpriseUrn,
  type Directory,
  type Kind,
} from '../services/directory/store.js';

const listUrn = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const patchUrn = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const query = z.object({
  filter: z.string().max(1000).optional(),
  startIndex: z.coerce.number().int().min(1).default(1),
  count: z.coerce.number().int().min(0).max(10000).default(100),
  excludedAttributes: z.string().optional(),
});
const patch = z.object({
  schemas: z.array(z.string()).refine((s) => s.includes(patchUrn)),
  Operations: z
    .array(
      z.object({
        op: z
          .string()
          .transform((s) => s.toLowerCase())
          .pipe(z.enum(['add', 'replace', 'remove'])),
        path: z.string().max(700).optional(),
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(200),
});

async function listing(d: Directory, kind: Kind, params: unknown) {
  const q = query.parse(params);
  const isUser = kind === 'Users';
  const predicates = ['NOT m.deleted'];
  const args: unknown[] = [];
  if (q.filter) {
    const match = /^(userName|displayName|externalId|id)\s+eq\s+("(?:[^"\\]|\\.)*")$/i.exec(q.filter.trim());
    if (!match || (!isUser && match[1].toLowerCase() === 'username'))
      throw new BadRequestError('Unsupported equality filter.');
    const key = match[1].toLowerCase();
    const column =
      key === 'id'
        ? 'a.id::text'
        : key === 'externalid'
          ? 'm.external_id'
          : key === 'username'
            ? 'a.email'
            : 'a.name';
    args.push(JSON.parse(match[2]));
    predicates.push(['id', 'externalid'].includes(key) ? `${column}=$1` : `lower(${column})=lower($1)`);
  }
  const from = `FROM ${d.s}.${isUser ? 'users' : 'groups'} a JOIN ${d.s}.${isUser ? 'directory_users' : 'directory_groups'} m ON m.${isUser ? 'user_id' : 'group_id'}=a.id WHERE ${predicates.join(' AND ')}`;
  const total = (await d.db.query(`SELECT count(*)::int AS count ${from}`, args)).rows[0].count;
  const page = (
    await d.db.query(
      `SELECT a.id ${from} ORDER BY a.id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, Math.min(q.count, 200), q.startIndex - 1],
    )
  ).rows;
  const records = [];
  for (const { id } of page)
    records.push(
      await resource(d, kind, id, q.excludedAttributes?.toLowerCase().split(',').includes('members')),
    );
  return {
    schemas: [listUrn],
    totalResults: total,
    startIndex: q.startIndex,
    itemsPerPage: records.length,
    Resources: records,
  };
}

async function patchOne(d: Directory, kind: Kind, id: string, body: unknown) {
  const record = await resource(d, kind, id);
  const scalar: Record<string, string> =
    kind === 'Users'
      ? {
          username: 'userName',
          displayname: 'displayName',
          active: 'active',
          externalid: 'externalId',
          name: 'name',
          emails: 'emails',
          title: 'title',
          phonenumbers: 'phoneNumbers',
          addresses: 'addresses',
          usertype: 'userType',
          preferredlanguage: 'preferredLanguage',
          locale: 'locale',
          timezone: 'timezone',
          [enterpriseUrn.toLowerCase()]: enterpriseUrn,
        }
      : { displayname: 'displayName', externalid: 'externalId' };
  const update = (key: string, value: unknown) => {
    const field = scalar[key.toLowerCase()];
    if (field) {
      if (value === undefined) {
        if (
          ['userName', 'externalId', 'active'].includes(field) ||
          (kind === 'Groups' && field === 'displayName')
        )
          throw new BadRequestError('The attribute is required.');
        delete record[field];
      } else record[field] = value;
      return;
    }
    if (kind === 'Users' && /^name\.(formatted|givenName|familyName)$/i.test(key)) {
      const current = record.name as Record<string, unknown>;
      const nameKey = key.split('.')[1].toLowerCase();
      record.name = {
        ...current,
        [nameKey === 'givenname' ? 'givenName' : nameKey === 'familyname' ? 'familyName' : 'formatted']:
          value,
      };
      if (nameKey === 'formatted') record.displayName = value;
      return;
    }
    if (kind === 'Users' && key.toLowerCase().startsWith(enterpriseUrn.toLowerCase() + ':')) {
      const attribute = key.slice(enterpriseUrn.length + 1);
      if (
        !['employeeNumber', 'costCenter', 'organization', 'division', 'department', 'manager'].includes(
          attribute,
        )
      )
        throw new BadRequestError('Unsupported enterprise attribute.');
      record[enterpriseUrn] = { ...((record[enterpriseUrn] as object) ?? {}), [attribute]: value };
      return;
    }
    const part =
      /^(emails|phoneNumbers|addresses)\[type eq "([^"]+)"\]\.(value|streetAddress|postalCode|locality|region|country)$/i.exec(
        key,
      );
    if (kind === 'Users' && part) {
      const field = scalar[part[1].toLowerCase()];
      const list = ((record[field] as Array<Record<string, unknown>>) ?? []).map((item) => ({ ...item }));
      const item = list.find((entry) => entry.type === part[2]) ?? { type: part[2] };
      item[part[3]] = value;
      if (!list.includes(item)) list.push(item);
      record[field] = list;
      return;
    }
    throw new BadRequestError('Unsupported SCIM attribute ' + key);
  };
  for (const op of patch.parse(body).Operations) {
    const groupMembers =
      kind === 'Groups' && /^members(?:\[value\s+eq\s+"([0-9a-f-]+)"\])?$/i.exec(op.path ?? '');
    if (groupMembers) {
      const previous = new Set((record.members as { value: string }[]).map((m) => m.value));
      const provided =
        op.value === undefined
          ? []
          : z
              .array(z.object({ value: z.guid() }))
              .parse(Array.isArray(op.value) ? op.value : [op.value])
              .map((m) => m.value);
      if (groupMembers[1]) {
        if (op.op !== 'remove' || !z.guid().safeParse(groupMembers[1]).success)
          throw new BadRequestError('Invalid membership filter.');
        previous.delete(groupMembers[1]);
      } else {
        if (op.op === 'replace' || (op.op === 'remove' && !provided.length)) previous.clear();
        for (const member of provided) {
          if (op.op === 'remove') previous.delete(member);
          else previous.add(member);
        }
      }
      record.members = [...previous].map((value) => ({ value }));
    } else if (op.path) {
      update(op.path, op.op === 'remove' ? undefined : op.value);
    } else {
      if (op.op === 'remove') throw new BadRequestError('Removal requires an attribute path.');
      const fields = z.record(z.string(), z.unknown()).parse(op.value);
      for (const [key, value] of Object.entries(fields)) {
        if (kind === 'Groups' && key.toLowerCase() === 'members') {
          const next = z.array(z.object({ value: z.guid() })).parse(value);
          record.members = op.op === 'replace' ? next : [...(record.members as { value: string }[]), ...next];
        } else update(key, value);
      }
    }
  }
  return kind === 'Users' ? saveUser(d, record, id) : saveGroup(d, record, id);
}

function credential(request: FastifyRequest) {
  const match = /^Bearer (fld_[a-f0-9]{64})$/i.exec(request.headers.authorization ?? '');
  if (!match) throw new UnauthorizedError();
  return match[1];
}
export default async function scimRoutes(app: FastifyInstance) {
  app.addContentTypeParser('application/scim+json', { parseAs: 'string' }, (_request, body, done) => {
    try {
      done(null, JSON.parse(String(body)));
    } catch {
      done(new BadRequestError('Malformed SCIM JSON.'));
    }
  });
  app.addHook('onSend', async (_r, reply, payload) => {
    reply.type('application/scim+json');
    return payload;
  });
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    const status = err instanceof z.ZodError ? 400 : err.code === '23505' ? 409 : (err.statusCode ?? 500);
    reply
      .code(status)
      .send({
        schemas: [errorUrn],
        status: String(status),
        scimType: status === 409 ? 'uniqueness' : undefined,
        detail:
          status >= 500
            ? 'Directory request failed.'
            : err instanceof z.ZodError
              ? 'Invalid SCIM resource attributes.'
              : err.message,
      });
  });
  for (const kind of ['Users', 'Groups'] as const) {
    const path = '/' + kind;
    app.get<{ Params: { tenant: string } }>(path, async (req) =>
      directoryTx(req.params.tenant, (d) => listing(d, kind, req.query), credential(req)),
    );
    app.get<{ Params: { tenant: string; id: string } }>(path + '/:id', async (req) =>
      directoryTx(req.params.tenant, (d) => resource(d, kind, req.params.id), credential(req)),
    );
    app.post<{ Params: { tenant: string } }>(path, async (req, reply) => {
      const result = await directoryTx(
        req.params.tenant,
        async (d) => {
          const r = await createResource(d, kind, req.body);
          await revision(d);
          return r;
        },
        credential(req),
      );
      return reply
        .code(201)
        .header('Location', `/scim/v2/${req.params.tenant}/${kind}/${result.id}`)
        .send(result);
    });
    app.route<{ Params: { tenant: string; id: string } }>({
      method: ['PUT', 'PATCH', 'DELETE'],
      url: path + '/:id',
      handler: async (req, reply) => {
        const { tenant, id } = req.params;
        const result = await directoryTx(
          tenant,
          async (d) => {
            const r =
              req.method === 'DELETE'
                ? await retire(d, kind, id)
                : req.method === 'PATCH'
                  ? await patchOne(d, kind, id, req.body)
                  : kind === 'Users'
                    ? await saveUser(d, req.body, id)
                    : await saveGroup(d, req.body, id);
            await revision(d);
            return r;
          },
          credential(req),
        );
        return req.method === 'DELETE' ? reply.code(204).send() : reply.send(result);
      },
    });
  }
  app.get<{ Params: { tenant: string } }>('/ServiceProviderConfig', async (req) =>
    directoryTx(
      req.params.tenant,
      async () => ({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults: 200 },
        changePassword: { supported: false },
        sort: { supported: false },
        etag: { supported: false },
        authenticationSchemes: [
          { type: 'oauthbearertoken', name: 'Bearer token', description: 'Workspace provisioning token' },
        ],
      }),
      credential(req),
    ),
  );
  app.get<{ Params: { tenant: string } }>('/Schemas', async (req) =>
    directoryTx(
      req.params.tenant,
      async () => ({
        schemas: [listUrn],
        totalResults: scimSchemas.length,
        startIndex: 1,
        itemsPerPage: scimSchemas.length,
        Resources: scimSchemas,
      }),
      credential(req),
    ),
  );
  app.get<{ Params: { tenant: string; id: string } }>('/Schemas/:id', async (req) =>
    directoryTx(
      req.params.tenant,
      async () => {
        const schema = scimSchemas.find((s) => s.id === req.params.id);
        if (!schema) throw new NotFoundError('SCIM schema', req.params.id);
        return schema;
      },
      credential(req),
    ),
  );
  app.get<{ Params: { tenant: string } }>('/ResourceTypes', async (req) =>
    directoryTx(
      req.params.tenant,
      async () => ({
        schemas: [listUrn],
        totalResults: 2,
        startIndex: 1,
        itemsPerPage: 2,
        Resources: [
          ['User', 'Users', userUrn],
          ['Group', 'Groups', groupUrn],
        ].map(([id, collection, schema]) => ({
          id,
          name: id,
          endpoint: '/' + collection,
          schema,
          ...(id === 'User' ? { schemaExtensions: [{ schema: enterpriseUrn, required: false }] } : {}),
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
        })),
      }),
      credential(req),
    ),
  );
}
