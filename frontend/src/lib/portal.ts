import type { Translator } from '@/i18n/types';
import { activeTranslator } from '@/i18n/active';
import { api, type PaginatedResponse } from './api';

export type TicketType = 'issue' | 'request';

export interface PortalItem {
  type: TicketType;
  id: string;
  number: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

/** True when `requester` is the only role the account has; the server applies the same rule. */
export function isPortalUser(user: { roles?: string[] } | null | undefined) {
  const roles = user?.roles ?? [];
  return roles.length > 0 && roles.every((role) => role === 'requester');
}

export function homeFor(user: { roles?: string[] } | null | undefined) {
  return isPortalUser(user) ? '/portal' : '/dashboard';
}

// Message keys under portal.status.
const PLAIN_STATUS: Record<TicketType, Record<string, string>> = {
  issue: {
    new: 'issueNew',
    assigned: 'issueAssigned',
    in_progress: 'issueInProgress',
    pending: 'issuePending',
    resolved: 'issueResolved',
    closed: 'issueClosed',
    cancelled: 'issueCancelled',
  },
  request: {
    submitted: 'requestSubmitted',
    pending_approval: 'requestPendingApproval',
    approved: 'requestApproved',
    in_progress: 'requestInProgress',
    completed: 'requestCompleted',
    rejected: 'requestRejected',
    cancelled: 'requestCancelled',
  },
};

export function plainStatus(type: TicketType, status: string, t: Translator = activeTranslator('portal.status')) {
  const key = PLAIN_STATUS[type][status];
  return key ? t(key) : status.replace(/_/g, ' ');
}

export const CLOSED_STATUSES: Record<TicketType, string[]> = {
  issue: ['resolved', 'closed', 'cancelled'],
  request: ['completed', 'cancelled', 'rejected'],
};

export const ticketPath = (type: TicketType, id: string) => `/${type}s/${id}`;

export async function listMyItems(params: { state: 'open' | 'closed'; q?: string; page?: number; perPage?: number }) {
  const response = await api.get<PaginatedResponse<PortalItem>>('/v1/portal/items', {
    params: { state: params.state, q: params.q || undefined, page: params.page, per_page: params.perPage },
  });
  return response.data;
}

export async function uploadFiles(type: TicketType, id: string, files: File[]) {
  const failed: File[] = [];
  for (const file of files) {
    const data = new FormData();
    data.append('file', file);
    try {
      await api.post(`/v1/attachments/${type}/${id}`, data, { headers: { 'Content-Type': undefined } });
    } catch {
      failed.push(file);
    }
  }
  return failed;
}
