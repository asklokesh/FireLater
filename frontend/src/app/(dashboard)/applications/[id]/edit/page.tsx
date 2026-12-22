'use client';

import { isAxiosError } from 'axios';
import { mergeDraftFields } from '@/lib/edit-draft';
import { richTextForEdit } from '@/lib/rich-text';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, useEffect, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Save,
  Loader2,
  AlertCircle,
  Info,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { applicationsApi, groupsApi, usersApi } from '@/lib/api';

interface UserData {
  id: string;
  name: string;
  email: string;
}

interface GroupData {
  id: string;
  name: string;
}

interface ApplicationData {
  id: string;
  name: string;
  app_id: string;
  revision: string;
  metadata?: Record<string, unknown>;
  short_name?: string;
  description?: string | null;
  owner_user_id?: string;
  owner_id?: string;
  support_group_id?: string;
  lifecycle_stage?: string;
  environment?: string;
  criticality?: string;
  tier?: string;
  url?: string;
  documentation_url?: string;
  version?: string;
  status?: string;
}

function applicationFields(data?: ApplicationData) {
  const meta = (key: string) => typeof data?.metadata?.[key] === 'string' ? data.metadata[key] : '';
  return {
    name: data?.name || '',
    shortName: meta('short_name') || data?.short_name || data?.app_id || '',
    description: richTextForEdit(data?.description),
    ownerId: data?.owner_user_id || data?.owner_id || '',
    supportGroupId: data?.support_group_id || '',
    environment: data?.lifecycle_stage || data?.environment || 'production',
    criticality: data?.criticality || 'business_operational',
    tier: data?.tier || 'P3',
    url: meta('url') || data?.url || '',
    documentationUrl: meta('documentation_url') || data?.documentation_url || '',
    version: meta('version') || data?.version || '',
    status: data?.status || 'active',
  };
}

type ApplicationField = keyof ReturnType<typeof applicationFields>;
const labels: Record<ApplicationField, string> = {
  name: 'application name', shortName: 'short name', description: 'description', ownerId: 'owner',
  supportGroupId: 'support group', environment: 'environment', criticality: 'criticality', tier: 'service tier',
  url: 'application URL', documentationUrl: 'documentation URL', version: 'version', status: 'status',
};

const metadataKeys: Partial<Record<ApplicationField, string>> = {
  shortName: 'short_name', url: 'url', documentationUrl: 'documentation_url', version: 'version',
};

export default function EditApplicationPage() {
  const params = useParams();
  const router = useRouter();
  const appId = params.id as string;

  const [application, setApplication] = useState<ApplicationData | null>(null);
  const [users, setUsers] = useState<UserData[]>([]);
  const [groups, setGroups] = useState<GroupData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const [formData, setFormData] = useState(applicationFields);
  const [conflicts, setConflicts] = useState<ApplicationField[]>([]);

  const loadApplication = useCallback((signal?: AbortSignal) => {
    return applicationsApi.get(appId).then((data) => {
      if (signal?.aborted) return;
      setError(null);
      setApplication(data);
      setFormData(applicationFields(data));
      setConflicts([]);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load application:', err);
      setError('Failed to load application');
    }).finally(() => {
      if (signal?.aborted) return;
      setIsLoading(false);
    });
  }, [appId]);

  const loadReferenceData = useCallback((signal?: AbortSignal) => {
    return Promise.all([
        usersApi.list({ limit: 100 }),
        groupsApi.list({ limit: 100 }),
      ]).then(([usersRes, groupsRes]) => {
      if (signal?.aborted) return;
      setUsers(usersRes.data || []);
      setGroups(groupsRes.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load reference data:', err);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadApplication(controller.signal);
    loadReferenceData(controller.signal);
    return () => controller.abort();
  }, [loadApplication, loadReferenceData]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Validation
    if (!formData.name.trim()) {
      setError('Application name is required');
      return;
    }
    if (!formData.shortName.trim()) {
      setError('Short name is required');
      return;
    }

    try {
      setIsSubmitting(true);
      if (!application || conflicts.length) return;
      let record = application;
      let draft = formData;
      for (let attempt = 0; attempt < 2; attempt++) {
        const baseline = applicationFields(record);
        const dirty = (Object.keys(draft) as ApplicationField[]).filter(key => draft[key] !== baseline[key]);
        const metadataPatch: Record<string, unknown> = {};
        const scalars: Record<string, string | null> = {};
        for (const key of dirty) {
          const meta = metadataKeys[key];
          if (meta) metadataPatch[meta] = draft[key] || null;
          else if (key === 'ownerId') scalars.ownerUserId = draft[key] || null;
          else if (key === 'supportGroupId') scalars[key] = draft[key] || null;
          else scalars[key === 'environment' ? 'lifecycleStage' : key] = draft[key];
        }
        try {
          if (dirty.length) await applicationsApi.update(appId, {
            ...scalars,
            ...(Object.keys(metadataPatch).length ? { metadataPatch } : {}),
            expectedRevision: record.revision,
          });
          router.push(`/applications/${appId}`);
          return;
        } catch (err) {
          if (!isAxiosError(err) || err.response?.status !== 409) throw err;
          const latest: ApplicationData = await applicationsApi.get(appId);
          const merged = mergeDraftFields(baseline, draft, applicationFields(latest));
          record = latest;
          draft = merged.values;
          setApplication(latest);
          setFormData(draft);
          setConflicts(merged.conflicts);
          if (merged.conflicts.length) return;
        }
      }
      setError('This application changed again. Your draft is available to save.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update application';
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    try {
      setIsDeleting(true);
      await applicationsApi.delete(appId);
      router.push('/applications');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to delete application';
      setError(message);
      setShowDeleteConfirm(false);
    } finally {
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!application) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <AlertCircle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">Application not found</h2>
        <p className="text-muted mb-4">The application you are looking for does not exist.</p>
        <Link href="/applications">
          <Button>Back to Applications</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-start space-x-4">
          <Link href={`/applications/${appId}`} className="mt-1">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={application.name} />Edit Application</h1>
            <p className="mt-1 text-sm text-muted">
              Update {application.name} settings
            </p>
          </div>
        </div>
        <Button
          variant="danger"
          onClick={() => setShowDeleteConfirm(true)}
        >
          <Trash2 className="h-4 w-4 mr-2" />
          Delete
        </Button>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Error Alert */}
        {error && (
          <div className="bg-error-subtle border border-border rounded-lg p-4 flex items-start">
            <AlertCircle className="h-5 w-5 text-error mr-3 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-error">{error}</p>
          </div>
        )}

        {conflicts.length > 0 && <section aria-label="Conflicting changes" className="rounded-xl border border-border bg-surface p-4">
          <h2 className="font-semibold">Choose which changes to save</h2>
          {conflicts.map(key => <div key={key} className="mt-3">
            <p>Your {labels[key]}: {formData[key] || 'None'}</p>
            <p>Latest {labels[key]}: {applicationFields(application)[key] || 'None'}</p>
            <div className="mt-2 flex gap-2">
              <Button type="button" variant="outline" onClick={() => setConflicts(fields => fields.filter(field => field !== key))}>Keep my {labels[key]}</Button>
              <Button type="button" variant="outline" onClick={() => {
                setFormData(current => ({ ...current, [key]: applicationFields(application)[key] }));
                setConflicts(fields => fields.filter(field => field !== key));
              }}>Use latest {labels[key]}</Button>
            </div>
          </div>)}
        </section>}

        {/* Basic Information */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">Basic Information</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Input
                label="Application Name"
                value={formData.name}
                onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
                placeholder="Customer Portal"
                minLength={2}
                maxLength={255}
                required
              />
              <div>
                <label htmlFor="application-shortName" className="block text-sm font-medium text-secondary mb-1">
                  Short Name
                  <span className="text-error ml-1">*</span>
                </label>
                <input id="application-shortName"
                  type="text"
                  value={formData.shortName}
                  onChange={(e) => setFormData((p) => ({ ...p, shortName: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') }))}
                  placeholder="CUST-PORTAL"
                  maxLength={20}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  required
                />
                <p className="mt-1 text-xs text-muted">Uppercase letters, numbers, hyphens only</p>
              </div>
            </div>

            <div>
              <label htmlFor="application-description" className="block text-sm font-medium text-secondary mb-1">Description</label>
              <textarea id="application-description"
                value={formData.description}
                onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                rows={3}
                placeholder="Describe the application's purpose and functionality..."
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div>
              <label htmlFor="application-version" className="block text-sm font-medium text-secondary mb-1">Version</label>
              <input id="application-version"
                type="text"
                value={formData.version}
                onChange={(e) => setFormData((p) => ({ ...p, version: e.target.value }))}
                placeholder="1.0.0"
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </div>
        </div>

        {/* Classification */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">Classification</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="application-environment" className="block text-sm font-medium text-secondary mb-1">Environment</label>
                <select id="application-environment"
                  value={formData.environment}
                  onChange={(e) => setFormData((p) => ({ ...p, environment: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="production">Production</option>
                  <option value="staging">Staging</option>
                  <option value="development">Development</option>
                  <option value="sunset">Sunset</option>
                </select>
              </div>

              <div>
                <label htmlFor="application-criticality" className="block text-sm font-medium text-secondary mb-1">Criticality</label>
                <select id="application-criticality"
                  value={formData.criticality}
                  onChange={(e) => setFormData((p) => ({ ...p, criticality: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="mission_critical">Critical - Business critical, no downtime allowed</option>
                  <option value="business_critical">High - Important for daily operations</option>
                  <option value="business_operational">Medium - Standard business application</option>
                  <option value="administrative">Low - Non-essential, limited impact if unavailable</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-3 block text-sm font-medium text-secondary">Service tier
                <select value={formData.tier} onChange={e => setFormData(p => ({ ...p, tier: e.target.value as typeof p.tier }))}
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm">
                  {['P1', 'P2', 'P3', 'P4'].map(tier => <option value={tier} key={tier}>{tier}</option>)}
                </select>
              </label>
              <label htmlFor="application-status" className="block text-sm font-medium text-secondary mb-1">Status</label>
              <select id="application-status"
                value={formData.status}
                onChange={(e) => setFormData((p) => ({ ...p, status: e.target.value }))}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="deprecated">Deprecated</option>
              </select>
            </div>
          </div>
        </div>

        {/* Ownership */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">Ownership</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="application-ownerId" className="block text-sm font-medium text-secondary mb-1">Application Owner</label>
                <select id="application-ownerId"
                  value={formData.ownerId}
                  onChange={(e) => setFormData((p) => ({ ...p, ownerId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="">Select owner...</option>
                  {users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name} ({user.email})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="application-supportGroupId" className="block text-sm font-medium text-secondary mb-1">Support Group</label>
                <select id="application-supportGroupId"
                  value={formData.supportGroupId}
                  onChange={(e) => setFormData((p) => ({ ...p, supportGroupId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="">Select support group...</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-start p-3 bg-primary-subtle rounded-lg">
              <Info className="h-5 w-5 text-primary mr-2 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-primary">
                The application owner is responsible for approving changes and managing the application lifecycle.
                The support group handles incidents and support requests.
              </p>
            </div>
          </div>
        </div>

        {/* URLs */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">URLs & Links</h2>
          </div>
          <div className="p-6 space-y-4">
            <Input
              label="Application URL"
              type="url"
              value={formData.url}
              onChange={(e) => setFormData((p) => ({ ...p, url: e.target.value }))}
              placeholder="https://app.example.com"
            />

            <Input
              label="Documentation URL"
              type="url"
              value={formData.documentationUrl}
              onChange={(e) => setFormData((p) => ({ ...p, documentationUrl: e.target.value }))}
              placeholder="https://docs.example.com/app"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end space-x-4">
          <Link href={`/applications/${appId}`}>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </Link>
          <Button type="submit" disabled={isSubmitting || conflicts.length > 0}>
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            Save Changes
          </Button>
        </div>
      </form>

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4 p-6">
            <div className="flex items-start">
              <div className="h-10 w-10 rounded-full bg-error-subtle flex items-center justify-center flex-shrink-0">
                <AlertCircle className="h-5 w-5 text-error" />
              </div>
              <div className="ml-4">
                <h3 className="text-lg font-medium text-foreground">Delete Application</h3>
                <p className="mt-2 text-sm text-muted">
                  Are you sure you want to delete <strong>{application.name}</strong>?
                  This action cannot be undone and will remove all associated data.
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end space-x-3">
              <Button
                variant="outline"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={handleDelete}
                disabled={isDeleting}
              >
                {isDeleting ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4 mr-2" />
                )}
                Delete Application
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
