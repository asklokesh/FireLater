import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage } from './fake-backend';
import DataSecurityPage from '@/app/(dashboard)/admin/data-security/page';

const SETTINGS = '/v1/data-security/settings';
const CLASSES = '/v1/data-security/classifications';
const classification = (id: string, type: string) => ({
  id, table_name: 'users', field_name: `field_${id}`, classification: type,
  masking_strategy: 'partial', unmask_permission: 'admin:write', created_at: '2026-01-02T03:04:00Z',
});

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/data-security/settings': {
      data_residency_region: 'eu-west-1', encryption_key_id: 'key-9',
      pii_masking_enabled: true, pci_tokenization_enabled: false,
    },
    'GET /v1/data-security/classifications': {
      classifications: [classification('1', 'PII'), classification('2', 'OTHER')],
    },
    'PUT /v1/data-security/settings': {},
    'POST /v1/data-security/classifications': {},
    'DELETE /v1/data-security/classifications/1': {},
    ...extra,
  });
}
const toggle = (label: string) => screen.getByText(label).parentElement!.querySelector('button')!;
const region = () => screen.getByPlaceholderText('e.g., us-east-1') as HTMLInputElement;
const save = () => fireEvent.click(button('Save Settings'));

describe('Data security', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads the current settings and classifications', async () => {
    backend();
    renderPage(<DataSecurityPage />);
    expect(await screen.findByText('field_1')).toBeInTheDocument();
    expect(region()).toHaveValue('eu-west-1');
    expect(screen.getByPlaceholderText('e.g., key-12345')).toHaveValue('key-9');
    expect(toggle('PII Masking Enabled').className).toContain('bg-primary');
    expect(toggle('PCI Tokenization Enabled').className).toContain('bg-muted');
    expect(screen.getByText('OTHER')).toBeInTheDocument();
  });

  it('saves the edited settings and confirms it for three seconds', async () => {
    const server = backend();
    renderPage(<DataSecurityPage />);
    await screen.findByText('field_1');
    fireEvent.change(region(), { target: { value: 'us-east-1' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., key-12345'), { target: { value: 'key-10' } });
    fireEvent.click(toggle('PII Masking Enabled'));
    fireEvent.click(toggle('PCI Tokenization Enabled'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    save();
    expect(await screen.findByText('Settings saved successfully')).toBeInTheDocument();
    expect(server.sent('PUT', SETTINGS)[0].body).toEqual({
      data_residency_region: 'us-east-1', encryption_key_id: 'key-10',
      pii_masking_enabled: false, pci_tokenization_enabled: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByText('Settings saved successfully')).not.toBeInTheDocument();
  });

  it('adds a classification from either entry point and reloads', async () => {
    const server = backend({ 'GET /v1/data-security/classifications': {}, 'GET /v1/data-security/settings': {} });
    renderPage(<DataSecurityPage />);
    expect(await screen.findByText('No classifications yet')).toBeInTheDocument();
    expect(region()).toHaveValue('');
    fireEvent.click(button('Add First Classification'));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Add Field Classification')).not.toBeInTheDocument();
    fireEvent.click(button(/^Add Classification/));
    fireEvent.change(screen.getByPlaceholderText('e.g., users'), { target: { value: 'customers' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., email'), { target: { value: 'card' } });
    fireEvent.change(field('Classification'), { target: { value: 'PCI' } });
    fireEvent.change(field('Masking Strategy'), { target: { value: 'tokenize' } });
    fireEvent.change(field('Unmask Permission'), { target: { value: 'pci:read' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getAllByRole('button', { name: /^Add Classification/ })[1]);
    expect(await screen.findByText('Classification added successfully')).toBeInTheDocument();
    expect(server.sent('POST', CLASSES)[0].body).toEqual({
      table_name: 'customers', field_name: 'card', classification: 'PCI',
      masking_strategy: 'tokenize', unmask_permission: 'pci:read',
    });
    await waitFor(() => expect(server.sent('GET', CLASSES)).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByText('Classification added successfully')).not.toBeInTheDocument();
  });

  it('deletes a classification only after confirmation', async () => {
    const server = backend();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    renderPage(<DataSecurityPage />);
    await screen.findByText('field_1');
    const remove = () => fireEvent.click(screen.getByRole('row', { name: /field_1/ }).querySelector('button')!);
    remove();
    expect(server.sent('DELETE', `${CLASSES}/1`)).toHaveLength(0);
    confirm.mockReturnValue(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    remove();
    expect(await screen.findByText('Classification deleted successfully')).toBeInTheDocument();
    expect(server.sent('DELETE', `${CLASSES}/1`)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByText('Classification deleted successfully')).not.toBeInTheDocument();
  });

  it('reports refusals from save, add and delete', async () => {
    backend({
      'PUT /v1/data-security/settings': refuse('Region not allowed'),
      'POST /v1/data-security/classifications': refuse('Already classified'),
      'DELETE /v1/data-security/classifications/1': refuse('In use'),
    });
    vi.stubGlobal('confirm', () => true);
    renderPage(<DataSecurityPage />);
    await screen.findByText('field_1');
    save();
    expect(await screen.findByText('Region not allowed')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('Region not allowed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('row', { name: /field_1/ }).querySelector('button')!);
    expect(await screen.findByText('In use')).toBeInTheDocument();
    fireEvent.click(button(/^Add Classification/));
    fireEvent.click(screen.getAllByRole('button', { name: /^Add Classification/ })[1]);
    expect(await screen.findByText('Already classified')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    backend({
      'PUT /v1/data-security/settings': garbled(),
      'POST /v1/data-security/classifications': garbled(),
      'DELETE /v1/data-security/classifications/1': garbled(),
    });
    vi.stubGlobal('confirm', () => true);
    renderPage(<DataSecurityPage />);
    await screen.findByText('field_1');
    save();
    expect(await screen.findByText('Failed to save settings')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('row', { name: /field_1/ }).querySelector('button')!);
    expect(await screen.findByText('Failed to delete classification')).toBeInTheDocument();
    fireEvent.click(button(/^Add Classification/));
    fireEvent.click(screen.getAllByRole('button', { name: /^Add Classification/ })[1]);
    expect(await screen.findByText('Failed to add classification')).toBeInTheDocument();
  });

  it('reports a failed load', async () => {
    const server = backend({ 'GET /v1/data-security/settings': refuse('Forbidden here') });
    const view = renderPage(<DataSecurityPage />);
    expect(await screen.findByText('Forbidden here')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/data-security/settings'] = garbled();
    renderPage(<DataSecurityPage />);
    expect(await screen.findByText('Failed to load data security settings')).toBeInTheDocument();
  });
});
