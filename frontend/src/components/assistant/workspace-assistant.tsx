'use client';

import { activeTranslator } from '@/i18n/active';
import { useTranslations } from 'next-intl';

import { useEffect, useId, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUp, LoaderCircle, MessageSquarePlus, Settings2, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { assistantApi, errorText, providerNames, type ProviderSettings } from './assistant-api';
import { Conversation } from './assistant-conversation';
import { applyPageAction, pageCommand, type PageAction } from './page-controls';
import { PrivateActionPanel } from './private-action-panel';
import { privateCommand } from './private-actions';
import { ProviderForm } from './provider-form';
import { useAssistantThread } from './use-assistant-thread';
import { allowedDestination, localNavigation, pageTitle } from './workspace-navigation';
import s from './workspace-assistant.module.css';

export default function WorkspaceAssistant() {
  const user = useAuthStore(state => state.user);
  if (!user) return null;
  const identity = user.tenantSlug + '/' + user.id;
  return <AssistantPanel key={identity} identity={identity} isAdmin={user.roles?.includes('admin') ?? false} />;
}

function AssistantPanel({ identity, isAdmin }: { identity: string; isAdmin: boolean }) {
  const t = useTranslations('assistant.workspaceAssistant');
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'settings' | 'private'>('chat');
  const [privateEntry, setPrivateEntry] = useState<{operation?: string; filter?: string}>({});
  const [draft, setDraft] = useState('');
  const [pageAction, setPageAction] = useState<PageAction>();
  const [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const title = useId();
  const panelId = useId();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const settingsKey = ['assistant-settings', identity];
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => assistantApi.settings(signal),
    enabled: open,
    retry: false,
    staleTime: 15000,
  });
  const thread = useAssistantThread();

  useEffect(() => {
    const show = () => setOpen(true);
    const shortcut = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.repeat && e.code === 'KeyJ') {
        e.preventDefault();
        setOpen(current => !current);
      }
    };
    window.addEventListener('firelater:open-assistant', show);
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('firelater:open-assistant', show);
      window.removeEventListener('keydown', shortcut);
    };
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
    if (open && view === 'chat') composer.current?.focus();
  }, [open, view]);

  const { pending, mark } = thread;
  useEffect(() => {
    if (!pending || thread.busy) return;
    const delay = Math.max(0, Date.parse(pending.expiresAt) - Date.now());
    const timeout = window.setTimeout(() => mark(pending.id, 'expired'), delay);
    return () => window.clearTimeout(timeout);
  }, [pending, thread.busy, mark]);

  function openLink(href: string) {
    if (allowedDestination(href, isAdmin)) {
      router.push(href);
      setOpen(false);
    }
  }

  function applyLocal(action: PageAction) {
    setPageAction(undefined);
    dialog.current?.close();
    setOpen(false);
    try {
      const result = applyPageAction(action, pathname);
      thread.localReply('Confirm page action', result);
    } catch (error) {
      thread.localReply('Confirm page action', error instanceof Error ? error.message : activeTranslator('assistant.pageControls')('thisPageActionIsUnavailable'));
      requestAnimationFrame(() => setOpen(true));
    }
  }

  function openPrivate(operation?: string, filter?: string) {
    setPrivateEntry({operation, filter});
    setDraft('');
    setNotice('');
    setView('private');
  }

  async function send(input: string) {
    const text = input.trim();
    if (!text || text.length > 4000 || thread.busy || pending || pageAction) return;
    setNotice('');
    const filter = privateCommand(text);
    if (filter !== undefined) {
      openPrivate(undefined,filter);
      return;
    }
    const command = pageCommand(text, pathname);
    if (command) {
      thread.localReply(command.label, command.message);
      setPageAction(command.action);
      setDraft('');
      return;
    }
    const link = localNavigation(text, isAdmin);
    if (link) {
      thread.localReply(text, activeTranslator('assistant.pageControls')('opened', { name: link.label }), link);
      setDraft('');
      openLink(link.href);
      return;
    }
    setDraft(text);
    if (!settings.data) {
      setNotice(settings.isPending ? t('loadingYourProviderConnectionSendYour') : t('retryTheProviderConnectionToSend'));
      return;
    }
    if (!settings.data.activeProvider) {
      setNotice(t('connectAProviderToSendYour'));
      setView('settings');
      return;
    }
    setDraft('');
    if (!await thread.send(text, pathname)) setDraft(text);
    requestAnimationFrame(() => composer.current?.focus());
  }

  function saved(next: ProviderSettings) {
    if (next.activeProvider !== settings.data?.activeProvider) thread.reset();
    queryClient.setQueryData(settingsKey, next);
    setView('chat');
    setNotice(next.activeProvider ? t('providerIsActive', { provider: providerNames[next.activeProvider] }) : t('connectionRemoved'));
  }

  const active = settings.data?.activeProvider;
  const editing = view === 'settings';
  return <>
    <button type="button" className={s.launcher} aria-label={t('openWorkspaceAssistant')} aria-controls={panelId}
      aria-haspopup="dialog" aria-expanded={open} title={t('openWorkspaceAssistantAltJ')} onClick={() => setOpen(true)}>
      <span className={s.launchMark}><Sparkles size={17} strokeWidth={1.8} /></span>
      <span className={s.launchLabel}>{t('askFirelater')}</span>
    </button>
    <dialog ref={dialog} id={panelId} aria-labelledby={title} className={s.dialog}
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      {open && <div className={s.panel}>
        <header className={s.header}>
          {view !== 'chat' ? <button className={s.headerIcon} aria-label={t('backToConversation')} onClick={() => { setNotice(''); setView('chat'); }}>
            <ArrowLeft size={19} /></button> : <span className={s.headerMark}><Sparkles size={21} /></span>}
          <div className={s.heading}>
            <h2 id={title}>{editing ? t('providerSettings') : view === 'private' ? t('privateActions') : t('workspaceAssistant')}</h2>
            <p>{editing ? t('personalConnection') : view === 'private' ? t('signedInWorkspace') : [active && providerNames[active], pageTitle(pathname)].filter(Boolean).join(' · ')}</p>
          </div>
          {view === 'chat' && <>
            <button className={s.headerIcon} aria-label={t('privateActions')} title={t('privateActions')} disabled={thread.busy || !!pending || !!pageAction} onClick={() => openPrivate()}><ShieldCheck size={17} /></button>
            {thread.turns.length > 0 && <button className={s.headerIcon} aria-label={t('startNewConversation')} title={t('startNewConversation')}
              disabled={thread.busy || !!pending || !!pageAction} onClick={() => { thread.reset(); setDraft(''); setNotice(''); }}><MessageSquarePlus size={17} /></button>}
            <button className={s.headerIcon} aria-label={t('providerSettings')} title={t('providerSettings')} disabled={thread.busy || !!pending || !!pageAction}
              onClick={() => { setView('settings'); setNotice(''); }}><Settings2 size={17} /></button>
          </>}
          <button className={s.headerIcon} aria-label={t('closeAssistant')} onClick={() => setOpen(false)}><X size={19} /></button>
        </header>
        {notice && <p role="status" className={s.notice}>{notice}</p>}
        {view !== 'private' && settings.isError && <div role="alert" className={s.loadError}>
          {errorText(settings.error)} <button onClick={() => void settings.refetch()}>{t('retryConnection')}</button>
        </div>}
        {view === 'private' ? <PrivateActionPanel identity={identity} isAdmin={isAdmin} initialOperation={privateEntry.operation} initialFilter={privateEntry.filter} openLink={openLink} /> : editing ? (settings.data ? <ProviderForm settings={settings.data} onSaved={saved} />
          : settings.isPending ? <p role="status" className={s.loading}><LoaderCircle className={s.spin} size={15} />{' '}{t('loadingConnections')}</p> : null)
          : <>
            <Conversation turns={thread.turns} settings={settings.data} busy={thread.busy} error={thread.error} isAdmin={isAdmin}
              choose={send} openLink={openLink} openPrivate={openPrivate} resolve={thread.resolve} openSettings={() => { setView('settings'); setNotice(''); }} />
            {pageAction && <section className={s.localReview} aria-label={t('reviewPageAction')}>
              <h4>{t('reviewPageAction')}</h4>
              <p><strong>{pageAction.verb === 'set' ? t('fill') : pageAction.verb === 'focus' ? t('focus') : t('activate')}</strong> {pageAction.control.label}</p>
              {pageAction.verb === 'set' && <pre className={s.payload}>{pageAction.value}</pre>}
              <div className={s.buttons}>
                <button className={s.primary} onClick={() => applyLocal(pageAction)}>{t('applyOnPage')}</button>
                <button className={s.quiet} onClick={() => { setPageAction(undefined); thread.localReply('Cancel page action', 'Cancelled.'); }}>{t('cancel')}</button>
              </div>
            </section>}
            <form className={s.composer} onSubmit={e => { e.preventDefault(); void send(draft); }}>
              <div className={s.composeBox}>
                <textarea ref={composer} aria-label={t('messageTheAssistant')} rows={2} maxLength={4000} placeholder={t('askAboutYourWorkspace')}
                  value={draft} disabled={thread.busy || !!pending || !!pageAction} onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault(); void send(draft);
                    }
                  }} />
                <button type="submit" disabled={!draft.trim() || thread.busy || !!pending || !!pageAction}
                  className={s.send} aria-label={t('sendMessage')}><ArrowUp size={18} /></button>
              </div>
              <small>{pending || pageAction ? t('reviewTheProposedActionToContinue') : t('enterToSendShiftEnterFor')}</small>
            </form>
          </>}
      </div>}
    </dialog>
  </>;
}
