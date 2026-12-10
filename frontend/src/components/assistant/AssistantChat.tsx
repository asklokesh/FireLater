'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Check, Loader2, RotateCcw, Settings2, ShieldCheck, Sparkles, Square, SquarePen, X } from 'lucide-react';
import { aiApi, type ChatMessage, type PendingAction, type ToolCall } from '@/lib/ai';
import { getAiKey, isAiKeyRemembered, saveAiKey, type AiProvider } from '@/lib/aiKeys';
import { getErrorMessage } from '@/lib/errorMessages';
import { useAssistantStore } from '@/stores/assistant';
import { useAuthStore } from '@/stores/auth';

const PROVIDERS: Array<{ id: AiProvider; label: string; placeholder: string }> = [
  { id: 'anthropic', label: 'Anthropic', placeholder: 'sk-ant-…' },
  { id: 'openai', label: 'OpenAI', placeholder: 'sk-…' },
  { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-…' },
];

const SUGGESTIONS = [
  'Show my open critical incidents',
  'Who is on call right now?',
  'Create an incident: email delivery is delayed, high priority',
  'List changes waiting for approval',
];

const fieldClass =
  'w-full px-3 py-2 rounded-xl bg-surface border border-border text-sm text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary';

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="p-2 rounded-full text-muted hover:text-foreground hover:bg-surface-hover transition-colors duration-150"
    >
      {children}
    </button>
  );
}

function Settings({ userId, onSaved }: { userId: string; onSaved: () => void }) {
  const { provider, models, setProvider, setModel } = useAssistantStore();
  const [key, setKey] = useState(() => getAiKey(userId, provider));
  const [remember, setRemember] = useState(() => isAiKeyRemembered(userId, provider));
  const [available, setAvailable] = useState<Array<{ id: string; name: string }>>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);

  const choose = (next: AiProvider) => {
    setProvider(next);
    setKey(getAiKey(userId, next));
    setRemember(isAiKeyRemembered(userId, next));
    setAvailable([]);
    setStatus('');
  };

  const loadModels = async () => {
    setLoading(true);
    setStatus('');
    try {
      const list = await aiApi.models(provider, key.trim());
      setAvailable(list);
      setStatus(`Key accepted. ${list.length} models available.`);
    } catch (error) {
      setStatus(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  return (
    <form
      className="space-y-3 p-4 border-b border-border"
      onSubmit={(e) => {
        e.preventDefault();
        saveAiKey(userId, provider, key.trim(), remember);
        onSaved();
      }}
    >
      <div role="radiogroup" aria-label="AI provider" className="grid grid-cols-3 gap-1 p-1 rounded-full bg-surface-hover">
        {PROVIDERS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={provider === p.id}
            onClick={() => choose(p.id)}
            className={`rounded-full py-1.5 text-sm font-medium transition-all duration-200 ${
              provider === p.id ? 'bg-surface text-foreground shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <label className="block text-sm font-medium text-secondary">
        API key
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={PROVIDERS.find((p) => p.id === provider)?.placeholder}
          className={`${fieldClass} mt-1`}
        />
      </label>
      <label className="block text-sm font-medium text-secondary">
        Model
        <span className="flex gap-2 mt-1">
          <input
            list="assistant-models"
            value={models[provider]}
            onChange={(e) => setModel(e.target.value.trim())}
            className={fieldClass}
          />
          <button
            type="button"
            onClick={loadModels}
            disabled={!key.trim() || loading}
            className="shrink-0 px-3 rounded-xl border border-border text-sm font-medium text-primary hover:bg-primary-subtle disabled:opacity-40"
          >
            {loading ? 'Loading…' : 'Load models'}
          </button>
        </span>
        <datalist id="assistant-models">
          {available.map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </datalist>
      </label>
      {status && <p role="status" className="text-xs text-secondary">{status}</p>}
      <label className="flex items-center gap-2 text-sm text-secondary">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember this key on this device
      </label>
      <p className="text-xs text-muted">
        Your key stays in this browser and is passed to the provider through FireLater without being stored there.
        What you ask, and the records the assistant reads to answer, are sent to the provider you choose.
      </p>
      <button type="submit" className="w-full py-2 rounded-full bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover">
        Save
      </button>
    </form>
  );
}

function toolLabel(call: ToolCall): string {
  if (call.name === 'find_endpoints') return `Looked up: ${String(call.input.query ?? '')}`;
  return `${String(call.input.method ?? '').toUpperCase()} ${String(call.input.path ?? '')}`;
}

function ToolChip({ call, result, busy }: { call: ToolCall; result?: Extract<ChatMessage, { role: 'tool' }>; busy: boolean }) {
  return (
    <details className="max-w-full rounded-2xl border border-border bg-surface/70 text-xs text-secondary">
      <summary className="flex items-center gap-1.5 px-3 py-1.5 cursor-pointer list-none">
        {!result ? (
          busy ? <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" /> : <ShieldCheck className="h-3.5 w-3.5 text-warning shrink-0" />
        ) : result.isError ? (
          <X className="h-3.5 w-3.5 text-error shrink-0" />
        ) : (
          <Check className="h-3.5 w-3.5 text-success shrink-0" />
        )}
        <span className="font-mono truncate">{toolLabel(call)}</span>
      </summary>
      <pre className="px-3 pb-2 max-h-48 overflow-auto whitespace-pre-wrap break-all">
        {result?.content ?? 'Not run yet.'}
      </pre>
    </details>
  );
}

function Approval({ pending, busy, onAnswer }: { pending: PendingAction[]; busy: boolean; onAnswer: (answer: 'approve' | 'reject') => void }) {
  const many = pending.length > 1;
  return (
    <div role="group" aria-label="Changes waiting for your approval" className="rounded-3xl border border-warning/40 bg-warning-subtle p-4 space-y-3">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <ShieldCheck className="h-4 w-4 text-warning" />
        {many ? `Approve these ${pending.length} changes?` : 'Approve this change?'}
      </p>
      {pending.map((action) => (
        <div key={action.id} className="rounded-2xl bg-surface p-3 text-xs">
          <p className="font-mono font-semibold text-foreground break-all">
            {action.method} {action.path}
          </p>
          {(action.query || action.body !== undefined) && (
            <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-secondary">
              {JSON.stringify(action.query ? { query: action.query, body: action.body } : action.body, null, 2)}
            </pre>
          )}
        </div>
      ))}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onAnswer('approve')}
          className="flex-1 py-2 rounded-full bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover disabled:opacity-50"
        >
          {many ? 'Approve all' : 'Approve'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAnswer('reject')}
          className="flex-1 py-2 rounded-full bg-surface border border-border-strong text-sm font-semibold text-foreground hover:bg-surface-hover disabled:opacity-50"
        >
          {many ? 'Reject all' : 'Reject'}
        </button>
      </div>
    </div>
  );
}

export function AssistantChat({ actions }: { actions?: ReactNode }) {
  const userId = useAuthStore((state) => state.user?.id) ?? '';
  const queryClient = useQueryClient();
  const { provider, messages, pending, busy, stopping, error, claim, reset, send, decide, retry, stop } = useAssistantStore();
  const [draft, setDraft] = useState('');
  const [showSettings, setShowSettings] = useState(() => !getAiKey(userId, useAssistantStore.getState().provider));
  const endRef = useRef<HTMLDivElement>(null);

  // before paint, so another user's conversation is never shown
  useLayoutEffect(() => claim(userId), [claim, userId]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, pending, busy]);

  // anything on screen may be stale after the assistant changed data
  const onChanged = useCallback(() => {
    void queryClient.invalidateQueries();
  }, [queryClient]);

  const withKey = (run: (apiKey: string) => void) => {
    const apiKey = getAiKey(userId, provider);
    if (!apiKey) setShowSettings(true);
    else run(apiKey);
  };

  const submit = (text: string) => {
    if (!text.trim() || busy) return;
    withKey((apiKey) => {
      setDraft('');
      void send(text, apiKey, onChanged);
    });
  };

  const results = new Map(messages.flatMap((m) => (m.role === 'tool' ? [[m.toolCallId, m] as const] : [])));
  const last = messages[messages.length - 1];
  const canRetry = !!error && !busy && !pending.length && !!last && (last.role !== 'assistant' || !!last.toolCalls?.length);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
        <span className="assistant-orb h-8 w-8 rounded-full flex items-center justify-center text-white">
          <Sparkles className="h-4 w-4" />
        </span>
        <h2 className="flex-1 text-sm font-semibold text-foreground">Assistant</h2>
        <IconButton label="New chat" onClick={reset}>
          <SquarePen className="h-4 w-4" />
        </IconButton>
        <IconButton label="Assistant settings" onClick={() => setShowSettings((v) => !v)}>
          <Settings2 className="h-4 w-4" />
        </IconButton>
        {actions}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {showSettings && <Settings userId={userId} onSaved={() => setShowSettings(false)} />}

        <div className="p-4 space-y-3" aria-live="polite">
          {!messages.length && !showSettings && (
            <div className="py-6 text-center">
              <p className="text-base font-semibold text-foreground">What can I do for you?</p>
              <p className="mt-1 text-sm text-muted">I can look things up and make changes with your permissions.</p>
              <div className="mt-4 flex flex-col gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => submit(s)}
                    className="rounded-2xl border border-border bg-surface/70 px-4 py-2.5 text-sm text-secondary text-left hover:bg-surface hover:text-foreground"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => {
            if (m.role === 'user') {
              return (
                <div key={i} className="flex justify-end animate-in">
                  <p className="assistant-bubble-user max-w-[85%] rounded-3xl rounded-br-lg px-4 py-2 text-sm text-white whitespace-pre-wrap break-words">
                    {m.content}
                  </p>
                </div>
              );
            }
            if (m.role !== 'assistant') return null;
            return (
              <div key={i} className="flex flex-col items-start gap-1.5 animate-in">
                {m.content && (
                  <p className="max-w-[90%] rounded-3xl rounded-bl-lg border border-border bg-surface px-4 py-2 text-sm text-foreground whitespace-pre-wrap break-words shadow-sm">
                    {m.content}
                  </p>
                )}
                {m.toolCalls?.map((call) => (
                  <ToolChip key={call.id} call={call} result={results.get(call.id)} busy={busy} />
                ))}
              </div>
            );
          })}

          {pending.length > 0 && (
            <Approval
              pending={pending}
              busy={busy}
              onAnswer={(answer) => withKey((apiKey) => void decide(answer, apiKey, onChanged))}
            />
          )}

          {busy && (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              {stopping ? 'Stopping after this step…' : 'Working…'}
            </p>
          )}

          {error && (
            <div role="alert" className="rounded-2xl bg-error-subtle px-4 py-3 text-sm text-error">
              {error}
              {canRetry && (
                <button
                  type="button"
                  onClick={() => withKey((apiKey) => void retry(apiKey, onChanged))}
                  className="ml-2 inline-flex items-center gap-1 font-semibold underline"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Retry
                </button>
              )}
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <form
        className="p-3 border-t border-border"
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        <div className="flex items-end gap-2 rounded-3xl border border-border bg-surface p-1.5 pl-4 shadow-sm focus-within:ring-2 focus-within:ring-primary/30">
          <textarea
            aria-label="Message the assistant"
            rows={1}
            maxLength={20000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // isComposing: Enter confirms an IME candidate, it does not send
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit(draft);
              }
            }}
            placeholder="Ask or tell me what to do…"
            className="flex-1 resize-none bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none max-h-32 [field-sizing:content]"
          />
          {busy ? (
            <button type="button" aria-label="Stop" onClick={stop} className="h-9 w-9 shrink-0 rounded-full bg-foreground text-white flex items-center justify-center">
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send"
              disabled={!draft.trim()}
              className="h-9 w-9 shrink-0 rounded-full bg-primary text-primary-fg flex items-center justify-center disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
