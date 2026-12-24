'use client';

import { useEffect, useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreateIssue, useApplications, useUsers, useGroups } from '@/hooks/useApi';
import { api } from '@/lib/api';
import { ArticleSuggestions } from '@/components/knowledge/ArticleSuggestions';

export default function NewIssuePage() {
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
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [solved, setSolved] = useState(false);
  const category = categories.find(option => option.id === categoryId)?.name;

  // Categories are optional: without them the form works as before.
  useEffect(() => {
    let current = true;
    api.get('/v1/issues/categories')
      .then(response => { if (current) setCategories(response.data?.data ?? []); })
      .catch(() => {});
    return () => { current = false; };
  }, []);

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.title.trim()) {
      newErrors.title = 'Title is required';
    } else if (formData.title.length < 5) {
      newErrors.title = 'Title must be at least 5 characters';
    }

    if (!formData.description.trim()) {
      newErrors.description = 'Description is required';
    } else if (formData.description.length < 10) {
      newErrors.description = 'Description must be at least 10 characters';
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
        categoryId: categoryId || undefined,
        assignedTo: formData.assignedTo || undefined,
        assignedGroup: formData.assignedGroup || undefined,
      });
      router.push('/issues');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to create issue. Please try again.';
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

  if (solved) {
    return (
      <div className="mx-auto max-w-md py-16 text-center space-y-4">
        <h1 className="text-2xl font-bold text-foreground">Glad that helped</h1>
        <p className="text-muted">No issue was created.</p>
        <Link href="/issues">
          <Button type="button">Back to Issues</Button>
        </Link>
      </div>
    );
  }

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
          <h1 className="text-2xl font-bold text-foreground">Create New Issue</h1>
          <p className="mt-1 text-sm text-secondary">
            Report a new IT incident or problem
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
          <h2 className="text-lg font-semibold text-foreground">Issue Details</h2>

          <Input
            id="title"
            type="text"
            label="Title"
            placeholder="Brief summary of the issue"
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
              placeholder="Detailed description of the issue, including steps to reproduce, error messages, etc."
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

          <ArticleSuggestions
            title={formData.title}
            description={formData.description}
            category={category}
            source="issue_form"
            onSolved={() => setSolved(true)}
          />

          {categories.length > 0 && (
            <div>
              <label htmlFor="categoryId" className="block text-sm font-medium text-foreground mb-1">
                Category
              </label>
              <select
                id="categoryId"
                value={categoryId}
                onChange={event => setCategoryId(event.target.value)}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">Select a category (optional)</option>
                {categories.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </div>
          )}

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
          <h2 className="text-lg font-semibold text-foreground">Priority & Impact</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="priority"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Priority
              </label>
              <select
                id="priority"
                value={formData.priority}
                onChange={handleChange('priority')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="urgency"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Urgency
              </label>
              <select
                id="urgency"
                value={formData.urgency}
                onChange={handleChange('urgency')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="immediate">Immediate</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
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
                <option value="widespread">Widespread</option>
                <option value="significant">Significant</option>
                <option value="moderate">Moderate</option>
                <option value="minor">Minor</option>
              </select>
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
              <select
                id="assignedGroup"
                value={formData.assignedGroup}
                onChange={handleChange('assignedGroup')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">Select a group (optional)</option>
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
                Assigned To
              </label>
              <select
                id="assignedTo"
                value={formData.assignedTo}
                onChange={handleChange('assignedTo')}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">Select a user (optional)</option>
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
              Cancel
            </Button>
          </Link>
          <Button type="submit" isLoading={createIssue.isPending}>
            Create Issue
          </Button>
        </div>
      </form>
    </div>
  );
}
