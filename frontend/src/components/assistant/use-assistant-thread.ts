'use client';

import { useCallback, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQueryClient } from '@tanstack/react-query';
import { assistantApi, errorText, type ChatReply, type Message, type Proposal, type WorkspaceLink } from './assistant-api';

type ProposalState = 'pending' | 'confirmed' | 'cancelled' | 'expired';
export interface Turn extends Message {
  id: string;
  links?: WorkspaceLink[];
  privateAction?: ChatReply['privateAction'];
  proposal?: Proposal;
  status?: ProposalState;
  local?: boolean;
}

function fromReply(reply: ChatReply): Turn {
  return {
    id: crypto.randomUUID(), role: 'assistant', content: reply.message,
    privateAction: reply.privateAction, proposal: reply.proposal, links: reply.links, status: reply.proposal ? 'pending' : undefined,
  };
}

export function contextForChat(turns: Turn[], message: string): Message[] {
  const context: Message[] = [{ role: 'user', content: message }];
  let length = message.length;
  for (let i = turns.length - 1; i >= 0 && context.length < 16; i--) {
    if (turns[i].local) continue;
    const content = turns[i].content.slice(0, 4000);
    if (length + content.length > 24000) break;
    context.unshift({ role: turns[i].role, content });
    length += content.length;
  }
  while (context[0]?.role === 'assistant') context.shift();
  return context;
}

export function useAssistantThread() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const queryClient = useQueryClient();
  const pending = turns.find(turn => turn.status === 'pending')?.proposal;

  async function send(content: string, pathname: string) {
    if (lock.current || pending) return false;
    const user: Turn = { id: crypto.randomUUID(), role: 'user', content };
    lock.current = true;
    setBusy(true);
    setError('');
    setTurns(previous => [...previous, user]);
    try {
      const reply = fromReply(await assistantApi.chat(contextForChat(turns, content), pathname));
      setTurns(previous => [...previous, reply]);
      return true;
    } catch (err) {
      setTurns(previous => previous.filter(turn => turn.id !== user.id));
      setError(errorText(err));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const mark = useCallback((id: string, status: ProposalState) => {
    setTurns(previous => previous.map(turn => turn.proposal?.id === id ? { ...turn, status } : turn));
  }, []);

  async function resolve(proposal: Proposal, decision: 'confirm' | 'cancel') {
    if (lock.current || pending?.id !== proposal.id) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = fromReply(await assistantApi.resolveProposal(proposal.id, decision));
      mark(proposal.id, decision === 'confirm' ? 'confirmed' : 'cancelled');
      setTurns(previous => [...previous, reply]);
      if (decision === 'confirm') void queryClient.invalidateQueries();
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409) mark(proposal.id, 'expired');
      setError(errorText(err));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function localReply(input: string, content: string, link?: WorkspaceLink) {
    setError('');
    setTurns(previous => [...previous,
      { id: crypto.randomUUID(), role: 'user', content: input, local: true },
      { id: crypto.randomUUID(), role: 'assistant', content, local: true, links: link ? [link] : undefined },
    ]);
  }

  function reset() {
    setTurns([]);
    setError('');
  }

  return { turns, busy, pending, error, send, resolve, mark, reset, localReply };
}
