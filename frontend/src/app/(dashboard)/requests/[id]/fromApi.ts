// The API returns flat fields (request_number, catalog_item_name, user_name, ...)
// and the page reads nested ones. Values already nested are left as they are.

type Row = Record<string, unknown>;

const person = (id: unknown, name: unknown, email: unknown) =>
  name ? { id, name, email: email ?? '' } : null;

export function requestFromApi<T>(row: Row): T {
  return {
    ...row,
    request_id: row.request_id ?? row.request_number,
    cancel_reason: row.cancel_reason ?? row.cancellation_reason ?? null,
    catalog_item: row.catalog_item ?? {
      id: row.catalog_item_id,
      name: row.catalog_item_name ?? 'Service request',
      description: '',
    },
    requester: row.requester ?? person(row.requester_id, row.requester_name, row.requester_email)
      ?? { id: row.requester_id, name: 'Unknown', email: '' },
    requested_for: typeof row.requested_for === 'object'
      ? row.requested_for
      : person(row.requested_for_id, row.requested_for_name, row.requested_for_email),
    assigned_to: typeof row.assigned_to === 'string'
      ? person(row.assigned_to, row.assignee_name, row.assignee_email)
      : row.assigned_to ?? null,
    form_data: row.form_data ?? {},
  } as T;
}

export function commentFromApi<T>(row: Row): T {
  return {
    ...row,
    user: row.user ?? person(row.user_id, row.user_name, row.user_email) ?? { id: '', name: 'System', email: '' },
  } as T;
}
