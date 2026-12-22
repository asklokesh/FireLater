'use client';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreateChange, useApplications, useUsers, useGroups } from '@/hooks/useApi';

export default function NewChangePage() {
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
      newErrors.title = 'Title is required';
    } else if (formData.title.length < 5) {
      newErrors.title = 'Title must be at least 5 characters';
    }

    if (!formData.description.trim()) {
      newErrors.description = 'Description is required';
    }

    if (!formData.plannedStart) {
      newErrors.plannedStart = 'Planned start date is required';
    }

    if (!formData.plannedEnd) {
      newErrors.plannedEnd = 'Planned end date is required';
    }

    if (formData.plannedStart && formData.plannedEnd) {
      const start = new Date(formData.plannedStart);
      const end = new Date(formData.plannedEnd);
      if (end <= start) {
        newErrors.plannedEnd = 'End date must be after start date';
      }
    }

    if (!formData.rollbackPlan.trim()) {
      newErrors.rollbackPlan = 'Rollback plan is required';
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
      const message = err instanceof Error ? err.message : 'Failed to create change request. Please try again.';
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
          <h1 className="text-2xl font-bold text-foreground">Create Change Request</h1>
          <p className="mt-1 text-sm text-secondary">
            Save a draft to review before submitting it for approval.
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
          <h2 className="text-lg font-semibold text-foreground">Change Details</h2>

          <Input
            id="title"
            type="text"
            label="Title"
            placeholder="Brief summary of the change"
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
              Description <span className="text-error">*</span>
            </label>
            <textarea
              id="description"
              rows={5}
              placeholder="Detailed description of the change, including scope, steps, and expected outcome"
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
              Business Justification
            </label>
            <textarea
              id="justification"
              rows={3}
              placeholder="Why is this change needed?"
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
              Application
            </label>
            <select
              id="applicationId"
              value={formData.applicationId}
              onChange={handleChange('applicationId')}
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="">Select an application (optional)</option>
              {applications.map((app: { id: string; name: string }) => (
                <option key={app.id} value={app.id}>
                  {app.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">Classification</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="type"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Change Type
              </label>
              <select
                id="type"
                value={formData.type}
                onChange={handleChange('type')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="standard">Standard (Pre-approved)</option>
                <option value="normal">Normal (Requires CAB approval)</option>
                <option value="emergency">Emergency (Expedited approval)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="riskLevel"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Risk Level
              </label>
              <select
                id="riskLevel"
                value={formData.riskLevel}
                onChange={handleChange('riskLevel')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="impact"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Impact
              </label>
              <select
                id="impact"
                value={formData.impact}
                onChange={handleChange('impact')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="none">None</option>
                <option value="minor">Minor</option>
                <option value="moderate">Moderate</option>
                <option value="significant">Significant</option>
                <option value="major">Major</option>
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">Schedule</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="plannedStart"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Planned Start <span className="text-error">*</span>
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
                Planned End <span className="text-error">*</span>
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
          <h2 className="text-lg font-semibold text-foreground">Assignment</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="assignedGroup"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Assignment Group
              </label>
              {(groupSearch || groupsData?.pagination?.totalPages > 1) && (
                <input type="search" aria-label="Filter groups" placeholder="Search groups" value={groupSearch}
                  className="mb-2 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  onChange={event => { setGroupSearch(event.target.value); setFormData(previous => ({ ...previous, assignedGroup: '' })); }} />
              )}
              {groupsUnavailable && <p role="status" className="text-sm text-error">The group directory could not be loaded.</p>}
              <select
                id="assignedGroup"
                value={formData.assignedGroup}
                onChange={handleChange('assignedGroup')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">Select a group</option>
                {groups.map((group: { id: string; name: string }) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="implementerId" className="block text-sm font-medium text-foreground mb-1">Implementer</label>
              {(userSearch || usersData?.pagination?.totalPages > 1) && (
                <input type="search" aria-label="Filter implementers" placeholder="Search users by name or email" value={userSearch}
                  className="mb-2 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  onChange={event => { setUserSearch(event.target.value); setFormData(previous => ({ ...previous, implementerId: '' })); }} />
              )}
              {usersUnavailable && <p role="status" className="text-sm text-error">The user directory could not be loaded.</p>}
              <select id="implementerId" value={formData.implementerId} onChange={handleChange('implementerId')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary">
                <option value="">Select an implementer (optional)</option>
                {users.map((user: { id: string; name: string; email: string }) => (
                  <option key={user.id} value={user.id}>{user.name} ({user.email})</option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl p-6 space-y-6">
          <h2 className="text-lg font-semibold text-foreground">Implementation Plans</h2>

          <div>
            <label
              htmlFor="implementationPlan"
              className="block text-sm font-medium text-foreground mb-1"
            >
              Implementation Plan
            </label>
            <textarea
              id="implementationPlan"
              rows={4}
              placeholder="Step-by-step instructions for implementing the change"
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
              Rollback Plan <span className="text-error">*</span>
            </label>
            <textarea
              id="rollbackPlan"
              rows={4}
              placeholder="Steps to rollback the change if issues occur"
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
              Test Plan
            </label>
            <textarea
              id="testPlan"
              rows={4}
              placeholder="Steps to verify the change was successful"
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
              Cancel
            </Button>
          </Link>
          <Button type="submit" isLoading={createChange.isPending}>
            Save draft
          </Button>
        </div>
      </form>
    </div>
  );
}
