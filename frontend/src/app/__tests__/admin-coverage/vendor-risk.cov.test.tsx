import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage, signIn } from './fake-backend';
import VendorRiskPage from '@/app/(dashboard)/admin/vendor-risk/page';

// The toggle assertion follows the page, which sends is_active; the API schema names it isActive.
const acme = {
  id: 'v1', name: 'Acme Hosting', description: 'Colocation', website: 'https://acme.test',
  risk_tier: 'critical', criticality: 'mission_critical', primary_contact_name: 'Wile',
  primary_contact_email: 'wile@acme.test', is_active: true, notes: 'Renews in May',
  contract_review_date: '2026-01-15T12:00:00Z', assessment_review_date: '2026-02-15T12:00:00Z',
  created_at: '2025-01-01T00:00:00Z',
};
const beta = {
  ...acme, id: 'v2', name: 'Beta Paper', description: null, website: null, risk_tier: 'low',
  criticality: null, primary_contact_name: null, primary_contact_email: 'sales@beta.test',
  is_active: false, notes: null, contract_review_date: null, assessment_review_date: null,
};
const summary = { total: 2, byRiskTier: { critical: 1, high: 2 }, byCriticality: { mission_critical: 1 }, overdueReviews: 4 };

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/vendor-risk/vendors': { vendors: [acme, beta] },
    'GET /v1/vendor-risk/vendors/summary': { summary },
    'GET /v1/vendor-risk/vendors/v1/reviews': { reviews: [] },
    'GET /v1/vendor-risk/vendors/v2/reviews': {
      reviews: [{ id: 'r1', vendor_id: 'v2', review_type: 'annual_assessment', due_date: '2026-03-01T12:00:00Z', reviewer_email: 'rev@acme.test' }],
    },
    ...extra,
  });
}
const card = (label: string) => screen.getByText(label).nextElementSibling!.textContent;

describe('Vendor risk register', () => {
  beforeEach(() => signIn());
  afterEach(() => vi.restoreAllMocks());

  it('shows the summary and each vendor with its tier, criticality and contact', async () => {
    backend();
    renderPage(<VendorRiskPage />);
    expect(await screen.findByText('Acme Hosting')).toBeInTheDocument();
    expect(card('Total Vendors')).toBe('2');
    expect(card('Critical/High Risk')).toBe('3');
    expect(card('Overdue Reviews')).toBe('4');
    expect(screen.getAllByText('Mission Critical').length).toBeGreaterThan(1);
    expect(screen.getByText('Wile: wile@acme.test')).toBeInTheDocument();
    expect(screen.getByText('Contact: sales@beta.test')).toBeInTheDocument();
    expect(button('Inactive')).toBeInTheDocument();
  });

  it('shows zero counts and the empty state when there are no vendors', async () => {
    backend({
      'GET /v1/vendor-risk/vendors': { vendors: [] },
      'GET /v1/vendor-risk/vendors/summary': { summary: { total: 0, byRiskTier: {}, byCriticality: {}, overdueReviews: 0 } },
    });
    renderPage(<VendorRiskPage />);
    expect(await screen.findByText('No vendors found')).toBeInTheDocument();
    expect(card('Critical/High Risk')).toBe('0');
  });

  it('filters by name and by risk tier', async () => {
    backend();
    renderPage(<VendorRiskPage />);
    await screen.findByText('Acme Hosting');
    fireEvent.change(screen.getByPlaceholderText('Search vendors by name...'), { target: { value: 'beta' } });
    expect(screen.queryByText('Acme Hosting')).not.toBeInTheDocument();
    expect(screen.getByText('Beta Paper')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'critical' } });
    expect(screen.getByText('No vendors found')).toBeInTheDocument();
  });

  it('expands a vendor to show details and reviews, loading reviews once', async () => {
    const server = backend();
    renderPage(<VendorRiskPage />);
    fireEvent.click(await screen.findByText('Acme Hosting'));
    expect(screen.getByText('https://acme.test')).toBeInTheDocument();
    expect(screen.getByText('Renews in May')).toBeInTheDocument();
    expect(screen.getByText('Last Contract Review')).toBeInTheDocument();
    expect(screen.getByText('Last Assessment Review')).toBeInTheDocument();
    expect(await screen.findByText('No reviews scheduled yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Acme Hosting'));
    expect(screen.queryByText('Renews in May')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Beta Paper'));
    expect(await screen.findByText('annual assessment')).toBeInTheDocument();
    expect(screen.getByText('Reviewer: rev@acme.test')).toBeInTheDocument();
    expect(screen.queryByText('Website')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Beta Paper'));
    fireEvent.click(screen.getByText('Beta Paper'));
    await waitFor(() => expect(server.sent('GET', '/v1/vendor-risk/vendors/v2/reviews')).toHaveLength(1));
  });

  it('adds a review for the signed-in reviewer and reloads the list', async () => {
    const server = backend({ 'POST /v1/vendor-risk/vendors/v1/reviews': {} });
    renderPage(<VendorRiskPage />);
    fireEvent.click(await screen.findByText('Acme Hosting'));
    fireEvent.click(button('Add Review'));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    fireEvent.click(button('Add Review'));
    const form = button('Cancel').closest('form')!;
    fireEvent.change(form.querySelector('select')!, { target: { value: 'security' } });
    fireEvent.change(form.querySelector('input[type="date"]')!, { target: { value: '2026-09-30' } });
    fireEvent.submit(form);
    await waitFor(() => expect(server.sent('GET', '/v1/vendor-risk/vendors/v1/reviews')).toHaveLength(2));
    const [post] = server.sent('POST', '/v1/vendor-risk/vendors/v1/reviews');
    expect(post.body).toMatchObject({ dueDate: '2026-09-30', reviewerId: 'user-1', reviewerEmail: 'ada@example.com' });
  });

  it('toggles a vendor between active and inactive without expanding it', async () => {
    const server = backend({ 'PUT /v1/vendor-risk/vendors/v1': {} });
    renderPage(<VendorRiskPage />);
    await screen.findByText('Acme Hosting');
    fireEvent.click(button('Active'));
    await waitFor(() => expect(server.sent('GET', '/v1/vendor-risk/vendors')).toHaveLength(2));
    expect(server.sent('PUT', '/v1/vendor-risk/vendors/v1')[0].body).toEqual({ is_active: false });
    expect(screen.queryByText('Renews in May')).not.toBeInTheDocument();
  });

  it('creates a vendor from the dialog, omitting blank fields', async () => {
    const server = backend({ 'POST /v1/vendor-risk/vendors': {} });
    renderPage(<VendorRiskPage />);
    await screen.findByText('Acme Hosting');
    fireEvent.click(button(/Add Vendor/));
    const dialog = screen.getByText('Add New Vendor').parentElement!;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Add New Vendor')).not.toBeInTheDocument();

    fireEvent.click(button(/Add Vendor/));
    fireEvent.change(field('Name'), { target: { value: 'Gamma' } });
    fireEvent.change(field('Risk Tier'), { target: { value: 'high' } });
    fireEvent.change(field('Primary Contact Name'), { target: { value: 'Gus' } });
    fireEvent.change(field('Primary Contact Email'), { target: { value: 'gus@gamma.test' } });
    fireEvent.submit(field('Name').closest('form')!);
    await waitFor(() => expect(screen.queryByText('Add New Vendor')).not.toBeInTheDocument());
    expect(server.sent('POST', '/v1/vendor-risk/vendors')[0].body).toEqual({
      name: 'Gamma', riskTier: 'high', primaryContactName: 'Gus', primaryContactEmail: 'gus@gamma.test',
    });
  });

  it('sends every optional field when filled in', async () => {
    const server = backend({ 'POST /v1/vendor-risk/vendors': {} });
    renderPage(<VendorRiskPage />);
    await screen.findByText('Acme Hosting');
    fireEvent.click(button(/Add Vendor/));
    fireEvent.change(field('Name'), { target: { value: 'Delta' } });
    fireEvent.change(field('Description'), { target: { value: 'Network' } });
    fireEvent.change(field('Criticality'), { target: { value: 'important' } });
    fireEvent.change(field('Notes'), { target: { value: 'Pilot' } });
    fireEvent.submit(field('Name').closest('form')!);
    await waitFor(() => expect(server.sent('POST', '/v1/vendor-risk/vendors')).toHaveLength(1));
    expect(server.sent('POST', '/v1/vendor-risk/vendors')[0].body).toMatchObject({
      description: 'Network', criticality: 'important', notes: 'Pilot',
    });
  });

  it('reports server refusals and lets them be dismissed', async () => {
    backend({
      'GET /v1/vendor-risk/vendors/v1/reviews': refuse('No review access'),
      'PUT /v1/vendor-risk/vendors/v1': refuse('Vendor is locked'),
      'POST /v1/vendor-risk/vendors': refuse('Duplicate vendor'),
      'POST /v1/vendor-risk/vendors/v1/reviews': refuse('Review date is past'),
    });
    renderPage(<VendorRiskPage />);
    fireEvent.click(await screen.findByText('Acme Hosting'));
    expect(await screen.findByText('No review access')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('No review access')).not.toBeInTheDocument();
    fireEvent.click(button('Active'));
    expect(await screen.findByText('Vendor is locked')).toBeInTheDocument();
    fireEvent.click(button('Add Review'));
    fireEvent.submit(screen.getByRole('button', { name: 'Cancel' }).closest('form')!);
    expect(await screen.findByText('Review date is past')).toBeInTheDocument();
    fireEvent.click(button(/Add Vendor/));
    fireEvent.submit(field('Name').closest('form')!);
    expect(await screen.findByText('Duplicate vendor')).toBeInTheDocument();
  });

  it('reports a failed load', async () => {
    backend({ 'GET /v1/vendor-risk/vendors': refuse('Vendor service down') });
    renderPage(<VendorRiskPage />);
    expect(await screen.findByText('Vendor service down')).toBeInTheDocument();
  });

  it('uses its own wording when a failure carries no message', async () => {
    backend({
      'GET /v1/vendor-risk/vendors/v1/reviews': garbled(),
      'PUT /v1/vendor-risk/vendors/v1': garbled(),
      'POST /v1/vendor-risk/vendors': garbled(),
      'POST /v1/vendor-risk/vendors/v1/reviews': garbled(),
    });
    renderPage(<VendorRiskPage />);
    fireEvent.click(await screen.findByText('Acme Hosting'));
    expect(await screen.findByText('Failed to load reviews')).toBeInTheDocument();
    fireEvent.click(button('Active'));
    expect(await screen.findByText('Failed to update vendor')).toBeInTheDocument();
    fireEvent.click(button('Add Review'));
    fireEvent.submit(screen.getByRole('button', { name: 'Cancel' }).closest('form')!);
    expect(await screen.findByText('Failed to add review')).toBeInTheDocument();
    fireEvent.click(button(/Add Vendor/));
    fireEvent.submit(field('Name').closest('form')!);
    expect(await screen.findByText('Failed to add vendor')).toBeInTheDocument();
  });

  it('uses its own wording when loading fails without a message', async () => {
    backend({ 'GET /v1/vendor-risk/vendors': garbled() });
    renderPage(<VendorRiskPage />);
    expect(await screen.findByText('Failed to load vendors')).toBeInTheDocument();
  });
});
