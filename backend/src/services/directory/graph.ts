import { z } from 'zod';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../utils/errors.js';
import { decrypt } from '../../utils/encryption.js';
import {
  createResource,
  directoryTx,
  resource,
  retire,
  revision,
  saveGroup,
  saveUser,
  type Directory,
} from './store.js';

const graphOrigin = 'https://graph.microsoft.com';
const graphUser = z.object({
  id: z.guid(),
  displayName: z.string().min(1).max(255),
  userPrincipalName: z.email().max(255),
  accountEnabled: z.boolean(),
});
const graphGroup = z.object({ id: z.guid(), displayName: z.string().min(1).max(255) });
type Snapshot = {
  users: z.infer<typeof graphUser>[];
  groups: Array<z.infer<typeof graphGroup> & { members: string[] }>;
};
type Change = {
  kind: 'User' | 'Group';
  name: string;
  action: 'create' | 'update' | 'deactivate' | 'retire' | 'conflict';
  reason?: string;
  externalId: string;
};

async function credentials(d: Directory) {
  const r = (
    await d.db.query(`SELECT graph_tenant_id,client_id,client_secret,revision FROM ${d.s}.directory_config`)
  ).rows[0];
  if (!r.client_secret) throw new BadRequestError('Configure Microsoft Graph first.');
  return {
    tenant: r.graph_tenant_id,
    id: r.client_id,
    secret: decrypt(r.client_secret),
    revision: r.revision as string,
  };
}

async function token(c: Awaited<ReturnType<typeof credentials>>) {
  const response = await fetch(`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: graphOrigin + '/.default',
      client_id: c.id,
      client_secret: c.secret,
    }),
  });
  if (!response.ok) throw new BadRequestError('Microsoft rejected the configured application credentials.');
  const data = z.object({ access_token: z.string().min(1) }).parse(await response.json());
  return data.access_token;
}
async function pages<T>(initial: string, access: string, parse: z.ZodType<T>): Promise<T[]> {
  const result: T[] = [];
  const visited = new Set<string>();
  let next: string | null = initial;
  const path = new URL(initial).pathname;
  while (next) {
    const url = new URL(next);
    if (
      url.origin !== graphOrigin ||
      url.pathname !== path ||
      url.username ||
      url.password ||
      visited.has(url.href)
    )
      throw new BadRequestError('Microsoft returned an invalid pagination link.');
    visited.add(url.href);
    if (visited.size > 250) throw new BadRequestError('This directory exceeds the supported preview size.');
    const response = await fetch(url, {
      headers: { authorization: 'Bearer ' + access, ConsistencyLevel: 'eventual' },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok)
      throw new ServiceUnavailableError(
        'Microsoft Graph could not list the directory. Verify application permissions and retry.',
      );
    const page = z
      .object({ value: z.array(parse), '@odata.nextLink': z.url().optional() })
      .parse(await response.json());
    result.push(...page.value);
    if (result.length > 10000)
      throw new BadRequestError('This directory exceeds the 10,000-resource preview limit.');
    next = page['@odata.nextLink'] ?? null;
  }
  return result;
}
export async function testGraph(tenant: string) {
  const auth = await directoryTx(tenant, credentials);
  const key = await token(auth);
  for (const collection of ['users', 'groups']) {
    const result = await fetch(graphOrigin + '/v1.0/' + collection + '?$top=1&$select=id', {
      headers: { authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!result.ok) throw new BadRequestError('Microsoft Graph denied read access to ' + collection + '.');
  }
  return { connected: true };
}
async function snapshot(c: Awaited<ReturnType<typeof credentials>>): Promise<Snapshot> {
  const key = await token(c);
  const users = await pages(
    graphOrigin + '/v1.0/users?$select=id,displayName,userPrincipalName,accountEnabled&$top=999',
    key,
    graphUser,
  );
  const groups = await pages(graphOrigin + '/v1.0/groups?$select=id,displayName&$top=999', key, graphGroup);
  const known = new Set(users.map((u) => u.id));
  const entries: Snapshot['groups'] = [];
  let total = 0;
  for (const g of groups) {
    const members = await pages(
      graphOrigin + '/v1.0/groups/' + g.id + '/members/microsoft.graph.user?$count=true&$select=id&$top=999',
      key,
      z.object({ id: z.guid() }),
    );
    if (members.some((m) => !known.has(m.id)))
      throw new ConflictError('The directory changed during the scan. Preview it again.');
    total += members.length;
    if (total > 50000) throw new BadRequestError('The directory exceeds 50,000 membership links.');
    entries.push({ ...g, members: [...new Set(members.map((m) => m.id))].sort() });
  }
  return { users, groups: entries };
}

async function plan(d: Directory, data: Snapshot) {
  const { db, s } = d;
  const users = (
    await db.query(`SELECT u.id,u.name,lower(u.email) AS email,u.status,m.external_id,m.graph_owned,m.deleted,
    EXISTS(SELECT FROM ${s}.user_roles ur JOIN ${s}.roles r ON ur.role_id=r.id WHERE ur.user_id=u.id AND r.name='admin') AS admin,
    EXISTS(SELECT FROM ${s}.user_roles ur JOIN ${s}.roles r ON ur.role_id=r.id WHERE ur.user_id=u.id AND r.name<>'requester') AS elevated
    FROM ${s}.users u LEFT JOIN ${s}.directory_users m ON u.id=m.user_id`)
  ).rows;
  const groups = (
    await db.query(`SELECT g.id,g.name,m.external_id,m.graph_owned,m.deleted,
    ARRAY(SELECT du.external_id FROM ${s}.group_members gm JOIN ${s}.directory_users du ON gm.user_id=du.user_id
      WHERE gm.group_id=g.id AND NOT du.deleted AND du.external_id IS NOT NULL ORDER BY du.external_id) AS members,
    ARRAY(SELECT du.external_id FROM ${s}.directory_memberships dm JOIN ${s}.directory_users du ON du.user_id=dm.user_id WHERE dm.group_id=g.id AND NOT du.deleted) AS owned_members
    FROM ${s}.groups g LEFT JOIN ${s}.directory_groups m ON m.group_id=g.id`)
  ).rows;
  const uByExt = new Map(users.map((u) => [u.external_id, u])),
    uByName = new Map(users.map((u) => [u.email, u]));
  const gByExt = new Map(groups.map((g) => [g.external_id, g])),
    gByName = new Map(groups.map((g) => [g.name.toLowerCase(), g]));
  const seenU = new Set<string>(),
    seenG = new Set<string>(),
    namesU = new Set<string>(),
    namesG = new Set<string>();
  const changes: Change[] = [];
  for (const u of data.users) {
    const email = u.userPrincipalName.toLowerCase(),
      old = uByExt.get(u.id),
      collision = uByName.get(email);
    const entry = { kind: 'User' as const, externalId: u.id, name: u.displayName };
    const modified =
      old &&
      (old.deleted ||
        old.name !== u.displayName ||
        old.email !== email ||
        (old.status === 'active') !== u.accountEnabled);
    if (seenU.has(u.id) || namesU.has(email) || (collision && collision.id !== old?.id))
      changes.push({ ...entry, action: 'conflict', reason: 'The sign-in address is already in use.' });
    else if (old && modified && (old.admin || (old.elevated && old.email !== email)))
      changes.push({
        ...entry,
        action: 'conflict',
        reason: 'A privileged account requires administrator review.',
      });
    else if (!old || old.deleted) changes.push({ ...entry, action: 'create' });
    else if (modified) changes.push({ ...entry, action: u.accountEnabled ? 'update' : 'deactivate' });
    seenU.add(u.id);
    namesU.add(email);
  }
  for (const u of users.filter(
    (r) => r.graph_owned && !r.deleted && !seenU.has(r.external_id) && r.status === 'active',
  ))
    changes.push({
      kind: 'User',
      externalId: u.external_id,
      name: u.name,
      action: u.admin ? 'conflict' : 'deactivate',
      reason: u.admin
        ? 'A privileged account requires administrator review.'
        : 'Absent from Microsoft Graph.',
    });
  for (const g of data.groups) {
    const normalized = g.displayName.toLowerCase(),
      old = gByExt.get(g.id),
      collision = gByName.get(normalized);
    const entry = { kind: 'Group' as const, externalId: g.id, name: g.displayName };
    if (seenG.has(g.id) || namesG.has(normalized) || (collision && collision.id !== old?.id))
      changes.push({ ...entry, action: 'conflict', reason: 'The group name is already in use.' });
    else if (!old || old.deleted) changes.push({ ...entry, action: 'create' });
    else if (
      old.name !== g.displayName ||
      g.members.some((id) => !old.members.includes(id)) ||
      old.owned_members.some((id: string) => !g.members.includes(id))
    )
      changes.push({ ...entry, action: 'update' });
    seenG.add(g.id);
    namesG.add(normalized);
  }
  for (const g of groups.filter((r) => r.graph_owned && !r.deleted && !seenG.has(r.external_id)))
    changes.push({
      kind: 'Group',
      externalId: g.external_id,
      name: g.name,
      action: 'retire',
      reason: 'Absent from Microsoft Graph.',
    });
  return { changes, uByExt, gByExt };
}

export async function previewGraph(tenant: string, actor: string) {
  const c = await directoryTx(tenant, credentials);
  const data = await snapshot(c);
  return directoryTx(tenant, async (d) => {
    if ((await credentials(d)).revision !== c.revision)
      throw new ConflictError('Directory settings changed. Run a new preview.');
    const { changes } = await plan(d, data);
    await d.db.query(
      `DELETE FROM ${d.s}.directory_previews WHERE created_at<now()-interval '30 minutes' OR created_by=$1`,
      [actor],
    );
    const row = (
      await d.db.query(
        `INSERT INTO ${d.s}.directory_previews(created_by,revision,snapshot,plan) VALUES ($1,$2,$3,$4) RETURNING id`,
        [actor, c.revision, JSON.stringify(data), JSON.stringify(changes)],
      )
    ).rows[0];
    return { id: row.id, changes, users: data.users.length, groups: data.groups.length };
  });
}
export async function applyGraph(tenant: string, actor: string, previewId: string) {
  return directoryTx(tenant, async (d) => {
    const r = (
      await d.db.query(
        `SELECT p.* FROM ${d.s}.directory_previews p JOIN ${d.s}.directory_config c ON p.revision=c.revision
      WHERE p.id=$1 AND p.created_by=$2 AND p.created_at>now()-interval '30 minutes' FOR UPDATE OF p`,
        [previewId, actor],
      )
    ).rows[0];
    if (!r) throw new ConflictError('The preview has expired or changed. Run it again.');
    const data: Snapshot = r.snapshot;
    const { changes, uByExt, gByExt } = await plan(d, data);
    if (
      changes.some((c) => c.action === 'conflict') ||
      JSON.stringify(changes.map((c) => [c.kind, c.action, c.externalId, c.reason])) !==
        JSON.stringify((r.plan as Change[]).map((c) => [c.kind, c.action, c.externalId, c.reason]))
    )
      throw new ConflictError('Resolve directory conflicts and run a fresh preview.');
    const users = new Map(data.users.map((u) => [u.id, u])),
      groups = new Map(data.groups.map((g) => [g.id, g]));
    for (const change of changes) {
      if (change.kind === 'User') {
        const old = uByExt.get(change.externalId);
        const u = users.get(change.externalId);
        const body = u
          ? {
              externalId: u.id,
              userName: u.userPrincipalName,
              displayName: u.displayName,
              active: u.accountEnabled,
            }
          : { externalId: old.external_id, userName: old.email, displayName: old.name, active: false };
        const row =
          change.action === 'create'
            ? await createResource(d, 'Users', body)
            : await saveUser(d, { ...(await resource(d, 'Users', old.id)), ...body }, old.id);
        if (change.action === 'create')
          await d.db.query(`UPDATE ${d.s}.directory_users SET graph_owned=true WHERE user_id=$1`, [row.id]);
        uByExt.set(change.externalId, { ...old, id: row.id });
      } else {
        const old = gByExt.get(change.externalId);
        const g = groups.get(change.externalId);
        if (change.action === 'retire') {
          await retire(d, 'Groups', old.id);
          continue;
        }
        if (!g) throw new ConflictError('A group is missing from this preview.');
        const body = {
          externalId: g.id,
          displayName: g.displayName,
          members: g.members.map((id) => ({ value: uByExt.get(id).id })),
        };
        const row =
          change.action === 'create'
            ? await createResource(d, 'Groups', body)
            : await saveGroup(d, body, old.id);
        if (change.action === 'create')
          await d.db.query(`UPDATE ${d.s}.directory_groups SET graph_owned=true WHERE group_id=$1`, [row.id]);
      }
    }
    await revision(d);
    await d.db.query(`UPDATE ${d.s}.directory_config SET reconciled_at=now()`);
    await d.db.query(`DELETE FROM ${d.s}.directory_previews WHERE id=$1`, [previewId]);
    return { applied: changes.length };
  });
}
