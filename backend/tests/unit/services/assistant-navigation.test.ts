import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { destinations, openWorkspace, visibleDestinations, workspaceLink } from '../../../src/services/assistant/navigation.js';

describe('assistant screen coverage', () => {
  it('covers every signed-in app page and parameterized route', () => {
    const app = fileURLToPath(new URL('../../../../frontend/src/app/(dashboard)/', import.meta.url));
    const registered = new Set(Object.values(destinations));
    const pages = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('/page.tsx'));
    expect(pages.length).toBeGreaterThan(50);
    for (const page of pages) {
      const template = '/' + page.replace('/page.tsx', '').replace(/\/\[\[\.\.\.scheduleId\]\]/, '').replace(/\[(\w+)\]/g, ':$1');
      expect(registered, page).toContain(template);
    }
  });
  it('validates exact path parameters and applies the same admin navigation boundary as the frontend', () => {
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    expect(openWorkspace('cab-invitation', ['requester'], { id }).href).toBe('/my-work/cab/' + id);
    expect(workspaceLink('/v1/changes/cab-invitations/' + id, ['requester'])[0].href).toBe('/my-work/cab/' + id);
    expect(openWorkspace('edit-report-schedule', ['agent'], { id, scheduleId: id }).href).toBe('/reports/' + id + '/schedule/' + id);
    expect(() => openWorkspace('issue-edit', ['agent'], { id: '../admin/users' })).toThrow();
    expect(() => openWorkspace('new-issue', ['agent'], { id })).toThrow();
    expect(() => openWorkspace('roles', ['agent'])).toThrow();
    expect(visibleDestinations(['agent']).some(([,path]) => path.startsWith('/admin/'))).toBe(false);
  });
});
