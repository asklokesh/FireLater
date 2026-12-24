'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, LayoutDashboard, Settings2 } from 'lucide-react';
import { api } from '@/lib/api';
import { usePermission } from '@/stores/auth';

const makeLabels = (t: Translator) => ({
  volume: t('workVolume'),
  priorities: t('priorityDistribution'),
  activity: t('recentActivity'),
  changes: t('changeSchedule'),
});
export type DashboardPanel = keyof ReturnType<typeof makeLabels>;
export const defaultPanels: DashboardPanel[] = ['volume', 'priorities', 'activity', 'changes'];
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
  const t = useTranslations('dashboard.dashboardViews');
  const canManage = usePermission('dashboards:manage');
  const [editing, setEditing] = useState<'create' | 'edit' | null>(null);
  if (!canManage && !views.length) return null;
  return (
    
    <div className="dashboard-view-controls">
      {views.length > 0 && (
        
        <label className="overview-select">
          <LayoutDashboard size={14} />
          <select
            aria-label={t('dashboardView')}
            value={view?.id ?? ''}
            onChange={(event) => select(event.target.value)}
          >
            <option value="">{t('operationsOverview')}</option>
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
          {t('newView')}
        </button>
      )}
      {canManage && view?.owned && (
        
        <button className="overview-ask" onClick={() => setEditing('edit')}>
          {t('editView')}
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
  const t = useTranslations('dashboard.dashboardViews');
  const labels = useMemo(() => makeLabels(t), [t]);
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
        <h2 id="dashboard-view-heading">{original ? t('editDashboardView') : t('newDashboardView')}</h2>
        <label>
          {t('viewName')}
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset>
          <legend>{t('panelsAndDisplayOrder')}</legend>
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
                      aria-label={t('movePanelUp', { panel: labels[panel] })}
                      disabled={index === 0}
                      onClick={() => move(panel, -1)}
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      aria-label={t('movePanelDown', { panel: labels[panel] })}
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
            {t('volumeDataSource')}
            <select
              value={sources.volume}
              onChange={(event) =>
                setSources({ ...sources, volume: event.target.value as Sources['volume'] })
              }
            >
              <option value="issues">{t('issues')}</option>
              <option value="changes">{t('changes')}</option>
            </select>
          </label>
        )}
        {widgets.includes('activity') && (
          
          <label>
            {t('recentActivityDataSource')}
            <select
              value={sources.activity}
              onChange={(event) =>
                setSources({ ...sources, activity: event.target.value as Sources['activity'] })
              }
            >
              <option value="all">{t('allWork')}</option>
              <option value="issue">{t('issues')}</option>
              <option value="request">{t('requests')}</option>
              <option value="change">{t('changes')}</option>
            </select>
          </label>
        )}
        <label>
          {t('defaultVolumePeriod')}
          <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {[7, 14, 30].map((n) => (
              
              <option key={n} value={n}>
                {t('nDays', { n })}
              </option>
            ))}
          </select>
        </label>
        <label className="view-editor-share">
          <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
          {t('shareWithWorkspace')}
        </label>
        {shared &&  <p>{t('workspaceMembersWithDashboardAccessCan')}</p>}
        {save.isError &&  <p role="alert">{t('theChangeCouldNotBeSaved')}</p>}
        {original && (
          
          <div className="view-editor-removal">
            {deleteReview ? (
              
              <>
                <p>{t('deleteThisViewForEveryoneWho')}</p>
                <button type="button" disabled={save.isPending} onClick={() => save.mutate('delete')}>
                  {t('confirmDelete')}
                </button>
                <button type="button" onClick={() => setDeleteReview(false)}>
                  {t('keepView')}
                </button>
              </>
            ) : (
              
              <button type="button" onClick={() => setDeleteReview(true)}>
                {t('deleteView')}
              </button>
            )}
          </div>
        )}
        <footer>
          <button type="button" disabled={save.isPending} onClick={onClose}>
            {t('cancel')}
          </button>
          <button
            type="submit"
            className="view-save"
            disabled={save.isPending || !widgets.length || !name.trim()}
          >
            {t('saveView')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
