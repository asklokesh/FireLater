import { describe, it, expect } from 'vitest';
import { requestFromApi, commentFromApi } from '../fromApi';

describe('request page API mapping', () => {
  it('builds what the page reads from the flat API row', () => {
    const view = requestFromApi<any>({
      request_number: 'REQ-00001', catalog_item_name: 'Laptop', requester_id: 'u1', requester_name: 'Rita',
      assigned_to: 'u2', assignee_name: 'Ann', requested_for_id: null, form_data: {},
    });
    expect(view).toMatchObject({
      request_id: 'REQ-00001', catalog_item: { name: 'Laptop' }, requester: { name: 'Rita' },
      assigned_to: { name: 'Ann' }, requested_for: null,
    });
    expect(commentFromApi<any>({ user_name: 'Ann', content: 'hi' }).user.name).toBe('Ann');
  });

  it('keeps data that is already nested', () => {
    const nested = { request_id: 'R', catalog_item: { name: 'x' }, requester: { name: 'y' }, requested_for: null,
      assigned_to: { name: 'z' } };
    expect(requestFromApi<any>(nested)).toMatchObject(nested);
  });
});
