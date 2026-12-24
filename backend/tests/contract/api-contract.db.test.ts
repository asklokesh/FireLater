/**
 * The agreement between the two packages.
 *
 * Consumer side: the frontend records every request its API client and hooks
 * send, as Vitest snapshots that its own suite keeps current. Every one of those
 * requests must land on a route the backend really registers.
 *
 * Provider side: what the routes answer must still be acceptable to the schemas
 * the backend publishes for those resources.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../helpers/stack.js';
import { createFactories, type Actor } from '../helpers/factories.js';
import { createIssueSchema, listIssuesQuerySchema } from '../../src/schemas/issues.js';
import { createChangeSchema } from '../../src/schemas/changes.js';

vi.unmock('../../src/config/redis.js');

const SNAPSHOTS = [
  'lib/__tests__/__snapshots__/api-requests.cov.test.ts.snap',
  'hooks/__tests__/__snapshots__/useApi-requests.cov.test.ts.snap',
].map((file) => path.resolve(__dirname, '../../../frontend/src', file));

/** Every distinct `METHOD /path` the frontend was recorded sending. */
function consumerRequests() {
  const requests = new Set<string>();
  for (const file of SNAPSHOTS) {
    const text = readFileSync(file, 'utf8');
    for (const [, method, url] of text.matchAll(/"method": "([A-Z]+)",\s*(?:"[a-z]+": [^\n]*\n\s*)*?"url": "([^"]+)"/g)) {
      requests.add(`${method} ${url.split('?')[0]}`);
    }
  }
  return [...requests].sort();
}

const pattern = (url: string) =>
  new RegExp(`^${url.replace(/\/$/, '').replace(/:[A-Za-z]+/g, '[^/]+').replace(/\*/g, '.+')}/?$`);

/**
 * KNOWN DEFECTS, recorded in docs/TESTING.md: the frontend can send these and no
 * route answers them. The list is compared exactly, so a new mismatch fails and so
 * does a fixed one until it is removed from here.
 */
const KNOWN_UNSERVED = [
  'DELETE /v1/changes/cab-meetings/meetingId-1/action-items/itemId-1',
  'DELETE /v1/issues/id-1',
  'DELETE /v1/kb/categories/id-1',
  'GET /v1/changes/cab-meetings/meetingId-1/action-items',
  'GET /v1/changes/cab-meetings/meetingId-1/decisions',
  'GET /v1/changes/cab-meetings/meetingId-1/minutes',
  'POST /v1/changes/cab-meetings/meetingId-1/distribute-minutes',
  'POST /v1/kb/categories',
  'PUT /v1/changes/cab-meetings/meetingId-1/action-items/itemId-1',
  'PUT /v1/changes/cab-meetings/meetingId-1/agenda',
  'PUT /v1/changes/cab-meetings/meetingId-1/minutes',
  'PUT /v1/kb/categories/id-1',
];

describe.skipIf(!servicesAvailable)('API contract (PostgreSQL + Redis)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor;

  beforeAll(async () => {
    stack = await startStack('contract');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  it('serves every request the frontend sends, apart from the known defects', () => {
    const table = stack.routes.map((route) => ({ method: route.method, match: pattern(route.url) }));
    const requests = consumerRequests();
    const unserved = requests.filter((request) => {
      const [method, url] = request.split(' ');
      return !table.some((route) => route.method === method && route.match.test(url));
    });
    expect(requests.length).toBeGreaterThan(200);
    expect(unserved).toEqual(KNOWN_UNSERVED);
  });

  describe('responses satisfy the backend schemas', () => {
    const issueFields = createIssueSchema.pick({
      title: true,
      description: true,
      priority: true,
      severity: true,
      impact: true,
      urgency: true,
    });

    it('issue: what was accepted comes back within the same limits', async () => {
      const sent = {
        title: 'VPN drops every hour',
        description: 'Since Monday',
        priority: 'high',
        severity: 'S2',
        impact: 'significant',
        urgency: 'immediate',
      } as const;
      const created = await make.ok(admin, 'POST', '/issues', sent);
      const read = await make.ok(admin, 'GET', `/issues/${created.id}`);

      // The API stores rich text, so the description gains its paragraph tags.
      expect(issueFields.parse(read)).toMatchObject({ ...sent, description: expect.stringContaining('Since Monday') });
      expect(z.guid().safeParse(read.id).success).toBe(true);
      listIssuesQuerySchema.shape.status.unwrap().parse(read.status);
    });

    it('issue list: the pagination envelope the frontend reads', async () => {
      const envelope = z.object({
        data: z.array(z.object({ id: z.guid(), issue_number: z.string(), title: z.string(), status: z.string() })),
        pagination: z.object({
          page: z.number().int(),
          perPage: z.number().int().optional(),
          per_page: z.number().int().optional(),
          total: z.number().int(),
          totalPages: z.number().int().optional(),
          total_pages: z.number().int().optional(),
        }),
      });
      envelope.parse(await make.ok(admin, 'GET', '/issues?page=1&per_page=10'));
    });

    it('change: what was accepted comes back within the same limits', async () => {
      const sent = { title: 'Rotate the proxy certificate', type: 'standard', impact: 'minor' } as const;
      const created = await make.ok(admin, 'POST', '/changes', sent);
      expect(createChangeSchema.pick({ title: true, type: true, impact: true }).parse(created)).toEqual(sent);
    });

    it('a rejected request has one error shape, naming the field', async () => {
      const response = await make.api(admin, 'POST', '/issues', { title: 'x' });
      expect(response.statusCode).toBe(400);
      z.object({
        statusCode: z.literal(400),
        error: z.string(),
        message: z.string(),
        details: z.array(z.object({ field: z.literal('title'), message: z.string() })),
        requestId: z.string(),
      }).parse(response.json());
    });
  });
});
