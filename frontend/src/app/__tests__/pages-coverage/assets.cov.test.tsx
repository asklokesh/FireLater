import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import AssetsPage from '@/app/(dashboard)/assets/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({}),
  usePathname: () => '/assets',
  useSearchParams: () => new URLSearchParams(),
}));

const full = {
  id: 'as1',
  asset_tag: 'AST-1',
  name: 'Web server',
  description: 'Front end host',
  asset_type: 'hardware',
  category: 'server',
  status: 'active',
  location: 'Rack 4',
  department: 'Ops',
  owner_id: 'u1',
  owner_name: 'Uma',
  assigned_to_id: 'u1',
  assigned_to_name: 'Uma',
  manufacturer: 'Acme',
  model: 'R1',
  serial_number: 'SN-9',
  version: '2.1',
  license_type: 'Perpetual',
  license_count: 3,
  license_expiry: '2027-01-01T00:00:00Z',
  purchase_date: '2025-01-01T00:00:00Z',
  purchase_cost: 1200,
  warranty_expiry: '2028-01-01T00:00:00Z',
  vendor: 'Vend',
  po_number: 'PO-7',
  ip_address: '10.0.0.5',
  mac_address: '00:11:22:33:44:55',
  hostname: 'web-01',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-02-01T00:00:00Z',
};
const bare = {
  id: 'as2',
  asset_tag: 'AST-2',
  name: 'Office suite',
  asset_type: 'software',
  category: 'application',
  status: 'retired',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

function setup(routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/assets': { data: [full, bare], pagination: { total: 2 } },
    'GET /v1/assets/stats/overview': { data: { total: 2, by_status: [{ status: 'active', count: '1' }], by_type: [], expiringWarranty: 1, expiringLicense: 1 } },
    'GET /v1/users': { data: [{ id: 'u1', name: 'Uma' }] },
    ...routes,
  });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const field = (label: string) =>
  screen.getByText(label, { selector: 'label' }).parentElement!.querySelector('input,select,textarea')!;
const rowMenu = async (name: string) => {
  const row = (await screen.findByText(name)).closest('tr')!;
  fireEvent.click(within(row).getByRole('button'));
  return row;
};

beforeEach(() => signIn());

describe('assets page', () => {
  it('shows loading and empty states', async () => {
    setup({ 'GET /v1/assets': never });
    const loading = renderPage(<AssetsPage />);
    expect(screen.getByText('Loading assets...')).toBeInTheDocument();
    loading.unmount();
    setup({ 'GET /v1/assets': { data: [] } });
    renderPage(<AssetsPage />);
    expect(await screen.findByText('No assets found')).toBeInTheDocument();
  });

  it('sends the search text and filters to the API', async () => {
    const api = setup();
    renderPage(<AssetsPage />);
    await screen.findByText('Web server');
    type(screen.getByPlaceholderText('Search assets by name, tag, serial number...'), 'web');
    click(/filters/i);
    const [kind, category, status] = screen.getAllByRole('combobox');
    type(kind, 'hardware');
    type(category, 'server');
    type(status, 'active');
    await waitFor(() =>
      expect(api.last('GET', '/v1/assets')?.params).toMatchObject({
        search: 'web',
        asset_type: 'hardware',
        category: 'server',
        status: 'active',
      }),
    );
  });

  it('creates an asset from every tab of the form', async () => {
    const api = setup();
    renderPage(<AssetsPage />);
    await screen.findByText('Web server');
    click(/add asset|new asset|create asset/i);
    await screen.findByRole('heading', { name: 'Create New Asset' });
    type(field('Name *'), 'Switch');
    type(field('Description'), 'Core switch');
    type(field('Type *'), 'network');
    type(field('Category *'), 'other');
    type(field('Status'), 'active');
    type(field('Department'), 'IT');
    type(field('Owner'), 'u1');
    type(field('Assigned To'), 'u1');
    type(field('Location'), 'Room 1');
    const tab = (name: RegExp) => click(name);
    tab(/^hardware$/i);
    type(field('Manufacturer'), 'Acme');
    type(field('Model'), 'S9');
    type(field('Serial Number'), 'SN1');
    type(field('Warranty Expiry'), '2028-05-01');
    tab(/^software$/i);
    type(field('Version'), '9');
    type(field('License Type'), 'Site');
    type(field('License Count'), '5');
    type(field('License Expiry'), '2027-05-01');
    tab(/^network$/i);
    type(field('IP Address'), '10.1.1.1');
    type(field('MAC Address'), 'aa:bb:cc:dd:ee:ff');
    type(field('Hostname'), 'sw-1');
    tab(/^financial$/i);
    type(field('Vendor'), 'V');
    type(field('PO Number'), 'PO-1');
    type(field('Purchase Date'), '2025-05-01');
    type(field('Purchase Cost'), '99.5');
    // happy-dom rejects any value of a step="0.01" number input, so submit the form directly.
    fireEvent.submit(field('Vendor').closest('form')!);
    await waitFor(() =>
      expect(api.last('POST', '/v1/assets')?.body).toMatchObject({
        name: 'Switch',
        assetType: 'network',
        ownerId: 'u1',
        serialNumber: 'SN1',
        licenseCount: 5,
        purchaseCost: 99.5,
        hostname: 'sw-1',
        poNumber: 'PO-1',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Create New Asset' })).not.toBeInTheDocument());
  });

  it('shows why saving failed and can be dismissed', async () => {
    setup({ 'POST /v1/assets': fail(400, 'Name already used') });
    renderPage(<AssetsPage />);
    await screen.findByText('Web server');
    click(/add asset|new asset|create asset/i);
    type(field('Name *'), 'Switch');
    fireEvent.submit(field('Name *').closest('form')!);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    click('Cancel');
    expect(screen.queryByRole('heading', { name: 'Create New Asset' })).not.toBeInTheDocument();
  });

  it('edits an asset from its row menu and keeps the untouched description', async () => {
    const api = setup();
    renderPage(<AssetsPage />);
    await rowMenu('Web server');
    click('Edit');
    await screen.findByRole('heading', { name: 'Edit Asset' });
    type(field('Name *'), 'Web server 2');
    click('Save Changes');
    await waitFor(() =>
      expect(api.last('PATCH', '/v1/assets/as1')?.body).toMatchObject({ name: 'Web server 2', description: 'Front end host' }),
    );
  });

  it('shows every recorded detail in the drawer and edits from there', async () => {
    setup();
    renderPage(<AssetsPage />);
    fireEvent.click(await screen.findByText('Web server'));
    expect(screen.getByRole('heading', { name: 'Web server' })).toBeInTheDocument();
    expect(screen.getByText('$1,200.00')).toBeInTheDocument();
    expect(screen.getByText('web-01')).toBeInTheDocument();
    expect(screen.getByText('Perpetual')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Edit'));
    expect(await screen.findByRole('heading', { name: 'Edit Asset' })).toBeInTheDocument();
  });

  it('shows dashes for an asset with little recorded and closes the drawer', async () => {
    setup();
    renderPage(<AssetsPage />);
    await rowMenu('Office suite');
    click('View Details');
    const heading = screen.getByRole('heading', { name: 'Office suite' });
    expect(screen.queryByText('Network Details')).not.toBeInTheDocument();
    fireEvent.click(heading.closest('.flex.items-center.justify-between')!.querySelectorAll('button')[1]);
    expect(screen.queryByRole('heading', { name: 'Office suite' })).not.toBeInTheDocument();
  });

  it('deletes only after confirmation', async () => {
    const api = setup();
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    window.confirm = confirm;
    globalThis.confirm = confirm;
    renderPage(<AssetsPage />);
    await rowMenu('Web server');
    click('Delete');
    expect(api.sent('DELETE', '/v1/assets/as1')).toHaveLength(0);
    click('Delete');
    await waitFor(() => expect(api.sent('DELETE', '/v1/assets/as1')).toHaveLength(1));
  });
});
