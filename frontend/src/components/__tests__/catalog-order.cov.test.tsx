import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, applicationsApi, catalogApi, groupsApi, usersApi } from '@/lib/api';
import CatalogField from '../catalog/catalog-field';
import CatalogOrder from '../catalog/catalog-order';

const nav = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn() }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'item-1' }),
  useRouter: () => nav,
  usePathname: () => '/catalog/item-1',
}));

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const item = {
  id: 'item-1',
  name: 'Laptop',
  description: 'A laptop',
  category: { id: 'c', name: 'Hardware' },
  estimatedTime: '3 days',
  approvalRequired: true,
  popularity: 4,
  includes: ['Charger'],
  requirements: ['Manager approval'],
  relatedItems: [{ id: 'item-2', name: 'Monitor', estimatedTime: '1 day' }],
  options: [
    { id: 'reason', name: 'Reason', type: 'textarea', required: true },
    { id: 'kind', name: 'Kind', type: 'select', required: false, choices: [{ value: 'mac', label: 'Mac' }] },
    { id: 'macNote', name: 'Mac note', type: 'text', conditional: { field: 'kind', value: 'mac' } },
    { id: 'other', name: 'Other note', type: 'text', conditional: { field: 'kind', operator: 'not_equals', value: 'mac' } },
    { id: 'filled', name: 'Filled', type: 'text', conditional: { field: 'reason', operator: 'not_empty' } },
    { id: 'contains', name: 'Contains', type: 'text', conditional: { field: 'reason', operator: 'contains', value: 'urgent' } },
    { id: 'agree', name: 'Agree', type: 'checkbox', required: true },
    { id: 'quote', name: 'Quote', type: 'file' },
  ],
};

const fill = () => {
  fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'urgent need' } });
  fireEvent.click(screen.getByLabelText(/^Agree/));
};
const submit = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => vi.restoreAllMocks());

describe('CatalogOrder', () => {
  it('shows the service, applies conditions and refuses missing required fields', async () => {
    vi.spyOn(catalogApi, 'getItem').mockResolvedValue(item);
    const create = vi.spyOn(catalogApi, 'submitRequest');
    wrap(<CatalogOrder />);
    expect(await screen.findByRole('heading', { name: 'Laptop' })).toBeInTheDocument();
    for (const text of ['Charger', 'Manager approval', 'Monitor', 'Required', '4 requests this month', '3 days']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.queryByLabelText('Mac note')).toBeNull();
    expect(screen.getByLabelText('Other note')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'mac' } });
    expect(screen.getByLabelText('Mac note')).toBeInTheDocument();
    expect(screen.queryByLabelText('Other note')).toBeNull();
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form')!);
    expect(screen.getByText('Reason is required')).toBeInTheDocument();
    expect(screen.getByText('Agree is required')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    fill();
    expect(screen.getByLabelText('Filled')).toBeInTheDocument();
    expect(screen.getByLabelText('Contains')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(nav.back).toHaveBeenCalled();
  });

  it('keeps the created request when an upload fails and retries only the upload', async () => {
    vi.spyOn(catalogApi, 'getItem').mockResolvedValue(item);
    const create = vi
      .spyOn(catalogApi, 'submitRequest')
      .mockResolvedValue({ id: 'req-1', request_number: 'REQ-7' } as never);
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('disk'));
    wrap(<CatalogOrder portal />);
    await screen.findByRole('heading', { name: 'Laptop' });
    fill();
    const file = new File(['q'], 'quote.pdf');
    fireEvent.change(screen.getByLabelText('Quote'), { target: { files: [file] } });
    submit('Submit Request');
    expect(await screen.findByRole('alert')).toHaveTextContent('Request created. Retry to upload');
    post.mockResolvedValue({ data: {} });
    submit('Retry upload');
    expect(await screen.findByText('Request Submitted!')).toBeInTheDocument();
    expect(screen.getByText('REQ-7')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Track this request' })).toHaveAttribute(
      'href',
      '/portal/items/request/req-1',
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('item-1', expect.objectContaining({ reason: 'urgent need', quote: 'quote.pdf' }));
    expect(post).toHaveBeenLastCalledWith('/v1/attachments/request/req-1', expect.any(FormData), expect.anything());
  });

  it('shows the server reason when the request is refused', async () => {
    vi.spyOn(catalogApi, 'getItem').mockResolvedValue({ ...item, approvalRequired: false, options: [] });
    vi.spyOn(catalogApi, 'submitRequest').mockRejectedValue(new Error('refused'));
    wrap(<CatalogOrder />);
    expect(await screen.findByText('Auto-approved')).toBeInTheDocument();
    submit('Submit Request');
    expect(await screen.findByRole('alert')).not.toHaveTextContent('Request created');
  });

  it('offers the way back when the service does not exist', async () => {
    vi.spyOn(catalogApi, 'getItem').mockRejectedValue(new Error('404'));
    wrap(<CatalogOrder portal />);
    expect(await screen.findByText('Service not found')).toBeInTheDocument();
    submit('Back to Catalog');
    expect(nav.push).toHaveBeenCalledWith('/portal/request');
  });
});

describe('CatalogField', () => {
  it.each([
    ['user_picker', usersApi],
    ['group_picker', groupsApi],
    ['application_picker', applicationsApi],
  ] as const)('loads %s choices from the directory', async (type, endpoint) => {
    vi.spyOn(endpoint, 'list').mockResolvedValue({ data: [{ id: 'x1', name: 'Choice one' }] } as never);
    const onChange = vi.fn();
    wrap(<CatalogField option={{ id: 'f', name: 'Pick', type }} value={null} onChange={onChange} />);
    await screen.findByRole('option', { name: 'Choice one' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x1' } });
    expect(onChange).toHaveBeenCalledWith('x1');
  });

  it('says when the choices cannot be loaded', async () => {
    vi.spyOn(usersApi, 'list').mockRejectedValue(new Error('403'));
    wrap(<CatalogField option={{ id: 'f', name: 'Pick', type: 'user_picker' }} value="" onChange={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load choices.');
  });

  it('reports multi-select, number, phone and date values', async () => {
    const onChange = vi.fn();
    wrap(
      <>
        <CatalogField
          option={{ id: 'm', name: 'Many', type: 'multi_select', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }}
          value={['a']}
          onChange={onChange}
          error="Pick at least one"
        />
        <CatalogField option={{ id: 'n', name: 'Count', type: 'number', helpText: 'How many' }} value={2} onChange={onChange} />
        <CatalogField option={{ id: 'p', name: 'Phone', type: 'phone' }} value="" onChange={onChange} />
        <CatalogField option={{ id: 'd', name: 'When', type: 'datetime' }} value="" onChange={onChange} />
      </>,
    );
    const many = screen.getByLabelText('Many') as HTMLSelectElement;
    many.options[1].selected = true;
    fireEvent.change(many);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(['a', 'b']));
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith(5);
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(screen.getByLabelText('Phone')).toHaveAttribute('type', 'tel');
    expect(screen.getByLabelText('When')).toHaveAttribute('type', 'datetime-local');
    expect(screen.getByText('How many')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at least one');
  });
});
