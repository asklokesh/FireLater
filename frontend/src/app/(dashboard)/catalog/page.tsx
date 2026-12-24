'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { richTextPreview } from '@/lib/rich-text';

import { useMemo, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  Search,
  ChevronRight,
  Monitor,
  Shield,
  Database,
  Network,
  Mail,
  HardDrive,
  Users,
  Headphones,
  Clock,
  Star,
  Loader2,
  ShoppingCart,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCatalogItems, useCatalogRequests } from '@/hooks/useApi';

// Local types
interface CatalogItem {
  id: string;
  name: string;
  description?: string;
  category?: string;
  category_name?: string;
  fulfillment_time?: string;
  request_count?: number;
}

interface Request {
  id: string;
  number?: string;
  request_number?: string;
  catalog_item_name?: string;
  status?: string;
  state: string;
  created_at: string;
  catalog_item?: {
    id: string;
    name: string;
  };
}

// Category icons mapping
const categoryIcons: Record<string, typeof Monitor> = {
  hardware: Monitor,
  software: Database,
  access: Shield,
  network: Network,
  email: Mail,
  storage: HardDrive,
};

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  pending: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('pending') },
  pending_approval: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('pendingApproval') },
  approved: { bg: 'bg-info-subtle', text: 'text-foreground', label: t('approved') },
  in_progress: { bg: 'bg-info-subtle', text: 'text-foreground', label: t('inProgress') },
  fulfilled: { bg: 'bg-success-subtle', text: 'text-success', label: t('fulfilled') },
  completed: { bg: 'bg-success-subtle', text: 'text-success', label: t('completed') },
  cancelled: { bg: 'bg-error-subtle', text: 'text-error', label: t('cancelled') },
  rejected: { bg: 'bg-error-subtle', text: 'text-error', label: t('rejected') },
});

export default function CatalogPage() {
  const t = useTranslations('catalog.list');
  return  <Suspense fallback={<p>{t('loadingCatalog')}</p>}><CatalogContent /></Suspense>;
}

function CatalogContent() {
  const locale = useLocale();
  const t = useTranslations('catalog.list');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const params = useSearchParams();
  const category = params.get('category');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'browse' | 'requests'>(params.get('tab') === 'requests' ? 'requests' : 'browse');

  const { data: catalogData, isLoading: catalogLoading, error: catalogError } = useCatalogItems();
  const { data: requestsData, isLoading: requestsLoading } = useCatalogRequests();

  const catalogItems = catalogData?.data ?? [];
  const myRequests = requestsData?.data ?? [];

  // Group items by category
  const categories = catalogItems.reduce((acc: Record<string, CatalogItem[]>, item: CatalogItem) => {
    const category = item.category_name || item.category || 'other';
    if (!acc[category]) acc[category] = [];
    acc[category].push(item);
    return acc;
  }, {});

  // Filter items by search
  const filteredItems = searchQuery || category
    ? catalogItems.filter((item: CatalogItem) =>
        (!category || (item.category_name || item.category || 'other') === category) &&
        (item.name?.toLowerCase().includes(searchQuery.toLowerCase()) || richTextPreview(item.description).toLowerCase().includes(searchQuery.toLowerCase()))
      )
    : [];

  // Get popular items (most requested)
  const popularItems = [...catalogItems]
    .sort((a, b) => (b.request_count || 0) - (a.request_count || 0))
    .slice(0, 6);

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  if (catalogError) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-lg p-6 text-center">
        <ShoppingCart className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingCatalog')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t('serviceCatalog')}</h1>
        <p className="mt-1 text-sm text-muted">
          {t('browseAndRequestItServices')}
        </p>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute start-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted" />
        <input
          type="text"
          placeholder={t('searchForServicesSoftwareHardware')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full ps-12 pe-4 py-3 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary shadow-sm"
        />
      </div>

      {/* Search Results */}
      {(searchQuery || category) && (
        
        <div className="bg-surface rounded-lg shadow p-4">
          <h3 className="font-medium text-foreground mb-3">{category ?  <>{category} <Link href="/catalog" className="text-primary text-xs ms-2">{t('clearCategory')}</Link></> : t('searchResults')}</h3>
          {filteredItems.length > 0 ? (
            
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredItems.map((item: CatalogItem) => (
                
                <Link
                  key={item.id}
                  href={`/catalog/${item.id}`}
                  className="p-4 border rounded-lg hover:border-primary hover:bg-surface-hover transition-colors"
                >
                  <h4 className="font-medium text-foreground">{item.name}</h4>
                  <p className="text-sm text-muted mt-1 line-clamp-2">{richTextPreview(item.description)}</p>
                  <div className="mt-2 flex items-center text-xs text-muted">
                    <Clock className="h-3 w-3 me-1" />
                    {item.fulfillment_time || t('variable')}
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            
            <p className="text-muted text-center py-4">{t('noItemsFoundMatchingYourSearch')}</p>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          <button
            onClick={() => setActiveTab('browse')}
            className={`py-4 px-1 border-b-2 font-medium text-sm ${
              activeTab === 'browse'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {t('browseCatalog')}
          </button>
          <button
            onClick={() => setActiveTab('requests')}
            className={`py-4 px-1 border-b-2 font-medium text-sm ${
              activeTab === 'requests'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {t('myRequests')}
            <span className="ms-2 bg-background text-secondary py-0.5 px-2 rounded-full text-xs">
              {myRequests.length}
            </span>
          </button>
        </nav>
      </div>

      {activeTab === 'browse' ? (
        catalogLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-muted">{t('loadingCatalog2')}</span>
          </div>
        ) : (
          
          <>
            {/* Popular Items */}
            {popularItems.length > 0 && !searchQuery && (
              
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-foreground">{t('popularServices')}</h2>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {popularItems.map((item: CatalogItem) => (
                    
                    <Link
                      key={item.id}
                      href={`/catalog/${item.id}`}
                      className="bg-surface rounded-lg shadow hover:shadow-sm transition-shadow p-4"
                    >
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-medium text-foreground">{item.name}</h3>
                          <p className="text-sm text-muted mt-1 line-clamp-2">{richTextPreview(item.description)}</p>
                        </div>
                        <ChevronRight className="h-5 w-5 text-muted flex-shrink-0" />
                      </div>
                      <div className="mt-4 flex items-center justify-between text-sm">
                        <span className="text-muted">{item.category}</span>
                        <div className="flex items-center text-muted">
                          <Clock className="h-4 w-4 me-1" />
                          {item.fulfillment_time || t('variable')}
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* Categories */}
            {!searchQuery && (
              
              <div>
                <h2 className="text-lg font-semibold text-foreground mb-4">{t('browseByCategory')}</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {Object.entries(categories).map(([category, items]) => {
                    const Icon = categoryIcons[category.toLowerCase()] || Database;
                    return (
                      
                      <Link
                        key={category}
                        href={`/catalog?category=${encodeURIComponent(category)}`}
                        className="bg-surface rounded-lg shadow hover:shadow-sm transition-shadow p-6 flex items-start space-x-4"
                      >
                        <div className="h-12 w-12 rounded-lg bg-info-subtle flex items-center justify-center flex-shrink-0">
                          <Icon className="h-6 w-6 text-primary" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-medium text-foreground capitalize">{category}</h3>
                          <p className="text-sm text-muted mt-1">
                            {t('countItems', { count: (items as CatalogItem[]).length })}
                          </p>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Empty state */}
            {catalogItems.length === 0 && !searchQuery && (
              
              <div className="bg-surface rounded-lg shadow p-12 text-center">
                <ShoppingCart className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noCatalogItems')}</h3>
                <p className="text-muted">{t('theServiceCatalogIsEmpty')}</p>
              </div>
            )}

            {/* Quick Links */}
            <div className="bg-background rounded-lg p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('needHelp')}</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Link
                  href="/issues/new"
                  className="flex items-center space-x-3 p-4 bg-surface rounded-lg shadow-sm hover:shadow-sm transition-shadow"
                >
                  <Headphones className="h-8 w-8 text-primary" />
                  <div>
                    <h3 className="font-medium text-foreground">{t('reportAnIssue')}</h3>
                    <p className="text-sm text-muted">{t('somethingNotWorking')}</p>
                  </div>
                </Link>
                <Link
                  href="/knowledge-base"
                  className="flex items-center space-x-3 p-4 bg-surface rounded-lg shadow-sm hover:shadow-sm transition-shadow"
                >
                  <Star className="h-8 w-8 text-warning" />
                  <div>
                    <h3 className="font-medium text-foreground">{t('knowledgeBase')}</h3>
                    <p className="text-sm text-muted">{t('findAnswersYourself')}</p>
                  </div>
                </Link>
                <Link
                  href="/oncall"
                  className="flex items-center space-x-3 p-4 bg-surface rounded-lg shadow-sm hover:shadow-sm transition-shadow"
                >
                  <Users className="h-8 w-8 text-success" />
                  <div>
                    <h3 className="font-medium text-foreground">{t('contactSupport')}</h3>
                    <p className="text-sm text-muted">{t('talkToOurTeam')}</p>
                  </div>
                </Link>
              </div>
            </div>
          </>
        )
      ) : (
        /* My Requests Tab */
        
        /* My Requests Tab */
        <div className="bg-surface rounded-lg shadow">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-semibold text-foreground">{t('myServiceRequests')}</h2>
          </div>
          {requestsLoading ? (
            
            <div className="flex items-center justify-center h-48">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span className="ms-2 text-muted">{t('loadingRequests')}</span>
            </div>
          ) : myRequests.length > 0 ? (
            
            <ul className="divide-y divide-border">
              {myRequests.map((request: Request) => (
                
                <li key={request.id}>
                  <Link
                    href={`/requests/${request.id}`}
                    className="block hover:bg-background px-6 py-4"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-primary">{request.request_number || request.number}</p>
                        <p className="text-sm text-foreground mt-1">{request.catalog_item_name || request.catalog_item?.name || t('serviceRequest')}</p>
                        <p className="text-xs text-muted mt-1">
                          {t('submittedDate', { date: formatDate(request.created_at) })}
                        </p>
                      </div>
                      <div className="flex items-center space-x-3">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            statusColors[request.status || request.state]?.bg || 'bg-background'
                          } ${statusColors[request.status || request.state]?.text || 'text-foreground'}`}
                        >
                          {statusColors[request.status || request.state]?.label || request.status || request.state}
                        </span>
                        <ChevronRight className="h-5 w-5 text-muted" />
                      </div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            
            <div className="text-center py-12">
              <ShoppingCart className="h-12 w-12 text-muted mx-auto mb-4" />
              <p className="text-muted">{t('noServiceRequestsYet')}</p>
              <Button className="mt-4" onClick={() => setActiveTab('browse')}>
                {t('browseCatalog')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
