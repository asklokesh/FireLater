'use client';

import { RichText } from '@/components/ui/rich-text';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Clock,
  Star,
  CheckCircle,
  AlertCircle,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, getErrorMessage } from '@/lib/api';
import CatalogField, { type CatalogValue } from '@/components/catalog/catalog-field';
import { ArticleSuggestions } from '@/components/knowledge/ArticleSuggestions';
import { richTextPreview } from '@/lib/rich-text';
import { useCatalogItem, useSubmitCatalogRequest, CatalogItemOption } from '@/hooks/useApi';

export default function CatalogItemPage() {
  const { id } = useParams();
  const router = useRouter();
  const [submitted, setSubmitted] = useState(false);
  const [solved, setSolved] = useState(false);
  const [requestNumber, setRequestNumber] = useState<string | null>(null);
  const [formData, setFormData] = useState<Record<string, CatalogValue>>({});
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const itemId = id as string;
  const { data: item, isLoading, error } = useCatalogItem(itemId);
  const submitRequest = useSubmitCatalogRequest();

  const options: CatalogItemOption[] = item?.options || [];
  const values = Object.fromEntries(options.map(field => [field.id, formData[field.id] ?? field.defaultValue ?? '']));
  const visibleFields = options.filter(({ conditional }) => {
    if (!conditional) return true;
    const value = values[conditional.field];
    if (conditional.operator === 'not_empty') return value != null && String(value).trim() !== '';
    if (conditional.operator === 'not_equals') return value !== conditional.value;
    if (conditional.operator === 'contains') return Array.isArray(value) ? value.includes(String(conditional.value)) : String(value ?? '').includes(String(conditional.value));
    return value === conditional.value;
  });

  // What the employee has typed describes their need; the service itself gives the context.
  const typed = visibleFields
    .filter(field => field.type === 'text' || field.type === 'textarea')
    .map(field => String(values[field.id] ?? '').trim())
    .filter(Boolean)
    .join(' ');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitRequest.isPending || uploading) return;
    const missing = Object.fromEntries(visibleFields.filter(field => field.required && (values[field.id] == null || values[field.id] === false || String(values[field.id]).trim() === '')).map(field => [field.id, field.name + ' is required']));
    setErrors(missing);
    if (Object.keys(missing).length) return;
    setSubmitError('');
    setUploading(true);
    let requestId = createdId;
    try {
      if (!requestId) {
        const fields = Object.fromEntries(visibleFields.filter(field => values[field.id] !== '').map(field => {
          const value = values[field.id];
          return [field.id, value instanceof File ? value.name : value];
        }));
        const request = await submitRequest.mutateAsync({ itemId, formData: fields });
        requestId = request?.id;
        setCreatedId(requestId);
        setRequestNumber(request?.request_number || request?.number || null);
      }
      for (const field of visibleFields) {
        const file = values[field.id];
        if (!(file instanceof File) || uploaded.includes(field.id)) continue;
        const data = new FormData();
        data.append('file', file);
        await api.post('/v1/attachments/request/' + requestId, data, { headers: { 'Content-Type': undefined } });
        setUploaded(previous => [...previous, field.id]);
      }
      setSubmitted(true);
    } catch (error) {
      setSubmitError(requestId ? 'Request created. Retry to upload the remaining files. ' + getErrorMessage(error) : getErrorMessage(error));
    } finally { setUploading(false); }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !item) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <AlertCircle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">Service not found</h2>
        <p className="text-muted mb-4">The catalog item you&apos;re looking for doesn&apos;t exist or you don&apos;t have access to it.</p>
        <Button onClick={() => router.push('/catalog')}>Back to Catalog</Button>
      </div>
    );
  }

  if (solved) {
    return (
      <div className="mx-auto max-w-md py-16 text-center space-y-4">
        <h2 className="text-2xl font-bold text-foreground">Glad that helped</h2>
        <p className="text-muted">No request was submitted.</p>
        <Link href="/catalog">
          <Button>Back to Catalog</Button>
        </Link>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-center max-w-md">
          <div className="flex justify-center mb-4">
            <CheckCircle className="h-16 w-16 text-success" />
          </div>
          <h2 className="text-2xl font-bold text-foreground mb-2">Request Submitted!</h2>
          <p className="text-secondary mb-6">
            Your request for &quot;{item.name}&quot; has been submitted successfully.
            You can track its progress in My requests.
          </p>
          {requestNumber && (
            <p className="text-sm text-muted mb-6">
              Request Number: <span className="font-medium">{requestNumber}</span>
            </p>
          )}
          <div className="flex justify-center space-x-4">
            <Link href="/catalog">
              <Button variant="outline">Back to Catalog</Button>
            </Link>
            <Link href="/catalog?tab=requests">
              <Button>View My Requests</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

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
          <div className="flex items-center space-x-2 text-sm text-muted mb-1">
            <Link href="/catalog" className="hover:text-secondary">
              Service Catalog
            </Link>
            <ChevronRight className="h-4 w-4" />
            <Link href={`/catalog?category=${encodeURIComponent(item.category?.name || item.category_name || 'other')}`} className="hover:text-secondary">
              {item.category?.name || item.category_name || 'Other'}
            </Link>
          </div>
          <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={item.name} />{item.name}</h1>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Description */}
          <div className="bg-surface rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Description</h2>
            <RichText className="text-secondary" value={item.description} />
          </div>

          {/* What's Included */}
          {!!item.includes?.length && <div className="bg-surface rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">What&apos;s Included</h2>
            <ul className="space-y-2">
              {item.includes?.map((included: string, index: number) => (
                <li key={index} className="flex items-start">
                  <CheckCircle className="h-5 w-5 text-success mr-2 flex-shrink-0 mt-0.5" />
                  <span className="text-secondary">{included}</span>
                </li>
              ))}
            </ul>
          </div>}

          {/* Request Form */}
          <form onSubmit={handleSubmit} className="bg-surface rounded-lg shadow p-6 space-y-6">
            <h2 className="text-lg font-semibold text-foreground">Request Details</h2>

            {submitError && <p role="alert" className="rounded-lg bg-error-subtle p-3 text-error">{submitError}</p>}
            <fieldset disabled={!!createdId || uploading} className="space-y-5">
              {visibleFields.map(field => <CatalogField key={field.id} option={field} value={values[field.id]} error={errors[field.id]}
                onChange={value => {
                  setFormData(previous => ({ ...previous, [field.id]: value }));
                  setErrors(previous => ({ ...previous, [field.id]: '' }));
                }} />)}
            </fieldset>

            {!createdId && (
              <ArticleSuggestions
                title={typed}
                description={[item.name, richTextPreview(item.description)].join(' ')}
                category={item.category?.name || item.category_name}
                source="portal"
                onSolved={() => setSolved(true)}
              />
            )}

            <div className="pt-4 border-t border-border">
              <Button type="submit" className="w-full" isLoading={submitRequest.isPending || uploading}>
                {createdId ? 'Retry upload' : 'Submit Request'}
              </Button>
            </div>
          </form>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Quick Info */}
          <div className="bg-surface rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Quick Info</h2>
            <dl className="space-y-4">
              <div className="flex items-center">
                <Clock className="h-5 w-5 text-muted mr-3" />
                <div>
                  <dt className="text-sm text-muted">Estimated Time</dt>
                  <dd className="text-sm font-medium text-foreground">{item.estimatedTime}</dd>
                </div>
              </div>
              <div className="flex items-center">
                {item.approvalRequired ? (
                  <AlertCircle className="h-5 w-5 text-warning mr-3" />
                ) : (
                  <CheckCircle className="h-5 w-5 text-success mr-3" />
                )}
                <div>
                  <dt className="text-sm text-muted">Approval</dt>
                  <dd className="text-sm font-medium text-foreground">
                    {item.approvalRequired ? 'Required' : 'Auto-approved'}
                  </dd>
                </div>
              </div>
              {item.popularity != null && <div className="flex items-center">
                <Star className="h-5 w-5 text-yellow-400 mr-3" />
                <div>
                  <dt className="text-sm text-muted">Popularity</dt>
                  <dd className="text-sm font-medium text-foreground">
                    {item.popularity} requests this month
                  </dd>
                </div>
              </div>}
            </dl>
          </div>

          {/* Requirements */}
          {!!item.requirements?.length && <div className="bg-surface rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Requirements</h2>
            <ul className="space-y-2">
              {item.requirements?.map((req: string, index: number) => (
                <li key={index} className="flex items-start text-sm">
                  <AlertCircle className="h-4 w-4 text-warning mr-2 flex-shrink-0 mt-0.5" />
                  <span className="text-secondary">{req}</span>
                </li>
              ))}
            </ul>
          </div>}

          {/* Related Items */}
          {!!item.relatedItems?.length && <div className="bg-surface rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Related Services</h2>
            <ul className="space-y-3">
              {item.relatedItems?.map((related: { id: string; name: string; estimatedTime: string }) => (
                <li key={related.id}>
                  <Link
                    href={`/catalog/${related.id}`}
                    className="flex items-center justify-between p-3 bg-background rounded-lg hover:bg-background"
                  >
                    <div>
                      <p className="text-sm font-medium text-foreground">{related.name}</p>
                      <p className="text-xs text-muted">{related.estimatedTime}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>}
        </div>
      </div>
    </div>
  );
}
