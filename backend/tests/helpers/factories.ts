/**
 * Test data made through the product's own API, so a factory can never create a
 * record the product itself would refuse.
 */
import type { Stack } from './stack.js';

export const PASSWORD = 'Passw0rd!Passw0rd';

let sequence = 0;
const unique = () => `${++sequence}`;

export type RoleName = 'admin' | 'manager' | 'agent' | 'requester';

export interface Actor {
  id: string;
  email: string;
  token: string;
  tenant: string;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function createFactories(stack: Stack) {
  const api = (actor: Actor | null, method: Method, url: string, payload?: object) =>
    stack.app.inject({
      method,
      url: `/v1${url}`,
      payload,
      headers: actor ? { authorization: `Bearer ${actor.token}` } : {},
    });

  /** Like `api`, but fails the test with the response body when the call did not succeed. */
  async function ok<T = any>(actor: Actor | null, method: Method, url: string, payload?: object): Promise<T> {
    const response = await api(actor, method, url, payload);
    if (response.statusCode >= 300) {
      throw new Error(`${method} ${url} answered ${response.statusCode}: ${response.body}`);
    }
    return (response.body ? response.json() : undefined) as T;
  }

  async function login(tenant: string, email: string, password = PASSWORD): Promise<Actor> {
    const body = await ok<{ accessToken: string; user: { id: string } }>(null, 'POST', '/auth/login', {
      tenant,
      email,
      password,
    });
    return { id: body.user.id, email, token: body.accessToken, tenant };
  }

  /** Register a new workspace exactly as the sign-up page does, and sign its administrator in. */
  async function tenant(slug = `acme-${unique()}`) {
    const email = `admin@${slug}.test`;
    await ok(null, 'POST', '/auth/register', {
      tenantName: `${slug} Co`,
      tenantSlug: slug,
      adminEmail: email,
      adminName: 'Admin',
      adminPassword: PASSWORD,
    });
    return { slug, admin: await login(slug, email) };
  }

  async function roleId(admin: Actor, name: RoleName): Promise<string> {
    const body = await ok<{ data: Array<{ id: string; name: string }> }>(admin, 'GET', '/roles');
    const role = body.data.find((candidate) => candidate.name === name);
    if (!role) throw new Error(`The new workspace has no ${name} role`);
    return role.id;
  }

  async function user(admin: Actor, role: RoleName, name = `${role}-${unique()}`): Promise<Actor> {
    const email = `${name}@${admin.tenant}.test`;
    await ok(admin, 'POST', '/users', { email, name, password: PASSWORD, roleIds: [await roleId(admin, role)] });
    return login(admin.tenant, email);
  }

  async function group(admin: Actor, members: Actor[], name = `group-${unique()}`): Promise<string> {
    const created = await ok<{ id: string }>(admin, 'POST', '/groups', { name, type: 'team' });
    for (const member of members) {
      await ok(admin, 'POST', `/groups/${created.id}/members`, { userId: member.id });
    }
    return created.id;
  }

  const issue = (reporter: Actor, fields: Record<string, unknown> = {}) =>
    ok(reporter, 'POST', '/issues', { title: `Printer on fire ${unique()}`, ...fields });

  const catalogItem = (admin: Actor, fields: Record<string, unknown> = {}) =>
    ok(admin, 'POST', '/catalog/items', {
      name: `Laptop ${unique()}`,
      formSchema: { fields: [{ name: 'reason', label: 'Reason', type: 'text' }] },
      ...fields,
    });

  const request = (requester: Actor, itemId: string, fields: Record<string, unknown> = {}) =>
    ok(requester, 'POST', '/requests', { catalogItemId: itemId, ...fields });

  return { api, ok, login, tenant, user, group, issue, catalogItem, request };
}
