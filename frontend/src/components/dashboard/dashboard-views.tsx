'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, LayoutDashboard, Settings2 } from 'lucide-react';
import { api } from '@/lib/api';
import { usePermission } from '@/stores/auth';

const labels = {
  volume: 'Work volume',
  priorities: 'Priority distribution',
  activity: 'Recent activity',
  changes: 'Change schedule',
};
export type DashboardPanel = keyof typeof labels;
export const defaultPanels = Object.keys(labels) as DashboardPanel[];
type Sources = { volume: 'issues' | 'changes'; activity: 'all' | 'issue' | 'request' | 'change' };
export const defaultSources: Sources = { volume: 'issues', activity: 'all' };
type Layout = { name: string; widgets: DashboardPanel[]; days: number; shared: boolean; sources?: Sources };
export type DashboardView = Layout & { id: string; owned: boolean };
const viewsKey = ['dashboard', 'views'];
export function useDashboardViews() {
  const canRead = usePermission('dashboards:read');
  return useQuery({
    queryKey: viewsKey,
    enabled: canRead,
    queryFn: async () => (await api.get<{ views: DashboardView[] }>('/v1/reports/views')).data.views,
  });
}

export function DashboardViewControls({
  views,
  view,
  select,
}: {
  views: DashboardView[];
  view?: DashboardView;
  select: (id: string) => void;
}) {
  const canManage = usePermission('dashboards:manage');
  const [editing, setEditing] = useState<'create' | 'edit' | null>(null);
  if (!canManage && !views.length) return null;
  return (
    <div className="dashboard-view-controls">
      {views.length > 0 && (
        <label className="overview-select">
          <LayoutDashboard size={14} />
          <select
            aria-label="Dashboard view"
            value={view?.id ?? ''}
            onChange={(event) => select(event.target.value)}
          >
            <option value="">Operations overview</option>
            {views.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {canManage && (
        <button className="overview-ask" onClick={() => setEditing('create')}>
          <Settings2 size={14} />
          New view
        </button>
      )}
      {canManage && view?.owned && (
        <button className="overview-ask" onClick={() => setEditing('edit')}>
          Edit view
        </button>
      )}
      {editing && (
        <ViewEditor
          original={editing === 'edit' ? view : undefined}
          onClose={() => setEditing(null)}
          onSave={(id) => {
            select(id);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function ViewEditor({
  original,
  onSave,
  onClose,
}: {
  original?: DashboardView;
  onSave: (id: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [name, setName] = useState(original?.name ?? '');
  const [widgets, setWidgets] = useState(original?.widgets ?? defaultPanels);
  const [days, setDays] = useState(original?.days ?? 14);
  const [shared, setShared] = useState(original?.shared ?? false);
  const [sources, setSources] = useState(original?.sources ?? defaultSources);
  const [deleteReview, setDeleteReview] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const save = useMutation({
    mutationFn: async (action: 'save' | 'delete') => {
      if (action === 'delete' && original) {
        await api.delete('/v1/reports/views/' + original.id);
        return undefined;
      }
      const data = { name: name.trim(), widgets, days, shared, sources };
      const result = original
        ? await api.put<{ view: DashboardView }>('/v1/reports/views/' + original.id, data)
        : await api.post<{ view: DashboardView }>('/v1/reports/views', data);
      return result.data.view;
    },
    onSuccess: (saved) => {
      client.setQueryData<DashboardView[]>(viewsKey, (previous = []) => {
        const other = previous.filter((item) => item.id !== (saved?.id ?? original?.id));
        return saved ? [...other, saved].sort((a, b) => a.name.localeCompare(b.name)) : other;
      });
      void client.invalidateQueries({ queryKey: viewsKey });
      onSave(saved?.id ?? '');
    },
  });
  function move(panel: DashboardPanel, offset: number) {
    const next = [...widgets],
      from = next.indexOf(panel),
      to = from + offset;
    [next[from], next[to]] = [next[to], next[from]];
    setWidgets(next);
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="dashboard-view-heading"
      className="view-editor"
      onCancel={(event) => {
        event.preventDefault();
        if (!save.isPending) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate('save');
        }}
      >
        <h2 id="dashboard-view-heading">{original ? 'Edit dashboard view' : 'New dashboard view'}</h2>
        <label>
          View name
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset>
          <legend>Panels and display order</legend>
          {[...widgets, ...defaultPanels.filter((panel) => !widgets.includes(panel))].map((panel) => {
            const index = widgets.indexOf(panel);
            return (
              <div className="view-editor-row" key={panel}>
                <label>
                  <input
                    type="checkbox"
                    checked={index !== -1}
                    onChange={() =>
                      setWidgets(
                        index === -1 ? [...widgets, panel] : widgets.filter((item) => item !== panel),
                      )
                    }
                  />
                  {labels[panel]}
                </label>
                {index !== -1 && (
                  <span>
                    <button
                      type="button"
                      aria-label={'Move ' + labels[panel] + ' up'}
                      disabled={index === 0}
                      onClick={() => move(panel, -1)}
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      aria-label={'Move ' + labels[panel] + ' down'}
                      disabled={index === widgets.length - 1}
                      onClick={() => move(panel, 1)}
                    >
                      <ArrowDown size={15} />
                    </button>
                  </span>
                )}
              </div>
            );
          })}
        </fieldset>
        {widgets.includes('volume') && (
          <label>
            Volume data source
            <select
              value={sources.volume}
              onChange={(event) =>
                setSources({ ...sources, volume: event.target.value as Sources['volume'] })
              }
            >
              <option value="issues">Issues</option>
              <option value="changes">Changes</option>
            </select>
          </label>
        )}
        {widgets.includes('activity') && (
          <label>
            Recent activity data source
            <select
              value={sources.activity}
              onChange={(event) =>
                setSources({ ...sources, activity: event.target.value as Sources['activity'] })
              }
            >
              <option value="all">All work</option>
              <option value="issue">Issues</option>
              <option value="request">Requests</option>
              <option value="change">Changes</option>
            </select>
          </label>
        )}
        <label>
          Default volume period
          <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {[7, 14, 30].map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
          </select>
        </label>
        <label className="view-editor-share">
          <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
          Share with workspace
        </label>
        {shared && <p>Workspace members with dashboard access can open this view using its address.</p>}
        {save.isError && <p role="alert">The change could not be saved. Try again.</p>}
        {original && (
          <div className="view-editor-removal">
            {deleteReview ? (
              <>
                <p>Delete this view for everyone who uses it?</p>
                <button type="button" disabled={save.isPending} onClick={() => save.mutate('delete')}>
                  Confirm delete
                </button>
                <button type="button" onClick={() => setDeleteReview(false)}>
                  Keep view
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setDeleteReview(true)}>
                Delete view
              </button>
            )}
          </div>
        )}
        <footer>
          <button type="button" disabled={save.isPending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="view-save"
            disabled={save.isPending || !widgets.length || !name.trim()}
          >
            Save view
          </button>
        </footer>
      </form>
    </dialog>
  );
}
