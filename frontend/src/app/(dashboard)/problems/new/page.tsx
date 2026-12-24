'use client';

import { useTranslations } from 'next-intl';

import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreateProblem, useApplications, useUsers, useGroups } from '@/hooks/useApi';

export default function NewProblemPage() {
  const t = useTranslations('problems.new');
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  const createProblem = useCreateProblem();
  const { data: applicationsData } = useApplications();
  const { data: usersData } = useUsers();
  const { data: groupsData } = useGroups();

  const applications = applicationsData?.data || [];
  const users = usersData?.data || [];
  const groups = groupsData?.data || [];

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    priority: 'medium' as 'critical' | 'high' | 'medium' | 'low',
    urgency: 'medium' as 'immediate' | 'high' | 'medium' | 'low',
    impact: 'moderate' as 'widespread' | 'significant' | 'moderate' | 'minor',
    problemType: 'reactive' as 'reactive' | 'proactive',
    applicationId: '',
    assignedGroup: '',
    assignedTo: '',
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.title.trim()) {
      newErrors.title = t('titleIsRequired');
    } else if (formData.title.length < 5) {
      newErrors.title = t('titleMustBeAtLeast5');
    }

    if (!formData.description.trim()) {
      newErrors.description = t('descriptionIsRequired');
    } else if (formData.description.length < 10) {
      newErrors.description = t('descriptionMustBeAtLeast10');
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!validateForm()) {
      return;
    }

    try {
      await createProblem.mutateAsync({
        title: formData.title,
        description: formData.description,
        priority: formData.priority,
        urgency: formData.urgency,
        impact: formData.impact,
        problemType: formData.problemType,
        applicationId: formData.applicationId || undefined,
        assignedTo: formData.assignedTo || undefined,
        assignedGroup: formData.assignedGroup || undefined,
      });
      router.push('/problems');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateProblemPleaseTry');
      setError(message);
    }
  };

  const handleChange = (field: string) => (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    setFormData((prev) => ({ ...prev, [field]: e.target.value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: '' }));
    }
  };

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center space-x-4">
        <button
          onClick={() => router.back()}
          className="p-2 hover:bg-background rounded-md"
        >
          <ArrowLeft className="h-5 w-5 text-muted" />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('createNewProblem')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('initiateRootCauseAnalysisForRecurring')}
          </p>
        </div>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {error && (
          
          <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-md">
            <AlertTriangle className="h-4 w-4" />
            {error}
          </div>
        )}

        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('problemDetails')}</h2>

          <Input
            id="title"
            type="text"
            label={t('title')}
            placeholder={t('briefSummaryOfTheProblem')}
            value={formData.title}
            onChange={handleChange('title')}
            error={errors.title}
            required
          />

          <div>
            <label
              htmlFor="description"
              className="block text-sm font-medium text-secondary mb-1"
            >
              {t('description')}{' '}<span className="text-error">*</span>
            </label>
            <textarea
              id="description"
              rows={5}
              placeholder={t('detailedDescriptionOfTheProblemSymptoms')}
              value={formData.description}
              onChange={handleChange('description')}
              className={`w-full px-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 ${
                errors.description ? 'border-red-500' : 'border-border-strong'
              }`}
              required
            />
            {errors.description && (
              
              <p className="mt-1 text-sm text-error">{errors.description}</p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="problemType"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('problemType')}
              </label>
              <select
                id="problemType"
                value={formData.problemType}
                onChange={handleChange('problemType')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="reactive">{t('reactiveFromIncident')}</option>
                <option value="proactive">{t('proactiveTrendAnalysis')}</option>
              </select>
              <p className="mt-1 text-xs text-muted">
                {t('reactiveCreatedFromRecurringIncidentsProactive')}
              </p>
            </div>

            <div>
              <label
                htmlFor="applicationId"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('application')}
              </label>
              <select
                id="applicationId"
                value={formData.applicationId}
                onChange={handleChange('applicationId')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">{t('selectAnApplicationOptional')}</option>
                {applications.map((app: { id: string; name: string }) => (
                  
                  <option key={app.id} value={app.id}>
                    {app.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('priorityImpact')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="priority"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('priority')}
              </label>
              <select
                id="priority"
                value={formData.priority}
                onChange={handleChange('priority')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="critical">{t('critical')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="urgency"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('urgency')}
              </label>
              <select
                id="urgency"
                value={formData.urgency}
                onChange={handleChange('urgency')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="immediate">{t('immediate')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="impact"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('impact')}
              </label>
              <select
                id="impact"
                value={formData.impact}
                onChange={handleChange('impact')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="widespread">{t('widespread')}</option>
                <option value="significant">{t('significant')}</option>
                <option value="moderate">{t('moderate')}</option>
                <option value="minor">{t('minor')}</option>
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('assignment')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="assignedGroup"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('assignmentGroup')}
              </label>
              <select
                id="assignedGroup"
                value={formData.assignedGroup}
                onChange={handleChange('assignedGroup')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">{t('selectAGroupOptional')}</option>
                {groups.map((group: { id: string; name: string }) => (
                  
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="assignedTo"
                className="block text-sm font-medium text-secondary mb-1"
              >
                {t('assignedTo')}
              </label>
              <select
                id="assignedTo"
                value={formData.assignedTo}
                onChange={handleChange('assignedTo')}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">{t('selectAUserOptional')}</option>
                {users.map((user: { id: string; name: string }) => (
                  
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Form Actions */}
        <div className="flex justify-end space-x-4">
          <Link href="/problems">
            <Button type="button" variant="outline">
              {t('cancel')}
            </Button>
          </Link>
          <Button type="submit" isLoading={createProblem.isPending}>
            {t('createProblem')}
          </Button>
        </div>
      </form>
    </div>
  );
}
