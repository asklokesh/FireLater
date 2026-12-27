import type { Translator } from '@/i18n/types';
import type { Problem } from '@/hooks/useApi';
import { plainField, richTextForEdit } from '@/lib/rich-text';

const columns = {
  title: 'title',
  description: 'description',
  priority: 'priority',
  impact: 'impact',
  urgency: 'urgency',
  assignedTo: 'assigned_to',
  assignedGroup: 'assigned_group',
  applicationId: 'application_id',
} as const;
export type ProblemField = keyof typeof columns;
export const makeProblemLabels = (t: Translator): Record<ProblemField, string> => ({
  title: t('title'),
  description: t('description'),
  priority: t('priority'),
  impact: t('impact'),
  urgency: t('urgency'),
  assignedTo: t('assignee'),
  assignedGroup: t('assignmentGroup'),
  applicationId: t('application'),
});
export function problemFields(problem?: Problem) {
  return {
    title: plainField(problem?.title ?? ''),
    description: richTextForEdit(problem?.description),
    priority: problem?.priority ?? 'medium',
    impact: problem?.impact ?? '',
    urgency: problem?.urgency ?? '',
    assignedTo: problem?.assigned_to ?? '',
    assignedGroup: problem?.assigned_group ?? '',
    applicationId: problem?.application_id ?? '',
  };
}
export function problemChanges(original: Problem, values: ReturnType<typeof problemFields>) {
  const base = problemFields(original);
  const dirty = (Object.keys(columns) as ProblemField[]).filter((key) => base[key] !== values[key]);
  if (!dirty.length) return null;
  const expectedFields = Object.fromEntries(dirty.map((key) => [key, original[columns[key]] ?? null]));
  return {
    ...Object.fromEntries(
      dirty.map((key) => [key, key === 'description' ? values[key] : values[key] || null]),
    ),
    expectedFields,
  };
}
