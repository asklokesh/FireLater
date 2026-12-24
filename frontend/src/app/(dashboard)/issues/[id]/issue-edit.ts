import type { Translator } from '@/i18n/types';
import type { Issue } from '@/hooks/useApi';
import type { issuesApi } from '@/lib/api';
import { mergeDraftFields } from '@/lib/edit-draft';
import { richTextForEdit } from '@/lib/rich-text';

export const makeIssueFieldLabels = (t: Translator) => ({
  title: t('title'),
  description: t('description'),
  priority: t('priority'),
  severity: t('severity'),
  assignedTo: t('assignee'),
  assignedGroup: t('assignmentGroup'),
  applicationId: t('application'),
});

export type EditField = keyof ReturnType<typeof makeIssueFieldLabels>;
export function issueFields(issue?: Issue) {
  return {
    title: issue?.title ?? '',
    description: richTextForEdit(issue?.description ?? ''),
    priority: issue?.priority ?? 'medium',
    severity: issue?.severity ?? ('' as const),
    assignedTo: issue?.assigned_to ?? '',
    assignedGroup: issue?.assigned_group ?? '',
    applicationId: issue?.application_id ?? '',
  };
}
type Fields = ReturnType<typeof issueFields>;

export interface IssueDraft {
  version: string;
  original: Fields;
  values: Fields;
  conflicts: EditField[];
}
export function beginIssueDraft(issue: Issue): IssueDraft {
  const values = issueFields(issue);
  return { version: issue.version ?? issue.updated_at, original: values, values, conflicts: [] };
}
export function rebaseIssueDraft(draft: IssueDraft, latest: Issue): IssueDraft {
  const next = beginIssueDraft(latest);
  return { ...next, ...mergeDraftFields(draft.original, draft.values, next.original) };
}
export function changedIssueFields(draft: IssueDraft): Parameters<typeof issuesApi.update>[1] {
  const changed: Parameters<typeof issuesApi.update>[1] = {};
  const { values, original } = draft;
  if (values.title !== original.title) changed.title = values.title;
  if (values.description !== original.description) changed.description = values.description;
  if (values.priority !== original.priority) changed.priority = values.priority;
  if (values.severity !== original.severity) changed.severity = values.severity || null;
  if (values.assignedTo !== original.assignedTo) changed.assignedTo = values.assignedTo || null;
  if (values.assignedGroup !== original.assignedGroup) changed.assignedGroup = values.assignedGroup || null;
  if (values.applicationId !== original.applicationId) changed.applicationId = values.applicationId || null;
  return changed;
}
