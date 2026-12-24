'use client';

import { useTranslations } from 'next-intl';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreateChange, useApplications, useUsers, useGroups } from '@/hooks/useApi';

export default function NewChangePage() {
  const t = useTranslations('changes.new');
  const router = useRouter();
  const searchParams = useSearchParams();
  const applicationId = searchParams.get('application');

  const [error, setError] = useState<string | null>(null);

  const createChange = useCreateChange();
  const { data: applicationsData } = useApplications();
  const [userSearch, setUserSearch] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const { data: usersData, isError: usersUnavailable } = useUsers({ status: 'active', search: userSearch });
  const { data: groupsData, isError: groupsUnavailable } = useGroups({ search: groupSearch });

  const applications = applicationsData?.data || [];
  const users = usersData?.data || [];
  const groups = groupsData?.data || [];

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    justification: '',
    type: 'normal' as 'standard' | 'normal' | 'emergency',
    riskLevel: 'medium' as 'low' | 'medium' | 'high' | 'critical',
    impact: 'moderate' as 'none' | 'minor' | 'moderate' | 'significant' | 'major',
    applicationId: applicationId || '',
    assignedGroup: '',
    implementerId: '',
    plannedStart: '',
    plannedEnd: '',
    rollbackPlan: '',
    testPlan: '',
    implementationPlan: '',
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
    }

    if (!formData.plannedStart) {
      newErrors.plannedStart = t('plannedStartDateIsRequired');
    }

    if (!formData.plannedEnd) {
      newErrors.plannedEnd = t('plannedEndDateIsRequired');
    }

    if (formData.plannedStart && formData.plannedEnd) {
      const start = new Date(formData.plannedStart);
      const end = new Date(formData.plannedEnd);
      if (end <= start) {
        newErrors.plannedEnd = t('endDateMustBeAfterStart');
      }
    }

    if (!formData.rollbackPlan.trim()) {
      newErrors.rollbackPlan = t('rollbackPlanIsRequired');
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
      // Convert datetime-local to ISO string format
      const plannedStartISO = formData.plannedStart ? new Date(formData.plannedStart).toISOString() : undefined;
      const plannedEndISO = formData.plannedEnd ? new Date(formData.plannedEnd).toISOString() : undefined;

      await createChange.mutateAsync({
        title: formData.title,
        description: formData.description,
        justification: formData.justification || undefined,
        type: formData.type,
        riskLevel: formData.riskLevel,
        impact: formData.impact,
        applicationId: formData.applicationId || undefined,
        assignedGroup: formData.assignedGroup || undefined,
        implementerId: formData.implementerId || undefined,
        plannedStart: plannedStartISO,
        plannedEnd: plannedEndISO,
        rollbackPlan: formData.rollbackPlan || undefined,
        testPlan: formData.testPlan || undefined,
        implementationPlan: formData.implementationPlan || undefined,
      });
      router.push('/changes');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateChangeRequestPlease');
      setError(message);
    }
  };

  const handleChange = (field: string) => (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const value = e.target.value;
    setFormData((prev) => ({ ...prev, [field]: value }));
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
          <h1 className="text-2xl font-bold text-foreground">{t('createChangeRequest')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {t('saveADraftToReviewBefore')}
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
          <h2 className="text-lg font-semibold text-foreground">{t('changeDetails')}</h2>

          <Input
            id="title"
            type="text"
            label={t('title')}
            placeholder={t('briefSummaryOfTheChange')}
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
              placeholder={t('detailedDescriptionOfTheChangeIncluding')}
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
              htmlFor="justification"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('businessJustification')}
            </label>
            <textarea
              id="justification"
              rows={3}
              placeholder={t('whyIsThisChangeNeeded')}
              value={formData.justification}
              onChange={handleChange('justification')}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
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
          <h2 className="text-lg font-semibold text-foreground">{t('classification')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="type"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('changeType')}
              </label>
              <select
                id="type"
                value={formData.type}
                onChange={handleChange('type')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="standard">{t('standardPreApproved')}</option>
                <option value="normal">{t('normalRequiresCabApproval')}</option>
                <option value="emergency">{t('emergencyExpeditedApproval')}</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="riskLevel"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('riskLevel')}
              </label>
              <select
                id="riskLevel"
                value={formData.riskLevel}
                onChange={handleChange('riskLevel')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="low">{t('low')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="high">{t('high')}</option>
                <option value="critical">{t('critical')}</option>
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
                <option value="none">{t('none')}</option>
                <option value="minor">{t('minor')}</option>
                <option value="moderate">{t('moderate')}</option>
                <option value="significant">{t('significant')}</option>
                <option value="major">{t('major')}</option>
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('schedule')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="plannedStart"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('plannedStart')}{' '}<span className="text-error">*</span>
              </label>
              <input
                type="datetime-local"
                id="plannedStart"
                value={formData.plannedStart}
                onChange={handleChange('plannedStart')}
                className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                  errors.plannedStart ? 'border-error' : 'border-border'
                }`}
                required
              />
              {errors.plannedStart && (
                
                <p className="mt-1 text-sm text-error">{errors.plannedStart}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="plannedEnd"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('plannedEnd')}{' '}<span className="text-error">*</span>
              </label>
              <input
                type="datetime-local"
                id="plannedEnd"
                value={formData.plannedEnd}
                onChange={handleChange('plannedEnd')}
                className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                  errors.plannedEnd ? 'border-error' : 'border-border'
                }`}
                required
              />
              {errors.plannedEnd && (
                
                <p className="mt-1 text-sm text-error">{errors.plannedEnd}</p>
              )}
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
              {(groupSearch || groupsData?.pagination?.totalPages > 1) && (
                <input type="search" aria-label={t('filterGroups')} placeholder={t('searchGroups')} value={groupSearch}
                  className="mb-2 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  onChange={event => { setGroupSearch(event.target.value); setFormData(previous => ({ ...previous, assignedGroup: '' })); }} />
              )}
              {groupsUnavailable &&  <p role="status" className="text-sm text-error">{t('theGroupDirectoryCouldNotBe')}</p>}
              <select
                id="assignedGroup"
                value={formData.assignedGroup}
                onChange={handleChange('assignedGroup')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">{t('selectAGroup')}</option>
                {groups.map((group: { id: string; name: string }) => (
                  
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="implementerId" className="block text-sm font-medium text-foreground mb-1">{t('implementer')}</label>
              {(userSearch || usersData?.pagination?.totalPages > 1) && (
                <input type="search" aria-label={t('filterImplementers')} placeholder={t('searchUsersByNameOrEmail')} value={userSearch}
                  className="mb-2 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  onChange={event => { setUserSearch(event.target.value); setFormData(previous => ({ ...previous, implementerId: '' })); }} />
              )}
              {usersUnavailable &&  <p role="status" className="text-sm text-error">{t('theUserDirectoryCouldNotBe')}</p>}
              <select id="implementerId" value={formData.implementerId} onChange={handleChange('implementerId')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary">
                <option value="">{t('selectAnImplementerOptional')}</option>
                {users.map((user: { id: string; name: string; email: string }) => (
                  
                  <option key={user.id} value={user.id}>{user.name} ({user.email})</option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">{t('implementationPlans')}</h2>

          <div>
            <label
              htmlFor="implementationPlan"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('implementationPlan')}
            </label>
            <textarea
              id="implementationPlan"
              rows={4}
              placeholder={t('stepByStepInstructionsForImplementing')}
              value={formData.implementationPlan}
              onChange={handleChange('implementationPlan')}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>

          <div>
            <label
              htmlFor="rollbackPlan"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('rollbackPlan')}{' '}<span className="text-error">*</span>
            </label>
            <textarea
              id="rollbackPlan"
              rows={4}
              placeholder={t('stepsToRollbackTheChangeIf')}
              value={formData.rollbackPlan}
              onChange={handleChange('rollbackPlan')}
              className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                errors.rollbackPlan ? 'border-error' : 'border-border'
              }`}
              required
            />
            {errors.rollbackPlan && (
              
              <p className="mt-1 text-sm text-error">{errors.rollbackPlan}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="testPlan"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {t('testPlan')}
            </label>
            <textarea
              id="testPlan"
              rows={4}
              placeholder={t('stepsToVerifyTheChangeWas')}
              value={formData.testPlan}
              onChange={handleChange('testPlan')}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        {/* Form Actions */}
        <div className="flex justify-end space-x-4">
          <Link href="/changes">
            <Button type="button" variant="outline">
              {t('cancel')}
            </Button>
          </Link>
          <Button type="submit" isLoading={createChange.isPending}>
            {t('saveDraft')}
          </Button>
        </div>
      </form>
    </div>
  );
}
