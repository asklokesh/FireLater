import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage, signIn } from './fake-backend';
import AccessRecertificationPage from '@/app/(dashboard)/admin/access-recertification/page';

// Fixtures follow what the page reads ({ data }). The API answers { campaigns } and { items }.
const CAMPAIGNS = '/v1/recertification/campaigns';
const campaign = (id: string, extra: Record<string, unknown>) => ({
  id, name: `Campaign ${id}`, description: 'Quarterly review', scope_type: 'all_users', scope_value: null,
  owner_id: 'user-1', owner_email: 'owner@x.test', due_date: '2026-06-30T12:00:00Z', status: 'active',
  total_items: 4, reviewed_items: 1, ...extra,
});
const draft = campaign('d', { status: 'draft', total_items: 0, reviewed_items: 0, scope_type: 'role', scope_value: 'admins' });
const active = campaign('a', {});
const items = [
  { id: 'i1', user_email: 'u1@x.test', user_name: 'Uma', resource_type: 'role', resource_name: 'admin', decision: null, status: 'pending' },
  { id: 'i2', user_email: 'u2@x.test', user_name: 'Vic', resource_type: 'role', resource_name: 'agent', decision: 'approved', status: 'decided' },
  { id: 'i3', user_email: 'u3@x.test', user_name: 'Wes', resource_type: 'group', resource_name: 'ops', decision: 'revoked', status: 'decided' },
  { id: 'i4', user_email: 'u4@x.test', user_name: 'Xan', resource_type: 'group', resource_name: 'dba', decision: 'delegated', status: 'escalated' },
];

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/recertification/campaigns': { data: [draft, active] },
    'GET /v1/recertification/campaigns/a/items': { data: items },
    'GET /v1/recertification/campaigns/d/items': {},
    'POST /v1/recertification/campaigns': {},
    'POST /v1/recertification/campaigns/d/launch': {},
    'POST /v1/recertification/campaigns/a/complete': {},
    'POST /v1/recertification/items/i1/decide': {},
    ...extra,
  });
}
const open = async (name: string) => fireEvent.click(await screen.findByText(name));

describe('Access recertification', () => {
  beforeEach(() => signIn());
  afterEach(() => vi.restoreAllMocks());

  it('lists campaigns with scope, progress and status', async () => {
    backend();
    renderPage(<AccessRecertificationPage />);
    expect(await screen.findByText('Campaign a')).toBeInTheDocument();
    expect(screen.getByText('25% reviewed')).toBeInTheDocument();
    expect(screen.getByText('0% reviewed')).toBeInTheDocument();
    expect(screen.getByText('By Role')).toBeInTheDocument();
    expect(screen.getByText('admins')).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
  });

  it('shows an empty state when there are no campaigns', async () => {
    backend({ 'GET /v1/recertification/campaigns': {} });
    renderPage(<AccessRecertificationPage />);
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument();
  });

  it('expands a campaign to its items, offering decisions only for pending ones, and loads them once', async () => {
    const server = backend();
    renderPage(<AccessRecertificationPage />);
    await open('Campaign a');
    expect(await screen.findByText('Uma')).toBeInTheDocument();
    for (const text of ['Approved', 'Revoked', 'Delegated', 'Escalated']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Approve/ })).toHaveLength(1);
    await open('Campaign a');
    expect(screen.queryByText('Uma')).not.toBeInTheDocument();
    await open('Campaign a');
    expect(screen.getByText('Uma')).toBeInTheDocument();
    expect(server.sent('GET', `${CAMPAIGNS}/a/items`)).toHaveLength(1);
  });

  it('records approve and revoke decisions under the signed-in reviewer', async () => {
    const server = backend();
    renderPage(<AccessRecertificationPage />);
    await open('Campaign a');
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    fireEvent.click(button(/Revoke/));
    await waitFor(() => expect(server.sent('POST', '/v1/recertification/items/i1/decide')).toHaveLength(2));
    expect(server.sent('POST', '/v1/recertification/items/i1/decide').map((c) => c.body)).toEqual([
      { reviewerId: 'user-1', reviewerEmail: 'ada@example.com', decision: 'approved', comment: '' },
      { reviewerId: 'user-1', reviewerEmail: 'ada@example.com', decision: 'revoked', comment: '' },
    ]);
  });

  it('launches a draft campaign and completes an active one', async () => {
    const server = backend();
    renderPage(<AccessRecertificationPage />);
    await open('Campaign d');
    expect(await screen.findByText('No items to review')).toBeInTheDocument();
    fireEvent.click(button('Launch'));
    await waitFor(() => expect(server.sent('POST', `${CAMPAIGNS}/d/launch`)).toHaveLength(1));
    await open('Campaign a');
    fireEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    await waitFor(() => expect(server.sent('POST', `${CAMPAIGNS}/a/complete`)).toHaveLength(1));
    await waitFor(() => expect(server.sent('GET', CAMPAIGNS).length).toBeGreaterThan(1));
  });

  it('creates a scoped campaign owned by the signed-in user', async () => {
    const server = backend();
    renderPage(<AccessRecertificationPage />);
    await screen.findByText('Campaign a');
    fireEvent.click(button(/New Campaign/));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Create Campaign')).not.toBeInTheDocument();
    fireEvent.click(button(/New Campaign/));
    expect(screen.queryByText('Scope Value')).not.toBeInTheDocument();
    fireEvent.change(field('Campaign Name'), { target: { value: 'Q3' } });
    fireEvent.change(field('Description'), { target: { value: 'Admins only' } });
    fireEvent.change(field('Scope Type'), { target: { value: 'role' } });
    fireEvent.change(field('Scope Value'), { target: { value: 'admin' } });
    fireEvent.change(field('Owner Email'), { target: { value: 'boss@x.test' } });
    fireEvent.change(field('Due Date'), { target: { value: '2026-09-30' } });
    fireEvent.submit(field('Campaign Name').closest('form')!);
    await waitFor(() => expect(screen.queryByText('Create Campaign')).not.toBeInTheDocument());
    expect(server.sent('POST', CAMPAIGNS)[0].body).toEqual({
      name: 'Q3', description: 'Admins only', scopeType: 'role', scopeValue: 'admin',
      ownerId: 'user-1', ownerEmail: 'boss@x.test', dueDate: '2026-09-30',
    });
  });

  it('leaves optional fields out of an all-users campaign', async () => {
    const server = backend();
    renderPage(<AccessRecertificationPage />);
    await screen.findByText('Campaign a');
    fireEvent.click(button(/New Campaign/));
    fireEvent.submit(field('Campaign Name').closest('form')!);
    await waitFor(() => expect(server.sent('POST', CAMPAIGNS)).toHaveLength(1));
    expect(server.sent('POST', CAMPAIGNS)[0].body).not.toHaveProperty('description');
    expect(server.sent('POST', CAMPAIGNS)[0].body).not.toHaveProperty('scopeValue');
  });

  it('reports refusals for each action', async () => {
    backend({
      'POST /v1/recertification/campaigns': refuse('Name taken'),
      'POST /v1/recertification/campaigns/d/launch': refuse('Nothing in scope'),
      'POST /v1/recertification/campaigns/a/complete': refuse('Items pending'),
      'POST /v1/recertification/items/i1/decide': refuse('Not your item'),
    });
    renderPage(<AccessRecertificationPage />);
    await open('Campaign d');
    fireEvent.click(await screen.findByRole('button', { name: 'Launch' }));
    expect(await screen.findByText('Nothing in scope')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('Nothing in scope')).not.toBeInTheDocument();
    await open('Campaign a');
    fireEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    expect(await screen.findByText('Items pending')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByText('Not your item')).toBeInTheDocument();
    fireEvent.click(button(/New Campaign/));
    fireEvent.submit(field('Campaign Name').closest('form')!);
    expect(await screen.findByText('Name taken')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    backend({
      'GET /v1/recertification/campaigns/a/items': garbled(),
      'POST /v1/recertification/campaigns': garbled(),
      'POST /v1/recertification/campaigns/d/launch': garbled(),
      'POST /v1/recertification/campaigns/a/complete': garbled(),
    });
    const server = renderPage(<AccessRecertificationPage />);
    await open('Campaign a');
    expect(await screen.findByText('Failed to load items')).toBeInTheDocument();
    fireEvent.click(button('Complete'));
    expect(await screen.findByText('Failed to complete campaign')).toBeInTheDocument();
    await open('Campaign d');
    fireEvent.click(await screen.findByRole('button', { name: 'Launch' }));
    expect(await screen.findByText('Failed to launch campaign')).toBeInTheDocument();
    fireEvent.click(button(/New Campaign/));
    fireEvent.submit(field('Campaign Name').closest('form')!);
    expect(await screen.findByText('Failed to create campaign')).toBeInTheDocument();
    server.unmount();
  });

  it('uses its own wording for an undecidable item and a failed list', async () => {
    const server = backend({ 'POST /v1/recertification/items/i1/decide': garbled() });
    const view = renderPage(<AccessRecertificationPage />);
    await open('Campaign a');
    fireEvent.click(await screen.findByRole('button', { name: /Revoke/ }));
    expect(await screen.findByText('Failed to decide item')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/recertification/campaigns'] = garbled();
    renderPage(<AccessRecertificationPage />);
    expect(await screen.findByText('Failed to load campaigns')).toBeInTheDocument();
  });

  it('shows the server message when the campaign list is refused', async () => {
    backend({ 'GET /v1/recertification/campaigns': refuse('Auditors only') });
    renderPage(<AccessRecertificationPage />);
    expect(await screen.findByText('Auditors only')).toBeInTheDocument();
  });
});
