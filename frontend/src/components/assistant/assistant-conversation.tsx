'use client';

import { Fragment, useEffect, useRef } from 'react';
import { ArrowRight, ArrowUpRight, Check, CircleDot, CornerDownRight, KeyRound, LoaderCircle, ShieldCheck, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { ProviderSettings, Proposal } from './assistant-api';
import type { Turn } from './use-assistant-thread';
import { allowedDestination } from './workspace-navigation';
import s from './workspace-assistant.module.css';

const starters = [
  { text: 'Summarize open issues', icon: CircleDot },
  { text: 'Open my approvals', icon: CornerDownRight },
  { text: 'Show page controls', icon: SlidersHorizontal },
  { text: 'Browse private actions', icon: ShieldCheck },
];

function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**')
      ? <strong key={i}>{part.slice(2, -2)}</strong>
      : part.startsWith('`') && part.endsWith('`')
        ? <code key={i}>{part.slice(1, -1)}</code> : <Fragment key={i}>{part}</Fragment>
  );
}

function ActionReview({ turn, busy, resolve }: {
  turn: Turn; busy: boolean; resolve: (proposal: Proposal, decision: 'confirm' | 'cancel') => void;
}) {
  const proposal = turn.proposal!;
  return (
    <section className={s.review} aria-label="Proposed workspace action">
      <h4><ShieldCheck size={16} /> {turn.status === 'pending' ? 'Review action' : 'Workspace action'}</h4>
      <div className={s.endpoint}><b>{proposal.method}</b> <code>{proposal.path}</code></div>
      {proposal.body && Object.keys(proposal.body).length > 0 &&
        <pre className={s.payload} tabIndex={0} aria-label="Proposed changes">{JSON.stringify(proposal.body, null, 2)}</pre>}
      {turn.status === 'pending' ? <>
        <p className={s.expiry}>Review by {new Date(proposal.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
        <div className={s.buttons}>
          <button type="button" className={s.primary} disabled={busy} onClick={() => resolve(proposal, 'confirm')}>
            <Check size={14} /> Confirm action
          </button>
          <button type="button" className={s.quiet} disabled={busy} onClick={() => resolve(proposal, 'cancel')}>Cancel</button>
        </div>
      </> : <p className={s.outcome}>{turn.status === 'confirmed' ? 'Confirmation sent' : turn.status === 'cancelled' ? 'Cancelled' : 'Closed or expired'}</p>}
    </section>
  );
}

interface Props {
  turns: Turn[];
  settings?: ProviderSettings;
  busy: boolean;
  isAdmin: boolean;
  error: string;
  openSettings: () => void;
  choose: (prompt: string) => void;
  openPrivate: (operation: string) => void;
  openLink: (href: string) => void;
  resolve: (proposal: Proposal, decision: 'confirm' | 'cancel') => void;
}

export function Conversation({ turns, settings, busy, isAdmin, error, openSettings, choose, openLink, openPrivate, resolve }: Props) {
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (area.current) area.current.scrollTop = area.current.scrollHeight;
  }, [turns, busy, error]);
  return (
    <div className={s.body} ref={area}>
      {turns.length === 0 && <div className={s.welcome}>
        <div className={s.introMark}><Sparkles size={24} strokeWidth={1.6} /></div>
        <h3>How can I help?</h3>
        <p>Find records, open a workspace page, or prepare a change for review.</p>
        {settings && !settings.activeProvider && <button className={s.connectCard} onClick={openSettings}>
          <KeyRound size={17} />
          <span><strong>Connect an AI provider</strong><small>Use your OpenAI, Claude, or OpenRouter key.</small></span>
          <ArrowRight size={15} />
        </button>}
        <div className={s.starters}>{starters.map(({ text, icon: Icon }) =>
          <button type="button" key={text} onClick={() => choose(text)}>
            <Icon size={15} /> {text} <ArrowUpRight size={13} />
          </button>
        )}</div>
      </div>}
      <div role="log" aria-label="Conversation" aria-live="polite" className={s.thread}>
        {turns.map(turn => <div key={turn.id} className={turn.role === 'user' ? s.userTurn : s.botTurn}>
          <span className={s.speaker}>{turn.role === 'user' ? 'You' : 'FireLater'}</span>
          <div className={s.bubble}>{turn.role === 'user' ? turn.content : inline(turn.content)}</div>
          {turn.links?.filter(link => allowedDestination(link.href, isAdmin)).map(link =>
            <button type="button" key={link.href} className={s.resultLink} onClick={() => openLink(link.href)}>
              {link.label} <ArrowUpRight size={14} />
            </button>)}
          {turn.privateAction && <button type="button" className={s.resultLink} disabled={busy} onClick={() => openPrivate(turn.privateAction!.operation)}>
            <ShieldCheck size={15} /> {turn.privateAction.title}
          </button>}
          {turn.proposal && <ActionReview {...{ turn, busy, resolve }} />}
        </div>)}
        {busy && <p role="status" className={s.activity}><LoaderCircle size={14} className={s.spin} /> Working…</p>}
      </div>
      {error && <p role="alert" className={s.error}>{error}</p>}
    </div>
  );
}
