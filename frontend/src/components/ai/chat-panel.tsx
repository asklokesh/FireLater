'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUp, Check, Settings2, ShieldAlert, Sparkles, SquarePen, X } from 'lucide-react';
import { useAiChat, useAiSettings, useRunAiAction, getErrorMessage } from '@/hooks/useApi';
import type { AiAction, AiChatMessage, AiPendingAction } from '@/lib/api';

type PendingState = 'waiting' | 'running' | 'done' | 'failed' | 'dismissed';

interface PendingItem extends AiPendingAction {
  state: PendingState;
  result?: AiAction;
  error?: string;
}

interface ChatItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  actions?: AiAction[];
  pending?: PendingItem[];
  /** A failure notice shown to the user; never sent back to the model. */
  isError?: boolean;
}

const SUGGESTIONS = [
  'Show my open incidents',
  'Who is on call right now?',
  'Create an incident: the VPN is down for the whole office',
  'Which changes are planned this week?',
];

/** Messages kept in the request; the server accepts at most 60. */
const HISTORY_LIMIT = 30;

const RECORD_PAGES: Record<string, string> = {
  issues: '/issues',
  problems: '/problems',
  changes: '/changes',
  requests: '/requests',
  applications: '/applications',
  kb: '/knowledge-base',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page of the record a successful write touched, when there is one. */
export function recordHref(action: AiAction): string | undefined {
  const [, , moduleName, id] = action.path.split('/');
  const page = RECORD_PAGES[moduleName];
  if (!page || !action.ok || action.method === 'GET') return undefined;
  if (id) return UUID.test(id) && !(action.method === 'DELETE') ? `${page}/${id}` : undefined;
  return action.recordId ? `${page}/${action.recordId}` : undefined;
}

function actionLabel(action: AiAction): string {
  const target = action.recordNumber ?? action.path.replace('/v1/', '').replace(/\/[0-9a-f-]{36}/gi, '');
  if (!action.ok) return `Failed (${action.status}): ${action.method} ${target}`;
  const parts = action.path.split('/').filter(Boolean);
  const verb =
    action.method === 'GET' ? 'Looked up'
    : action.method === 'DELETE' ? 'Deleted'
    : action.method === 'POST' && parts.length === 2 ? 'Created'
    : 'Updated';
  return `${verb} ${target}`;
}

/** What the model is told about an earlier turn: its words plus what actually happened. */
function toHistory(items: ChatItem[]): AiChatMessage[] {
  return items
    .filter((item) => !item.isError)
    .map((item) => {
      const notes = [
        ...(item.actions ?? []).map(
          (a) => `${a.method} ${a.path} -> ${a.status}${a.recordNumber ? ` ${a.recordNumber}` : ''}${a.recordId ? ` id ${a.recordId}` : ''}`
        ),
        ...(item.pending ?? []).map((p) => {
          const outcome =
            p.state === 'done' ? `approved by the user and done (${p.result?.status})`
            : p.state === 'failed' ? 'approved by the user but failed'
            : p.state === 'dismissed' ? 'rejected by the user'
            : 'waiting for the user to approve';
          return `${p.method} ${p.path} -> ${outcome}`;
        }),
      ];
      const content = notes.length ? `${item.content}\n[API calls: ${notes.join('; ')}]` : item.content;
      return { role: item.role, content: content.slice(0, 20000) };
    })
    .slice(-HISTORY_LIMIT);
}

function ActionChips({ actions, onNavigate }: { actions: AiAction[]; onNavigate: () => void }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Actions taken">
      {actions.map((action, i) => {
        const href = recordHref(action);
        const tone = !action.ok
          ? 'bg-red-100 text-red-800'
          : action.method === 'GET'
            ? 'bg-surface-hover text-muted'
            : 'bg-green-100 text-green-800';
        const chip = (
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${tone}`}>
            {action.ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
            {actionLabel(action)}
          </span>
        );
        return (
          <li key={`${action.path}-${i}`}>
            {href ? (
              <Link href={href} onClick={onNavigate} className="underline-offset-2 hover:underline">
                {chip}
              </Link>
            ) : (
              chip
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ApprovalCard({
  item,
  onApprove,
  onDismiss,
}: {
  item: PendingItem;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const details = item.body ?? item.query;
  return (
    <div className="mt-2 rounded-2xl border border-warning/30 bg-warning-subtle/80 p-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-warning">
        <ShieldAlert className="h-3.5 w-3.5" />
        Needs your approval
      </p>
      <p className="mt-1 break-all font-mono text-xs text-foreground">
        {item.method} {item.path}
      </p>
      {details !== undefined && (
        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-surface/70 p-2 font-mono text-[11px] text-secondary">
          {JSON.stringify(details, null, 2)}
        </pre>
      )}
      {item.state === 'waiting' ? (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={onApprove}
            className={`btn-gloss rounded-full px-3.5 py-1.5 text-xs font-semibold text-white ${item.method === 'DELETE' ? 'bg-error' : 'bg-primary'}`}
          >
            Approve
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-full px-3.5 py-1.5 text-xs font-semibold text-secondary hover:bg-surface"
          >
            Dismiss
          </button>
        </div>
      ) : (
        <p className="mt-2 text-xs font-medium text-secondary" role="status">
          {item.state === 'running' && 'Running...'}
          {item.state === 'done' && `Done (${item.result?.status})${item.result?.recordNumber ? ` ${item.result.recordNumber}` : ''}`}
          {item.state === 'failed' && `Failed: ${item.error}`}
          {item.state === 'dismissed' && 'Dismissed, nothing was changed'}
        </p>
      )}
    </div>
  );
}

export function ChatPanel() {
  const [isOpen, setIsOpen] = useState(false);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const nextId = useRef(0);
  const conversation = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const settings = useAiSettings({ enabled: isOpen });
  const chat = useAiChat();
  const runAction = useRunAiAction();
  const isThinking = chat.isPending;
  const isConfigured = settings.data?.configured === true;

  const close = useCallback(() => setIsOpen(false), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setIsOpen((open) => !open);
      } else if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (isOpen && isConfigured) inputRef.current?.focus();
  }, [isOpen, isConfigured]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [items, isThinking, isOpen]);

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || isThinking) return;

    const userItem: ChatItem = { id: nextId.current++, role: 'user', content };
    const history = [...items, userItem];
    const startedIn = conversation.current;
    setItems(history);
    setInput('');

    let reply: ChatItem;
    try {
      const data = await chat.mutateAsync(toHistory(history));
      reply = {
        id: nextId.current++,
        role: 'assistant',
        content: data.message,
        actions: data.actions,
        pending: data.pendingActions.map((p) => ({ ...p, state: 'waiting' })),
      };
    } catch (error) {
      reply = { id: nextId.current++, role: 'assistant', content: getErrorMessage(error), isError: true };
    }
    // "New chat" may have been pressed while waiting.
    if (conversation.current === startedIn) setItems((current) => [...current, reply]);
  };

  const updatePending = (id: string, patch: Partial<PendingItem>) =>
    setItems((current) =>
      current.map((item) =>
        item.pending
          ? { ...item, pending: item.pending.map((p) => (p.id === id ? { ...p, ...patch } : p)) }
          : item
      )
    );

  const approve = async (pending: PendingItem) => {
    updatePending(pending.id, { state: 'running' });
    try {
      const result = await runAction.mutateAsync(pending);
      updatePending(pending.id, {
        state: result.ok ? 'done' : 'failed',
        result,
        error: result.error ?? `status ${result.status}`,
      });
    } catch (error) {
      updatePending(pending.id, { state: 'failed', error: getErrorMessage(error) });
    }
  };

  const newChat = () => {
    conversation.current += 1;
    setItems([]);
    chat.reset();
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Open AI assistant"
        title="AI assistant (Ctrl/⌘ + J)"
        className="btn-gloss fixed bottom-6 right-6 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-gradient-accent text-white shadow-glow transition-transform duration-200 ease-spring hover:scale-105 active:scale-95"
      >
        <Sparkles className="h-6 w-6" />
      </button>
    );
  }

  return (
    <section
      role="dialog"
      aria-label="AI assistant"
      className="glass-strong animate-panel fixed inset-2 z-50 flex flex-col overflow-hidden rounded-[28px] sm:inset-y-3 sm:left-auto sm:right-3 sm:w-[420px]"
    >
      <header className="flex items-center gap-3 border-b border-glass-border px-4 py-3">
        <span className="btn-gloss flex h-9 w-9 items-center justify-center rounded-2xl bg-gradient-accent text-white">
          <Sparkles className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">Assistant</h2>
          <p className="truncate text-xs text-muted">
            {settings.data?.configured ? `${settings.data.provider} · ${settings.data.model}` : 'Bring your own API key'}
          </p>
        </div>
        <button type="button" onClick={newChat} aria-label="New chat" className="rounded-full p-2 text-muted hover:bg-gray-100 hover:text-foreground">
          <SquarePen className="h-4 w-4" />
        </button>
        <Link href="/ai-settings" onClick={close} aria-label="AI settings" className="rounded-full p-2 text-muted hover:bg-gray-100 hover:text-foreground">
          <Settings2 className="h-4 w-4" />
        </Link>
        <button type="button" onClick={close} aria-label="Close assistant" className="rounded-full p-2 text-muted hover:bg-gray-100 hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {settings.isError && (
          <p className="rounded-2xl bg-error-subtle p-3 text-sm text-red-600">{getErrorMessage(settings.error)}</p>
        )}

        {settings.data && !settings.data.configured && (
          <div className="rounded-3xl border border-glass-border bg-surface/70 p-5 text-center">
            <p className="text-sm font-semibold text-foreground">Connect your AI provider</p>
            <p className="mt-1 text-sm text-secondary">
              Add an Anthropic, OpenAI or OpenRouter API key to start chatting.
            </p>
            <Link
              href="/ai-settings"
              onClick={close}
              className="btn-gloss mt-3 inline-block rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg"
            >
              Set up assistant
            </Link>
          </div>
        )}

        {isConfigured && items.length === 0 && (
          <div className="space-y-2">
            <p className="text-sm text-secondary">
              Ask for information, or ask me to create and update records. I work with your permissions.
            </p>
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => void send(suggestion)}
                className="block w-full rounded-2xl border border-border bg-surface/70 px-3.5 py-2.5 text-left text-sm text-foreground transition-transform duration-200 ease-spring hover:-translate-y-0.5 hover:bg-surface"
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}

        {items.map((item) =>
          item.role === 'user' ? (
            <div key={item.id} className="animate-in flex justify-end">
              <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg bg-gradient-accent px-4 py-2.5 text-sm text-white">
                {item.content}
              </p>
            </div>
          ) : (
            <div key={item.id} className="animate-in max-w-[92%]">
              <p
                className={`whitespace-pre-wrap break-words rounded-3xl rounded-bl-lg border px-4 py-2.5 text-sm ${
                  item.isError
                    ? 'border-error/20 bg-red-100 text-red-800'
                    : 'border-border bg-surface/85 text-foreground'
                }`}
              >
                {item.content}
              </p>
              {!!item.actions?.length && <ActionChips actions={item.actions} onNavigate={close} />}
              {item.pending?.map((pending) => (
                <ApprovalCard
                  key={pending.id}
                  item={pending}
                  onApprove={() => void approve(pending)}
                  onDismiss={() => updatePending(pending.id, { state: 'dismissed' })}
                />
              ))}
            </div>
          )
        )}

        {isThinking && (
          <div role="status" aria-label="Assistant is working" className="flex w-fit gap-1.5 rounded-3xl bg-surface/85 px-4 py-3.5">
            {[0, 150, 300].map((delay) => (
              <span key={delay} className="h-2 w-2 animate-bounce rounded-full bg-primary" style={{ animationDelay: `${delay}ms` }} />
            ))}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        className="border-t border-glass-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <div className="flex items-end gap-2 rounded-3xl border border-glass-border bg-surface/90 p-1.5 pl-4 focus-within:ring-2 focus-within:ring-primary/30">
          <textarea
            ref={inputRef}
            rows={Math.min(5, input.split('\n').length)}
            value={input}
            disabled={!isConfigured}
            maxLength={20000}
            aria-label="Message the assistant"
            placeholder={isConfigured ? 'Ask or tell me what to do...' : 'Add an API key to start'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input);
              }
            }}
            className="chat-input min-h-[36px] flex-1 resize-none bg-transparent py-2 text-sm text-foreground placeholder:text-muted focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Send message"
            disabled={!isConfigured || isThinking || !input.trim()}
            className="btn-gloss flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-primary text-white transition-transform duration-150 active:scale-90 disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
      </form>
    </section>
  );
}
