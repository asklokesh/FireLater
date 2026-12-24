'use client';

import { useLocale, useTranslations } from 'next-intl';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, useEffect } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Server,
  Cloud,
  Database,
  HardDrive,
  Network,
  Shield,
  Globe,
  Clock,
  DollarSign,
  Tag,
  Link as LinkIcon,
  Unlink,
  Loader2,
  AlertCircle,
  CheckCircle,
  XCircle,
} from 'lucide-react';
import { getErrorMessage } from '@/lib/errorMessages';
import { Button } from '@/components/ui/button';
import { cloudApi, applicationsApi } from '@/lib/api';

interface ResourceData {
  id: string;
  cloud_account_id: string;
  resource_id: string;
  resource_type: string;
  name: string;
  region: string;
  status: string | null;
  tags: Record<string, string>;
  metadata: Record<string, unknown>;
  application_id: string | null;
  application_name: string | null;
  environment_id: string | null;
  environment_name: string | null;
  account_name: string;
  provider: string;
  monthly_cost: string | number | null;
  last_seen: string;
  created_at: string;
  updated_at: string;
}

interface ApplicationData {
  id: string;
  name: string;
  short_name: string;
}

const resourceTypeIcons: Record<string, typeof Server> = {
  ec2: Server,
  rds: Database,
  s3: HardDrive,
  lambda: Cloud,
  vpc: Network,
  elb: Globe,
  sg: Shield,
  default: Server,
};

const providerColors: Record<string, { bg: string; text: string }> = {
  aws: { bg: 'bg-orange-100', text: 'text-warning' },
  azure: { bg: 'bg-primary-subtle', text: 'text-primary' },
  gcp: { bg: 'bg-error-subtle', text: 'text-error' },
};

const statusColors: Record<string, { bg: string; text: string; icon: typeof CheckCircle }> = {
  running: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
  stopped: { bg: 'bg-background', text: 'text-foreground', icon: XCircle },
  pending: { bg: 'bg-warning-subtle', text: 'text-warning', icon: Clock },
  terminated: { bg: 'bg-error-subtle', text: 'text-error', icon: XCircle },
  available: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
  active: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
};

export default function ResourceDetailPage() {
  const params = useParams();
  const resourceId = params.id as string;

  return <ResourceDetails key={resourceId} resourceId={resourceId} />;
}

function ResourceDetails({ resourceId }: { resourceId: string }) {
  const locale = useLocale();
  const t = useTranslations('cloud.resourcesDetail');
  const [resource, setResource] = useState<ResourceData | null>(null);
  const [applications, setApplications] = useState<ApplicationData[]>([]);
  const [revision, setRevision] = useState(0);
  const [actionError, setActionError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Mapping state
  const [showMapModal, setShowMapModal] = useState(false);
  const [selectedAppId, setSelectedAppId] = useState('');
  const [isMapping, setIsMapping] = useState(false);

  useEffect(() => {
    let active = true;
    cloudApi.getResource(resourceId).then(data => {
      if (active) { setResource(data); setError(null); }
    }).catch(() => {
      if (active) setError(t('failedToLoadResourceDetails'));
    }).finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [resourceId, revision, t]);

  useEffect(() => {
    let active = true;
    applicationsApi.list({ limit: 100 }).then(response => {
      if (active) setApplications(response.data || []);
    }).catch(error => { if (active) setActionError(getErrorMessage(error)); });
    return () => { active = false; };
  }, []);

  const handleMapToApplication = async () => {
    if (!selectedAppId) return;

    try {
      setActionError('');
      setIsMapping(true);
      await cloudApi.mapResourceToApplication(resourceId, selectedAppId);
      setShowMapModal(false);
      setSelectedAppId('');
      setRevision(current => current + 1);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsMapping(false);
    }
  };

  const handleUnmap = async () => {
    if (!confirm(t('areYouSureYouWantTo'))) return;

    try {
      setActionError('');
      setIsMapping(true);
      await cloudApi.unmapResource(resourceId);
      setRevision(current => current + 1);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setIsMapping(false);
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatCost = (cost: string | number | null) => {
    if (cost === null) return 'N/A';
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
    }).format(Number(cost));
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !resource) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-lg p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{error || t('resourceNotFound')}</h3>
        <Link href="/cloud">
          <Button variant="outline">{t('backToCloudResources')}</Button>
        </Link>
      </div>
    );
  }

  const type = resource.resource_type.toLowerCase().split(':').pop() || 'default';
  const ResourceIcon = resourceTypeIcons[type] || resourceTypeIcons.default;
  const status = resource.status || t('unknown');
  const consoleUrl = resource.provider === 'azure' ? 'https://portal.azure.com/#resource' + (resource.resource_id.startsWith('/') ? resource.resource_id : '')
    : resource.provider === 'gcp' ? 'https://console.cloud.google.com/'
    : resource.provider === 'aws' ? 'https://console.aws.amazon.com/console/home?region=' + encodeURIComponent(resource.region || '') : null;
  const providerCfg = providerColors[resource.provider] || providerColors.aws;
  const statusCfg = statusColors[status.toLowerCase()] || statusColors.pending;
  const StatusIcon = statusCfg.icon;

  return (
    
    <div className="space-y-6">
      {actionError &&  <p className="rounded-md bg-error-subtle p-3 text-sm text-error" role="alert">{actionError}</p>}
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-start space-x-4">
          <Link href="/cloud" aria-label={t('backToCloudInventory')} className="mt-1">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center space-x-3">
              <div className={`h-10 w-10 rounded-lg ${providerCfg.bg} flex items-center justify-center`}>
                <ResourceIcon className={`h-5 w-5 ${providerCfg.text}`} />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={resource.name || resource.resource_id} />{resource.name || resource.resource_id}</h1>
                <p className="text-sm text-muted">{resource.resource_id}</p>
              </div>
            </div>
          </div>
        </div>
        <div className="flex items-center space-x-3">
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${providerCfg.bg} ${providerCfg.text}`}>
            {resource.provider.toUpperCase()}
          </span>
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusCfg.bg} ${statusCfg.text}`}>
            <StatusIcon className="h-3 w-3 me-1" />
            {status}
          </span>
        </div>
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column - Main Info */}
        <div className="lg:col-span-2 space-y-6">
          {/* Resource Details */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('resourceDetails')}</h2>
            </div>
            <div className="p-6">
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                <div>
                  <dt className="text-sm text-muted">{t('resourceType')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground">{resource.resource_type}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t('region')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground flex items-center">
                    <Globe className="h-4 w-4 text-muted me-1" />
                    {resource.region}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t('cloudAccount')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground">{resource.account_name}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t('monthlyCost')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground flex items-center">
                    <DollarSign className="h-4 w-4 text-success me-1" />
                    {formatCost(resource.monthly_cost)}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t('lastSynced')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground flex items-center">
                    <Clock className="h-4 w-4 text-muted me-1" />
                    {formatDate(resource.last_seen)}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t('created')}</dt>
                  <dd className="mt-1 text-sm font-medium text-foreground">{formatDate(resource.created_at)}</dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Tags */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground flex items-center">
                <Tag className="h-5 w-5 me-2 text-muted" />
                {t('tags')}
              </h2>
            </div>
            <div className="p-6">
              {Object.keys(resource.tags || {}).length > 0 ? (
                
                <div className="flex flex-wrap gap-2">
                  {Object.entries(resource.tags).map(([key, value]) => (
                    
                    <span
                      key={key}
                      className="inline-flex items-center px-3 py-1 rounded-full text-sm bg-background text-secondary"
                    >
                      <span className="font-medium">{key}:</span>
                      <span className="ms-1">{value}</span>
                    </span>
                  ))}
                </div>
              ) : (
                
                <p className="text-sm text-muted">{t('noTagsDefined')}</p>
              )}
            </div>
          </div>

          {/* Metadata */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('metadata')}</h2>
            </div>
            <div className="p-6">
              {Object.keys(resource.metadata || {}).length > 0 ? (
                
                <div className="bg-background rounded-lg p-4 overflow-x-auto">
                  <pre className="text-sm text-secondary">
                    {JSON.stringify(resource.metadata, null, 2)}
                  </pre>
                </div>
              ) : (
                
                <p className="text-sm text-muted">{t('noMetadataAvailable')}</p>
              )}
            </div>
          </div>
        </div>

        {/* Right Column - Sidebar */}
        <div className="space-y-6">
          {/* Application Mapping */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('applicationMapping')}</h2>
            </div>
            <div className="p-6">
              {resource.application_id ? (
                
                <div className="space-y-4">
                  <div className="flex items-center">
                    <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
                      <Server className="h-5 w-5 text-primary" />
                    </div>
                    <div className="ms-3">
                      <Link
                        href={`/applications/${resource.application_id}`}
                        className="text-sm font-medium text-primary hover:text-primary"
                      >
                        {resource.application_name}
                      </Link>
                      {resource.environment_name && (
                        
                        <p className="text-xs text-muted">{resource.environment_name}</p>
                      )}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    onClick={handleUnmap}
                    disabled={isMapping}
                    className="w-full text-error border-red-300 hover:bg-error-subtle"
                  >
                    <Unlink className="h-4 w-4 me-2" />
                    {t('unmapFromApplication')}
                  </Button>
                </div>
              ) : (
                
                <div className="space-y-4">
                  <p className="text-sm text-muted">
                    {t('thisResourceIsNotMappedTo')}
                  </p>
                  <Button
                    onClick={() => setShowMapModal(true)}
                    className="w-full"
                  >
                    <LinkIcon className="h-4 w-4 me-2" />
                    {t('mapToApplication')}
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Quick Stats */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('quickStats')}</h2>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted">{t('provider')}</span>
                <span className={`px-2 py-1 rounded text-xs font-medium ${providerCfg.bg} ${providerCfg.text}`}>
                  {resource.provider.toUpperCase()}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted">{t('status')}</span>
                <span className={`px-2 py-1 rounded text-xs font-medium ${statusCfg.bg} ${statusCfg.text}`}>
                  {status}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted">{t('region')}</span>
                <span className="text-sm font-medium text-foreground">{resource.region}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted">{t('monthlyCost')}</span>
                <span className="text-sm font-medium text-success">{formatCost(resource.monthly_cost)}</span>
              </div>
            </div>
          </div>

          {/* Resource Actions */}
          <div className="bg-surface rounded-lg shadow">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('actions')}</h2>
            </div>
            <div className="p-6 space-y-3">
              <Link className="block rounded-md border border-border p-2 text-sm text-primary hover:bg-surface-hover" href={`/cloud/accounts/${resource.cloud_account_id}`}>
                {t('viewCloudAccount')}
              </Link>
              {consoleUrl &&  <a className="flex items-center rounded-md border border-border p-2 text-sm text-primary hover:bg-surface-hover" href={consoleUrl} target="_blank" rel="noopener noreferrer">
                <Globe className="me-2 h-4 w-4" />{t('openInCloudConsole')}
              </a>}
            </div>
          </div>
        </div>
      </div>

      {/* Map to Application Modal */}
      {showMapModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4 p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('mapToApplication')}</h2>
            <p className="text-sm text-secondary mb-4">
              {t('selectAnApplicationToMapThis')}
            </p>
            <div className="mb-4">
              <label className="block text-sm font-medium text-secondary mb-1">{t('application')}</label>
              <select
                value={selectedAppId}
                onChange={(e) => setSelectedAppId(e.target.value)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="">{t('selectAnApplication')}</option>
                {applications.map((app) => (
                  
                  <option key={app.id} value={app.id}>
                    {app.name} ({app.short_name})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end space-x-3">
              <Button variant="outline" onClick={() => setShowMapModal(false)}>
                {t('cancel')}
              </Button>
              <Button
                onClick={handleMapToApplication}
                disabled={!selectedAppId || isMapping}
              >
                {isMapping ? (
                  <Loader2 className="h-4 w-4 me-2 animate-spin" />
                ) : (
                  <LinkIcon className="h-4 w-4 me-2" />
                )}
                {t('mapResource')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
