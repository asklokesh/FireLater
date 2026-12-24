'use client';

import { useTranslations } from 'next-intl';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Save,
  Loader2,
  AlertCircle,
  Info,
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

export default function NewApplicationPage() {
  const t = useTranslations('applications.new');
  const router = useRouter();

  const [users, setUsers] = useState<UserData[]>([]);
  const [groups, setGroups] = useState<GroupData[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    name: '',
    shortName: '',
    description: '',
    ownerId: '',
    supportGroupId: '',
    environment: 'production',
    criticality: 'business_operational',
    tier: 'P3' as 'P1' | 'P2' | 'P3' | 'P4',
    url: '',
    documentationUrl: '',
    version: '',
    status: 'active',
  });

  useEffect(() => {
    let subscribed = true;
    Promise.all([usersApi.list({ limit: 100 }), groupsApi.list({ limit: 100 })])
      .then(([usersResponse, groupsResponse]) => {
        if (subscribed) {
          setUsers(usersResponse.data || []);
          setGroups(groupsResponse.data || []);
        }
      })
      .catch(() => { if (subscribed) setError(t('unableToLoadOwnersAndSupport')); });
    return () => { subscribed = false; };
  }, [t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Validation
    if (!formData.name.trim()) {
      setError(t('applicationNameIsRequired'));
      return;
    }
    if (!formData.shortName.trim()) {
      setError(t('shortNameIsRequired'));
      return;
    }

    try {
      setIsSubmitting(true);
      const response = await applicationsApi.create({
        name: formData.name,
        tier: formData.tier,
        description: formData.description || undefined,
        metadata: { short_name: formData.shortName, url: formData.url, documentation_url: formData.documentationUrl, version: formData.version },
        ownerUserId: formData.ownerId || undefined,
        supportGroupId: formData.supportGroupId || undefined,
        lifecycleStage: formData.environment as 'development' | 'staging' | 'production' | 'sunset' | undefined,
        criticality: formData.criticality as 'mission_critical' | 'business_critical' | 'business_operational' | 'administrative' | undefined,
        status: formData.status as 'active' | 'inactive' | 'deprecated',
      });
      router.push(`/applications/${response.id}`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateApplication');
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    
    <div className="space-y-6 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex items-start space-x-4">
        <Link href="/applications" className="mt-1">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('newApplication')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('registerANewApplicationInThe')}
          </p>
        </div>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Error Alert */}
        {error && (
          
          <div className="bg-error-subtle border border-border rounded-lg p-4 flex items-start">
            <AlertCircle className="h-5 w-5 text-error me-3 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-error">{error}</p>
          </div>
        )}

        {/* Basic Information */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">{t('basicInformation')}</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Input
                label={t('applicationName')}
                value={formData.name}
                onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
                placeholder={t('customerPortal')}
                required
              />
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('shortName')}
                  <span className="text-error ms-1">*</span>
                </label>
                <input
                  type="text"
                  value={formData.shortName}
                  onChange={(e) => setFormData((p) => ({ ...p, shortName: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') }))}
                  placeholder={t('custPortal')}
                  maxLength={20}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  required
                />
                <p className="mt-1 text-xs text-muted">{t('uppercaseLettersNumbersHyphensOnly')}</p>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
              <textarea
                value={formData.description}
                onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                rows={3}
                placeholder={t('describeTheApplicationsPurposeAndFunctionality')}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('version')}</label>
              <input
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
            <h2 className="text-lg font-medium text-foreground">{t('classification')}</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('environment')}</label>
                <select
                  value={formData.environment}
                  onChange={(e) => setFormData((p) => ({ ...p, environment: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="production">{t('production')}</option>
                  <option value="staging">{t('staging')}</option>
                  <option value="development">{t('development')}</option>
                  <option value="sunset">{t('sunset')}</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('criticality')}</label>
                <select
                  value={formData.criticality}
                  onChange={(e) => setFormData((p) => ({ ...p, criticality: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="mission_critical">{t('criticalBusinessCriticalNoDowntimeAllowed')}</option>
                  <option value="business_critical">{t('highImportantForDailyOperations')}</option>
                  <option value="business_operational">{t('mediumStandardBusinessApplication')}</option>
                  <option value="administrative">{t('lowNonEssentialLimitedImpactIf')}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-3 block text-sm font-medium text-secondary">{t('serviceTier')}
                <select value={formData.tier} onChange={e => setFormData(p => ({ ...p, tier: e.target.value as typeof p.tier }))}
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm">
                  {['P1', 'P2', 'P3', 'P4'].map(tier =>  <option value={tier} key={tier}>{tier}</option>)}
                </select>
              </label>
              <label htmlFor="application-status" className="block text-sm font-medium text-secondary mb-1">{t('status')}</label>
              <select id="application-status"
                value={formData.status}
                onChange={(e) => setFormData((p) => ({ ...p, status: e.target.value }))}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="active">{t('active')}</option>
                <option value="inactive">{t('inactive')}</option>
                <option value="deprecated">{t('deprecated')}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Ownership */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">{t('ownership')}</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('applicationOwner')}</label>
                <select
                  value={formData.ownerId}
                  onChange={(e) => setFormData((p) => ({ ...p, ownerId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="">{t('selectOwner')}</option>
                  {users.map((user) => (
                    
                    <option key={user.id} value={user.id}>
                      {user.name} ({user.email})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('supportGroup')}</label>
                <select
                  value={formData.supportGroupId}
                  onChange={(e) => setFormData((p) => ({ ...p, supportGroupId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="">{t('selectSupportGroup')}</option>
                  {groups.map((group) => (
                    
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-start p-3 bg-primary-subtle rounded-lg">
              <Info className="h-5 w-5 text-primary me-2 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-primary">
                {t('theApplicationOwnerIsResponsibleFor')}
              </p>
            </div>
          </div>
        </div>

        {/* URLs */}
        <div className="bg-surface rounded-xl shadow-sm">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-medium text-foreground">{t('urlsLinks')}</h2>
          </div>
          <div className="p-6 space-y-4">
            <Input
              label={t('applicationUrl')}
              type="url"
              value={formData.url}
              onChange={(e) => setFormData((p) => ({ ...p, url: e.target.value }))}
              placeholder="https://app.example.com"
            />

            <Input
              label={t('documentationUrl')}
              type="url"
              value={formData.documentationUrl}
              onChange={(e) => setFormData((p) => ({ ...p, documentationUrl: e.target.value }))}
              placeholder="https://docs.example.com/app"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end space-x-4">
          <Link href="/applications">
            <Button type="button" variant="outline">
              {t('cancel')}
            </Button>
          </Link>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 me-2 animate-spin" />
            ) : (
              <Save className="h-4 w-4 me-2" />
            )}
            {t('createApplication')}
          </Button>
        </div>
      </form>
    </div>
  );
}
