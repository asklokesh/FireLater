import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchApi } from '@/lib/api';
import type { FilterRow } from '@/lib/search';
import { SearchBox } from '../search/SearchBox';
import { FilterBuilder } from '../search/FilterBuilder';
import { SavedSearches } from '../search/SavedSearches';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
afterEach(() => vi.restoreAllMocks());

describe('SearchBox', () => {
  const data = {
    history: ['Printer jam', 'printer jam'],
    popular: ['PRINTER JAM', 'vpn'],
    records: [{ title: 'Printer &amp; broke', number: 'INC-1', entityType: 'issue', url: '/issues/1' }],
  };
  const submitted: string[] = [];
  function Box() {
    const [value, setValue] = useState('');
    return (
      <>
        <SearchBox value={value} onChange={setValue} onSubmit={(v) => submitted.push(v)} />
        <button type="button">outside</button>
      </>
    );
  }
  const type = async (input: HTMLElement, value: string) => {
    fireEvent.change(input, { target: { value } });
    return screen.findByRole('listbox');
  };

  it('suggests without duplicates and supports keyboard and pointer choice', async () => {
    submitted.length = 0;
    const suggest = vi.spyOn(searchApi, 'suggest').mockResolvedValue(data as never);
    wrap(<Box />);
    const input = screen.getByRole('combobox');
    await type(input, 'pri');
    expect(suggest).toHaveBeenCalledWith('pri');
    expect(screen.getAllByRole('option')).toHaveLength(3);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted).toEqual(['Printer jam']);
    expect(input).toHaveValue('Printer jam');

    await type(input, 'prin');
    fireEvent.mouseEnter(screen.getByText('Printer & broke').closest('li')!);
    fireEvent.mouseDown(screen.getByText('Printer & broke'));
    expect(nav.push).toHaveBeenCalledWith('/issues/1');

    await type(input, 'print');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted.at(-1)).toBe('print');
    fireEvent.focus(input);
    await screen.findByRole('listbox');
    fireEvent.mouseDown(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(input).toHaveValue('');
    expect(submitted.at(-1)).toBe('');
  });
});

describe('FilterBuilder', () => {
  const fields = {
    entities: [
      {
        entityType: 'issue',
        fields: [
          { name: 'status', type: 'text' },
          { name: 'created_at', type: 'date' },
          { name: 'is_major', type: 'boolean' },
          { name: 'assigned_to', type: 'uuid' },
        ],
      },
    ],
  };
  const changes = vi.fn();
  function Builder({ initial = [] as FilterRow[] }) {
    const [state, setState] = useState<{ rows: FilterRow[]; op: 'and' | 'or' }>({ rows: initial, op: 'and' });
    return (
      <FilterBuilder
        fields={fields as never}
        rows={state.rows}
        op={state.op}
        onChange={(rows, op) => {
          changes(rows, op);
          setState({ rows, op });
        }}
      />
    );
  }
  const pick = (label: string, value: string, index = 0) =>
    fireEvent.change(screen.getAllByLabelText(label)[index], { target: { value } });

  it('adds, retypes, combines and removes conditions', () => {
    render(<Builder />);
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    pick('Combine filters with', 'or');
    expect(screen.getAllByTestId('filter-row')[1]).toHaveTextContent('or');
    pick('Field', 'is_major');
    pick('Value', 'true');
    pick('Field', 'created_at', 1);
    expect(screen.getByPlaceholderText('e.g. 7d or 2026-01-31')).toBeInTheDocument();
    pick('Value', '7d', 1);
    pick('Field', 'assigned_to', 1);
    expect(screen.getByPlaceholderText('id or me')).toBeInTheDocument();
    pick('Operator', 'in', 1);
    expect(screen.getByPlaceholderText('ids, comma separated, or me')).toBeInTheDocument();
    pick('Field', 'status', 1);
    expect(screen.getByPlaceholderText('values, comma separated')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove filter' })[0]);
    expect(changes).toHaveBeenLastCalledWith([expect.objectContaining({ field: 'status', operator: 'in' })], 'or');
  });

  it('keeps a saved field the catalog no longer lists', () => {
    render(<Builder initial={[{ id: 'r', field: 'legacy_field', operator: 'eq', value: 'x' }]} />);
    expect(screen.getByRole('option', { name: 'Legacy Field' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('value')).toHaveValue('x');
  });
});

describe('SavedSearches', () => {
  const templates = [
    { id: 't1', name: 'Mine', isShared: true, isOwner: true, queryText: 'vpn' },
    { id: 't2', name: 'Theirs', isShared: false, isOwner: false, description: 'd' },
  ];

  it('loads, deletes and saves searches, showing why a save failed', async () => {
    vi.spyOn(searchApi, 'listTemplates').mockResolvedValue(templates as never);
    const del = vi.spyOn(searchApi, 'deleteTemplate').mockResolvedValue(undefined);
    const create = vi
      .spyOn(searchApi, 'createTemplate')
      .mockRejectedValueOnce({ response: { data: { message: 'Name taken' } } })
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue({} as never);
    const onLoad = vi.fn();
    wrap(<SavedSearches current={{ queryText: 'vpn' }} onLoad={onLoad} />);
    fireEvent.click(await screen.findByText('Mine'));
    expect(onLoad).toHaveBeenCalledWith(templates[0]);
    expect(screen.queryByRole('button', { name: 'Delete saved search Theirs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete saved search Mine' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('t1'));

    const save = screen.getByRole('button', { name: /Save current search/ });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Saved search name'), { target: { value: ' Weekly ' } });
    fireEvent.click(screen.getByLabelText('Share with my team'));
    await act(async () => fireEvent.click(save));
    expect(screen.getByRole('alert')).toHaveTextContent('Name taken');
    await act(async () => fireEvent.click(save));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save this search');
    await act(async () => fireEvent.click(save));
    expect(create).toHaveBeenLastCalledWith({ queryText: 'vpn', name: 'Weekly', isShared: true });
    expect(screen.getByLabelText('Saved search name')).toHaveValue('');
  });

  it('says when there is nothing saved', async () => {
    vi.spyOn(searchApi, 'listTemplates').mockResolvedValue([] as never);
    wrap(<SavedSearches current={{}} onLoad={vi.fn()} />);
    expect(await screen.findByText('No saved searches yet.')).toBeInTheDocument();
  });
});
