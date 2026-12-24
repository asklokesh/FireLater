/**
 * The service desk's records over HTTP against a real database: the catalog,
 * applications and their environments, problem management and file attachments.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

// Uploads go to a directory of this file's own; storage.ts reads the variable when it is first imported.
const uploads = mkdtempSync(path.join(tmpdir(), 'firelater-uploads-'));
process.env.LOCAL_STORAGE_DIR = uploads;

const MISSING = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!servicesAvailable)('service desk routes', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor, requester: Actor, stranger: Actor;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('servicedesk');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    stranger = await make.user(admin, 'requester');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
    rmSync(uploads, { recursive: true, force: true });
  }, 60_000);

  const ids = (body: { data: Array<{ id: string }> }) => body.data.map((row) => row.id);

  describe('catalog', () => {
    it('manages categories and the items in them', async () => {
      const category = await make.ok(admin, 'POST', '/catalog/categories', {
        name: 'Hardware',
        description: 'Things you can drop',
        icon: 'laptop',
        sortOrder: 1,
      });
      expect((await make.ok(requester, 'GET', `/catalog/categories/${category.id}`)).name).toBe('Hardware');
      await make.ok(admin, 'PUT', `/catalog/categories/${category.id}`, {
        name: 'Devices',
        description: 'Renamed',
        icon: 'pc',
        sortOrder: 2,
        isActive: true,
      });
      const categories = await make.ok(requester, 'GET', '/catalog/categories?include_inactive=true');
      expect(JSON.stringify(categories)).toContain('Devices');

      const item = await make.catalogItem(admin, {
        name: 'Ultrabook',
        categoryId: category.id,
        shortDescription: 'Light',
        price: 900,
        tags: ['portable'],
        expectedCompletionDays: 3,
      });
      const found = await make.ok(
        requester,
        'GET',
        `/catalog/items?category_id=${category.id}&search=Ultra&tags=portable&is_active=true&per_page=5`
      );
      expect(ids(found)).toEqual([item.id]);
      expect((await make.ok(requester, 'GET', `/catalog/items/${item.id}`)).name).toBe('Ultrabook');

      await make.ok(admin, 'PUT', `/catalog/items/${item.id}`, {
        name: 'Ultrabook 2',
        price: 1000,
        description: 'Newer',
        approvalRequired: false,
        isActive: true,
        tags: [],
        sortOrder: 4,
      });
      expect((await make.ok(requester, 'GET', `/catalog/items/${item.id}`)).name).toBe('Ultrabook 2');

      expect((await make.api(admin, 'DELETE', `/catalog/items/${item.id}`)).statusCode).toBeLessThan(300);
      expect((await make.api(admin, 'DELETE', `/catalog/categories/${category.id}`)).statusCode).toBeLessThan(300);
    });

    it('answers 404 for unknown records and keeps authoring from requesters', async () => {
      for (const url of [`/catalog/categories/${MISSING}`, `/catalog/items/${MISSING}`]) {
        expect((await make.api(admin, 'GET', url)).statusCode, url).toBe(404);
        expect((await make.api(admin, 'PUT', url, { name: 'Ghost' })).statusCode, url).toBe(404);
        expect((await make.api(admin, 'DELETE', url)).statusCode, url).toBe(404);
      }
      expect((await make.api(requester, 'POST', '/catalog/categories', { name: 'Mine' })).statusCode).toBe(403);
    });
  });

  describe('applications', () => {
    it('are registered with environments, filtered, edited and removed', async () => {
      const app = await make.ok(admin, 'POST', '/applications', {
        name: 'Payments',
        description: 'Takes money',
        tier: 'P1',
        status: 'active',
        lifecycleStage: 'production',
        ownerUserId: agent.id,
        businessUnit: 'Finance',
        criticality: 'mission_critical',
        tags: ['pci'],
        metadata: { repo: 'payments' },
      });
      const listed = await make.ok(
        agent,
        'GET',
        `/applications?tier=P1&status=active&lifecycle_stage=production&owner_id=${agent.id}&search=Pay`
      );
      expect(ids(listed)).toEqual([app.id]);
      expect((await make.ok(agent, 'GET', `/applications/${app.id}`)).name).toBe('Payments');

      await make.ok(admin, 'PUT', `/applications/${app.id}`, {
        description: 'Takes more money',
        tier: 'P2',
        metadataPatch: { oncall: 'yes' },
        tags: ['pci', 'core'],
        ownerUserId: null,
      });
      const [row] = await stack.sql<{ tier: string; metadata: Record<string, string>; owner_user_id: string | null }>(
        `SELECT tier, metadata, owner_user_id FROM ${schema}.applications WHERE id = $1`,
        [app.id]
      );
      expect(row).toMatchObject({ tier: 'P2', owner_user_id: null, metadata: { repo: 'payments', oncall: 'yes' } });
      const stale = await make.api(admin, 'PUT', `/applications/${app.id}`, { tier: 'P3', expectedRevision: '1' });
      expect(stale.statusCode).toBe(409);

      expect((await make.api(agent, 'GET', `/applications/${app.id}/health`)).statusCode).toBe(200);

      const base = `/applications/${app.id}/environments`;
      const environment = await make.ok(admin, 'POST', base, {
        name: 'production',
        type: 'prod',
        url: 'https://pay.example.test',
        cloudProvider: 'aws',
        cloudAccount: '123',
        cloudRegion: 'eu-west-1',
        resourceIds: ['i-1'],
        metadata: {},
      });
      await make.ok(admin, 'PUT', `${base}/${environment.id}`, { name: 'live', cloudRegion: 'eu-central-1' });
      const environments = await make.ok(agent, 'GET', base);
      expect(JSON.stringify(environments)).toContain('eu-central-1');
      expect((await make.api(admin, 'DELETE', `${base}/${environment.id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'DELETE', `${base}/${environment.id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `${base}/${MISSING}`, { name: 'ghost' })).statusCode).toBe(404);

      expect((await make.api(admin, 'DELETE', `/applications/${app.id}`)).statusCode).toBeLessThan(300);
    });

    it('answers 404 for unknown applications and refuses a requester', async () => {
      const url = `/applications/${MISSING}`;
      expect((await make.api(admin, 'GET', url)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', url, { tier: 'P1' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', url)).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `${url}/health`)).statusCode).toBe(404);
      expect((await make.api(requester, 'POST', '/applications', { name: 'Mine', tier: 'P4' })).statusCode).toBe(403);
    });
  });

  describe('problems', () => {
    it('are worked from report to known error', async () => {
      const problem = await make.ok(agent, 'POST', '/problems', {
        title: 'Mail queue stalls nightly',
        description: 'Every night at two',
        priority: 'high',
        impact: 'significant',
        urgency: 'high',
      });
      const base = `/problems/${problem.id}`;
      const listed = await make.ok(
        agent,
        'GET',
        `/problems?status=new&priority=high&reporter_id=${agent.id}&search=queue&is_known_error=false`
      );
      expect(ids(listed)).toEqual([problem.id]);

      await make.ok(agent, 'PUT', base, {
        title: 'Mail queue stalls every night',
        rootCause: 'Disk fills',
        workaround: 'Rotate logs',
        impact: 'moderate',
        rcaData: {
          summary: 'Logs',
          fiveWhys: [{ why: 'Why did it stall?', answer: 'Disk full' }],
          fishbone: { machine: ['disk'] },
        },
      });
      expect((await make.ok(agent, 'GET', base)).root_cause).toContain('Disk fills');

      await make.ok(admin, 'POST', `${base}/assign`, { assigneeId: agent.id });
      await make.ok(agent, 'PUT', `${base}/status`, { status: 'investigating', reason: 'starting' });

      await make.ok(agent, 'POST', `${base}/comments`, { content: 'Seen again', isInternal: true });
      expect(JSON.stringify(await make.ok(agent, 'GET', `${base}/comments`))).toContain('Seen again');
      await make.ok(agent, 'POST', `${base}/worklogs`, {
        timeSpent: 45,
        description: 'Read the logs',
        workType: 'analysis',
      });
      expect(JSON.stringify(await make.ok(agent, 'GET', `${base}/worklogs`))).toContain('Read the logs');

      const issue = await make.issue(requester, { title: 'My mail is late' });
      await make.ok(agent, 'POST', `${base}/issues`, { issueId: issue.id, relationshipType: 'caused_by', notes: 'same' });
      expect(JSON.stringify(await make.ok(agent, 'GET', `${base}/issues`))).toContain('My mail is late');
      expect((await make.api(admin, 'DELETE', `${base}/issues/${issue.id}`)).statusCode).toBeLessThan(300);
      expect((await make.ok(agent, 'GET', `${base}/issues`)).data ?? []).toEqual([]);

      // Only a problem whose root cause is known can become a known error.
      expect(
        (await make.api(admin, 'POST', `${base}/convert-to-known-error`, { title: 'Too soon', workaround: 'none' }))
          .statusCode
      ).toBe(400);
      await make.ok(agent, 'PUT', `${base}/status`, { status: 'root_cause_identified' });
      await make.ok(admin, 'POST', `${base}/convert-to-known-error`, {
        title: 'Mail queue stall',
        workaround: 'Rotate logs',
      });
      expect(await stack.sql(`SELECT is_known_error FROM ${schema}.problems WHERE id = $1`, [problem.id])).toEqual([
        { is_known_error: true },
      ]);
      const history = await make.ok(agent, 'GET', `${base}/history`);
      expect(JSON.stringify(history)).toContain('investigating');

      expect((await make.api(admin, 'DELETE', base)).statusCode).toBeLessThan(300);
    });

    it('answers 404 for unknown problems and refuses a requester', async () => {
      const url = `/problems/${MISSING}`;
      expect((await make.api(admin, 'GET', url)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', url, { title: 'Ghost problem' })).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `${url}/status`, { status: 'closed' })).statusCode).toBe(404);
      expect((await make.api(requester, 'POST', '/problems', { title: 'Let me raise this' })).statusCode).toBe(403);
    });
  });

  // KNOWN DEFECT: src/services/ticket-access.ts assertAttachmentTargetAccess only looks the record up
  // for portal users, so staff can attach files to a record that does not exist.
  it.fails('does not let staff attach a file to a record that does not exist', async () => {
    const response = await stack.app.inject({
      method: 'POST',
      url: `/v1/attachments/issue/${MISSING}`,
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'multipart/form-data; boundary=b' },
      payload: '--b\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n--b--\r\n',
    });
    expect(response.statusCode).toBe(404);
  });

  describe('attachments', () => {
    const boundary = 'fixture-boundary';
    const upload = (actor: Actor, entityType: string, entityId: string, filename: string, content: string, type = 'text/plain') =>
      stack.app.inject({
        method: 'POST',
        url: `/v1/attachments/${entityType}/${entityId}`,
        headers: {
          authorization: `Bearer ${actor.token}`,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload:
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${type}\r\n\r\n${content}\r\n--${boundary}--\r\n`,
      });

    it('stores a file on a ticket, serves it back and removes it', async () => {
      const issue = await make.issue(requester);
      const stored = await upload(requester, 'issue', issue.id, 'notes.txt', 'the error said 42');
      expect(stored.statusCode, stored.body).toBe(200);
      const id = stored.json().id;

      const listed = await make.ok(requester, 'GET', `/attachments/issue/${issue.id}`);
      expect(listed.attachments.map((file: { id: string }) => file.id)).toEqual([id]);
      const details = await make.ok(requester, 'GET', `/attachments/file/${id}`);
      expect(details.original_filename ?? details.filename).toContain('notes');

      const downloaded = await make.api(requester, 'GET', `/attachments/file/${id}/download`);
      expect(downloaded.body).toBe('the error said 42');
      expect(downloaded.headers['content-disposition']).toContain('notes.txt');
      expect(downloaded.headers['x-content-type-options']).toBe('nosniff');
      for (const kind of ['download-url', 'view-url']) {
        const link = await make.ok(requester, 'GET', `/attachments/file/${id}/${kind}?expires=60`);
        expect(link.expiresIn).toBe(60);
        expect(link.url).toBeTruthy();
      }
      expect((await make.ok(admin, 'GET', '/attachments/usage'))).toBeTruthy();

      // Another portal user cannot tell the file exists.
      for (const url of [`/attachments/file/${id}`, `/attachments/file/${id}/download`]) {
        expect((await make.api(stranger, 'GET', url)).statusCode, url).toBe(404);
      }
      expect((await make.api(stranger, 'GET', `/attachments/issue/${issue.id}`)).statusCode).toBeGreaterThanOrEqual(403);
      expect((await make.api(stranger, 'DELETE', `/attachments/file/${id}`)).statusCode).toBeGreaterThanOrEqual(403);

      await make.ok(admin, 'DELETE', `/attachments/file/${id}`);
      expect((await make.api(admin, 'GET', `/attachments/file/${id}`)).statusCode).toBe(404);
    });

    it('hides imported internal and restricted files from people who may not see them', async () => {
      const issue = await make.issue(requester);
      const internal = (await upload(agent, 'issue', issue.id, 'internal.txt', 'staff only')).json().id;
      const restricted = (await upload(agent, 'issue', issue.id, 'restricted.txt', 'admins only')).json().id;
      for (const [id, flag] of [
        [internal, 'internal'],
        [restricted, 'restricted'],
      ]) {
        await stack.sql(`UPDATE ${schema}.attachments SET metadata = $2 WHERE id = $1`, [
          id,
          JSON.stringify({ legacyImport: { [flag]: true } }),
        ]);
      }
      await stack.flushCache();
      const seenBy = async (actor: Actor) =>
        (await make.ok(actor, 'GET', `/attachments/issue/${issue.id}`)).attachments
          .map((file: { id: string }) => file.id)
          .sort();

      expect(await seenBy(admin)).toEqual([internal, restricted].sort());
      expect(await seenBy(agent)).toEqual([internal]);
      expect(await seenBy(requester)).toEqual([]);
      expect((await make.api(requester, 'GET', `/attachments/file/${internal}`)).statusCode).toBe(404);
      expect((await make.api(agent, 'GET', `/attachments/file/${restricted}`)).statusCode).toBe(404);
      expect((await make.api(agent, 'GET', `/attachments/file/${internal}`)).statusCode).toBe(200);
    });

    it('refuses a missing file, an unknown record type and a dangerous type', async () => {
      const issue = await make.issue(agent);
      expect((await make.api(agent, 'GET', `/attachments/file/${MISSING}`)).statusCode).toBe(404);
      expect((await upload(agent, 'invoice', issue.id, 'a.txt', 'x')).statusCode).toBeGreaterThanOrEqual(400);
      expect((await upload(requester, 'issue', MISSING, 'a.txt', 'x')).statusCode).toBe(404);
      const executable = await upload(agent, 'issue', issue.id, 'run.exe', 'MZ', 'application/x-msdownload');
      expect(executable.statusCode).toBe(400);
      const direct = await make.api(agent, 'POST', '/attachments/upload-url', {
        entityType: 'issue',
        entityId: issue.id,
        filename: 'a.txt',
        mimeType: 'text/plain',
        fileSize: 1,
      });
      // Without an object store the client is pointed back at the ordinary upload route.
      expect(direct.json()).toMatchObject({
        method: 'POST',
        uploadUrl: expect.stringContaining(`/v1/attachments/issue/${issue.id}`),
        storageKey: expect.stringMatching(new RegExp(`^acme/issue/${issue.id}/`)),
      });
    });
  });
});
