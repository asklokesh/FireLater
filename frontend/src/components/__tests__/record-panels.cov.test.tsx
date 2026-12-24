import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, dashboardApi, problemsApi, requestsApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { RecordAttachments } from '../RecordAttachments';
import { ProblemWorklog } from '../problem-worklog';
import { PortalApprovals } from '../portal/approvals';
import { ChangeVolume, IssueVolume } from '../dashboard/issue-volume';
import { ImportedHistory } from '../ImportedHistory';

vi.hoisted(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
const signIn = (permissions: string[]) =>
  useAuthStore.setState({
    user: { id: 'me', email: 'me@acme.test', name: 'Me', tenantSlug: 'acme', roles: [], permissions },
  });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => signIn(['issues:update', 'approvals:read', 'approvals:approve']));
afterEach(() => vi.restoreAllMocks());

describe('RecordAttachments', () => {
  const files = [
    { id: 'f1', original_filename: 'log.txt', file_size: '2048' },
    {
      id: 'f2',
      original_filename: 'old.txt',
      file_size: 10,
      metadata: { legacyImport: { source: 'SNOW', sourceRecordId: 'r', sourceId: 'A-1', author: 'Kim', occurredAt: '2026-01-01T00:00:00Z', internal: true } },
    },
  ];

  it('lists files with their origin and downloads one', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (url: string) =>
      (url.endsWith('/download') ? { data: new Blob(['x']) } : { data: { attachments: files } }) as never,
    );
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:f');
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    wrap(<RecordAttachments entityType="issue" id="i1" />);
    expect(await screen.findByText('log.txt')).toBeInTheDocument();
    expect(screen.getByText('2 KB')).toBeInTheDocument();
    expect(screen.getByText(/Kim/)).toHaveTextContent('SNOW A-1 · Internal');
    click(/log\.txt/);
    await waitFor(() => expect(names).toEqual(['log.txt']));
    expect(get).toHaveBeenCalledWith('/v1/attachments/file/f1/download', { responseType: 'blob' });
  });

  it('uploads a file, refuses an oversized one and shows failures', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { attachments: [] } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    const { container } = wrap(<RecordAttachments entityType="issue" id="i1" />);
    expect(await screen.findByText('No files attached.')).toBeInTheDocument();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['a'], 'a.txt')] } });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/attachments/issue/i1', expect.any(FormData), expect.anything()));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const big = new File(['a'], 'big.bin');
    Object.defineProperty(big, 'size', { value: 51 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('offers no upload without permission and reports a failed listing and download', async () => {
    signIn([]);
    vi.spyOn(api, 'get').mockRejectedValue(new Error('down'));
    const { container } = wrap(<RecordAttachments entityType="change" id="c1" />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it('reports a download that fails', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/download')) throw new Error('gone');
      return { data: { attachments: files.slice(0, 1) } } as never;
    });
    wrap(<RecordAttachments entityType="request" id="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: /log\.txt/ }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('ProblemWorklog', () => {
  const entry = { id: 'w1', time_spent: 30, work_type: 'analysis', user_name: null, description: 'line one<br/>line two', created_at: '2026-01-01T00:00:00Z' };
  const fill = (minutes: string, text: string) => {
    fireEvent.change(screen.getByLabelText(/Time spent/), { target: { value: minutes } });
    fireEvent.change(screen.getByLabelText('Work performed'), { target: { value: text } });
  };
  const submit = () => fireEvent.submit(screen.getByRole('button', { name: 'Log work' }).closest('form')!);

  it('records time, keeps the draft when saving fails and clears it on success', async () => {
    vi.spyOn(problemsApi, 'getWorklogs').mockResolvedValue([entry] as never);
    const add = vi.spyOn(problemsApi, 'addWorklog').mockRejectedValueOnce(new Error('down'));
    wrap(<ProblemWorklog problemId="p1" canWrite />);
    expect(await screen.findByText('30 min')).toBeInTheDocument();
    expect(screen.getByText('Workspace member')).toBeInTheDocument();
    fill('2000', 'too long');
    submit();
    expect(add).not.toHaveBeenCalled();
    fill('15', '  dug in  ');
    fireEvent.change(screen.getByLabelText('Work type'), { target: { value: 'testing' } });
    submit();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Work performed')).toHaveValue('  dug in  ');
    add.mockResolvedValue({} as never);
    submit();
    expect(await screen.findByText('Work entry saved.')).toBeInTheDocument();
    expect(screen.getByLabelText('Work performed')).toHaveValue('');
    expect(add.mock.calls[1]).toEqual(['p1', 15, 'dug in', 'testing']);
  });

  it('is read only for viewers and offers a retry when loading fails', async () => {
    const get = vi.spyOn(problemsApi, 'getWorklogs').mockRejectedValueOnce(new Error('down')).mockResolvedValue([] as never);
    wrap(<ProblemWorklog problemId="p1" canWrite={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading work entries');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Log work' })).toBeNull();
  });
});

describe('PortalApprovals', () => {
  const pending = [{ id: 'a1', request_id: 'r1', request_number: 'REQ-1', catalog_item_name: null, requester_name: null, notes: 'urgent' }];

  it('approves and rejects the requests waiting for this person', async () => {
    vi.spyOn(requestsApi, 'getPendingApprovals').mockResolvedValue({ data: pending } as never);
    const approve = vi.spyOn(requestsApi, 'approve').mockResolvedValue({} as never);
    const reject = vi.spyOn(requestsApi, 'reject').mockRejectedValue(new Error('conflict'));
    wrap(<PortalApprovals />);
    expect(await screen.findByText('Service request')).toBeInTheDocument();
    expect(screen.getByText(/Asked by a colleague/)).toBeInTheDocument();
    click('Approve');
    await waitFor(() => expect(approve).toHaveBeenCalledWith('r1', 'a1'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled());
    click('Reject');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(reject).toHaveBeenCalledWith('r1', 'a1');
  });

  it('shows no decision buttons to someone who cannot decide', async () => {
    signIn(['approvals:read']);
    vi.spyOn(requestsApi, 'getPendingApprovals').mockResolvedValue({ data: pending } as never);
    wrap(<PortalApprovals />);
    await screen.findByText('Service request');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('work volume', () => {
  it('totals created and resolved work, or says there is none', () => {
    const { unmount } = wrap(
      <IssueVolume data={[{ date: '2026-01-01', created: 2, resolved: 1 }, { date: '2026-01-02', created: 3, resolved: 0 }]} />,
    );
    expect(screen.getByLabelText('5 issues created and 1 resolved in this period')).toBeInTheDocument();
    unmount();
    wrap(<IssueVolume data={[]} />);
    expect(screen.getByText('No issue activity in this period.')).toBeInTheDocument();
  });

  it('maps change totals and successes, and reports a failure', async () => {
    const trends = vi
      .spyOn(dashboardApi, 'getChangeTrends')
      .mockResolvedValue({ data: [{ date: '2026-01-01', total: '4', success: '3' }] } as never);
    const { unmount } = wrap(<ChangeVolume days={7} live />);
    expect(screen.getByText('Loading trends…')).toBeInTheDocument();
    expect(await screen.findByLabelText('4 changes created and 3 successful in this period')).toBeInTheDocument();
    unmount();
    trends.mockRejectedValue(new Error('down'));
    wrap(<ChangeVolume days={14} live={false} />);
    expect(await screen.findByText('Could not load change volume.')).toBeInTheDocument();
  });
});

describe('ImportedHistory', () => {
  it('shows field changes and visibility, and reports a failed load', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        events: [
          { id: 'e1', source: 'SNOW', sourceId: '1', kind: 'field', field: 'state', toValue: 'open', occurredAt: '2026-01-01T00:00:00Z', internal: true },
          { id: 'e2', source: 'SNOW', sourceId: '2', kind: 'comment', body: 'hello', author: 'Kim', occurredAt: '2026-01-01T00:00:00Z', internal: false, restricted: true },
          { id: 'e3', source: 'SNOW', sourceId: '3', kind: 'note', fromValue: 1, occurredAt: '2026-01-01T00:00:00Z', internal: false },
        ],
      },
    });
    const { unmount } = wrap(<ImportedHistory recordType="issues" id="i1" />);
    expect(await screen.findByText('state · Internal')).toBeInTheDocument();
    expect(screen.getByText('Empty → open')).toBeInTheDocument();
    expect(screen.getByText('1 → Empty')).toBeInTheDocument();
    expect(screen.getByText('comment · Administrators')).toBeInTheDocument();
    unmount();
    get.mockRejectedValue(new Error('down'));
    wrap(<ImportedHistory recordType="changes" id="c1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load imported history.');
  });
});
