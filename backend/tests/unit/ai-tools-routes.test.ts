/**
 * The assistant's rules applied to the real route modules: what it offers, what
 * it runs straight away and what waits for the user.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

// No request is made here; the guards only record which permissions a route asks for.
vi.mock('../../src/middleware/auth.js', () => {
  const guard = (permissions: string[]) => Object.assign(async () => {}, { permissions });
  return {
    authenticate: guard([]),
    optionalAuth: guard([]),
    requirePermission: (...permissions: string[]) => guard(permissions),
    requireRole: () => guard([]),
  };
});
vi.mock('bullmq', () => {
  class Stub { constructor(..._a: unknown[]) {} on() { return this; } add = vi.fn(); getJob = vi.fn(); close = vi.fn(); }
  return { Queue: Stub, Worker: Stub, QueueEvents: Stub, QueueScheduler: Stub, FlowProducer: Stub };
});

import { validationPlugin } from '../../src/middleware/validation.js';
import { routeCatalogPlugin } from '../../src/plugins/routeCatalog.js';
import * as aiTools from '../../src/services/ai-tools.js';
import applicationRoutes from '../../src/routes/applications.js';
import assetRoutes from '../../src/routes/assets.js';
import attachmentRoutes from '../../src/routes/attachments.js';
import catalogRoutes from '../../src/routes/catalog.js';
import changeRoutes from '../../src/routes/changes.js';
import dashboardRoutes from '../../src/routes/dashboard.js';
import emergencyChangeRoutes from '../../src/routes/emergency-change.js';
import healthRoutes from '../../src/routes/health.js';
import issueRoutes from '../../src/routes/issues.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';
import notificationRoutes from '../../src/routes/notifications.js';
import oncallRoutes from '../../src/routes/oncall.js';
import problemRoutes from '../../src/routes/problems.js';
import requestRoutes from '../../src/routes/requests.js';
import searchRoutes from '../../src/routes/search.js';
import userRoutes from '../../src/routes/users.js';

const ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
const permissions = new Map<string, string[]>();
let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(validationPlugin);
  await app.register(routeCatalogPlugin);
  app.addHook('onRoute', (route) => {
    const needed = [route.preHandler].flat().flatMap((h) => (h as unknown as { permissions?: string[] })?.permissions ?? []);
    for (const method of [route.method].flat()) permissions.set(`${method} ${route.url.replace(/\/$/, '')}`, needed);
  });
  const modules: Array<[Parameters<FastifyInstance['register']>[0], string]> = [
    [applicationRoutes, 'applications'], [assetRoutes, 'assets'], [attachmentRoutes, 'attachments'],
    [catalogRoutes, 'catalog'], [changeRoutes, 'changes'], [dashboardRoutes, 'dashboard'],
    [emergencyChangeRoutes, 'emergency-changes'], [healthRoutes, 'health'], [issueRoutes, 'issues'],
    [knowledgeRoutes, 'kb'], [notificationRoutes, 'notifications'], [oncallRoutes, 'oncall'],
    [problemRoutes, 'problems'], [requestRoutes, 'requests'], [searchRoutes, 'search'], [userRoutes, 'users'],
  ] as never;
  for (const [plugin, module] of modules) await app.register(plugin, { prefix: `/v1/${module}` });
  await app.ready();
});
afterAll(async () => { await app.close(); });

const resolve = (method: string, path: string) => aiTools.resolveCall(app.apiRoutes(), { method, path });

function asks(method: string, path: string): boolean {
  const call = resolve(method, path);
  if ('error' in call) throw new Error(call.error);
  return aiTools.requiresConfirmation(call);
}

describe('writes that wait for the user', () => {
  it.each([
    // approval decisions
    ['POST', `/v1/emergency-changes/${ID}/review`],
    ['POST', `/v1/changes/cab-meetings/${ID}/decisions`],
    // administration
    ['PUT', '/v1/notifications/templates/issue_created/email'],
    ['PUT', '/v1/health/config/P1'],
    ['POST', '/v1/catalog/categories'],
    ['PUT', `/v1/catalog/categories/${ID}`],
    ['POST', '/v1/catalog/items'],
    ['PUT', `/v1/catalog/items/${ID}`],
    ['POST', '/v1/changes/change-templates'],
    ['PUT', `/v1/changes/change-windows/${ID}`],
    ['POST', '/v1/oncall/escalation-policies'],
    ['PUT', `/v1/oncall/schedules/${ID}`],
  ])('%s %s', (method, path) => {
    expect(asks(method, path)).toBe(true);
  });

  it('includes every write guarded by an approve, manage or settings permission', () => {
    const administrative = /:(approve|manage)$|^(settings|catalog|applications):/;
    const unasked = app.apiRoutes()
      .filter((r) => r.method !== 'GET')
      .filter((r) => (permissions.get(`${r.method} ${r.url}`) ?? []).some((p) => administrative.test(p)))
      .filter((r) => {
        const call = resolve(r.method, r.url.replace(/:[A-Za-z]+/g, ID));
        return !('error' in call) && !aiTools.requiresConfirmation(call);
      })
      .map((r) => `${r.method} ${r.url}`);
    expect(unasked).toEqual([]);
  });

  it.each([
    ['POST', '/v1/issues'],
    ['PUT', `/v1/issues/${ID}`],
    ['POST', `/v1/issues/${ID}/status`],
    ['POST', `/v1/issues/${ID}/comments`],
    ['POST', '/v1/requests'],
    ['POST', '/v1/changes'],
    ['POST', '/v1/emergency-changes'],
    ['POST', '/v1/problems'],
    ['POST', '/v1/kb'],
    ['POST', `/v1/oncall/schedules/${ID}/override`],
    ['POST', `/v1/oncall/alerts/${ID}/acknowledge`],
    ['POST', '/v1/oncall/shift-swaps'],
  ])('everyday work runs straight away: %s %s', (method, path) => {
    expect(asks(method, path)).toBe(false);
  });

  it('has no entry in the everyday list that no route answers', () => {
    const registered = new Set(app.apiRoutes().map((r) => `${r.method} ${r.url}`));
    expect([...aiTools.EVERYDAY_WRITES].filter((w) => !registered.has(w))).toEqual([]);
  });
});

describe('files are out of reach', () => {
  it.each([
    ['POST', '/v1/attachments/upload-url'],
    ['POST', '/v1/attachments/confirm-upload'],
    ['POST', `/v1/attachments/issue/${ID}`],
    ['GET', `/v1/attachments/file/${ID}/download-url`],
    ['GET', `/v1/attachments/file/${ID}/view-url`],
    ['GET', `/v1/attachments/file/${ID}/download`],
  ])('%s %s is not offered', (method, path) => {
    expect(resolve(method, path)).toHaveProperty('error', expect.stringContaining('not available to the assistant'));
  });

  it('can still list what is attached to a record', () => {
    expect(resolve('GET', `/v1/attachments/issue/${ID}`)).not.toHaveProperty('error');
  });
});

describe('tool shortcuts', () => {
  // The work the assistant was asked for: getting info, creating incidents, requests
  // and changes, status updates and on-call updates.
  it.each([
    ['list_issues', {}, 'GET /v1/issues'],
    ['who_is_on_call', {}, 'GET /v1/oncall/who-is-on-call'],
    ['create_issue', { title: 'VPN is down' }, 'POST /v1/issues'],
    ['create_request', { catalogItemId: ID, formData: {} }, 'POST /v1/requests'],
    ['create_change', { title: 'Upgrade the switch' }, 'POST /v1/changes'],
    ['change_issue_status', { id: ID, status: 'in_progress' }, 'POST /v1/issues/:id/status'],
    ['add_issue_comment', { id: ID, content: 'Vendor engaged' }, 'POST /v1/issues/:id/comments'],
    ['create_oncall_override', { id: ID, userId: ID }, 'POST /v1/oncall/schedules/:id/override'],
  ])('%s calls its route without asking', (tool, args, route) => {
    const wanted = aiTools.toApiCall(tool, args);
    if ('error' in wanted) throw new Error(wanted.error);
    const call = resolve(wanted.method, wanted.path);
    if ('error' in call) throw new Error(call.error);

    expect(`${call.method} ${call.route}`).toBe(route);
    expect(aiTools.requiresConfirmation(call)).toBe(false);
  });

  it('every shortcut matches a registered route, so none is silently dropped', () => {
    const offered = new Set(aiTools.buildToolDefinitions(app.apiRoutes()).map((t) => t.name));
    expect(aiTools.SHORTCUTS.length).toBeGreaterThan(20);
    expect(aiTools.SHORTCUTS.map((s) => s.name).filter((name) => !offered.has(name))).toEqual([]);
  });
});
