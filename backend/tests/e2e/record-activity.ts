import type { APIRequestContext } from '@playwright/test';
import { json } from './workspace';

export async function createCommentRecords(api: APIRequestContext, headers: Record<string, string>) {
  const create = async (path: string, data: Record<string, unknown>) =>
    json(await api.post('/v1/' + path, { headers, data }), 201);
  const issue = await create('issues', { title: 'Operations handoff' });
  const change = await create('changes', { title: 'Maintenance window', type: 'standard' });
  const problem = await create('problems', { title: 'Recurring delay' });
  const item = await create('catalog/items', {
    name: 'Request access',
    formSchema: { fields: [{ name: 'reason', label: 'Reason', type: 'text' }] },
    isActive: true,
  });
  const request = await create('requests', { catalogItemId: item.id, formData: { reason: 'Testing' } });
  return { issues: issue.id, changes: change.id, problems: problem.id, requests: request.id };
}
