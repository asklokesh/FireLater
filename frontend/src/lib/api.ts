import { shouldRetryHttp, httpRetryDelay, parseApiError } from './errorMessages';
import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig } from 'axios';

import { apiOrigin } from './api-origin';

const API_URL = apiOrigin();

// Create axios instance
export const api: AxiosInstance = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
});

// Token storage
let accessToken: string | null = null;
let csrfToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
  if (token) {
    localStorage.setItem('accessToken', token);
  } else {
    localStorage.removeItem('accessToken');
  }
}

export function getAccessToken(): string | null {
  if (!accessToken && typeof window !== 'undefined') {
    accessToken = localStorage.getItem('accessToken');
  }
  return accessToken;
}

// CSRF token management
export async function fetchCsrfToken(): Promise<string> {
  try {
    const response = await axios.get(`${API_URL}/csrf-token`, { withCredentials: true });
    csrfToken = response.data.csrfToken;
    return csrfToken || '';
  } catch (error) {
    console.error('[FireLater] Failed to fetch CSRF token:', error);
    return '';
  }
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

// Request interceptor to add auth header and CSRF token
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    const token = getAccessToken();
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    // Add CSRF token for state-changing operations
    const isStateChanging = config.method && ['post', 'put', 'patch', 'delete'].includes(config.method.toLowerCase());
    if (isStateChanging && config.headers) {
      // Fetch CSRF token if not already available
      let csrf = getCsrfToken();
      if (!csrf) {
        csrf = await fetchCsrfToken();
      }
      if (csrf) {
        config.headers['x-csrf-token'] = csrf;
      }
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// Helper to get stored tenant slug
export function getTenantSlug(): string | null {
  if (typeof window !== 'undefined') {
    return localStorage.getItem('tenantSlug');
  }
  return null;
}

export function setTenantSlug(tenant: string | null) {
  if (typeof window !== 'undefined') {
    if (tenant) {
      localStorage.setItem('tenantSlug', tenant);
    } else {
      localStorage.removeItem('tenantSlug');
    }
  }
}

// Simultaneous requests share one cookie rotation for the current session.
let rotation: { tenant: string; token: string | null; promise: Promise<string> } | null = null;
function renewSession(tenant: string, token: string | null) {
  if (!rotation || rotation.tenant !== tenant || rotation.token !== token) {
    const promise = axios.post(`${API_URL}/v1/auth/refresh`, { tenant }, { withCredentials: true })
      .then(response => {
        if (getTenantSlug() !== tenant || getAccessToken() !== token) throw new Error('The session changed.');
        setAccessToken(response.data.accessToken);
        return response.data.accessToken as string;
      })
      .finally(() => { if (rotation?.promise === promise) rotation = null; });
    rotation = { tenant, token, promise };
  }
  return rotation.promise;
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && originalRequest && !originalRequest.headers['X-Retry']
      && !originalRequest.url?.startsWith('/v1/auth/login') && !originalRequest.url?.startsWith('/v1/auth/register') && !originalRequest.url?.startsWith('/v1/auth/logout')) {
      const tenant = getTenantSlug();
      const token = getAccessToken();
      if (tenant) {
        try {
          // Another request may have already refreshed while this response was in flight.
          const stale = originalRequest.headers.Authorization && originalRequest.headers.Authorization !== `Bearer ${token}`;
          const renewed = stale && token ? token : await renewSession(tenant, token);
          originalRequest.headers['X-Retry'] = 'true';
          originalRequest.headers.Authorization = `Bearer ${renewed}`;
          return api(originalRequest);
        } catch (refreshError) {
          const status = (refreshError as AxiosError)?.response?.status;
          if ((status === 401 || status === 400 || status === 403) && getTenantSlug() === tenant && getAccessToken() === token) {
            setAccessToken(null);
            setTenantSlug(null);
            window.dispatchEvent(new Event('firelater:session-expired'));
          }
          return Promise.reject(refreshError);
        }
      }
    }

    // Transient failures of idempotent requests are replayed automatically
    if (originalRequest) {
      const attempt = Number((originalRequest as { _retryCount?: number })._retryCount ?? 0);
      if (shouldRetryHttp(originalRequest, error, attempt)) {
        (originalRequest as { _retryCount?: number })._retryCount = attempt + 1;
        await new Promise((resolve) => setTimeout(resolve, httpRetryDelay(attempt)));
        return api(originalRequest);
      }
    }

    return Promise.reject(error);
  }
);

/**
 * Report a frontend render error to the backend error tracking endpoint (fire and forget).
 * Skipped when signed out: the endpoint requires a session, and a 401 would start the
 * refresh and login redirect of the response interceptor.
 */
export function reportClientError(error: unknown, componentStack?: string): void {
  try {
    if (!getAccessToken()) return;
    const e = error instanceof Error ? error : new Error(String(error));
    const info = parseApiError(error);
    void api
      .post('/v1/client-errors', {
        message: e.message.slice(0, 2000),
        stack: e.stack?.slice(0, 10000),
        componentStack: componentStack?.slice(0, 10000),
        code: info.code === 'UNKNOWN' ? undefined : info.code,
        url: typeof window !== 'undefined' ? window.location.pathname : undefined,
      })
      .catch(() => {});
  } catch {
    // reporting must never throw
  }
}

// API Types
export interface ApiError {
  statusCode: number;
  error: string;
  /** Stable machine-readable code, see docs/ERROR_HANDLING.md */
  code?: string;
  message: string;
  /** Friendly message safe to show to end users */
  userMessage?: string;
  retryable?: boolean;
  requestId?: string;
  details?: Record<string, string[]>;
}

export { parseApiError, getErrorMessage } from './errorMessages';

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Auth API
export const authApi = {
  login: async (tenant: string, email: string, password: string) => {
    const response = await api.post('/v1/auth/login', { tenant, email, password });
    return response.data;
  },

  register: async (data: {
    tenantName: string;
    tenantSlug: string;
    adminName: string;
    adminEmail: string;
    adminPassword: string;
  }) => {
    const response = await api.post('/v1/auth/register', data);
    return response.data;
  },

  logout: async () => {
    try {
      await api.post('/v1/auth/logout');
    } catch {
      // Ignore logout errors - server uses httpOnly cookie
    }
    setAccessToken(null);
    localStorage.removeItem('tenantSlug');
  },

  me: async () => {
    const response = await api.get('/v1/auth/me');
    return response.data;
  },

  changePassword: async (oldPassword: string, newPassword: string) => {
    const response = await api.put('/v1/auth/password', { oldPassword, newPassword });
    return response.data;
  },

  forgotPassword: async (tenant: string, email: string) => {
    const response = await api.post('/v1/auth/forgot-password', { tenant, email });
    return response.data;
  },

  resetPassword: async (tenant: string, token: string, newPassword: string) => {
    const response = await api.post('/v1/auth/reset-password', { tenant, token, newPassword });
    return response.data;
  },

  verifyEmail: async (tenant: string, token: string) => {
    const response = await api.post('/v1/auth/verify-email', { tenant, token });
    return response.data;
  },

  resendVerification: async (tenant: string, email: string) => {
    const response = await api.post('/v1/auth/resend-verification', { tenant, email });
    return response.data;
  },
};

// Issues API
export const issuesApi = {
  list: async (params?: { page?: number; limit?: number; state?: string; status?: string; priority?: string; search?: string; assignedTo?: string; applicationId?: string; activeOnly?: boolean }) => {
    const { limit, assignedTo, applicationId, activeOnly, state, ...filters } = params ?? {};
    const response = await api.get('/v1/issues', {
      params: { ...filters, status: filters.status ?? state, per_page: limit, assigned_to: assignedTo, application_id: applicationId, active_only: activeOnly },
    });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/issues/${id}`);
    return response.data;
  },

  create: async (data: {
    title: string;
    description?: string;
    priority?: 'critical' | 'high' | 'medium' | 'low';
    severity?: 'S1' | 'S2' | 'S3' | 'S4';
    impact?: 'widespread' | 'significant' | 'moderate' | 'minor';
    urgency?: 'immediate' | 'high' | 'medium' | 'low';
    applicationId?: string;
    assignedTo?: string;
    assignedGroup?: string;
  }) => {
    const response = await api.post('/v1/issues', data);
    return response.data;
  },

  update: async (id: string, data: Partial<{
    title: string;
    description: string;
    priority: 'critical' | 'high' | 'medium' | 'low';
    severity: 'S1' | 'S2' | 'S3' | 'S4' | null;
    assignedTo: string | null;
    assignedGroup: string | null;
    applicationId: string | null;
    expectedVersion: string;
  }>) => {
    const response = await api.put(`/v1/issues/${id}`, data);
    return response.data;
  },

  escalate: async (id: string, requestKey: string) => {
    const response = await api.post(`/v1/issues/${id}/escalate`, {}, { headers: { 'Idempotency-Key': requestKey } });
    return response.data;
  },

  history: async (id: string): Promise<Array<{
    id: string; changed_by_name: string | null; reason: string | null; from_status: string | null; to_status: string; created_at: string;
  }>> => (await api.get(`/v1/issues/${id}/history`)).data.data,

  addComment: async (id: string, content: string, isInternal: boolean = false) => {
    const response = await api.post(`/v1/issues/${id}/comments`, { content, isInternal });
    return response.data;
  },

  changeStatus: async (id: string, status: string, reason?: string) => {
    const response = await api.post(`/v1/issues/${id}/status`, { status, reason });
    return response.data;
  },

  assign: async (id: string, assignedTo?: string, assignedGroup?: string) => {
    const response = await api.post(`/v1/issues/${id}/assign`, { assignedTo, assignedGroup });
    return response.data;
  },

  resolve: async (id: string, resolutionCode: string, resolutionNotes: string) => {
    const response = await api.post(`/v1/issues/${id}/resolve`, { resolutionCode, resolutionNotes });
    return response.data;
  },

  close: async (id: string) => {
    const response = await api.post(`/v1/issues/${id}/close`);
    return response.data;
  },

  reopen: async (id: string) => {
    const response = await api.post(`/v1/issues/${id}/reopen`);
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/issues/${id}`);
  },

  getComments: async (id: string) => {
    const response = await api.get(`/v1/issues/${id}/comments`);
    return response.data;
  },

  // Linked Problem
  getLinkedProblem: async (id: string) => {
    const response = await api.get(`/v1/issues/${id}/problem`);
    return response.data;
  },

  linkToProblem: async (id: string, problemId: string, relationshipType?: string, notes?: string) => {
    const response = await api.post(`/v1/issues/${id}/problem`, { problemId, relationshipType, notes });
    return response.data;
  },

  unlinkFromProblem: async (id: string) => {
    await api.delete(`/v1/issues/${id}/problem`);
  },
};

// Problems API
export const problemsApi = {
  list: async (params?: {
    page?: number;
    limit?: number;
    status?: string;
    priority?: string;
    assignedTo?: string;
    assignedGroup?: string;
    applicationId?: string;
    search?: string;
    isKnownError?: boolean;
    problemType?: string;
  }) => {
    const { limit, assignedTo, assignedGroup, applicationId, isKnownError, problemType, ...filters } = params ?? {};
    const response = await api.get('/v1/problems', {
      params: { ...filters, per_page: limit, assigned_to: assignedTo, assigned_group: assignedGroup,
        application_id: applicationId, is_known_error: isKnownError, problem_type: problemType },
    });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/problems/${id}`);
    return response.data;
  },

  create: async (data: {
    title: string;
    description?: string;
    priority?: 'critical' | 'high' | 'medium' | 'low';
    impact?: 'widespread' | 'significant' | 'moderate' | 'minor';
    urgency?: 'immediate' | 'high' | 'medium' | 'low';
    categoryId?: string;
    problemType?: 'reactive' | 'proactive';
    applicationId?: string;
    assignedTo?: string;
    assignedGroup?: string;
    tags?: string[];
  }) => {
    const response = await api.post('/v1/problems', data);
    return response.data;
  },

  update: async (id: string, data: Partial<{
    title: string;
    description: string;
    priority: 'critical' | 'high' | 'medium' | 'low';
    impact: 'widespread' | 'significant' | 'moderate' | 'minor' | null;
    urgency: 'immediate' | 'high' | 'medium' | 'low' | null;
    categoryId: string;
    assignedTo: string | null;
    assignedGroup: string | null;
    applicationId: string | null;
    rootCause: string;
    workaround: string;
    resolution: string;
    resolutionCode: string;
    tags: string[];
    expectedFields: Record<string, string | null>;
    expectedRca: Record<string, unknown>;
    rcaPatch: Record<string, unknown>;
  }>) => {
    const response = await api.put(`/v1/problems/${id}`, data);
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/problems/${id}`);
  },

  changeStatus: async (id: string, status: string, reason?: string) => {
    const response = await api.put(`/v1/problems/${id}/status`, { status, reason });
    return response.data;
  },

  assign: async (id: string, assigneeId: string) => {
    const response = await api.post(`/v1/problems/${id}/assign`, { assigneeId });
    return response.data;
  },

  getComments: async (id: string) => {
    const response = await api.get(`/v1/problems/${id}/comments`);
    return response.data;
  },

  addComment: async (id: string, content: string, isInternal: boolean = false) => {
    const response = await api.post(`/v1/problems/${id}/comments`, { content, isInternal });
    return response.data;
  },

  getWorklogs: async (id: string) => {
    const response = await api.get(`/v1/problems/${id}/worklogs`);
    return response.data;
  },

  addWorklog: async (id: string, timeSpent: number, description: string, workType?: string) => {
    const response = await api.post(`/v1/problems/${id}/worklogs`, { timeSpent, description, workType });
    return response.data;
  },

  getLinkedIssues: async (id: string) => {
    const response = await api.get(`/v1/problems/${id}/issues`);
    return response.data;
  },

  linkIssue: async (id: string, issueId: string, relationshipType?: string, notes?: string) => {
    const response = await api.post(`/v1/problems/${id}/issues`, { issueId, relationshipType, notes });
    return response.data;
  },

  unlinkIssue: async (id: string, issueId: string) => {
    await api.delete(`/v1/problems/${id}/issues/${issueId}`);
  },

  getHistory: async (id: string) => {
    const response = await api.get(`/v1/problems/${id}/history`);
    return response.data;
  },

  convertToKnownError: async (id: string) => {
    const response = await api.post(`/v1/problems/${id}/convert-to-known-error`);
    return response.data;
  },
};

// Changes API
export const changesApi = {
  list: async (params?: { page?: number; limit?: number; status?: string; type?: string; riskLevel?: string; applicationId?: string; activeOnly?: boolean; search?: string; start_date?: string; end_date?: string }, signal?: AbortSignal) => {
    const { limit, riskLevel, applicationId, activeOnly, ...filters } = params ?? {};
    const response = await api.get('/v1/changes', {
      params: { ...filters, per_page: limit, risk_level: riskLevel, application_id: applicationId, active_only: activeOnly }, signal,
    });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/changes/${id}`);
    return response.data;
  },

  create: async (data: {
    title: string;
    description?: string;
    justification?: string;
    type?: 'standard' | 'normal' | 'emergency';
    riskLevel?: 'low' | 'medium' | 'high' | 'critical';
    impact?: 'none' | 'minor' | 'moderate' | 'significant' | 'major';
    applicationId?: string;
    assignedGroup?: string;
    implementerId?: string;
    plannedStart?: string;
    plannedEnd?: string;
    implementationPlan?: string;
    rollbackPlan?: string;
    testPlan?: string;
  }) => {
    const response = await api.post('/v1/changes', data);
    return response.data;
  },

  update: async (id: string, data: Partial<{
    expectedRevision: string;
        title: string;
    description: string;
    justification: string;
    type: 'standard' | 'normal' | 'emergency';
    riskLevel: 'low' | 'medium' | 'high' | 'critical';
    impact: 'none' | 'minor' | 'moderate' | 'significant' | 'major' | null;
    applicationId: string | null;
    assignedGroup: string | null;
    implementerId: string | null;
    plannedStart: string | null;
    plannedEnd: string | null;
    implementationPlan: string;
    rollbackPlan: string;
    testPlan: string;
  }>) => {
    const response = await api.put(`/v1/changes/${id}`, data);
    return response.data;
  },

  submit: async (id: string) => {
    const response = await api.post(`/v1/changes/${id}/submit`);
    return response.data;
  },

  approve: async (id: string, comments?: string) => {
    const response = await api.post(`/v1/changes/${id}/approve`, { comments });
    return response.data;
  },

  reject: async (id: string, reason: string) => {
    const response = await api.post(`/v1/changes/${id}/reject`, { reason });
    return response.data;
  },

  schedule: async (id: string, plannedStart?: string, plannedEnd?: string) => {
    const response = await api.post(`/v1/changes/${id}/schedule`, { plannedStart, plannedEnd });
    return response.data;
  },

  start: async (id: string) => {
    const response = await api.post(`/v1/changes/${id}/start`);
    return response.data;
  },

  complete: async (id: string, outcomeNotes?: string) => {
    const response = await api.post(`/v1/changes/${id}/complete`, { outcomeNotes });
    return response.data;
  },

  fail: async (id: string, outcomeNotes: string) => {
    const response = await api.post(`/v1/changes/${id}/fail`, { outcomeNotes });
    return response.data;
  },

  rollback: async (id: string, outcomeNotes: string) => {
    const response = await api.post(`/v1/changes/${id}/rollback`, { outcomeNotes });
    return response.data;
  },

  cancel: async (id: string, reason?: string) => {
    const response = await api.delete(`/v1/changes/${id}`, { data: { reason } });
    return response.data;
  },

  getComments: async (id: string) => {
    const response = await api.get(`/v1/changes/${id}/comments`);
    return response.data;
  },

  addComment: async (id: string, content: string, isInternal: boolean = false) => {
    const response = await api.post(`/v1/changes/${id}/comments`, { content, isInternal });
    return response.data;
  },

  getApprovals: async (id: string) => {
    const response = await api.get(`/v1/changes/${id}/approvals`);
    return response.data;
  },

  getHistory: async (id: string) => {
    const response = await api.get(`/v1/changes/${id}/history`);
    return response.data;
  },

  getTasks: async (id: string) => {
    const response = await api.get(`/v1/changes/${id}/tasks`);
    return response.data;
  },
};

// CAB Meetings API
export const cabMeetingsApi = {
  // List/Get meetings
  list: async (params?: {
    page?: number;
    limit?: number;
    status?: 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
    startDate?: string;
    endDate?: string;
  }) => {
    const response = await api.get('/v1/changes/cab-meetings', { params });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${id}`);
    return response.data;
  },

  getUpcoming: async (days?: number) => {
    const response = await api.get('/v1/changes/cab-meetings/upcoming', { params: { days } });
    return response.data;
  },

  // CRUD operations
  create: async (data: {
    title: string;
    description?: string;
    meetingDate: string;
    endDate?: string;
    location?: string;
    meetingLink?: string;
  }) => {
    const {endDate,...fields} = data;
    const response = await api.post('/v1/changes/cab-meetings', {...fields,meetingDate:new Date(data.meetingDate).toISOString(),
      meetingEnd:endDate ? new Date(endDate).toISOString() : undefined});
    return response.data;
  },

  update: async (id: string, data: {
    title?: string;
    description?: string;
    meetingDate?: string;
    endDate?: string;
    location?: string;
    meetingLink?: string;
  }) => {
    const {endDate,...fields} = data;
    const response = await api.put(`/v1/changes/cab-meetings/${id}`, {...fields,
      meetingDate:data.meetingDate ? new Date(data.meetingDate).toISOString() : undefined,
      meetingEnd:endDate ? new Date(endDate).toISOString() : undefined});
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/changes/cab-meetings/${id}`);
  },

  // Meeting status actions
  start: async (id: string) => {
    const response = await api.post(`/v1/changes/cab-meetings/${id}/start`);
    return response.data;
  },

  complete: async (id: string) => {
    const response = await api.post(`/v1/changes/cab-meetings/${id}/complete`);
    return response.data;
  },

  cancel: async (id: string, reason?: string) => {
    const response = await api.post(`/v1/changes/cab-meetings/${id}/cancel`, { reason });
    return response.data;
  },

  // Attendees
  getAttendees: async (meetingId: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${meetingId}/attendees`);
    return response.data;
  },

  addAttendee: async (meetingId: string, data: {
    userId: string;
    role?: 'chair' | 'member' | 'guest';
  }) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/attendees`, data);
    return response.data;
  },

  removeAttendee: async (meetingId: string, attendeeId: string) => {
    await api.delete(`/v1/changes/cab-meetings/${meetingId}/attendees/${attendeeId}`);
  },

  updateAttendeeStatus: async (meetingId: string, attendeeId: string, status: 'pending' | 'accepted' | 'declined' | 'attended') => {
    const response = await api.put(`/v1/changes/cab-meetings/${meetingId}/attendees/${attendeeId}`, { status });
    return response.data;
  },

  // Changes (Agenda Items)
  getChanges: async (meetingId: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${meetingId}/changes`);
    return response.data;
  },

  addChange: async (meetingId: string, changeId: string, order?: number) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/changes`, { changeId, order });
    return response.data;
  },

  removeChange: async (meetingId: string, changeId: string) => {
    await api.delete(`/v1/changes/cab-meetings/${meetingId}/changes/${changeId}`);
  },

  reorderChanges: async (meetingId: string, changeIds: string[]) => {
    const response = await api.put(`/v1/changes/cab-meetings/${meetingId}/changes/reorder`, { changeIds });
    return response.data;
  },

  // Agenda
  generateAgenda: async (meetingId: string) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/generate-agenda`);
    return response.data;
  },

  updateAgenda: async (meetingId: string, agenda: string) => {
    const response = await api.put(`/v1/changes/cab-meetings/${meetingId}/agenda`, { agenda });
    return response.data;
  },

  // Decisions
  recordDecision: async (meetingId: string, data: {
    changeId: string;
    decision: 'approved' | 'rejected' | 'deferred';
    notes?: string;
  }) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/decisions`, data);
    return response.data;
  },

  getDecisions: async (meetingId: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${meetingId}/decisions`);
    return response.data;
  },

  // Action Items
  getActionItems: async (meetingId: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${meetingId}/action-items`);
    return response.data;
  },

  addActionItem: async (meetingId: string, data: {
    description: string;
    assigneeId?: string;
    dueDate?: string;
  }) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/action-items`, data);
    return response.data;
  },

  updateActionItem: async (meetingId: string, itemId: string, data: {
    description?: string;
    assigneeId?: string;
    dueDate?: string;
    status?: 'open' | 'completed';
  }) => {
    const response = await api.put(`/v1/changes/cab-meetings/${meetingId}/action-items/${itemId}`, data);
    return response.data;
  },

  deleteActionItem: async (meetingId: string, itemId: string) => {
    await api.delete(`/v1/changes/cab-meetings/${meetingId}/action-items/${itemId}`);
  },

  // Minutes
  getMinutes: async (meetingId: string) => {
    const response = await api.get(`/v1/changes/cab-meetings/${meetingId}/minutes`);
    return response.data;
  },

  saveMinutes: async (meetingId: string, minutes: string) => {
    const response = await api.put(`/v1/changes/cab-meetings/${meetingId}/minutes`, { minutes });
    return response.data;
  },

  distributeMinutes: async (meetingId: string) => {
    const response = await api.post(`/v1/changes/cab-meetings/${meetingId}/distribute-minutes`);
    return response.data;
  },
};

// Applications API
export const applicationsApi = {
  list: async (params?: { page?: number; limit?: number; per_page?: number; tier?: string; status?: string; lifecycle_stage?: string; search?: string }) => {
    const response = await api.get('/v1/applications', { params });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/applications/${id}`);
    return response.data;
  },

  create: async (data: {
    name: string;
    tier: 'P1' | 'P2' | 'P3' | 'P4';
    description?: string;
    status?: 'active' | 'inactive' | 'deprecated';
    lifecycleStage?: 'development' | 'staging' | 'production' | 'sunset';
    ownerUserId?: string;
    ownerGroupId?: string;
    supportGroupId?: string;
    businessUnit?: string;
    criticality?: 'mission_critical' | 'business_critical' | 'business_operational' | 'administrative';
    tags?: string[];
    metadata?: Record<string, unknown>;
  }) => {
    const response = await api.post('/v1/applications', data);
    return response.data;
  },

  update: async (id: string, data: Partial<{
    name: string;
    tier: 'P1' | 'P2' | 'P3' | 'P4';
    description: string;
    status: 'active' | 'inactive' | 'deprecated';
    lifecycleStage: 'development' | 'staging' | 'production' | 'sunset';
    ownerUserId: string | null;
    ownerGroupId: string;
    supportGroupId: string | null;
    businessUnit: string;
    criticality: 'mission_critical' | 'business_critical' | 'business_operational' | 'administrative';
    tags: string[];
    expectedRevision: string;
    metadataPatch: Record<string, unknown>;
    metadata: Record<string, unknown>;
  }>) => {
    const response = await api.put(`/v1/applications/${id}`, data);
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/applications/${id}`);
  },

  getHealth: async (id: string) => {
    const response = await api.get(`/v1/applications/${id}/health`);
    return response.data;
  },
};

// Catalog approval plan and fulfillment tasks
export interface CatalogPlan {
  id: string;
  name: string;
  approval_required: boolean;
  approval_group_id: string | null;
  fallback_group_id: string | null;
  form_schema?: { fields?: { name: string; label: string }[] };
  approval_steps?: {
    name: string; approver_type: 'user' | 'group' | 'manager'; approver_user_id: string | null;
    approver_group_id: string | null; mode: 'any' | 'all';
    condition: { source: 'field' | 'cost'; field?: string; operator: string; value: string | number | boolean } | null;
  }[];
  tasks?: {
    task_key: string; name: string; description: string | null; group_id: string | null;
    due_offset_days: number | null; required: boolean; depends_on: string[] | null;
  }[];
}

export type ProgressState = 'completed' | 'current' | 'upcoming' | 'skipped' | 'rejected' | 'cancelled';

export interface RequestProgress {
  steps: {
    stepNumber: number; name: string; mode: 'any' | 'all'; state: ProgressState; approver: string | null;
    fallback: boolean; skipReason: string | null;
    approvals: { status: string; approver_name: string | null; approver_group_name: string | null; delegated_to_name: string | null }[];
  }[];
  tasks: {
    task_key: string; name: string; state: ProgressState; status: string; required: boolean;
    group_name: string | null; assigned_to_name: string | null; due_date: string | null;
  }[];
}

export interface MyTask {
  id: string;
  request_id: string;
  request_number: string;
  catalog_item_name: string | null;
  requested_for_name: string | null;
  name: string;
  group_name: string | null;
  status: 'open' | 'in_progress';
  assigned_to: string | null;
  assigned_to_name: string | null;
  due_date: string | null;
}

// Catalog API
export const catalogApi = {
  getPlan: async (id: string) => (await api.get<CatalogPlan>(`/v1/catalog/items/${id}`)).data,

  savePlan: async (id: string, plan: Record<string, unknown>) => (await api.put(`/v1/catalog/items/${id}`, plan)).data,

  listItems: async (params?: { page?: number; limit?: number; category?: string }) => {
    const response = await api.get('/v1/catalog/items', { params });
    return response.data;
  },

  getItem: async (id: string) => {
    const { data: item } = await api.get(`/v1/catalog/items/${id}`);
    const days = item.expected_completion_days;
    return {
      ...item, description: item.description || item.short_description, includes: item.metadata?.includes,
      requirements: item.metadata?.requirements, relatedItems: item.metadata?.relatedItems,
      approvalRequired: item.approval_required, estimatedTime: days == null ? 'Variable' : `${days} business ${Number(days) === 1 ? 'day' : 'days'}`,
      options: (item.form_schema?.fields || []).map((field: { name: string; label: string; options?: { value: string; label: string }[] }) => ({
        ...field, id: field.name, name: field.label, choices: field.options,
      })),
    };
  },

  submitRequest: async (itemId: string, formData: Record<string, unknown>) => {
    const response = await api.post('/v1/requests', { catalogItemId: itemId, formData: formData });
    return response.data;
  },

  listRequests: async (params?: { page?: number; limit?: number; state?: string }) => {
    const response = await api.get('/v1/requests/my', { params: { page: params?.page, per_page: params?.limit } });
    return response.data;
  },
};

// Service Requests API
export interface PendingRequestApproval {
  id: string;
  request_id: string;
  request_number: string;
  catalog_item_name: string | null;
  requester_name: string | null;
  requested_for_name?: string | null;
  priority: 'critical' | 'high' | 'medium' | 'low';
  notes?: string | null;
  step_number: number;
  created_at: string;
}
export interface ApprovalDelegate { id: string; name: string; email: string }

export const requestsApi = {
  list: async (params?: { page?: number; limit?: number; status?: string; priority?: string; search?: string; catalogItemId?: string; requesterId?: string; assignedTo?: string }) => {
    const { limit, catalogItemId, requesterId, assignedTo, ...filters } = params ?? {};
    const response = await api.get('/v1/requests', {
      params: { ...filters, per_page: limit, catalog_item_id: catalogItemId, requester_id: requesterId, assigned_to: assignedTo },
    });
    return response.data;
  },

  get: async (id: string) => {
    const { data: request } = await api.get(`/v1/requests/${id}`);
    return {
      ...request,
      request_id: request.request_number,
      catalog_item: { id: request.catalog_item_id, name: request.catalog_item_name, description: request.catalog_item_description },
      requester: { id: request.requester_id, name: request.requester_name, email: request.requester_email },
      requested_for: request.requested_for_id && { id: request.requested_for_id, name: request.requested_for_name, email: request.requested_for_email },
      assigned_to: request.assigned_to && { id: request.assigned_to, name: request.assignee_name, email: request.assignee_email },
    };
  },

  create: async (data: {
    catalogItemId: string;
    requestedForId?: string;
    priority?: 'low' | 'medium' | 'high' | 'critical';
    formData: Record<string, unknown>;
    notes?: string;
    costCenter?: string;
  }) => {
    const response = await api.post('/v1/requests', data);
    return response.data;
  },

  update: async (id: string, data: {
    priority?: 'low' | 'medium' | 'high' | 'critical';
    formData?: Record<string, unknown>;
    notes?: string;
    costCenter?: string;
  }) => {
    const response = await api.put(`/v1/requests/${id}`, data);
    return response.data;
  },

  assign: async (id: string, assignedTo: string) => {
    const response = await api.post(`/v1/requests/${id}/assign`, { assignedTo });
    return response.data;
  },

  start: async (id: string) => {
    const response = await api.post(`/v1/requests/${id}/start`);
    return response.data;
  },

  complete: async (id: string, notes?: string) => {
    const response = await api.post(`/v1/requests/${id}/complete`, { notes });
    return response.data;
  },

  cancel: async (id: string, reason: string) => {
    const response = await api.post(`/v1/requests/${id}/cancel`, { reason });
    return response.data;
  },

  getProgress: async (id: string) => (await api.get<RequestProgress>(`/v1/requests/${id}/progress`)).data,

  getMyTasks: async () => (await api.get<{ data: MyTask[] }>('/v1/requests/my-tasks')).data,

  taskAssignees: async (taskId: string) =>
    (await api.get<{ data: { id: string; name: string }[] }>(`/v1/requests/tasks/${taskId}/assignees`)).data,

  assignTask: async (taskId: string, assignedTo: string) =>
    (await api.post(`/v1/requests/tasks/${taskId}/assign`, { assignedTo })).data,

  startTask: async (taskId: string) => (await api.post(`/v1/requests/tasks/${taskId}/start`)).data,

  completeTask: async (taskId: string, notes?: string) =>
    (await api.post(`/v1/requests/tasks/${taskId}/complete`, { notes })).data,

  getPendingApprovals: async () => {
    const response = await api.get<{ data: PendingRequestApproval[] }>('/v1/requests/pending-approvals');
    return response.data;
  },

  approvalDelegates: async (search: string) => {
    const response = await api.get<{ data: ApprovalDelegate[] }>('/v1/requests/approval-delegates', { params: { q: search || undefined } });
    return response.data;
  },

  getApprovals: async (id: string) => {
    const response = await api.get(`/v1/requests/${id}/approvals`);
    return response.data;
  },

  approve: async (id: string, approvalId: string, comments?: string) => {
    const response = await api.post(`/v1/requests/${id}/approvals/${approvalId}/approve`, { comments });
    return response.data;
  },

  reject: async (id: string, approvalId: string, comments?: string) => {
    const response = await api.post(`/v1/requests/${id}/approvals/${approvalId}/reject`, { comments });
    return response.data;
  },

  delegate: async (id: string, approvalId: string, delegateTo: string, comments?: string) => {
    const response = await api.post(`/v1/requests/${id}/approvals/${approvalId}/delegate`, { delegateTo, comments });
    return response.data;
  },

  getComments: async (id: string) => {
    const response = await api.get(`/v1/requests/${id}/comments`);
    return { ...response.data, data: response.data.data.map((comment: { user_id: string; user_name: string | null; user_email: string | null }) => ({
      ...comment, user: { id: comment.user_id, name: comment.user_name || 'Former user', email: comment.user_email },
    })) };
  },

  addComment: async (id: string, content: string, isInternal?: boolean) => {
    const response = await api.post(`/v1/requests/${id}/comments`, { content, isInternal });
    return response.data;
  },

  getHistory: async (id: string) => {
    const response = await api.get(`/v1/requests/${id}/history`);
    return response.data;
  },

  getMyRequests: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/requests/my', { params });
    return response.data;
  },

  getAssigned: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/requests/assigned', { params: { page: params?.page, per_page: params?.limit } });
    return response.data;
  },
};

// Ticket watchers
export interface WatchState {
  watching: boolean;
  watcherCount: number;
}

export const watchApi = {
  get: async (resource: 'issues' | 'requests', id: string): Promise<WatchState> => {
    const response = await api.get(`/v1/${resource}/${id}/watch`);
    return response.data;
  },

  set: async (resource: 'issues' | 'requests', id: string, watching: boolean): Promise<WatchState> => {
    const response = await api.post(`/v1/${resource}/${id}/${watching ? 'watch' : 'unwatch'}`);
    return response.data;
  },
};

// Notifications API
export const notificationsApi = {
  list: async (params?: { page?: number; limit?: number; unreadOnly?: boolean }) => {
    const response = await api.get('/v1/notifications', { params });
    return response.data;
  },

  markRead: async (id: string) => {
    const response = await api.post(`/v1/notifications/${id}/read`);
    return response.data;
  },

  markAllRead: async () => {
    const response = await api.post('/v1/notifications/mark-all-read');
    return response.data;
  },

  getUnreadCount: async () => {
    const response = await api.get('/v1/notifications/unread-count');
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/notifications/${id}`);
  },
};

// Users API
export const usersApi = {
  create: async (data: { name: string; email: string; password: string; roleIds?: string[] }) => {
    return (await api.post('/v1/users', data)).data;
  },

  list: async (params?: { page?: number; limit?: number; search?: string; status?: string }) => {
    const response = await api.get('/v1/users', { params });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/users/${id}`);
    return response.data;
  },
};

// Groups API
export const groupsApi = {
  list: async (params?: { page?: number; limit?: number; type?: string; search?: string }) => {
    const response = await api.get('/v1/groups', { params });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/groups/${id}`);
    return response.data;
  },

  create: async (data: {
    name: string;
    description?: string;
    type?: 'team' | 'department' | 'distribution';
    parentId?: string;
    managerId?: string;
    email?: string;
  }) => {
    const response = await api.post('/v1/groups', data);
    return response.data;
  },

  update: async (id: string, data: {
    name?: string;
    description?: string;
    type?: 'team' | 'department' | 'distribution';
    parentId?: string | null;
    managerId?: string | null;
    email?: string;
  }) => {
    const response = await api.put(`/v1/groups/${id}`, data);
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/groups/${id}`);
  },

  getMembers: async (id: string) => {
    const response = await api.get(`/v1/groups/${id}/members`);
    return response.data;
  },

  addMember: async (id: string, userId: string, role?: 'member' | 'lead') => {
    const response = await api.post(`/v1/groups/${id}/members`, { userId, role });
    return response.data;
  },

  removeMember: async (id: string, userId: string) => {
    await api.delete(`/v1/groups/${id}/members/${userId}`);
  },
};

// Roles API
export const rolesApi = {
  list: async () => {
    const response = await api.get('/v1/roles');
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/roles/${id}`);
    return response.data;
  },

  create: async (data: {
    name: string;
    displayName: string;
    description?: string;
    permissionIds?: string[];
  }) => {
    const response = await api.post('/v1/roles', data);
    return response.data;
  },

  update: async (id: string, data: {
    displayName?: string;
    description?: string;
    permissionIds?: string[];
  }) => {
    const response = await api.put(`/v1/roles/${id}`, data);
    return response.data;
  },

  getPermissions: async () => {
    const response = await api.get('/v1/roles/permissions');
    return response.data;
  },
};

// Reports API
export const reportsApi = {
  // Templates
  listTemplates: async (params?: { page?: number; limit?: number; report_type?: string }) => {
    const response = await api.get('/v1/reports/templates', { params });
    return response.data;
  },

  getTemplate: async (id: string) => {
    const response = await api.get(`/v1/reports/templates/${id}`);
    const t = response.data.template ?? response.data;
    return { ...t, output_format: Array.isArray(t.output_format) ? t.output_format : [t.output_format || 'json', ...['csv','pdf','excel','json'].filter(f => f !== (t.output_format || 'json'))] };
  },

  createTemplate: async (data: {
    name: string;
    description?: string;
    type: string;
    queryConfig?: {
      dataSource: string;
      columns: { field: string; label: string; aggregation?: string }[];
      filters: { field: string; operator: string; value: unknown; value2?: unknown }[];
      sort?: { field: string; direction: 'asc' | 'desc' } | null;
    };
    outputFormat?: string[];
    parameters?: { name: string; type: string; defaultValue?: unknown }[];
    columns?: string[];
    filters?: Record<string, unknown>;
  }) => {
    // Map frontend 'type' to backend 'reportType'
    const payload = {
      ...data,
      reportType: data.type,
      outputFormat: Array.isArray(data.outputFormat) ? data.outputFormat[0] : data.outputFormat,
    };
    const response = await api.post('/v1/reports/templates', payload);
    return response.data.template || response.data;
  },

  updateTemplate: async (id: string, data: Record<string, unknown>) => {
    const response = await api.put(`/v1/reports/templates/${id}`, data);
    return response.data;
  },

  deleteTemplate: async (id: string) => {
    await api.delete(`/v1/reports/templates/${id}`);
  },

  // Executions
  execute: async (templateId: string, options?: {
    outputFormat?: string;
    dateRangeStart?: string;
    dateRangeEnd?: string;
    filters?: Record<string, unknown>;
  }) => {
    const response = await api.post('/v1/reports/execute', { templateId, ...options });
    return response.data.execution ?? response.data;
  },

  preview: async (templateId: string, parameters?: Record<string, unknown>) => {
    const response = await api.post(`/v1/reports/templates/${templateId}/preview`, { parameters });
    return response.data;
  },

  listExecutions: async (params?: { templateId?: string; status?: string; page?: number; limit?: number }) => {
    const response = await api.get('/v1/reports/executions', { params: {
      template_id: params?.templateId,
      status: params?.status,
      page: params?.page,
      limit: params?.limit,
    } });
    return response.data;
  },

  getExecution: async (executionId: string) => {
    const response = await api.get(`/v1/reports/executions/${executionId}`);
    return response.data.execution ?? response.data;
  },

  downloadExecution: async (id: string, format: string) => {
    const response = await api.get(`/v1/reports/executions/${id}/download`, { responseType: 'blob' });
    const url = URL.createObjectURL(response.data);
    const link = document.createElement('a');
    link.href = url;
    link.download = `report-${id}.${format === 'excel' ? 'xlsx' : format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // Scheduled Reports
  listSchedules: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/reports/schedules', { params });
    return response.data;
  },

  getSchedule: async (id: string) => {
    const response = await api.get(`/v1/reports/schedules/${id}`);
    return response.data.schedule ?? response.data;
  },

  createSchedule: async (data: {
    templateId: string;
    name: string;
    description?: string;
    scheduleType: 'daily' | 'weekly' | 'monthly' | 'custom';
    cronExpression?: string;
    timezone?: string;
    deliveryMethod: 'workspace' | 'email' | 'webhook' | 'slack';
    recipients: string[];
    emailSubject?: string;
    emailBody?: string;
    webhookUrl?: string;
    slackChannel?: string;
    outputFormat?: string;
    customFilters?: Record<string, unknown>;
    dateRangeType?: string;
  }) => {
    const response = await api.post('/v1/reports/schedules', data);
    return response.data;
  },

  updateSchedule: async (id: string, data: Record<string, unknown>) => {
    const response = await api.put(`/v1/reports/schedules/${id}`, data);
    return response.data;
  },

  deleteSchedule: async (id: string) => {
    await api.delete(`/v1/reports/schedules/${id}`);
  },

  // Saved Reports
  listSaved: async () => {
    const response = await api.get('/v1/reports/saved');
    return response.data;
  },

  createSaved: async (data: {
    name: string;
    description?: string;
    reportType: string;
    filters?: Record<string, unknown>;
    groupings?: string[];
    dateRangeType?: string;
    chartType?: string;
    sortBy?: string;
    sortOrder?: string;
  }) => {
    const response = await api.post('/v1/reports/saved', data);
    return response.data;
  },

  deleteSaved: async (id: string) => {
    await api.delete(`/v1/reports/saved/${id}`);
  },

  // Dashboard Widgets
  listWidgets: async () => {
    const response = await api.get('/v1/reports/widgets');
    return response.data;
  },

  createWidget: async (data: {
    widgetType: 'chart' | 'stat' | 'table' | 'list';
    title?: string;
    positionX?: number;
    positionY?: number;
    width?: number;
    height?: number;
    dataSource: string;
    filters?: Record<string, unknown>;
    refreshInterval?: number;
    chartType?: 'line' | 'bar' | 'pie' | 'donut' | 'area';
    chartConfig?: Record<string, unknown>;
    colorScheme?: string;
    showLegend?: boolean;
  }) => {
    const response = await api.post('/v1/reports/widgets', data);
    return response.data;
  },

  updateWidget: async (id: string, data: Record<string, unknown>) => {
    const response = await api.put(`/v1/reports/widgets/${id}`, data);
    return response.data;
  },

  deleteWidget: async (id: string) => {
    await api.delete(`/v1/reports/widgets/${id}`);
  },
};

// Dashboard API
export const dashboardApi = {
  getOverview: async () => {
    const response = await api.get('/v1/dashboard');
    return response.data;
  },

  getMobileSummary: async () => {
    const response = await api.get('/v1/dashboard/mobile');
    return response.data;
  },

  getIssueTrends: async (days?: number) => {
    const response = await api.get('/v1/dashboard/trends/issues', { params: { days } });
    return response.data;
  },

  getIssuesByPriority: async () => {
    const response = await api.get('/v1/dashboard/issues/by-priority');
    return response.data;
  },

  getIssuesByStatus: async () => {
    const response = await api.get('/v1/dashboard/issues/by-status');
    return response.data;
  },

  getChangeTrends: async (days?: number) => {
    const response = await api.get('/v1/dashboard/trends/changes', { params: { days } });
    return response.data;
  },

  getHealthDistribution: async () => {
    const response = await api.get('/v1/dashboard/health/distribution');
    return response.data;
  },

  getHealthByTier: async () => {
    const response = await api.get('/v1/dashboard/health/by-tier');
    return response.data;
  },

  getCriticalApplications: async (limit?: number) => {
    const response = await api.get('/v1/dashboard/health/critical', { params: { limit } });
    return response.data;
  },

  getRecentActivity: async (limit?: number) => {
    const response = await api.get('/v1/dashboard/activity', { params: { limit } });
    return response.data;
  },

  getUpcomingChanges: async (days?: number) => {
    const response = await api.get('/v1/dashboard/changes/upcoming', { params: { days } });
    return response.data;
  },

  getRequestsByItem: async (limit?: number) => {
    const response = await api.get('/v1/dashboard/requests/by-item', { params: { limit } });
    return response.data;
  },

  getSlaCompliance: async () => {
    const response = await api.get('/v1/dashboard/sla/compliance');
    return response.data;
  },

  getCloudCostTrends: async (months?: number) => {
    const response = await api.get('/v1/dashboard/cloud/costs', { params: { months } });
    return response.data;
  },
};

// Cloud API
export const cloudApi = {
  // Cloud Accounts
  listAccounts: async (params?: { page?: number; limit?: number; provider?: string; status?: string }) => {
    const response = await api.get('/v1/cloud/accounts', { params });
    return response.data;
  },

  getAccount: async (id: string) => {
    const response = await api.get(`/v1/cloud/accounts/${id}`);
    return response.data;
  },

  createAccount: async (data: {
    provider: 'aws' | 'azure' | 'gcp';
    accountId: string;
    name: string;
    description?: string;
    credentialType: 'access_key' | 'role_arn' | 'service_account';
    credentials?: Record<string, unknown>;
    roleArn?: string;
    externalId?: string;
    syncEnabled?: boolean;
    syncInterval?: number;
    regions?: string[];
  }) => {
    const response = await api.post('/v1/cloud/accounts', data);
    return response.data;
  },

  updateAccount: async (id: string, data: {
    name?: string;
    description?: string;
    credentialType?: 'access_key' | 'role_arn' | 'service_account';
    credentials?: Record<string, unknown>;
    syncEnabled?: boolean;
    syncInterval?: number;
    regions?: string[];
  }) => {
    const response = await api.put(`/v1/cloud/accounts/${id}`, data);
    return response.data;
  },

  deleteAccount: async (id: string) => {
    await api.delete(`/v1/cloud/accounts/${id}`);
  },

  testAccountConnection: async (id: string) => {
    const response = await api.post(`/v1/cloud/accounts/${id}/test`);
    return response.data;
  },

  // Cloud Resources
  listResources: async (params?: {
    page?: number;
    limit?: number;
    cloud_account_id?: string;
    resource_type?: string;
    application_id?: string;
    region?: string;
  }) => {
    const response = await api.get('/v1/cloud/resources', { params });
    return response.data;
  },

  getResourceTypes: async () => {
    const response = await api.get('/v1/cloud/resources/types');
    return response.data;
  },

  getResource: async (id: string) => {
    const response = await api.get(`/v1/cloud/resources/${id}`);
    return response.data.resource;
  },

  mapResourceToApplication: async (id: string, applicationId: string, environmentId?: string) => {
    const response = await api.post(`/v1/cloud/resources/${id}/map`, { applicationId, environmentId });
    return response.data;
  },

  unmapResource: async (id: string) => {
    const response = await api.delete(`/v1/cloud/resources/${id}/map`);
    return response.data;
  },

  getResourcesByApplication: async (applicationId: string) => {
    const response = await api.get(`/v1/cloud/applications/${applicationId}/resources`);
    return response.data;
  },

  // Cloud Costs
  getCosts: async (params?: { page?: number; limit?: number; cloud_account_id?: string; period_type?: string }) => {
    const response = await api.get('/v1/cloud/costs', { params });
    return response.data;
  },

  getCostsByApplication: async (applicationId: string, periodType?: string) => {
    const response = await api.get(`/v1/cloud/applications/${applicationId}/costs`, { params: { period_type: periodType } });
    return response.data;
  },

  // Mapping Rules
  listMappingRules: async () => {
    const response = await api.get('/v1/cloud/mapping-rules');
    return response.data;
  },

  createMappingRule: async (data: {
    name: string;
    description?: string;
    priority?: number;
    provider?: 'aws' | 'azure' | 'gcp';
    resourceType?: string;
    tagKey: string;
    tagValuePattern?: string;
    applicationId: string;
    environmentType?: string;
  }) => {
    const response = await api.post('/v1/cloud/mapping-rules', data);
    return response.data;
  },

  deleteMappingRule: async (id: string) => {
    await api.delete(`/v1/cloud/mapping-rules/${id}`);
  },

  applyMappingRules: async () => {
    const response = await api.post('/v1/cloud/mapping-rules/apply');
    return response.data;
  },
};

// On-Call API
export const oncallApi = {
  // Schedules
  listSchedules: async (params?: { page?: number; limit?: number; group_id?: string; is_active?: boolean }) => {
    const response = await api.get('/v1/oncall/schedules', { params });
    return response.data;
  },

  getSchedule: async (id: string) => {
    const response = await api.get(`/v1/oncall/schedules/${id}`);
    return response.data;
  },

  createSchedule: async (data: {
    name: string;
    description?: string;
    timezone?: string;
    groupId?: string;
    rotationType?: 'daily' | 'weekly' | 'bi_weekly' | 'custom';
    rotationLength?: number;
    handoffTime?: string;
    handoffDay?: number;
    rotationEnabled?: boolean;
    color?: string;
  }) => {
    const response = await api.post('/v1/oncall/schedules', data);
    return response.data;
  },

  updateSchedule: async (id: string, data: {
    name?: string;
    description?: string;
    timezone?: string;
    groupId?: string | null;
    rotationType?: 'daily' | 'weekly' | 'bi_weekly' | 'custom';
    rotationLength?: number;
    handoffTime?: string;
    handoffDay?: number;
    rotationEnabled?: boolean;
    isActive?: boolean;
    color?: string;
  }) => {
    const response = await api.put(`/v1/oncall/schedules/${id}`, data);
    return response.data;
  },

  deleteSchedule: async (id: string) => {
    await api.delete(`/v1/oncall/schedules/${id}`);
  },

  // Rotations
  getRotations: async (scheduleId: string) => {
    const response = await api.get(`/v1/oncall/schedules/${scheduleId}/rotations`);
    return response.data;
  },

  addToRotation: async (scheduleId: string, userId: string, position?: number) => {
    const response = await api.post(`/v1/oncall/schedules/${scheduleId}/rotations`, { userId, position });
    return response.data;
  },

  updateRotationPosition: async (scheduleId: string, rotationId: string, position: number) => {
    const response = await api.put(`/v1/oncall/schedules/${scheduleId}/rotations/${rotationId}`, { position });
    return response.data;
  },

  removeFromRotation: async (scheduleId: string, rotationId: string) => {
    await api.delete(`/v1/oncall/schedules/${scheduleId}/rotations/${rotationId}`);
  },

  // Shifts
  getShifts: async (scheduleId: string, params?: { start_date?: string; end_date?: string }) => {
    const response = await api.get(`/v1/oncall/schedules/${scheduleId}/shifts`, { params });
    return response.data;
  },

  createShift: async (scheduleId: string, data: {
    userId: string;
    startTime: string;
    endTime: string;
    shiftType?: 'primary' | 'secondary';
    layer?: number;
  }) => {
    const response = await api.post(`/v1/oncall/schedules/${scheduleId}/shifts`, data);
    return response.data;
  },

  deleteShift: async (scheduleId: string, shiftId: string) => {
    await api.delete(`/v1/oncall/schedules/${scheduleId}/shifts/${shiftId}`);
  },

  // Overrides
  createOverride: async (scheduleId: string, data: {
    userId: string;
    startTime: string;
    endTime: string;
    reason?: string;
    originalUserId?: string;
  }) => {
    const response = await api.post(`/v1/oncall/schedules/${scheduleId}/override`, data);
    return response.data;
  },

  // Schedule Applications
  getScheduleApplications: async (scheduleId: string) => {
    const response = await api.get(`/v1/oncall/schedules/${scheduleId}/applications`);
    return response.data;
  },

  linkScheduleToApplication: async (scheduleId: string, applicationId: string) => {
    await api.post(`/v1/oncall/schedules/${scheduleId}/applications`, { applicationId });
  },

  unlinkScheduleFromApplication: async (scheduleId: string, applicationId: string) => {
    await api.delete(`/v1/oncall/schedules/${scheduleId}/applications/${applicationId}`);
  },

  // Who is On Call
  whoIsOnCall: async (params?: { schedule_id?: string; application_id?: string }) => {
    const response = await api.get('/v1/oncall/who-is-on-call', { params });
    return response.data;
  },

  // Escalation Policies
  listPolicies: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/oncall/escalation-policies', { params });
    return response.data;
  },

  getPolicy: async (id: string) => {
    const response = await api.get(`/v1/oncall/escalation-policies/${id}`);
    return response.data;
  },

  createPolicy: async (data: {
    name: string;
    description?: string;
    repeatCount?: number;
    repeatDelayMinutes?: number;
    isDefault?: boolean;
  }) => {
    const response = await api.post('/v1/oncall/escalation-policies', data);
    return response.data;
  },

  updatePolicy: async (id: string, data: {
    name?: string;
    description?: string;
    repeatCount?: number;
    repeatDelayMinutes?: number;
    isDefault?: boolean;
    isActive?: boolean;
  }) => {
    const response = await api.put(`/v1/oncall/escalation-policies/${id}`, data);
    return response.data;
  },

  deletePolicy: async (id: string) => {
    await api.delete(`/v1/oncall/escalation-policies/${id}`);
  },

  // Policy Steps
  getPolicySteps: async (policyId: string) => {
    const response = await api.get(`/v1/oncall/escalation-policies/${policyId}/steps`);
    return response.data;
  },

  addPolicyStep: async (policyId: string, data: {
    stepNumber?: number;
    delayMinutes?: number;
    notifyType: 'schedule' | 'user' | 'group';
    scheduleId?: string;
    userId?: string;
    groupId?: string;
    notificationChannels?: ('email' | 'sms' | 'slack' | 'phone')[];
  }) => {
    const response = await api.post(`/v1/oncall/escalation-policies/${policyId}/steps`, data);
    return response.data;
  },

  updatePolicyStep: async (policyId: string, stepId: string, data: {
    stepNumber?: number;
    delayMinutes?: number;
    notifyType?: 'schedule' | 'user' | 'group';
    scheduleId?: string;
    userId?: string;
    groupId?: string;
    notificationChannels?: ('email' | 'sms' | 'slack' | 'phone')[];
  }) => {
    const response = await api.put(`/v1/oncall/escalation-policies/${policyId}/steps/${stepId}`, data);
    return response.data;
  },

  deletePolicyStep: async (policyId: string, stepId: string) => {
    await api.delete(`/v1/oncall/escalation-policies/${policyId}/steps/${stepId}`);
  },

  // Shift Swaps
  listSwaps: async (params?: {
    page?: number;
    limit?: number;
    status?: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired' | 'completed';
    schedule_id?: string;
    requester_id?: string;
  }) => {
    const response = await api.get('/v1/oncall/shift-swaps', { params });
    return response.data;
  },

  getMySwapRequests: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/oncall/shift-swaps/my-requests', { params });
    return response.data;
  },

  getAvailableSwaps: async (params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/oncall/shift-swaps/available', { params });
    return response.data;
  },

  getSwap: async (id: string) => {
    const response = await api.get(`/v1/oncall/shift-swaps/${id}`);
    return response.data;
  },

  createSwapRequest: async (data: {
    scheduleId: string;
    originalStart: string;
    originalEnd: string;
    offeredToUserId?: string;
    reason?: string;
    expiresAt?: string;
  }) => {
    const response = await api.post('/v1/oncall/shift-swaps', data);
    return response.data;
  },

  updateSwapRequest: async (id: string, data: {
    offeredToUserId?: string;
    reason?: string;
    expiresAt?: string;
  }) => {
    const response = await api.put(`/v1/oncall/shift-swaps/${id}`, data);
    return response.data;
  },

  cancelSwapRequest: async (id: string) => {
    await api.post(`/v1/oncall/shift-swaps/${id}/cancel`);
  },

  acceptSwap: async (id: string, data?: { message?: string }) => {
    const response = await api.post(`/v1/oncall/shift-swaps/${id}/accept`, data);
    return response.data;
  },

  rejectSwap: async (id: string, data?: { message?: string }) => {
    const response = await api.post(`/v1/oncall/shift-swaps/${id}/reject`, data);
    return response.data;
  },

  adminApproveSwap: async (id: string, data?: { message?: string }) => {
    const response = await api.post(`/v1/oncall/shift-swaps/${id}/admin-approve`, data);
    return response.data;
  },
};

// Knowledge Base API
export const kbApi = {
  // Articles
  listArticles: async (params?: {
    page?: number;
    limit?: number;
    status?: 'draft' | 'review' | 'published' | 'archived';
    type?: 'how_to' | 'troubleshooting' | 'faq' | 'reference' | 'policy' | 'known_error';
    visibility?: 'public' | 'internal' | 'restricted';
    categoryId?: string;
    authorId?: string;
    search?: string;
    tag?: string;
    publishedOnly?: boolean;
  }) => {
    const response = await api.get('/v1/kb', { params });
    return response.data;
  },

  getArticle: async (id: string) => {
    const response = await api.get(`/v1/kb/${id}`);
    return response.data;
  },

  getArticleBySlug: async (slug: string) => {
    const response = await api.get(`/v1/kb/slug/${slug}`);
    return response.data;
  },

  searchArticles: async (query: string, params?: { page?: number; limit?: number }) => {
    const response = await api.get('/v1/kb/search', { params: { q: query, ...params } });
    return response.data;
  },

  createArticle: async (data: {
    title: string;
    content: string;
    summary?: string;
    type?: 'how_to' | 'troubleshooting' | 'faq' | 'reference' | 'policy' | 'known_error';
    visibility?: 'public' | 'internal' | 'restricted';
    categoryId?: string;
    tags?: string[];
    keywords?: string[];
    relatedProblemId?: string;
    relatedIssueId?: string;
  }) => {
    const response = await api.post('/v1/kb', data);
    return response.data;
  },

  updateArticle: async (id: string, data: {
    expectedVersion?: number;
    title?: string;
    content?: string;
    summary?: string;
    type?: 'how_to' | 'troubleshooting' | 'faq' | 'reference' | 'policy' | 'known_error';
    visibility?: 'public' | 'internal' | 'restricted';
    categoryId?: string | null;
    tags?: string[];
    keywords?: string[];
  }) => {
    const response = await api.put(`/v1/kb/${id}`, data);
    return response.data;
  },

  deleteArticle: async (id: string) => {
    await api.delete(`/v1/kb/${id}`);
  },

  // Article Status
  submitForReview: async (id: string) => {
    const response = await api.post(`/v1/kb/${id}/submit-for-review`);
    return response.data;
  },

  publishArticle: async (id: string) => {
    const response = await api.post(`/v1/kb/${id}/publish`);
    return response.data;
  },

  archiveArticle: async (id: string) => {
    const response = await api.post(`/v1/kb/${id}/archive`);
    return response.data;
  },

  revertToDraft: async (id: string) => {
    const response = await api.post(`/v1/kb/${id}/revert-to-draft`);
    return response.data;
  },

  // Feedback
  submitFeedback: async (id: string, isHelpful: boolean, comment?: string) => {
    const response = await api.post(`/v1/kb/${id}/feedback`, { isHelpful, comment });
    return response.data;
  },

  // History
  getArticleHistory: async (id: string) => {
    const response = await api.get(`/v1/kb/${id}/history`);
    return response.data;
  },

  // Linking
  linkArticle: async (id: string, data: { problemId?: string; issueId?: string }) => {
    const response = await api.post(`/v1/kb/${id}/link`, data);
    return response.data;
  },

  // Categories
  listCategories: async () => {
    const response = await api.get('/v1/kb/categories');
    return response.data.categories;
  },

  createCategory: async (data: {
    name: string;
    description?: string;
    parentId?: string;
    icon?: string;
    sortOrder?: number;
  }) => {
    const response = await api.post('/v1/kb/categories', data);
    return response.data;
  },

  updateCategory: async (id: string, data: {
    name?: string;
    description?: string;
    parentId?: string | null;
    icon?: string;
    sortOrder?: number;
  }) => {
    const response = await api.put(`/v1/kb/categories/${id}`, data);
    return response.data;
  },

  deleteCategory: async (id: string) => {
    await api.delete(`/v1/kb/categories/${id}`);
  },

  // Related articles
  getArticlesForProblem: async (problemId: string) => {
    const response = await api.get(`/v1/kb/problem/${problemId}`);
    return response.data;
  },

  getArticlesForIssue: async (issueId: string) => {
    const response = await api.get(`/v1/kb/issue/${issueId}`);
    return response.data;
  },
};

// Settings API
export const settingsApi = {
  get: async () => {
    const response = await api.get('/v1/settings');
    return response.data;
  },

  update: async (data: {
    name?: string;
    billingEmail?: string;
    settings?: Record<string, unknown>;
  }) => {
    const response = await api.put('/v1/settings', data);
    return response.data;
  },
};

// SLA API
export const slaApi = {
  // Policies
  listPolicies: async (params?: { entityType?: string; isActive?: boolean }) => {
    const searchParams = new URLSearchParams();
    if (params?.entityType) searchParams.append('entityType', params.entityType);
    if (params?.isActive !== undefined) searchParams.append('isActive', String(params.isActive));
    const response = await api.get(`/v1/sla/policies?${searchParams.toString()}`);
    return response.data;
  },

  getPolicy: async (id: string) => {
    const response = await api.get(`/v1/sla/policies/${id}`);
    return response.data;
  },

  createPolicy: async (data: {
    name: string;
    description?: string;
    entityType: 'issue' | 'problem' | 'change';
    isDefault?: boolean;
    calendarId?: string | null;
    pauseStatuses?: string[];
    warningPercentages?: number[];
    targets?: {
      metricType: 'response_time' | 'resolution_time';
      priority: 'critical' | 'high' | 'medium' | 'low';
      targetMinutes: number;
      warningThresholdPercent?: number;
    }[];
  }) => {
    const response = await api.post('/v1/sla/policies', data);
    return response.data;
  },

  updatePolicy: async (id: string, data: {
    name?: string;
    description?: string;
    isDefault?: boolean;
    isActive?: boolean;
    calendarId?: string | null;
    pauseStatuses?: string[];
    warningPercentages?: number[];
  }) => {
    const response = await api.patch(`/v1/sla/policies/${id}`, data);
    return response.data;
  },

  deletePolicy: async (id: string) => {
    await api.delete(`/v1/sla/policies/${id}`);
  },

  // Business calendars
  listCalendars: async () => {
    const response = await api.get('/v1/sla/calendars');
    return response.data;
  },

  // Targets
  createTarget: async (policyId: string, data: {
    metricType: 'response_time' | 'resolution_time';
    priority: 'critical' | 'high' | 'medium' | 'low';
    targetMinutes: number;
    warningThresholdPercent?: number;
    businessHoursOnly?: boolean;
  }) => {
    const response = await api.post(`/v1/sla/policies/${policyId}/targets`, data);
    return response.data;
  },

  updateTarget: async (id: string, data: {
    targetMinutes?: number;
    warningThresholdPercent?: number;
  }) => {
    const response = await api.patch(`/v1/sla/targets/${id}`, data);
    return response.data;
  },

  deleteTarget: async (id: string) => {
    await api.delete(`/v1/sla/targets/${id}`);
  },

  // Stats
  getStats: async (params?: { entityType?: 'issue' | 'problem'; startDate?: string; endDate?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.entityType) searchParams.append('entityType', params.entityType);
    if (params?.startDate) searchParams.append('startDate', params.startDate);
    if (params?.endDate) searchParams.append('endDate', params.endDate);
    const response = await api.get(`/v1/sla/stats?${searchParams.toString()}`);
    return response.data;
  },

  // Config
  getConfig: async (entityType?: 'issue' | 'problem') => {
    const searchParams = new URLSearchParams();
    if (entityType) searchParams.append('entityType', entityType);
    const response = await api.get(`/v1/sla/config?${searchParams.toString()}`);
    return response.data;
  },
};

// Asset API
export const assetApi = {
  // Assets
  list: async (params?: {
    page?: number;
    limit?: number;
    assetType?: 'hardware' | 'software' | 'network' | 'cloud' | 'virtual' | 'other';
    category?: string;
    status?: 'active' | 'inactive' | 'maintenance' | 'retired' | 'disposed' | 'ordered' | 'in_storage';
    search?: string;
    ownerId?: string;
    assignedToId?: string;
    department?: string;
  }) => {
    const { assetType, ownerId, assignedToId, limit, ...rest } = params || {};
    const response = await api.get('/v1/assets', { params: { ...rest, asset_type: assetType, owner_id: ownerId, assigned_to_id: assignedToId, per_page: limit } });
    return response.data;
  },

  get: async (id: string) => {
    const response = await api.get(`/v1/assets/${id}`);
    return response.data;
  },

  create: async (data: {
    name: string;
    description?: string;
    assetType: 'hardware' | 'software' | 'network' | 'cloud' | 'virtual' | 'other';
    category: string;
    status?: 'active' | 'inactive' | 'maintenance' | 'retired' | 'disposed' | 'ordered' | 'in_storage';
    location?: string;
    department?: string;
    ownerId?: string;
    assignedToId?: string;
    manufacturer?: string;
    model?: string;
    serialNumber?: string;
    version?: string;
    licenseType?: string;
    licenseCount?: number;
    licenseExpiry?: string;
    purchaseDate?: string;
    purchaseCost?: number;
    warrantyExpiry?: string;
    vendor?: string;
    poNumber?: string;
    ipAddress?: string;
    macAddress?: string;
    hostname?: string;
    attributes?: Record<string, unknown>;
  }) => {
    const response = await api.post('/v1/assets', data);
    return response.data;
  },

  update: async (id: string, data: {
    name?: string;
    description?: string | null;
    status?: 'active' | 'inactive' | 'maintenance' | 'retired' | 'disposed' | 'ordered' | 'in_storage';
    location?: string | null;
    department?: string | null;
    ownerId?: string | null;
    assignedToId?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    serialNumber?: string | null;
    version?: string | null;
    licenseType?: string | null;
    licenseCount?: number | null;
    licenseExpiry?: string | null;
    purchaseDate?: string | null;
    purchaseCost?: number | null;
    warrantyExpiry?: string | null;
    vendor?: string | null;
    poNumber?: string | null;
    ipAddress?: string | null;
    macAddress?: string | null;
    hostname?: string | null;
    attributes?: Record<string, unknown>;
  }) => {
    const response = await api.patch(`/v1/assets/${id}`, data);
    return response.data;
  },

  delete: async (id: string) => {
    await api.delete(`/v1/assets/${id}`);
  },

  // Relationships
  getRelationships: async (id: string) => {
    const response = await api.get(`/v1/assets/${id}/relationships`);
    return response.data;
  },

  createRelationship: async (id: string, data: { childAssetId: string; relationshipType: string }) => {
    const response = await api.post(`/v1/assets/${id}/relationships`, data);
    return response.data;
  },

  deleteRelationship: async (relationshipId: string) => {
    await api.delete(`/v1/assets/relationships/${relationshipId}`);
  },

  // Issue Links
  getIssues: async (id: string) => {
    const response = await api.get(`/v1/assets/${id}/issues`);
    return response.data;
  },

  linkToIssue: async (id: string, issueId: string) => {
    const response = await api.post(`/v1/assets/${id}/issues/${issueId}`);
    return response.data;
  },

  unlinkFromIssue: async (id: string, issueId: string) => {
    await api.delete(`/v1/assets/${id}/issues/${issueId}`);
  },

  // Change Links
  getChanges: async (id: string) => {
    const response = await api.get(`/v1/assets/${id}/changes`);
    return response.data;
  },

  // Stats
  getStats: async () => {
    const response = await api.get('/v1/assets/stats/overview');
    return response.data;
  },
};

// Workflow API
export const workflowApi = {
  // Rules
  listRules: async (params?: {
    entityType?: 'issue' | 'problem' | 'change' | 'request';
    triggerType?: 'on_create' | 'on_update' | 'on_status_change' | 'on_assignment' | 'scheduled';
    isActive?: boolean;
  }) => {
    const searchParams = new URLSearchParams();
    if (params?.entityType) searchParams.append('entityType', params.entityType);
    if (params?.triggerType) searchParams.append('triggerType', params.triggerType);
    if (params?.isActive !== undefined) searchParams.append('isActive', String(params.isActive));
    const response = await api.get(`/v1/workflows/rules?${searchParams.toString()}`);
    return response.data;
  },

  getRule: async (id: string) => {
    const response = await api.get(`/v1/workflows/rules/${id}`);
    return response.data;
  },

  createRule: async (data: {
    name: string;
    description?: string;
    entityType: 'issue' | 'problem' | 'change' | 'request';
    triggerType: 'on_create' | 'on_update' | 'on_status_change' | 'on_assignment' | 'scheduled';
    isActive?: boolean;
    conditions: {
      field: string;
      operator: string;
      value: string | number | boolean | string[];
      logical_operator?: 'AND' | 'OR';
    }[];
    actions: {
      action_type: string;
      parameters: Record<string, unknown>;
      order: number;
    }[];
    executionOrder?: number;
    stopOnMatch?: boolean;
  }) => {
    const response = await api.post('/v1/workflows/rules', data);
    return response.data;
  },

  updateRule: async (id: string, data: {
    name?: string;
    description?: string;
    isActive?: boolean;
    conditions?: {
      field: string;
      operator: string;
      value: string | number | boolean | string[];
      logical_operator?: 'AND' | 'OR';
    }[];
    actions?: {
      action_type: string;
      parameters: Record<string, unknown>;
      order: number;
    }[];
    executionOrder?: number;
    stopOnMatch?: boolean;
  }) => {
    const response = await api.patch(`/v1/workflows/rules/${id}`, data);
    return response.data;
  },

  deleteRule: async (id: string) => {
    await api.delete(`/v1/workflows/rules/${id}`);
  },

  toggleRule: async (id: string) => {
    const response = await api.post(`/v1/workflows/rules/${id}/toggle`);
    return response.data;
  },

  testRule: async (id: string, entityData: Record<string, unknown>) => {
    const response = await api.post(`/v1/workflows/rules/${id}/test`, { entityData });
    return response.data;
  },

  // Execution Logs
  getLogs: async (params?: {
    ruleId?: string;
    entityType?: 'issue' | 'problem' | 'change' | 'request';
    entityId?: string;
    page?: number;
    limit?: number;
  }) => {
    const searchParams = new URLSearchParams();
    if (params?.ruleId) searchParams.append('ruleId', params.ruleId);
    if (params?.entityType) searchParams.append('entityType', params.entityType);
    if (params?.entityId) searchParams.append('entityId', params.entityId);
    if (params?.page) searchParams.append('page', String(params.page));
    if (params?.limit) searchParams.append('limit', String(params.limit));
    const response = await api.get(`/v1/workflows/logs?${searchParams.toString()}`);
    return response.data;
  },

  // Fields and Actions metadata
  getFields: async (entityType: string) => {
    const response = await api.get(`/v1/workflows/fields/${entityType}`);
    return response.data;
  },

  getActions: async (entityType: string) => {
    const response = await api.get(`/v1/workflows/actions/${entityType}`);
    return response.data;
  },
};

// Integrations API (Webhooks, API Keys, Third-party Integrations)
export const integrationsApi = {
  // Metadata
  getWebhookEvents: async () => {
    const response = await api.get('/v1/integrations/webhooks/events');
    return response.data;
  },

  getIntegrationTypes: async () => {
    const response = await api.get('/v1/integrations/types');
    return response.data;
  },

  // API Keys
  listApiKeys: async (params?: { includeInactive?: boolean }) => {
    const response = await api.get('/v1/integrations/api-keys', { params });
    return response.data;
  },

  getApiKey: async (id: string) => {
    const response = await api.get(`/v1/integrations/api-keys/${id}`);
    return response.data;
  },

  createApiKey: async (data: {
    name: string;
    description?: string;
    permissions?: string[];
    rateLimit?: number;
    expiresAt?: string;
    ipWhitelist?: string[];
  }) => {
    const response = await api.post('/v1/integrations/api-keys', data);
    return response.data;
  },

  updateApiKey: async (id: string, data: {
    name?: string;
    description?: string | null;
    permissions?: string[];
    rateLimit?: number;
    isActive?: boolean;
    expiresAt?: string | null;
    ipWhitelist?: string[];
  }) => {
    const response = await api.patch(`/v1/integrations/api-keys/${id}`, data);
    return response.data;
  },

  deleteApiKey: async (id: string) => {
    await api.delete(`/v1/integrations/api-keys/${id}`);
  },

  validateApiKey: async (key: string) => {
    const response = await api.post('/v1/integrations/api-keys/validate', { key });
    return response.data;
  },

  // Webhooks
  listWebhooks: async (params?: { includeInactive?: boolean }) => {
    const response = await api.get('/v1/integrations/webhooks', { params });
    return response.data;
  },

  getWebhook: async (id: string) => {
    const response = await api.get(`/v1/integrations/webhooks/${id}`);
    return response.data;
  },

  createWebhook: async (data: {
    name: string;
    description?: string;
    url: string;
    secret?: string;
    events: string[];
    filters?: Record<string, unknown>;
    retryCount?: number;
    retryDelay?: number;
    timeout?: number;
    customHeaders?: Record<string, string>;
  }) => {
    const response = await api.post('/v1/integrations/webhooks', data);
    return response.data;
  },

  updateWebhook: async (id: string, data: {
    name?: string;
    description?: string | null;
    url?: string;
    secret?: string | null;
    events?: string[];
    filters?: Record<string, unknown>;
    isActive?: boolean;
    retryCount?: number;
    retryDelay?: number;
    timeout?: number;
    customHeaders?: Record<string, string>;
  }) => {
    const response = await api.patch(`/v1/integrations/webhooks/${id}`, data);
    return response.data;
  },

  deleteWebhook: async (id: string) => {
    await api.delete(`/v1/integrations/webhooks/${id}`);
  },

  testWebhook: async (id: string) => {
    const response = await api.post(`/v1/integrations/webhooks/${id}/test`);
    return response.data;
  },

  getWebhookDeliveries: async (id: string, params?: { status?: string; page?: number; limit?: number }) => {
    const response = await api.get(`/v1/integrations/webhooks/${id}/deliveries`, { params });
    return response.data;
  },

  // Integrations (Third-party)
  listIntegrations: async (params?: { type?: string; includeInactive?: boolean }) => {
    const response = await api.get('/v1/integrations', { params });
    return response.data;
  },

  getIntegration: async (id: string) => {
    const response = await api.get(`/v1/integrations/${id}`);
    return response.data;
  },

  createIntegration: async (data: {
    name: string;
    type: string;
    description?: string;
    config?: Record<string, unknown>;
    credentials?: Record<string, unknown>;
    syncEnabled?: boolean;
    syncInterval?: number;
    syncDirection?: 'inbound' | 'outbound' | 'both';
    fieldMappings?: Record<string, unknown>;
  }) => {
    const response = await api.post('/v1/integrations', data);
    return response.data;
  },

  updateIntegration: async (id: string, data: {
    name?: string;
    description?: string | null;
    config?: Record<string, unknown>;
    credentials?: Record<string, unknown>;
    isActive?: boolean;
    syncEnabled?: boolean;
    syncInterval?: number;
    syncDirection?: 'inbound' | 'outbound' | 'both';
    fieldMappings?: Record<string, unknown>;
  }) => {
    const response = await api.patch(`/v1/integrations/${id}`, data);
    return response.data;
  },

  deleteIntegration: async (id: string) => {
    await api.delete(`/v1/integrations/${id}`);
  },

  testIntegration: async (id: string) => {
    const response = await api.post(`/v1/integrations/${id}/test`);
    return response.data;
  },

  getIntegrationLogs: async (id: string, params?: { direction?: string; status?: string; page?: number; limit?: number }) => {
    const response = await api.get(`/v1/integrations/${id}/logs`, { params });
    return response.data;
  },
};

// Email Integration API
export const emailApi = {
  // Configs
  listConfigs: async () => {
    const response = await api.get('/v1/email/configs');
    return response.data;
  },

  getConfig: async (id: string) => {
    const response = await api.get(`/v1/email/configs/${id}`);
    return response.data;
  },

  createConfig: async (data: {
    name: string;
    emailAddress: string;
    provider: 'sendgrid' | 'mailgun' | 'postmark' | 'smtp';
    defaultPriority?: 'low' | 'medium' | 'high' | 'critical';
    defaultApplicationId?: string;
    defaultAssignedGroup?: string;
    autoReplyEnabled?: boolean;
    autoReplyTemplate?: string;
    spamFilterEnabled?: boolean;
    allowedDomains?: string[];
    blockedDomains?: string[];
  }) => {
    const response = await api.post('/v1/email/configs', data);
    return response.data;
  },

  updateConfig: async (id: string, data: {
    name?: string;
    isActive?: boolean;
    defaultPriority?: 'low' | 'medium' | 'high' | 'critical';
    defaultApplicationId?: string | null;
    defaultAssignedGroup?: string | null;
    autoReplyEnabled?: boolean;
    autoReplyTemplate?: string | null;
    spamFilterEnabled?: boolean;
    allowedDomains?: string[];
    blockedDomains?: string[];
  }) => {
    const response = await api.patch(`/v1/email/configs/${id}`, data);
    return response.data;
  },

  deleteConfig: async (id: string) => {
    await api.delete(`/v1/email/configs/${id}`);
  },

  // Logs
  getLogs: async (params?: {
    configId?: string;
    action?: string;
    success?: boolean;
    page?: number;
    limit?: number;
  }) => {
    const response = await api.get('/v1/email/logs', { params });
    return response.data;
  },

  // Test
  testEmail: async (to: string, subject?: string, body?: string) => {
    const response = await api.post('/v1/email/test', { to, subject, body });
    return response.data;
  },

  // Webhook URLs
  getWebhookUrls: async () => {
    const response = await api.get('/v1/email/webhook-urls');
    return response.data;
  },
};

// ============================================
// SEARCH API (issue #24)
// ============================================

export type SearchEntityType = 'issue' | 'problem' | 'change' | 'knowledge';
export type SearchSort = 'relevance' | 'updated' | 'created';
export type SearchFilterOperator =
  | 'eq' | 'neq' | 'in' | 'nin' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'is_null' | 'not_null';
export type SearchFilterValue = string | number | boolean | null;

export interface SearchFilterCondition {
  field: string;
  operator: SearchFilterOperator;
  value?: SearchFilterValue | SearchFilterValue[];
}

export interface SearchFilterGroup {
  op: 'and' | 'or';
  conditions: Array<SearchFilterCondition | SearchFilterGroup>;
}

export interface SearchResultItem {
  entityType: SearchEntityType;
  id: string;
  number: string;
  title: string;
  snippet: string;
  status: string | null;
  priority: string | null;
  assignedTo: string | null;
  createdAt: string;
  updatedAt: string;
  rank: number;
  url: string;
}

export interface SearchFacetBucket {
  value: string;
  count: number;
}

export interface SearchResponse {
  results: SearchResultItem[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
  facets: { entityType: SearchFacetBucket[]; status: SearchFacetBucket[]; priority: SearchFacetBucket[] };
  query: { text: string; entityTypes: SearchEntityType[]; sort: SearchSort; warnings: string[] };
  tookMs: number;
}

export interface SearchRequest {
  q?: string;
  filters?: SearchFilterGroup | null;
  entityTypes?: SearchEntityType[];
  page?: number;
  perPage?: number;
  sort?: SearchSort;
}

export interface SearchSuggestions {
  history: string[];
  popular: string[];
  records: Array<{ entityType: SearchEntityType; id: string; number: string; title: string; url: string }>;
}

export interface SearchFieldsResponse {
  operators: SearchFilterOperator[];
  entities: Array<{ type: SearchEntityType; fields: Array<{ name: string; type: 'text' | 'uuid' | 'date' | 'boolean' }> }>;
}

export interface SearchHistoryEntry {
  id: string;
  queryText: string;
  filters: SearchFilterGroup | Record<string, never>;
  entityTypes: SearchEntityType[];
  resultCount: number;
  createdAt: string;
}

export interface SavedSearch {
  id: string;
  name: string;
  description: string | null;
  queryText: string;
  filters: SearchFilterGroup | Record<string, never>;
  entityTypes: SearchEntityType[];
  isShared: boolean;
  isOwner: boolean;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SavedSearchInput {
  name: string;
  description?: string | null;
  queryText?: string;
  filters?: SearchFilterGroup | null;
  entityTypes?: SearchEntityType[];
  isShared?: boolean;
}

export interface SearchAnalytics {
  days: number;
  totals: {
    searches: number;
    uniqueUsers: number;
    avgDurationMs: number;
    avgResults: number;
    zeroResultSearches: number;
    zeroResultRate: number;
  };
  topQueries: Array<{ query: string; count: number; avgResults: number; lastSearchedAt: string }>;
  zeroResultQueries: Array<{ query: string; count: number; lastSearchedAt: string }>;
  searchesPerDay: Array<{ day: string; count: number }>;
  entityTypeUsage: Array<{ entityType: string; count: number }>;
  topTemplates: Array<{ id: string; name: string; useCount: number }>;
}

export const searchApi = {
  search: async (request: SearchRequest): Promise<SearchResponse> => {
    const response = await api.post('/v1/search/query', request);
    return response.data;
  },

  fields: async (): Promise<SearchFieldsResponse> => {
    const response = await api.get('/v1/search/fields');
    return response.data;
  },

  suggest: async (q: string, limit = 5): Promise<SearchSuggestions> => {
    const response = await api.get('/v1/search/suggest', { params: { q, limit } });
    return response.data;
  },

  history: async (limit = 20): Promise<SearchHistoryEntry[]> => {
    const response = await api.get('/v1/search/history', { params: { limit } });
    return response.data.data;
  },

  clearHistory: async (): Promise<{ deleted: number }> => {
    const response = await api.delete('/v1/search/history');
    return response.data;
  },

  deleteHistoryEntry: async (id: string): Promise<void> => {
    await api.delete(`/v1/search/history/${id}`);
  },

  listTemplates: async (): Promise<SavedSearch[]> => {
    const response = await api.get('/v1/search/templates');
    return response.data.data;
  },

  createTemplate: async (data: SavedSearchInput): Promise<SavedSearch> => {
    const response = await api.post('/v1/search/templates', data);
    return response.data;
  },

  updateTemplate: async (id: string, data: Partial<SavedSearchInput>): Promise<SavedSearch> => {
    const response = await api.patch(`/v1/search/templates/${id}`, data);
    return response.data;
  },

  deleteTemplate: async (id: string): Promise<void> => {
    await api.delete(`/v1/search/templates/${id}`);
  },

  useTemplate: async (id: string): Promise<SavedSearch> => {
    const response = await api.post(`/v1/search/templates/${id}/use`);
    return response.data;
  },

  analytics: async (days = 30): Promise<SearchAnalytics> => {
    const response = await api.get('/v1/search/analytics', { params: { days } });
    return response.data;
  },
};

export default api;
