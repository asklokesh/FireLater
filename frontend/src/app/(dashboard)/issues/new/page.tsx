'use client';

import { useTranslations } from 'next-intl';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreateIssue, useApplications, useUsers, useGroups } from '@/hooks/useApi';

export default function NewIssuePage() {
  const t = useTranslations('issues.new');
  const router = useRouter();
  const searchParams = useSearchParams();
  const applicationId = searchParams.get('application');
  const [error, setError] = useState<string | null>(null);

  const createIssue = useCreateIssue();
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
    applicationId: applicationId || '',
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
      await createIssue.mutateAsync({
        title: formData.title,
        description: formData.description,
        priority: formData.priority,
        urgency: formData.urgency,
        impact: formData.impact,
        applicationId: formData.applicationId || undefined,
        assignedTo: formData.assignedTo || undefined,
        assignedGroup: formData.assignedGroup || undefined,
      });
      router.push('/issues');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateIssuePleaseTry');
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
          className="p-2 hover:bg-surface-hover rounded-lg"
        >
          <ArrowLeft className="h-5 w-5 text-secondary" />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('createNewIssue')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {t('reportANewItIncidentOr')}
          </p>
        </div>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {error && (
          
          <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-lg">
            <AlertCircle className="h-4 w-4" />
            {error}
          </div>
        )}

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('issueDetails')}</h2>

          <Input
            id="title"
            type="text"
            label={t('title')}
            placeholder={t('briefSummaryOfTheIssue')}
            value={formData.title}
            onChange={handleChange('title')}
            error={errors.title}
            required
          />

          <div>
            <label
              htmlFor="description"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('description')}{' '}<span className="text-error">*</span>
            </label>
            <textarea
              id="description"
              rows={5}
              placeholder={t('detailedDescriptionOfTheIssueIncluding')}
              value={formData.description}
              onChange={handleChange('description')}
              className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                errors.description ? 'border-error' : 'border-border'
              }`}
              required
            />
            {errors.description && (
              
              <p className="mt-1 text-sm text-error">{errors.description}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="applicationId"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('application')}
            </label>
            <select
              id="applicationId"
              value={formData.applicationId}
              onChange={handleChange('applicationId')}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('priorityImpact')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="priority"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('priority')}
              </label>
              <select
                id="priority"
                value={formData.priority}
                onChange={handleChange('priority')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('urgency')}
              </label>
              <select
                id="urgency"
                value={formData.urgency}
                onChange={handleChange('urgency')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('impact')}
              </label>
              <select
                id="impact"
                value={formData.impact}
                onChange={handleChange('impact')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="widespread">{t('widespread')}</option>
                <option value="significant">{t('significant')}</option>
                <option value="moderate">{t('moderate')}</option>
                <option value="minor">{t('minor')}</option>
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('assignment')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="assignedGroup"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('assignmentGroup')}
              </label>
              <select
                id="assignedGroup"
                value={formData.assignedGroup}
                onChange={handleChange('assignedGroup')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('assignedTo')}
              </label>
              <select
                id="assignedTo"
                value={formData.assignedTo}
                onChange={handleChange('assignedTo')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
          <Link href="/issues">
            <Button type="button" variant="outline">
              {t('cancel')}
            </Button>
          </Link>
          <Button type="submit" isLoading={createIssue.isPending}>
            {t('createIssue')}
          </Button>
        </div>
      </form>
    </div>
  );
}
