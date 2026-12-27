// Every hook in hooks/useApi, run against the real API client: the requests it sends and, for
// mutations, the cached queries it refreshes. The expected values live in the snapshot next to
// this file; review any change to it.
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import axios from 'axios';
import { api } from '@/lib/api';
import * as h from '@/hooks/useApi';
import { useAuthStore } from '@/stores/auth';

// Node ships an unusable localStorage global that shadows the DOM one; use an in-memory store.
vi.hoisted(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
});

const sent: Record<string, unknown>[] = [];
let failing = false;

function body(data: unknown) {
  if (data instanceof FormData) {
    return Object.fromEntries([...data.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : 'file']));
  }
  return typeof data === 'string' ? JSON.parse(data) : data;
}

const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const request: Record<string, unknown> = { method: config.method?.toUpperCase(), url: config.url };
  if (config.params !== undefined) request.params = JSON.parse(JSON.stringify(config.params));
  if (config.data !== undefined) request.body = body(config.data);
  sent.push(request);
  if (failing) {
    throw Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      config,
      response: { status: 422, data: { message: 'rejected' }, headers: {}, config, statusText: 'Unprocessable' },
    });
  }
  const data = config.responseType === 'blob' ? new Blob(['x']) : { data: [], user: { id: 'id-1' }, accessToken: 'token' };
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};

const file = () => new File(['x'], 'x.txt', { type: 'text/plain' });

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const cache: string[] = [];
  for (const method of ['invalidateQueries', 'removeQueries', 'setQueryData'] as const) {
    const original = (client[method] as (...args: unknown[]) => unknown).bind(client);
    vi.spyOn(client, method).mockImplementation(((...args: unknown[]) => {
      const key = method === 'setQueryData' ? args[0] : (args[0] as { queryKey?: unknown } | undefined)?.queryKey;
      cache.push(`${method} ${JSON.stringify(key)}`);
      return original(...args);
    }) as never);
  }
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  return { client, cache, wrapper };
}

type Query = { isSuccess: boolean; isError: boolean; error: unknown; fetchStatus: string };
type Mutation = { mutateAsync: (variables?: unknown) => Promise<unknown> };

const queries: [string, () => unknown][] = [
  ['useIssues', () => h.useIssues({ page: 2, limit: 2, status: 'status-1', priority: 'priority-1', assignedTo: 'assignedTo-1', applicationId: 'applicationId-1', activeOnly: true, search: 'search-1' }, true)],
  ['useIssue', () => h.useIssue('id-1')],
  ['useIssueHistory', () => h.useIssueHistory('id-1')],
  ['useIssueComments', () => h.useIssueComments('issueId-1')],
  ['useIssueLinkedProblem', () => h.useIssueLinkedProblem('issueId-1')],
  ['useProblems', () => h.useProblems({ page: 2, limit: 2, status: 'status-1', priority: 'priority-1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1', applicationId: 'applicationId-1', search: 'search-1', isKnownError: true, problemType: 'problemType-1' })],
  ['useProblem', () => h.useProblem('id-1')],
  ['useProblemComments', () => h.useProblemComments('problemId-1')],
  ['useProblemWorklogs', () => h.useProblemWorklogs('problemId-1')],
  ['useProblemLinkedIssues', () => h.useProblemLinkedIssues('problemId-1')],
  ['useProblemHistory', () => h.useProblemHistory('problemId-1')],
  ['useChanges', () => h.useChanges({ page: 2, limit: 2, status: 'status-1', type: 'type-1', riskLevel: 'riskLevel-1', applicationId: 'applicationId-1', activeOnly: true, search: 'search-1' }, true)],
  ['useChange', () => h.useChange('id-1')],
  ['useChangeComments', () => h.useChangeComments('changeId-1')],
  ['useApplications', () => h.useApplications({ page: 2, limit: 2, per_page: 2, tier: 'tier-1', status: 'status-1', lifecycle_stage: 'lifecycle_stage-1', search: 'search-1' })],
  ['useApplication', () => h.useApplication('id-1')],
  ['useApplicationHealth', () => h.useApplicationHealth('id-1')],
  ['useCatalogItems', () => h.useCatalogItems({ page: 2, limit: 2, category: 'category-1' })],
  ['useCatalogItem', () => h.useCatalogItem('id-1')],
  ['useCatalogRequests', () => h.useCatalogRequests({ page: 2, limit: 2, state: 'state-1' })],
  ['useUsers', () => h.useUsers({ page: 2, limit: 2, search: 'search-1', status: 'status-1' })],
  ['useUser', () => h.useUser('id-1')],
  ['useGroups', () => h.useGroups({ page: 2, limit: 2, search: 'search-1' })],
  ['useNotifications', () => h.useNotifications({ page: 2, limit: 2, unreadOnly: true })],
  ['useReportTemplates', () => h.useReportTemplates({ page: 2, limit: 2, report_type: 'report_type-1' })],
  ['useReportTemplate', () => h.useReportTemplate('id-1')],
  ['useReportExecutions', () => h.useReportExecutions({ templateId: 'templateId-1', status: 'status-1', page: 2, limit: 2 })],
  ['useReportExecution', () => h.useReportExecution('id-1')],
  ['useReportSchedules', () => h.useReportSchedules({ page: 2, limit: 2 })],
  ['useReportSchedule', () => h.useReportSchedule('id-1')],
  ['useSavedReports', () => h.useSavedReports()],
  ['useDashboardWidgets', () => h.useDashboardWidgets()],
  ['useDashboard', () => h.useDashboard()],
  ['useDashboardMobile', () => h.useDashboardMobile()],
  ['useIssueTrends', () => h.useIssueTrends(2)],
  ['useIssuesByPriority', () => h.useIssuesByPriority()],
  ['useRecentActivity', () => h.useRecentActivity(2)],
  ['useUpcomingChanges', () => h.useUpcomingChanges(2)],
  ['useHealthDistribution', () => h.useHealthDistribution()],
  ['useCriticalApplications', () => h.useCriticalApplications(2)],
  ['useCloudAccounts', () => h.useCloudAccounts({ page: 2, limit: 2, provider: 'provider-1', status: 'status-1' })],
  ['useCloudAccount', () => h.useCloudAccount('id-1')],
  ['useCloudResources', () => h.useCloudResources({ page: 2, limit: 2, cloud_account_id: 'cloud_account_id-1', resource_type: 'resource_type-1', application_id: 'application_id-1', region: 'region-1' })],
  ['useCloudResource', () => h.useCloudResource('id-1')],
  ['useCloudResourceTypes', () => h.useCloudResourceTypes()],
  ['useCloudResourcesByApplication', () => h.useCloudResourcesByApplication('applicationId-1')],
  ['useCloudCosts', () => h.useCloudCosts({ page: 2, limit: 2, cloud_account_id: 'cloud_account_id-1', period_type: 'period_type-1' })],
  ['useCloudCostsByApplication', () => h.useCloudCostsByApplication('applicationId-1', 'periodType-1')],
  ['useCloudMappingRules', () => h.useCloudMappingRules()],
  ['useOncallSchedules', () => h.useOncallSchedules({ page: 2, limit: 2, group_id: 'group_id-1', is_active: true })],
  ['useOncallSchedule', () => h.useOncallSchedule('id-1')],
  ['useOncallRotations', () => h.useOncallRotations('scheduleId-1')],
  ['useOncallShifts', () => h.useOncallShifts('scheduleId-1', { start_date: 'start_date-1', end_date: 'end_date-1' })],
  ['useWhoIsOnCall', () => h.useWhoIsOnCall({ schedule_id: 'schedule_id-1', application_id: 'application_id-1' })],
  ['useEscalationPolicies', () => h.useEscalationPolicies({ page: 2, limit: 2 })],
  ['useEscalationPolicy', () => h.useEscalationPolicy('id-1')],
  ['usePolicySteps', () => h.usePolicySteps('policyId-1')],
  ['useShiftSwaps', () => h.useShiftSwaps({ page: 2, limit: 2, status: 'completed', schedule_id: 'schedule_id-1', requester_id: 'requester_id-1' })],
  ['useShiftSwap', () => h.useShiftSwap('id-1')],
  ['useMySwapRequests', () => h.useMySwapRequests({ page: 2, limit: 2 })],
  ['useAvailableSwaps', () => h.useAvailableSwaps({ page: 2, limit: 2 })],
  ['useKBArticles', () => h.useKBArticles({ page: 2, limit: 2, status: 'draft', type: 'how_to', visibility: 'public', categoryId: 'categoryId-1', authorId: 'authorId-1', search: 'search-1', tag: 'tag-1', publishedOnly: true })],
  ['useKBArticle', () => h.useKBArticle('id-1')],
  ['useKBArticleBySlug', () => h.useKBArticleBySlug('slug-1')],
  ['useKBSearch', () => h.useKBSearch('query-1', { page: 2, limit: 2 })],
  ['useKBArticleHistory', () => h.useKBArticleHistory('articleId-1')],
  ['useKBCategories', () => h.useKBCategories()],
  ['useKBArticlesForProblem', () => h.useKBArticlesForProblem('problemId-1')],
  ['useKBArticlesForIssue', () => h.useKBArticlesForIssue('issueId-1')],
  ['useSlaCalendars', () => h.useSlaCalendars()],
  ['useSlaPolicies', () => h.useSlaPolicies({ entityType: 'issue', isActive: true })],
  ['useSlaPolicy', () => h.useSlaPolicy('id-1')],
  ['useSlaStats', () => h.useSlaStats({ entityType: 'issue', startDate: 'startDate-1', endDate: '2026-03-04T16:00:00Z' })],
  ['useSlaConfig', () => h.useSlaConfig('issue')],
  ['useWorkflowRules', () => h.useWorkflowRules({ entityType: 'issue', triggerType: 'scheduled', isActive: true })],
  ['useWorkflowRule', () => h.useWorkflowRule('id-1')],
  ['useWorkflowLogs', () => h.useWorkflowLogs({ ruleId: 'ruleId-1', entityType: 'issue', entityId: 'entityId-1', page: 2, limit: 2 })],
  ['useWorkflowFields', () => h.useWorkflowFields('entityType-1')],
  ['useWorkflowActions', () => h.useWorkflowActions('entityType-1')],
  ['useAssets', () => h.useAssets({ page: 2, limit: 2, assetType: 'hardware', category: 'other', status: 'active', search: 'search-1', ownerId: 'ownerId-1', assignedToId: 'assignedToId-1', department: 'department-1' })],
  ['useAsset', () => h.useAsset('id-1')],
  ['useAssetRelationships', () => h.useAssetRelationships('assetId-1')],
  ['useAssetIssues', () => h.useAssetIssues('assetId-1')],
  ['useAssetChanges', () => h.useAssetChanges('assetId-1')],
  ['useAssetStats', () => h.useAssetStats()],
  ['useEmailConfigs', () => h.useEmailConfigs()],
  ['useEmailConfig', () => h.useEmailConfig('id-1')],
  ['useEmailLogs', () => h.useEmailLogs({ configId: 'configId-1', action: 'action-1', success: true, page: 2, limit: 2 })],
  ['useWebhookUrls', () => h.useWebhookUrls()],
  ['useApiKeys', () => h.useApiKeys({ includeInactive: true })],
  ['useApiKey', () => h.useApiKey('id-1')],
  ['useWebhookEvents', () => h.useWebhookEvents()],
  ['useWebhooks', () => h.useWebhooks({ includeInactive: true })],
  ['useWebhook', () => h.useWebhook('id-1')],
  ['useWebhookDeliveries', () => h.useWebhookDeliveries('webhookId-1', { status: 'status-1', page: 2, limit: 2 })],
  ['useIntegrationTypes', () => h.useIntegrationTypes()],
  ['useIntegrations', () => h.useIntegrations({ type: 'type-1', includeInactive: true })],
  ['useIntegration', () => h.useIntegration('id-1')],
  ['useIntegrationLogs', () => h.useIntegrationLogs('integrationId-1', { direction: 'direction-1', status: 'status-1', page: 2, limit: 2 })],
  ['useServiceRequests', () => h.useServiceRequests({ page: 2, limit: 2, status: 'status-1', priority: 'priority-1', catalogItemId: 'catalogItemId-1', assignedTo: 'assignedTo-1', requesterId: 'requesterId-1', search: 'search-1' })],
  ['useServiceRequest', () => h.useServiceRequest('id-1')],
  ['useMyRequests', () => h.useMyRequests({ page: 2, limit: 2 })],
  ['useAssignedRequests', () => h.useAssignedRequests({ page: 2, limit: 2 })],
  ['usePendingRequestApprovals', () => h.usePendingRequestApprovals()],
  ['useApprovalDelegates', () => h.useApprovalDelegates('search-1')],
  ['useRequestApprovals', () => h.useRequestApprovals('id-1')],
  ['useRequestComments', () => h.useRequestComments('id-1')],
  ['useRequestHistory', () => h.useRequestHistory('id-1')],
  ['useCabMeetings', () => h.useCabMeetings({ page: 2, limit: 2, status: 'scheduled', startDate: 'startDate-1', endDate: '2026-03-04T16:00:00Z' })],
  ['useCabMeeting', () => h.useCabMeeting('id-1')],
  ['useUpcomingCabMeetings', () => h.useUpcomingCabMeetings(2)],
  ['useCabMeetingAttendees', () => h.useCabMeetingAttendees('meetingId-1')],
  ['useCabMeetingChanges', () => h.useCabMeetingChanges('meetingId-1')],
  ['useCabMeetingDecisions', () => h.useCabMeetingDecisions('meetingId-1')],
  ['useCabActionItems', () => h.useCabActionItems('meetingId-1')],
  ['useCabMinutes', () => h.useCabMinutes('meetingId-1')],
];

const mutations: [string, () => unknown, unknown][] = [
  ['useCreateIssue', () => h.useCreateIssue(), { title: 'title-1', description: 'description-1', priority: 'critical', severity: 'S1', impact: 'widespread', urgency: 'high', applicationId: 'applicationId-1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1' }],
  ['useUpdateIssue', () => h.useUpdateIssue(), { id: 'id-1', data: { title: 'title-1', description: 'description-1', priority: 'critical', severity: 'S1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1', applicationId: 'applicationId-1', expectedVersion: 'expectedVersion-1' } }],
  ['useAddIssueComment', () => h.useAddIssueComment(), { id: 'id-1', content: 'content-1', isInternal: true }],
  ['useEscalateIssue', () => h.useEscalateIssue(), { id: 'id-1', requestKey: 'requestKey-1' }],
  ['useChangeIssueStatus', () => h.useChangeIssueStatus(), { id: 'id-1', status: 'status-1', reason: 'reason-1' }],
  ['useAssignIssue', () => h.useAssignIssue(), { id: 'id-1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1' }],
  ['useResolveIssue', () => h.useResolveIssue(), { id: 'id-1', resolutionCode: 'resolutionCode-1', resolutionNotes: 'resolutionNotes-1' }],
  ['useCloseIssue', () => h.useCloseIssue(), 'id-1'],
  ['useReopenIssue', () => h.useReopenIssue(), 'id-1'],
  ['useDeleteIssue', () => h.useDeleteIssue(), 'id-1'],
  ['useLinkIssueToProblem', () => h.useLinkIssueToProblem(), { issueId: 'issueId-1', problemId: 'problemId-1', relationshipType: 'relationshipType-1', notes: 'notes-1' }],
  ['useUnlinkIssueFromProblem', () => h.useUnlinkIssueFromProblem(), 'issueId-1'],
  ['useCreateProblem', () => h.useCreateProblem(), { title: 'title-1', description: 'description-1', priority: 'critical', impact: 'widespread', urgency: 'high', categoryId: 'categoryId-1', problemType: 'reactive', applicationId: 'applicationId-1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1', tags: ['tags-1'] }],
  ['useUpdateProblem', () => h.useUpdateProblem(), { id: 'id-1', data: { title: 'title-1', description: 'description-1', priority: 'critical', impact: 'widespread', urgency: 'high', categoryId: 'categoryId-1', assignedTo: 'assignedTo-1', assignedGroup: 'assignedGroup-1', applicationId: 'applicationId-1', rootCause: 'rootCause-1', workaround: 'workaround-1', resolution: 'resolution-1', resolutionCode: 'resolutionCode-1', tags: ['tags-1'], expectedFields: { key: 'expectedFields-1' }, expectedRca: { key: 'expectedRca-1' }, rcaPatch: { key: 'rcaPatch-1' }, rcaData: { fiveWhys: [{  }], fishbone: { people: [], process: [], equipment: [], materials: [], environment: [], management: [] }, summary: 'summary-1', analysisDate: 'analysisDate-1', analyzedBy: 'analyzedBy-1' } } }],
  ['useDeleteProblem', () => h.useDeleteProblem(), 'id-1'],
  ['useChangeProblemStatus', () => h.useChangeProblemStatus(), { id: 'id-1', status: 'status-1', reason: 'reason-1' }],
  ['useAssignProblem', () => h.useAssignProblem(), { id: 'id-1', assigneeId: 'assigneeId-1' }],
  ['useAddProblemComment', () => h.useAddProblemComment(), { id: 'id-1', content: 'content-1', isInternal: true }],
  ['useAddProblemWorklog', () => h.useAddProblemWorklog(), { id: 'id-1', timeSpent: 2, description: 'description-1', workType: 'workType-1' }],
  ['useConvertToKnownError', () => h.useConvertToKnownError(), 'id-1'],
  ['useCreateChange', () => h.useCreateChange(), { title: 'title-1', description: 'description-1', justification: 'justification-1', type: 'standard', riskLevel: 'critical', impact: 'significant', applicationId: 'applicationId-1', assignedGroup: 'assignedGroup-1', implementerId: 'implementerId-1', plannedStart: 'plannedStart-1', plannedEnd: 'plannedEnd-1', implementationPlan: 'implementationPlan-1', rollbackPlan: 'rollbackPlan-1', testPlan: 'testPlan-1' }],
  ['useUpdateChange', () => h.useUpdateChange(), { id: 'id-1', data: { expectedRevision: 'expectedRevision-1', title: 'title-1', description: 'description-1', justification: 'justification-1', type: 'standard', riskLevel: 'critical', impact: 'significant', applicationId: 'applicationId-1', plannedStart: 'plannedStart-1', plannedEnd: 'plannedEnd-1', implementationPlan: 'implementationPlan-1', rollbackPlan: 'rollbackPlan-1', testPlan: 'testPlan-1', assignedGroup: 'assignedGroup-1', implementerId: 'implementerId-1' } }],
  ['useApproveChange', () => h.useApproveChange(), { id: 'id-1', comments: 'comments-1' }],
  ['useRejectChange', () => h.useRejectChange(), { id: 'id-1', reason: 'reason-1' }],
  ['useAddChangeComment', () => h.useAddChangeComment(), { id: 'id-1', content: 'content-1', isInternal: true }],
  ['useCreateApplication', () => h.useCreateApplication(), { name: 'name-1', tier: 'P1', description: 'description-1', status: 'active', lifecycleStage: 'development', ownerUserId: 'ownerUserId-1', ownerGroupId: 'ownerGroupId-1', supportGroupId: 'supportGroupId-1', businessUnit: 'businessUnit-1', criticality: 'mission_critical', tags: ['tags-1'], metadata: { key: 'metadata-1' } }],
  ['useUpdateApplication', () => h.useUpdateApplication(), { id: 'id-1', data: { name: 'name-1', tier: 'P1', description: 'description-1', status: 'active', lifecycleStage: 'development', ownerUserId: 'ownerUserId-1', ownerGroupId: 'ownerGroupId-1', supportGroupId: 'supportGroupId-1', businessUnit: 'businessUnit-1', criticality: 'mission_critical', tags: ['tags-1'], metadata: { key: 'metadata-1' } } }],
  ['useDeleteApplication', () => h.useDeleteApplication(), 'id-1'],
  ['useSubmitCatalogRequest', () => h.useSubmitCatalogRequest(), { itemId: 'itemId-1', formData: { key: 'formData-1' } }],
  ['useMarkNotificationRead', () => h.useMarkNotificationRead(), 'id-1'],
  ['useMarkAllNotificationsRead', () => h.useMarkAllNotificationsRead(), undefined],
  ['useCreateReportTemplate', () => h.useCreateReportTemplate(), { name: 'name-1', description: 'description-1', type: 'type-1', queryConfig: { dataSource: 'dataSource-1', columns: [{ field: 'field-1', label: 'label-1', aggregation: 'aggregation-1' }], filters: [{ field: 'field-1', operator: 'operator-1', value: 'value-1', value2: 'value2-1' }], sort: { field: 'field-1', direction: 'asc' } }, outputFormat: ['outputFormat-1'], parameters: [{ name: 'name-1', type: 'type-1', defaultValue: 'defaultValue-1' }], columns: ['columns-1'], filters: { key: 'filters-1' } }],
  ['useDeleteReportTemplate', () => h.useDeleteReportTemplate(), 'id-1'],
  ['useExecuteReport', () => h.useExecuteReport(), { templateId: 'templateId-1', options: { outputFormat: 'outputFormat-1', dateRangeStart: 'dateRangeStart-1', dateRangeEnd: 'dateRangeEnd-1', filters: { key: 'filters-1' } } }],
  ['useCreateReportSchedule', () => h.useCreateReportSchedule(), { templateId: 'templateId-1', name: 'name-1', description: 'description-1', scheduleType: 'daily', cronExpression: 'cronExpression-1', timezone: 'timezone-1', deliveryMethod: 'workspace', recipients: ['recipients-1'], emailSubject: 'emailSubject-1', emailBody: 'emailBody-1', webhookUrl: 'webhookUrl-1', slackChannel: 'slackChannel-1', outputFormat: 'outputFormat-1', customFilters: { key: 'customFilters-1' }, dateRangeType: 'dateRangeType-1' }],
  ['useUpdateReportSchedule', () => h.useUpdateReportSchedule(), { id: 'id-1', data: { key: 'data-1' } }],
  ['useDeleteReportSchedule', () => h.useDeleteReportSchedule(), 'id-1'],
  ['useCreateSavedReport', () => h.useCreateSavedReport(), { name: 'name-1', description: 'description-1', reportType: 'reportType-1', filters: { key: 'filters-1' }, groupings: ['groupings-1'], dateRangeType: 'dateRangeType-1', chartType: 'chartType-1', sortBy: 'sortBy-1', sortOrder: 'sortOrder-1' }],
  ['useDeleteSavedReport', () => h.useDeleteSavedReport(), 'id-1'],
  ['useCreateDashboardWidget', () => h.useCreateDashboardWidget(), { widgetType: 'chart', title: 'title-1', positionX: 2, positionY: 2, width: 2, height: 2, dataSource: 'dataSource-1', filters: { key: 'filters-1' }, refreshInterval: 2, chartType: 'line', chartConfig: { key: 'chartConfig-1' }, colorScheme: 'colorScheme-1', showLegend: true }],
  ['useUpdateDashboardWidget', () => h.useUpdateDashboardWidget(), { id: 'id-1', data: { key: 'data-1' } }],
  ['useDeleteDashboardWidget', () => h.useDeleteDashboardWidget(), 'id-1'],
  ['useCreateCloudAccount', () => h.useCreateCloudAccount(), { provider: 'aws', accountId: 'accountId-1', name: 'name-1', description: 'description-1', credentialType: 'access_key', credentials: { key: 'credentials-1' }, roleArn: 'roleArn-1', externalId: 'externalId-1', syncEnabled: true, syncInterval: 2, regions: ['regions-1'] }],
  ['useUpdateCloudAccount', () => h.useUpdateCloudAccount(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', credentialType: 'access_key', credentials: { key: 'credentials-1' }, syncEnabled: true, syncInterval: 2, regions: ['regions-1'] } }],
  ['useDeleteCloudAccount', () => h.useDeleteCloudAccount(), 'id-1'],
  ['useTestCloudAccountConnection', () => h.useTestCloudAccountConnection(), 'id-1'],
  ['useMapCloudResource', () => h.useMapCloudResource(), { id: 'id-1', applicationId: 'applicationId-1', environmentId: 'environmentId-1' }],
  ['useUnmapCloudResource', () => h.useUnmapCloudResource(), 'id-1'],
  ['useCreateCloudMappingRule', () => h.useCreateCloudMappingRule(), { name: 'name-1', description: 'description-1', priority: 2, provider: 'aws', resourceType: 'resourceType-1', tagKey: 'tagKey-1', tagValuePattern: 'tagValuePattern-1', applicationId: 'applicationId-1', environmentType: 'environmentType-1' }],
  ['useDeleteCloudMappingRule', () => h.useDeleteCloudMappingRule(), 'id-1'],
  ['useApplyCloudMappingRules', () => h.useApplyCloudMappingRules(), undefined],
  ['useCreateOncallSchedule', () => h.useCreateOncallSchedule(), { name: 'name-1', description: 'description-1', timezone: 'timezone-1', groupId: 'groupId-1', rotationType: 'daily', rotationLength: 2, handoffTime: 'handoffTime-1', handoffDay: 2, rotationEnabled: true, color: 'color-1' }],
  ['useUpdateOncallSchedule', () => h.useUpdateOncallSchedule(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', timezone: 'timezone-1', groupId: 'groupId-1', rotationType: 'daily', rotationLength: 2, handoffTime: 'handoffTime-1', handoffDay: 2, rotationEnabled: true, isActive: true, color: 'color-1' } }],
  ['useDeleteOncallSchedule', () => h.useDeleteOncallSchedule(), 'id-1'],
  ['useAddToRotation', () => h.useAddToRotation(), { scheduleId: 'scheduleId-1', userId: 'userId-1', position: 2 }],
  ['useRemoveFromRotation', () => h.useRemoveFromRotation(), { scheduleId: 'scheduleId-1', rotationId: 'rotationId-1' }],
  ['useCreateOncallShift', () => h.useCreateOncallShift(), { scheduleId: 'scheduleId-1', data: { userId: 'userId-1', startTime: 'startTime-1', endTime: 'endTime-1', shiftType: 'primary', layer: 2 } }],
  ['useDeleteOncallShift', () => h.useDeleteOncallShift(), { scheduleId: 'scheduleId-1', shiftId: 'shiftId-1' }],
  ['useCreateOncallOverride', () => h.useCreateOncallOverride(), { scheduleId: 'scheduleId-1', data: { userId: 'userId-1', startTime: 'startTime-1', endTime: 'endTime-1', reason: 'reason-1', originalUserId: 'originalUserId-1' } }],
  ['useCreateEscalationPolicy', () => h.useCreateEscalationPolicy(), { name: 'name-1', description: 'description-1', repeatCount: 2, repeatDelayMinutes: 2, isDefault: true }],
  ['useUpdateEscalationPolicy', () => h.useUpdateEscalationPolicy(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', repeatCount: 2, repeatDelayMinutes: 2, isDefault: true, isActive: true } }],
  ['useDeleteEscalationPolicy', () => h.useDeleteEscalationPolicy(), 'id-1'],
  ['useAddPolicyStep', () => h.useAddPolicyStep(), { policyId: 'policyId-1', data: { stepNumber: 2, delayMinutes: 2, notifyType: 'schedule', scheduleId: 'scheduleId-1', userId: 'userId-1', groupId: 'groupId-1', notificationChannels: ['email'] } }],
  ['useUpdatePolicyStep', () => h.useUpdatePolicyStep(), { policyId: 'policyId-1', stepId: 'stepId-1', data: { stepNumber: 2, delayMinutes: 2, notifyType: 'schedule', scheduleId: 'scheduleId-1', userId: 'userId-1', groupId: 'groupId-1', notificationChannels: ['email'] } }],
  ['useDeletePolicyStep', () => h.useDeletePolicyStep(), { policyId: 'policyId-1', stepId: 'stepId-1' }],
  ['useCreateSwapRequest', () => h.useCreateSwapRequest(), { scheduleId: 'scheduleId-1', originalStart: 'originalStart-1', originalEnd: 'originalEnd-1', offeredToUserId: 'offeredToUserId-1', reason: 'reason-1', expiresAt: 'expiresAt-1' }],
  ['useUpdateSwapRequest', () => h.useUpdateSwapRequest(), { id: 'id-1', data: { offeredToUserId: 'offeredToUserId-1', reason: 'reason-1', expiresAt: 'expiresAt-1' } }],
  ['useCancelSwapRequest', () => h.useCancelSwapRequest(), 'id-1'],
  ['useAcceptSwap', () => h.useAcceptSwap(), { id: 'id-1', message: 'message-1' }],
  ['useRejectSwap', () => h.useRejectSwap(), { id: 'id-1', message: 'message-1' }],
  ['useAdminApproveSwap', () => h.useAdminApproveSwap(), { id: 'id-1', message: 'message-1' }],
  ['useCreateKBArticle', () => h.useCreateKBArticle(), { title: 'title-1', content: 'content-1', summary: 'summary-1', type: 'how_to', visibility: 'public', categoryId: 'categoryId-1', tags: ['tags-1'], keywords: ['keywords-1'], relatedProblemId: 'relatedProblemId-1', relatedIssueId: 'relatedIssueId-1' }],
  ['useUpdateKBArticle', () => h.useUpdateKBArticle(), { id: 'id-1', data: { expectedVersion: 2, title: 'title-1', content: 'content-1', summary: 'summary-1', type: 'how_to', visibility: 'public', categoryId: 'categoryId-1', tags: ['tags-1'], keywords: ['keywords-1'] } }],
  ['useDeleteKBArticle', () => h.useDeleteKBArticle(), 'id-1'],
  ['useSubmitKBArticleForReview', () => h.useSubmitKBArticleForReview(), 'id-1'],
  ['usePublishKBArticle', () => h.usePublishKBArticle(), 'id-1'],
  ['useArchiveKBArticle', () => h.useArchiveKBArticle(), 'id-1'],
  ['useRevertKBArticleToDraft', () => h.useRevertKBArticleToDraft(), 'id-1'],
  ['useSubmitKBFeedback', () => h.useSubmitKBFeedback(), { id: 'id-1', isHelpful: true, comment: 'comment-1' }],
  ['useCreateKBCategory', () => h.useCreateKBCategory(), { name: 'name-1', description: 'description-1', parentId: 'parentId-1', icon: 'icon-1', sortOrder: 2 }],
  ['useUpdateKBCategory', () => h.useUpdateKBCategory(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', parentId: 'parentId-1', icon: 'icon-1', sortOrder: 2 } }],
  ['useDeleteKBCategory', () => h.useDeleteKBCategory(), 'id-1'],
  ['useLinkKBArticle', () => h.useLinkKBArticle(), { id: 'id-1', problemId: 'problemId-1', issueId: 'issueId-1' }],
  ['useCreateSlaPolicy', () => h.useCreateSlaPolicy(), { name: 'name-1', description: 'description-1', entityType: 'issue', isDefault: true, calendarId: 'calendarId-1', pauseStatuses: ['pauseStatuses-1'], warningPercentages: [2], targets: [{ metricType: 'response_time', priority: 'critical', targetMinutes: 2, warningThresholdPercent: 2 }] }],
  ['useUpdateSlaPolicy', () => h.useUpdateSlaPolicy(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', isDefault: true, isActive: true, calendarId: 'calendarId-1', pauseStatuses: ['pauseStatuses-1'], warningPercentages: [2] } }],
  ['useDeleteSlaPolicy', () => h.useDeleteSlaPolicy(), 'id-1'],
  ['useCreateSlaTarget', () => h.useCreateSlaTarget(), { policyId: 'policyId-1', data: { metricType: 'response_time', priority: 'critical', targetMinutes: 2, warningThresholdPercent: 2, businessHoursOnly: true } }],
  ['useUpdateSlaTarget', () => h.useUpdateSlaTarget(), { id: 'id-1', data: { targetMinutes: 2, warningThresholdPercent: 2 } }],
  ['useDeleteSlaTarget', () => h.useDeleteSlaTarget(), 'id-1'],
  ['useCreateWorkflowRule', () => h.useCreateWorkflowRule(), { name: 'name-1', description: 'description-1', entityType: 'issue', triggerType: 'scheduled', isActive: true, conditions: [{ field: 'field-1', operator: 'equals', value: 'value-1', logical_operator: 'AND' }], actions: [{ action_type: 'set_field', parameters: { key: 'parameters-1' }, order: 2 }], executionOrder: 2, stopOnMatch: true }],
  ['useUpdateWorkflowRule', () => h.useUpdateWorkflowRule(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', isActive: true, conditions: [{ field: 'field-1', operator: 'equals', value: 'value-1', logical_operator: 'AND' }], actions: [{ action_type: 'set_field', parameters: { key: 'parameters-1' }, order: 2 }], executionOrder: 2, stopOnMatch: true } }],
  ['useDeleteWorkflowRule', () => h.useDeleteWorkflowRule(), 'id-1'],
  ['useToggleWorkflowRule', () => h.useToggleWorkflowRule(), 'id-1'],
  ['useTestWorkflowRule', () => h.useTestWorkflowRule(), { id: 'id-1', entityData: { key: 'entityData-1' } }],
  ['useCreateAsset', () => h.useCreateAsset(), { name: 'name-1', description: 'description-1', assetType: 'hardware', category: 'other', status: 'active', location: 'location-1', department: 'department-1', ownerId: 'ownerId-1', assignedToId: 'assignedToId-1', manufacturer: 'manufacturer-1', model: 'model-1', serialNumber: 'serialNumber-1', version: 'version-1', licenseType: 'licenseType-1', licenseCount: 2, licenseExpiry: 'licenseExpiry-1', purchaseDate: 'purchaseDate-1', purchaseCost: 2, warrantyExpiry: 'warrantyExpiry-1', vendor: 'vendor-1', poNumber: 'poNumber-1', ipAddress: 'ipAddress-1', macAddress: 'macAddress-1', hostname: 'hostname-1', attributes: { key: 'attributes-1' } }],
  ['useUpdateAsset', () => h.useUpdateAsset(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', status: 'active', location: 'location-1', department: 'department-1', ownerId: 'ownerId-1', assignedToId: 'assignedToId-1', manufacturer: 'manufacturer-1', model: 'model-1', serialNumber: 'serialNumber-1', version: 'version-1', licenseType: 'licenseType-1', licenseCount: 2, licenseExpiry: 'licenseExpiry-1', purchaseDate: 'purchaseDate-1', purchaseCost: 2, warrantyExpiry: 'warrantyExpiry-1', vendor: 'vendor-1', poNumber: 'poNumber-1', ipAddress: 'ipAddress-1', macAddress: 'macAddress-1', hostname: 'hostname-1', attributes: { key: 'attributes-1' } } }],
  ['useDeleteAsset', () => h.useDeleteAsset(), 'id-1'],
  ['useCreateAssetRelationship', () => h.useCreateAssetRelationship(), { assetId: 'assetId-1', childAssetId: 'childAssetId-1', relationshipType: 'relationshipType-1' }],
  ['useDeleteAssetRelationship', () => h.useDeleteAssetRelationship(), 'relationshipId-1'],
  ['useLinkAssetToIssue', () => h.useLinkAssetToIssue(), { assetId: 'assetId-1', issueId: 'issueId-1' }],
  ['useUnlinkAssetFromIssue', () => h.useUnlinkAssetFromIssue(), { assetId: 'assetId-1', issueId: 'issueId-1' }],
  ['useCreateEmailConfig', () => h.useCreateEmailConfig(), { name: 'name-1', emailAddress: 'emailAddress-1', provider: 'sendgrid', defaultPriority: 'critical', defaultApplicationId: 'defaultApplicationId-1', defaultAssignedGroup: 'defaultAssignedGroup-1', autoReplyEnabled: true, autoReplyTemplate: 'autoReplyTemplate-1', spamFilterEnabled: true, allowedDomains: ['allowedDomains-1'], blockedDomains: ['blockedDomains-1'] }],
  ['useUpdateEmailConfig', () => h.useUpdateEmailConfig(), { id: 'id-1', data: { name: 'name-1', isActive: true, defaultPriority: 'critical', defaultApplicationId: 'defaultApplicationId-1', defaultAssignedGroup: 'defaultAssignedGroup-1', autoReplyEnabled: true, autoReplyTemplate: 'autoReplyTemplate-1', spamFilterEnabled: true, allowedDomains: ['allowedDomains-1'], blockedDomains: ['blockedDomains-1'] } }],
  ['useDeleteEmailConfig', () => h.useDeleteEmailConfig(), 'id-1'],
  ['useTestEmail', () => h.useTestEmail(), { to: 'to-1', subject: 'subject-1', body: 'body-1' }],
  ['useCreateApiKey', () => h.useCreateApiKey(), { name: 'name-1', description: 'description-1', permissions: ['permissions-1'], rateLimit: 2, expiresAt: 'expiresAt-1', ipWhitelist: ['ipWhitelist-1'] }],
  ['useUpdateApiKey', () => h.useUpdateApiKey(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', permissions: ['permissions-1'], rateLimit: 2, isActive: true, expiresAt: 'expiresAt-1', ipWhitelist: ['ipWhitelist-1'] } }],
  ['useDeleteApiKey', () => h.useDeleteApiKey(), 'id-1'],
  ['useValidateApiKey', () => h.useValidateApiKey(), 'key-1'],
  ['useCreateWebhook', () => h.useCreateWebhook(), { name: 'name-1', description: 'description-1', url: 'url-1', secret: 'secret-1', events: ['events-1'], filters: { key: 'filters-1' }, retryCount: 2, retryDelay: 2, timeout: 2, customHeaders: { key: 'customHeaders-1' } }],
  ['useUpdateWebhook', () => h.useUpdateWebhook(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', url: 'url-1', secret: 'secret-1', events: ['events-1'], filters: { key: 'filters-1' }, isActive: true, retryCount: 2, retryDelay: 2, timeout: 2, customHeaders: { key: 'customHeaders-1' } } }],
  ['useDeleteWebhook', () => h.useDeleteWebhook(), 'id-1'],
  ['useTestWebhook', () => h.useTestWebhook(), 'id-1'],
  ['useCreateIntegration', () => h.useCreateIntegration(), { name: 'name-1', type: 'type-1', description: 'description-1', config: { key: 'config-1' }, credentials: { key: 'credentials-1' }, syncEnabled: true, syncInterval: 2, syncDirection: 'inbound', fieldMappings: { key: 'fieldMappings-1' } }],
  ['useUpdateIntegration', () => h.useUpdateIntegration(), { id: 'id-1', data: { name: 'name-1', description: 'description-1', config: { key: 'config-1' }, credentials: { key: 'credentials-1' }, isActive: true, syncEnabled: true, syncInterval: 2, syncDirection: 'inbound', fieldMappings: { key: 'fieldMappings-1' } } }],
  ['useDeleteIntegration', () => h.useDeleteIntegration(), 'id-1'],
  ['useTestIntegration', () => h.useTestIntegration(), 'id-1'],
  ['useCreateServiceRequest', () => h.useCreateServiceRequest(), { catalogItemId: 'catalogItemId-1', requestedForId: 'requestedForId-1', priority: 'critical', formData: { key: 'formData-1' }, notes: 'notes-1', costCenter: 'costCenter-1' }],
  ['useUpdateServiceRequest', () => h.useUpdateServiceRequest(), { id: 'id-1', data: { priority: 'critical', formData: { key: 'formData-1' }, notes: 'notes-1', costCenter: 'costCenter-1' } }],
  ['useAssignServiceRequest', () => h.useAssignServiceRequest(), { id: 'id-1', assignedTo: 'assignedTo-1' }],
  ['useStartServiceRequest', () => h.useStartServiceRequest(), 'id-1'],
  ['useCompleteServiceRequest', () => h.useCompleteServiceRequest(), { id: 'id-1', notes: 'notes-1' }],
  ['useCancelServiceRequest', () => h.useCancelServiceRequest(), { id: 'id-1', reason: 'reason-1' }],
  ['useApproveRequest', () => h.useApproveRequest(), { requestId: 'requestId-1', approvalId: 'approvalId-1', comments: 'comments-1' }],
  ['useRejectRequest', () => h.useRejectRequest(), { requestId: 'requestId-1', approvalId: 'approvalId-1', comments: 'comments-1' }],
  ['useDelegateApproval', () => h.useDelegateApproval(), { requestId: 'requestId-1', approvalId: 'approvalId-1', delegateTo: 'delegateTo-1', comments: 'comments-1' }],
  ['useAddRequestComment', () => h.useAddRequestComment(), { id: 'id-1', content: 'content-1', isInternal: true }],
  ['useCreateCabMeeting', () => h.useCreateCabMeeting(), { title: 'title-1', description: 'description-1', meetingDate: '2026-03-04T15:00:00Z', endDate: '2026-03-04T16:00:00Z', location: 'location-1', meetingLink: 'meetingLink-1' }],
  ['useUpdateCabMeeting', () => h.useUpdateCabMeeting(), { id: 'id-1', data: { title: 'title-1', description: 'description-1', meetingDate: '2026-03-04T15:00:00Z', endDate: '2026-03-04T16:00:00Z', location: 'location-1', meetingLink: 'meetingLink-1' } }],
  ['useDeleteCabMeeting', () => h.useDeleteCabMeeting(), 'id-1'],
  ['useStartCabMeeting', () => h.useStartCabMeeting(), 'id-1'],
  ['useCompleteCabMeeting', () => h.useCompleteCabMeeting(), 'id-1'],
  ['useCancelCabMeeting', () => h.useCancelCabMeeting(), { id: 'id-1', reason: 'reason-1' }],
  ['useAddCabAttendee', () => h.useAddCabAttendee(), { meetingId: 'meetingId-1', userId: 'userId-1', role: 'chair' }],
  ['useRemoveCabAttendee', () => h.useRemoveCabAttendee(), { meetingId: 'meetingId-1', attendeeId: 'attendeeId-1' }],
  ['useUpdateAttendeeStatus', () => h.useUpdateAttendeeStatus(), { meetingId: 'meetingId-1', attendeeId: 'attendeeId-1', status: 'pending' }],
  ['useAddCabChange', () => h.useAddCabChange(), { meetingId: 'meetingId-1', changeId: 'changeId-1', order: 2 }],
  ['useRemoveCabChange', () => h.useRemoveCabChange(), { meetingId: 'meetingId-1', changeId: 'changeId-1' }],
  ['useReorderCabChanges', () => h.useReorderCabChanges(), { meetingId: 'meetingId-1', changeIds: ['changeIds-1'] }],
  ['useGenerateAgenda', () => h.useGenerateAgenda(), 'meetingId-1'],
  ['useUpdateAgenda', () => h.useUpdateAgenda(), { meetingId: 'meetingId-1', agenda: 'agenda-1' }],
  ['useRecordDecision', () => h.useRecordDecision(), { meetingId: 'meetingId-1', changeId: 'changeId-1', decision: 'approved', notes: 'notes-1' }],
  ['useAddActionItem', () => h.useAddActionItem(), { meetingId: 'meetingId-1', description: 'description-1', assigneeId: 'assigneeId-1', dueDate: 'dueDate-1' }],
  ['useUpdateActionItem', () => h.useUpdateActionItem(), { meetingId: 'meetingId-1', itemId: 'itemId-1', data: { description: 'description-1', assigneeId: 'assigneeId-1', dueDate: 'dueDate-1', status: 'completed' } }],
  ['useDeleteActionItem', () => h.useDeleteActionItem(), { meetingId: 'meetingId-1', itemId: 'itemId-1' }],
  ['useSaveMinutes', () => h.useSaveMinutes(), { meetingId: 'meetingId-1', minutes: 'minutes-1' }],
  ['useDistributeMinutes', () => h.useDistributeMinutes(), 'meetingId-1'],
];

beforeAll(() => {
  api.defaults.adapter = adapter;
  vi.spyOn(axios, 'get').mockResolvedValue({ data: { csrfToken: 'csrf' } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => vi.restoreAllMocks());
beforeEach(() => {
  sent.length = 0;
  failing = false;
  useAuthStore.setState({
    isAuthenticated: true,
    user: { id: 'me', email: 'me@acme.test', name: 'Me', tenantSlug: 'acme', roles: ['admin'] },
  });
});

async function runQuery(call: () => unknown) {
  const { wrapper, client } = setup();
  const { result, unmount } = renderHook(() => call() as Query, { wrapper });
  await waitFor(() => expect(result.current.isSuccess || result.current.isError).toBe(true));
  const state = result.current;
  unmount();
  client.clear();
  return state;
}

describe('hooks/useApi', () => {
  it('has a case for every exported hook', () => {
    const exported = Object.keys(h).filter((name) => name.startsWith('use'));
    const covered = new Set([...queries, ...mutations].map(([name]) => name));
    expect(exported.filter((name) => !covered.has(name))).toEqual([]);
  });

  it.each(queries)('%s reads from the API', async (_name, call) => {
    await runQuery(call);
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.method).toBe('GET');
      expect(request.url).not.toMatch(/undefined|null|\[object|NaN/);
    }
    expect(sent).toMatchSnapshot();
  });

  const needsKey: [string, () => unknown][] = [
    ['useIssue', () => h.useIssue('')],
    ['useIssueHistory', () => h.useIssueHistory('')],
    ['useIssueComments', () => h.useIssueComments('')],
    ['useIssueLinkedProblem', () => h.useIssueLinkedProblem('')],
    ['useProblem', () => h.useProblem('')],
    ['useProblemComments', () => h.useProblemComments('')],
    ['useProblemWorklogs', () => h.useProblemWorklogs('')],
    ['useProblemLinkedIssues', () => h.useProblemLinkedIssues('')],
    ['useProblemHistory', () => h.useProblemHistory('')],
    ['useChange', () => h.useChange('')],
    ['useChangeComments', () => h.useChangeComments('')],
    ['useApplication', () => h.useApplication('')],
    ['useApplicationHealth', () => h.useApplicationHealth('')],
    ['useCatalogItem', () => h.useCatalogItem('')],
    ['useUser', () => h.useUser('')],
    ['useReportTemplate', () => h.useReportTemplate('')],
    ['useReportExecution', () => h.useReportExecution('')],
    ['useReportSchedule', () => h.useReportSchedule('')],
    ['useCloudAccount', () => h.useCloudAccount('')],
    ['useCloudResource', () => h.useCloudResource('')],
    ['useCloudResourcesByApplication', () => h.useCloudResourcesByApplication('')],
    ['useOncallSchedule', () => h.useOncallSchedule('')],
    ['useOncallRotations', () => h.useOncallRotations('')],
    ['useEscalationPolicy', () => h.useEscalationPolicy('')],
    ['usePolicySteps', () => h.usePolicySteps('')],
    ['useShiftSwap', () => h.useShiftSwap('')],
    ['useKBArticle', () => h.useKBArticle('')],
    ['useKBArticleBySlug', () => h.useKBArticleBySlug('')],
    ['useKBArticleHistory', () => h.useKBArticleHistory('')],
    ['useKBArticlesForProblem', () => h.useKBArticlesForProblem('')],
    ['useKBArticlesForIssue', () => h.useKBArticlesForIssue('')],
    ['useSlaPolicy', () => h.useSlaPolicy('')],
    ['useWorkflowRule', () => h.useWorkflowRule('')],
    ['useWorkflowFields', () => h.useWorkflowFields('')],
    ['useWorkflowActions', () => h.useWorkflowActions('')],
    ['useAsset', () => h.useAsset('')],
    ['useAssetRelationships', () => h.useAssetRelationships('')],
    ['useAssetIssues', () => h.useAssetIssues('')],
    ['useAssetChanges', () => h.useAssetChanges('')],
    ['useEmailConfig', () => h.useEmailConfig('')],
    ['useApiKey', () => h.useApiKey('')],
    ['useWebhook', () => h.useWebhook('')],
    ['useIntegration', () => h.useIntegration('')],
    ['useServiceRequest', () => h.useServiceRequest('')],
    ['useRequestApprovals', () => h.useRequestApprovals('')],
    ['useRequestComments', () => h.useRequestComments('')],
    ['useRequestHistory', () => h.useRequestHistory('')],
    ['useCabMeeting', () => h.useCabMeeting('')],
    ['useCabMeetingAttendees', () => h.useCabMeetingAttendees('')],
    ['useCabMeetingChanges', () => h.useCabMeetingChanges('')],
    ['useCabMeetingDecisions', () => h.useCabMeetingDecisions('')],
    ['useCabActionItems', () => h.useCabActionItems('')],
    ['useCabMinutes', () => h.useCabMinutes('')],
  ];

  it.each(needsKey)('%s stays idle until it has the record it reads', async (_name, call) => {
    const { wrapper } = setup();
    const { result } = renderHook(() => call() as Query, { wrapper });
    await act(async () => {});
    expect(result.current.fetchStatus).toBe('idle');
    expect(sent).toEqual([]);
  });

  it.each(mutations)('%s writes and refreshes what it changed', async (_name, call, variables) => {
    const { wrapper, cache } = setup();
    const { result } = renderHook(() => call() as Mutation, { wrapper });
    await act(async () => {
      await result.current.mutateAsync(variables);
    });
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) expect(request.url).not.toMatch(/undefined|null|\[object|NaN/);
    expect({ sent, cache }).toMatchSnapshot();
  });

  it.each(mutations)('%s reports a rejected write and keeps the cache', async (_name, call, variables) => {
    failing = true;
    const { wrapper, cache } = setup();
    const { result } = renderHook(() => call() as Mutation, { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(variables)).rejects.toThrow();
    });
    // Nothing is written into the cache; hooks that refetch after a conflict are in the snapshot.
    expect(cache.filter((entry) => !entry.startsWith('invalidateQueries'))).toEqual([]);
    expect(cache).toMatchSnapshot();
  });
});
