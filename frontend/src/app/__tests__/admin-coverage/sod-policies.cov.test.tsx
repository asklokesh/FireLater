import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, garbled, refuse, renderPage } from './fake-backend';
import SodPoliciesPage from '@/app/(dashboard)/admin/sod-policies/page';

const POLICIES = '/v1/sod/policies';
const policy = (id: string, active: boolean) => ({
  id, name: `Policy ${id}`, conflicting_role_a: `A-${id}`, conflicting_role_b: `B-${id}`,
  description: null, entity_type: 'change', is_active: active,
});

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/sod/policies': { policies: [policy('1', true), policy('2', false)] },
    'POST /v1/sod/policies': {},
    'PUT /v1/sod/policies/1': {},
    'PUT /v1/sod/policies/2': {},
    'DELETE /v1/sod/policies/1': {},
    ...extra,
  });
}
const openCreate = () => fireEvent.click(screen.getAllByRole('button', { name: /Add Policy/ })[0]);
const fill = () => {
  fireEvent.change(screen.getByPlaceholderText('e.g., Approver'), { target: { value: 'approver' } });
  fireEvent.change(screen.getByPlaceholderText('e.g., Preparer'), { target: { value: 'preparer' } });
  fireEvent.change(screen.getByLabelText('Policy name'), { target: { value: 'No self approval' } });
};
const submit = () => fireEvent.submit(button('Create Policy').closest('form')!);
const remove = () => fireEvent.click(screen.getAllByTitle('Delete policy')[0]);

describe('Segregation of duties policies', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists policies with their roles and state', async () => {
    backend();
    renderPage(<SodPoliciesPage />);
    expect(await screen.findByText('A-1')).toBeInTheDocument();
    expect(screen.getByText('B-2')).toBeInTheDocument();
    expect(screen.getByTitle('Disable policy')).toBeInTheDocument();
    expect(screen.getByTitle('Enable policy')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('accepts a bare list and describes an empty one', async () => {
    backend({ 'GET /v1/sod/policies': [] });
    renderPage(<SodPoliciesPage />);
    expect(await screen.findByText('No policies found')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Add Policy/ })[1]);
    expect(screen.getByText('Create SoD Policy')).toBeInTheDocument();
  });

  it('enables and disables policies', async () => {
    const server = backend();
    renderPage(<SodPoliciesPage />);
    fireEvent.click(await screen.findByTitle('Disable policy'));
    await waitFor(() => expect(server.sent('GET', POLICIES)).toHaveLength(2));
    expect(server.sent('PUT', `${POLICIES}/1`)[0].body).toEqual({ is_active: false });
    fireEvent.click(await screen.findByTitle('Enable policy'));
    await waitFor(() => expect(server.sent('PUT', `${POLICIES}/2`)).toHaveLength(1));
    expect(server.sent('PUT', `${POLICIES}/2`)[0].body).toEqual({ is_active: true });
  });

  it('creates a policy from the form', async () => {
    const server = backend();
    renderPage(<SodPoliciesPage />);
    await screen.findByText('A-1');
    openCreate();
    fill();
    fireEvent.change(screen.getByPlaceholderText(/Explain why/), { target: { value: 'conflict' } });
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'request' } });
    fireEvent.click(screen.getByLabelText('Activate policy immediately'));
    submit();
    await waitFor(() => expect(screen.queryByText('Create SoD Policy')).not.toBeInTheDocument());
    expect(server.sent('POST', POLICIES)[0].body).toEqual({
      name: 'No self approval', conflicting_role_a: 'approver', conflicting_role_b: 'preparer',
      description: 'conflict', entity_type: 'request', is_active: false,
    });
  });

  it('keeps the form open with the refusal, and forgets it on close', async () => {
    const server = backend({ 'POST /v1/sod/policies': refuse('Roles must differ') });
    renderPage(<SodPoliciesPage />);
    await screen.findByText('A-1');
    openCreate();
    fill();
    submit();
    expect(await screen.findByText('Roles must differ')).toBeInTheDocument();
    expect(server.sent('POST', POLICIES)[0].body).not.toHaveProperty('description');
    fireEvent.click(button('Cancel'));
    openCreate();
    expect(screen.queryByText('Roles must differ')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Create SoD Policy').nextElementSibling!);
    expect(screen.queryByText('Create SoD Policy')).not.toBeInTheDocument();
  });

  it('deletes only after confirmation', async () => {
    const server = backend();
    renderPage(<SodPoliciesPage />);
    await screen.findByText('A-1');
    remove();
    fireEvent.click(button('Cancel'));
    expect(server.sent('DELETE', `${POLICIES}/1`)).toHaveLength(0);
    remove();
    fireEvent.click(button('Delete'));
    await waitFor(() => expect(screen.queryByText('Delete Policy')).not.toBeInTheDocument());
    expect(server.sent('DELETE', `${POLICIES}/1`)).toHaveLength(1);
  });

  it('reports refused changes and lets them be dismissed', async () => {
    backend({
      'PUT /v1/sod/policies/1': refuse('Policy is mandatory'),
      'DELETE /v1/sod/policies/1': refuse('Policy has violations'),
    });
    renderPage(<SodPoliciesPage />);
    fireEvent.click(await screen.findByTitle('Disable policy'));
    expect(await screen.findByText('Policy is mandatory')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('Policy is mandatory')).not.toBeInTheDocument();
    remove();
    fireEvent.click(button('Delete'));
    expect(await screen.findByText('Policy has violations')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    const server = backend({
      'POST /v1/sod/policies': garbled(),
      'PUT /v1/sod/policies/1': garbled(),
      'DELETE /v1/sod/policies/1': garbled(),
    });
    const view = renderPage(<SodPoliciesPage />);
    fireEvent.click(await screen.findByTitle('Disable policy'));
    expect(await screen.findByText('Failed to update policy')).toBeInTheDocument();
    remove();
    fireEvent.click(button('Delete'));
    expect(await screen.findByText('Failed to delete policy')).toBeInTheDocument();
    fireEvent.click(button('Cancel'));
    openCreate();
    fill();
    submit();
    expect(await screen.findByText('Failed to create policy')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/sod/policies'] = garbled();
    renderPage(<SodPoliciesPage />);
    expect(await screen.findByText('Failed to load SoD policies')).toBeInTheDocument();
  });

  it('shows the server message when the list is refused', async () => {
    backend({ 'GET /v1/sod/policies': refuse('Compliance only') });
    renderPage(<SodPoliciesPage />);
    expect(await screen.findByText('Compliance only')).toBeInTheDocument();
  });
});
