import { api } from '@/lib/api';

// Plain requests rather than query hooks: a suggestion lookup is cancelled and
// replaced on every pause in typing, and none of it is worth caching.

export type SuggestionSource = 'issue_form' | 'portal';

export interface SuggestedArticle {
  id: string;
  title: string;
  summary?: string | null;
}

export interface KnowledgeReport {
  from: string;
  to: string;
  deflections: { total: number; users: number; byArticle: { id: string; title: string; count: number }[] };
  mostLinked: { id: string; title: string; issues: number; problems: number }[];
  zeroResultSearches: { total: number; queries: { query: string; count: number; lastSearchedAt: string }[] };
}

export type TicketKind = 'issue' | 'problem';

export const knowledgeAssistApi = {
  async suggest(
    params: { title: string; description?: string; category?: string; source: SuggestionSource },
    signal: AbortSignal
  ): Promise<SuggestedArticle[]> {
    const response = await api.get('/v1/kb/suggest', { params, signal, timeout: 4000 });
    return response.data?.data ?? [];
  },
  deflect: (articleId: string, searchText: string, source: SuggestionSource) =>
    api.post(`/v1/kb/${articleId}/deflect`, { searchText, source }),
  async forTicket(kind: TicketKind, id: string): Promise<SuggestedArticle[]> {
    const response = await api.get(`/v1/kb/${kind}/${id}/suggestions`, { timeout: 4000 });
    return response.data?.data ?? [];
  },
  link: (articleId: string, kind: TicketKind, id: string) =>
    api.post(`/v1/kb/${articleId}/link`, kind === 'issue' ? { issueId: id } : { problemId: id }),
  linkAndReply: (articleId: string, issueId: string) => api.post(`/v1/kb/${articleId}/link-and-reply`, { issueId }),
  unlink: (articleId: string, kind: TicketKind, id: string) => api.delete(`/v1/kb/${articleId}/link/${kind}/${id}`),
  async report(from: string, to: string): Promise<KnowledgeReport> {
    const response = await api.get('/v1/kb/report', { params: { from, to } });
    return response.data;
  },
};
