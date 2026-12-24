'use client';

import { activeLocale } from '@/i18n/active';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { RichText } from '@/components/ui/rich-text';
import { richTextForEdit } from '@/lib/rich-text';

import { getErrorMessage } from '@/lib/errorMessages';
import { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Filter,
  HardDrive,
  Monitor,
  Laptop,
  Smartphone,
  Server,
  Database,
  Cloud,
  Network,
  MoreVertical,
  Edit2,
  Trash2,
  Link,
  ChevronDown,
  AlertTriangle,
  Clock,
  DollarSign,
  X,
  Calendar,
} from 'lucide-react';
import {
  useAssets,
  useCreateAsset,
  useUpdateAsset,
  useDeleteAsset,
  useAssetStats,
  useUsers,
  Asset,
  AssetType,
  AssetCategory,
  AssetStatus,
} from '@/hooks/useApi';

const makeAssetTypeOptions = (t: Translator): { value: AssetType; label: string }[] => [
  { value: 'hardware', label: t('hardware') },
  { value: 'software', label: t('software') },
  { value: 'network', label: t('network') },
  { value: 'cloud', label: t('cloud') },
  { value: 'virtual', label: t('virtual') },
  { value: 'other', label: t('other') },
];

const makeAssetCategoryOptions = (t: Translator): { value: AssetCategory; label: string }[] => [
  { value: 'server', label: t('server') },
  { value: 'workstation', label: t('workstation') },
  { value: 'laptop', label: t('laptop') },
  { value: 'mobile', label: t('mobileDevice') },
  { value: 'printer', label: t('printer') },
  { value: 'network_device', label: t('networkDevice') },
  { value: 'storage', label: t('storage') },
  { value: 'software_license', label: t('softwareLicense') },
  { value: 'saas_subscription', label: t('saasSubscription') },
  { value: 'virtual_machine', label: t('virtualMachine') },
  { value: 'container', label: t('container') },
  { value: 'database', label: t('database') },
  { value: 'application', label: t('application') },
  { value: 'other', label: t('other') },
];

const makeAssetStatusOptions = (t: Translator): { value: AssetStatus; label: string; color: string }[] => [
  { value: 'active', label: t('active'), color: 'bg-success-subtle text-success' },
  { value: 'inactive', label: t('inactive'), color: 'bg-background text-foreground' },
  { value: 'maintenance', label: t('maintenance'), color: 'bg-warning-subtle text-warning' },
  { value: 'retired', label: t('retired'), color: 'bg-error-subtle text-error' },
  { value: 'disposed', label: t('disposed'), color: 'bg-error-subtle text-error' },
  { value: 'ordered', label: t('ordered'), color: 'bg-info-subtle text-foreground' },
  { value: 'in_storage', label: t('inStorage'), color: 'bg-info-subtle text-info' },
];

function AssetIcon({ assetType, category, className }: { assetType: AssetType; category: AssetCategory; className?: string }) {
  const iconClassName = className || 'h-5 w-5 text-secondary';
  if (category === 'server') return <Server className={iconClassName} />;
  if (category === 'laptop') return <Laptop className={iconClassName} />;
  if (category === 'workstation') return <Monitor className={iconClassName} />;
  if (category === 'mobile') return <Smartphone className={iconClassName} />;
  if (category === 'database') return <Database className={iconClassName} />;
  if (category === 'network_device') return <Network className={iconClassName} />;
  if (assetType === 'cloud') return <Cloud className={iconClassName} />;
  return <HardDrive className={iconClassName} />;
}

function getStatusBadge(status: AssetStatus, options: ReturnType<typeof makeAssetStatusOptions>) {
  const option = options.find(o => o.value === status);
  return option || { label: status, color: 'bg-background text-foreground' };
}

function formatCurrency(amount: number | undefined | null) {
  if (amount == null) return '-';
  return new Intl.NumberFormat(activeLocale(), { style: 'currency', currency: 'USD' }).format(amount);
}

function formatDate(dateStr: string | undefined | null) {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleDateString(activeLocale());
}

export default function AssetsPage() {
  const t = useTranslations('assets.list');
  const assetTypeOptions = useMemo(() => makeAssetTypeOptions(t), [t]);
  const assetCategoryOptions = useMemo(() => makeAssetCategoryOptions(t), [t]);
  const assetStatusOptions = useMemo(() => makeAssetStatusOptions(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<AssetType | ''>('');
  const [categoryFilter, setCategoryFilter] = useState<AssetCategory | ''>('');
  const [statusFilter, setStatusFilter] = useState<AssetStatus | ''>('');
  const [showFilters, setShowFilters] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<Asset | null>(null);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);

  const { data: assetsData, isLoading } = useAssets({
    search: searchQuery || undefined,
    assetType: typeFilter || undefined,
    category: categoryFilter || undefined,
    status: statusFilter || undefined,
  });

  const { data: statsData } = useAssetStats();
  const { data: usersData } = useUsers();

  const createAssetMutation = useCreateAsset();
  const updateAssetMutation = useUpdateAsset();
  const deleteAssetMutation = useDeleteAsset();

  const assets = assetsData?.data || [];
  const stats = statsData?.data ?? statsData;
  const users = usersData?.data || [];

  const handleDelete = async (id: string) => {
    if (confirm(t('areYouSureYouWantTo'))) {
      await deleteAssetMutation.mutateAsync(id);
      setActiveMenu(null);
    }
  };

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t('assetManagement')}</h1>
          <p className="text-sm text-muted mt-1">{t('manageHardwareSoftwareAndInfrastructureAssets')}</p>
        </div>
        <button
          onClick={() => setShowCreateModal(true)}
          className="inline-flex items-center px-4 py-2 bg-primary text-white rounded-lg hover:hover:bg-primary-hover transition-colors"
        >
          <Plus className="h-5 w-5 me-2" />
          {t('addAsset')}
        </button>
      </div>

      {/* Stats Cards */}
      {stats && (
        
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center">
              <div className="p-3 bg-info-subtle rounded-lg">
                <HardDrive className="h-6 w-6 text-primary" />
              </div>
              <div className="ms-4">
                <p className="text-sm text-muted">{t('totalAssets')}</p>
                <p className="text-2xl font-semibold">{stats.total || 0}</p>
              </div>
            </div>
          </div>
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center">
              <div className="p-3 bg-success-subtle rounded-lg">
                <Server className="h-6 w-6 text-success" />
              </div>
              <div className="ms-4">
                <p className="text-sm text-muted">{t('active')}</p>
                <p className="text-2xl font-semibold">{stats.by_status?.active || 0}</p>
              </div>
            </div>
          </div>
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center">
              <div className="p-3 bg-warning-subtle rounded-lg">
                <AlertTriangle className="h-6 w-6 text-warning" />
              </div>
              <div className="ms-4">
                <p className="text-sm text-muted">{t('warrantyExpiring')}</p>
                <p className="text-2xl font-semibold">{stats.warranty_expiring_soon || 0}</p>
              </div>
            </div>
          </div>
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center">
              <div className="p-3 bg-info-subtle rounded-lg">
                <Clock className="h-6 w-6 text-info" />
              </div>
              <div className="ms-4">
                <p className="text-sm text-muted">{t('licenseExpiring')}</p>
                <p className="text-2xl font-semibold">{stats.license_expiring_soon || 0}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search and Filters */}
      <div className="bg-surface rounded-lg shadow p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted" />
            <input
              type="text"
              placeholder={t('searchAssetsByNameTagSerial')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary focus:border-transparent"
            />
          </div>
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`inline-flex items-center px-4 py-2 border rounded-lg transition-colors ${
              showFilters ? 'bg-primary-subtle border-primary text-primary' : 'border-border-strong hover:bg-background'
            }`}
          >
            <Filter className="h-5 w-5 me-2" />
            {t('filters')}
            <ChevronDown className={`h-4 w-4 ms-2 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
          </button>
        </div>

        {showFilters && (
          
          <div className="mt-4 pt-4 border-t grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('type')}</label>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as AssetType | '')}
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="">{t('allTypes')}</option>
                {assetTypeOptions.map(opt => (
                  
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('category')}</label>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as AssetCategory | '')}
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="">{t('allCategories')}</option>
                {assetCategoryOptions.map(opt => (
                  
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('status')}</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as AssetStatus | '')}
                className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="">{t('allStatuses')}</option>
                {assetStatusOptions.map(opt => (
                  
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Assets Table */}
      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {isLoading ? (
          
          <div className="p-8 text-center text-muted">{t('loadingAssets')}</div>
        ) : assets.length === 0 ? (
          
          <div className="p-8 text-center text-muted">
            <HardDrive className="h-12 w-12 mx-auto mb-4 text-muted" />
            <p className="text-lg font-medium">{t('noAssetsFound')}</p>
            <p className="text-sm mt-1">{t('createYourFirstAssetToStart')}</p>
          </div>
        ) : (
          
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('asset')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('typeCategory')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('status')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('assignedTo')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('location')}</th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {assets.map((asset: Asset) => {
                  const statusBadge = getStatusBadge(asset.status, assetStatusOptions);
                  return (
                    
                    <tr
                      key={asset.id}
                      className="hover:bg-background cursor-pointer"
                      onClick={() => setSelectedAsset(asset)}
                    >
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <div className="p-2 bg-background rounded-lg">
                            <AssetIcon assetType={asset.asset_type} category={asset.category} />
                          </div>
                          <div className="ms-3">
                            <p className="text-sm font-medium text-foreground">{asset.name}</p>
                            <p className="text-xs text-muted">{asset.asset_tag}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <p className="text-sm text-foreground capitalize">{asset.asset_type}</p>
                        <p className="text-xs text-muted capitalize">{asset.category.replace(/_/g, ' ')}</p>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${statusBadge.color}`}>
                          {statusBadge.label}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <p className="text-sm text-foreground">{asset.assigned_to_name || '-'}</p>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <p className="text-sm text-foreground">{asset.location || '-'}</p>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        <div className="relative">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveMenu(activeMenu === asset.id ? null : asset.id);
                            }}
                            className="p-1 hover:bg-background rounded"
                          >
                            <MoreVertical className="h-5 w-5 text-muted" />
                          </button>
                          {activeMenu === asset.id && (
                            
                            <div className="absolute end-0 mt-1 w-48 bg-surface rounded-lg shadow-lg border z-10">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingAsset(asset);
                                  setActiveMenu(null);
                                }}
                                className="w-full px-4 py-2 text-start text-sm hover:bg-background flex items-center"
                              >
                                <Edit2 className="h-4 w-4 me-2" />
                                {t('edit')}
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedAsset(asset);
                                  setActiveMenu(null);
                                }}
                                className="w-full px-4 py-2 text-start text-sm hover:bg-background flex items-center"
                              >
                                <Link className="h-4 w-4 me-2" />
                                {t('viewDetails')}
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(asset.id);
                                }}
                                className="w-full px-4 py-2 text-start text-sm text-error hover:bg-error-subtle flex items-center"
                              >
                                <Trash2 className="h-4 w-4 me-2" />
                                {t('delete')}
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create/Edit Modal */}
      {(showCreateModal || editingAsset) && (
        <AssetModal
          asset={editingAsset}
          users={users}
          onClose={() => {
            setShowCreateModal(false);
            setEditingAsset(null);
          }}
          onSave={async (data) => {
            if (editingAsset) {
              await updateAssetMutation.mutateAsync({ id: editingAsset.id, data });
            } else {
              await createAssetMutation.mutateAsync(data as Parameters<typeof createAssetMutation.mutateAsync>[0]);
            }
            setShowCreateModal(false);
            setEditingAsset(null);
          }}
          isLoading={createAssetMutation.isPending || updateAssetMutation.isPending}
        />
      )}

      {/* Asset Detail Drawer */}
      {selectedAsset && (
        <AssetDetailDrawer
          asset={selectedAsset}
          onClose={() => setSelectedAsset(null)}
          onEdit={() => {
            setEditingAsset(selectedAsset);
            setSelectedAsset(null);
          }}
        />
      )}
    </div>
  );
}

// Asset Modal Component
interface AssetModalProps {
  asset: Asset | null;
  users: { id: string; name: string }[];
  onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
  isLoading: boolean;
}

function AssetModal({ asset, users, onClose, onSave, isLoading }: AssetModalProps) {
  const t = useTranslations('assets.list');
  const assetTypeOptions = useMemo(() => makeAssetTypeOptions(t), [t]);
  const assetCategoryOptions = useMemo(() => makeAssetCategoryOptions(t), [t]);
  const assetStatusOptions = useMemo(() => makeAssetStatusOptions(t), [t]);
  const [saveError, setSaveError] = useState('');
  const [formData, setFormData] = useState({
    name: asset?.name || '',
    description: richTextForEdit(asset?.description),
    assetType: asset?.asset_type || 'hardware' as AssetType,
    category: asset?.category || 'other' as AssetCategory,
    status: asset?.status || 'active' as AssetStatus,
    location: asset?.location || '',
    department: asset?.department || '',
    ownerId: asset?.owner_id || '',
    assignedToId: asset?.assigned_to_id || '',
    manufacturer: asset?.manufacturer || '',
    model: asset?.model || '',
    serialNumber: asset?.serial_number || '',
    version: asset?.version || '',
    licenseType: asset?.license_type || '',
    licenseCount: asset?.license_count || '',
    licenseExpiry: asset?.license_expiry?.split('T')[0] || '',
    purchaseDate: asset?.purchase_date?.split('T')[0] || '',
    purchaseCost: asset?.purchase_cost || '',
    warrantyExpiry: asset?.warranty_expiry?.split('T')[0] || '',
    vendor: asset?.vendor || '',
    poNumber: asset?.po_number || '',
    ipAddress: asset?.ip_address || '',
    macAddress: asset?.mac_address || '',
    hostname: asset?.hostname || '',
  });

  const [activeTab, setActiveTab] = useState<'general' | 'hardware' | 'software' | 'network' | 'financial'>('general');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const data: Record<string, unknown> = {
      name: formData.name,
      assetType: formData.assetType,
      category: formData.category,
    };

    if (formData.description) data.description = formData.description === richTextForEdit(asset?.description) ? asset?.description || formData.description : formData.description;
    if (formData.status) data.status = formData.status;
    if (formData.location) data.location = formData.location;
    if (formData.department) data.department = formData.department;
    if (formData.ownerId) data.ownerId = formData.ownerId;
    if (formData.assignedToId) data.assignedToId = formData.assignedToId;
    if (formData.manufacturer) data.manufacturer = formData.manufacturer;
    if (formData.model) data.model = formData.model;
    if (formData.serialNumber) data.serialNumber = formData.serialNumber;
    if (formData.version) data.version = formData.version;
    if (formData.licenseType) data.licenseType = formData.licenseType;
    if (formData.licenseCount) data.licenseCount = parseInt(formData.licenseCount as string);
    if (formData.licenseExpiry) data.licenseExpiry = formData.licenseExpiry;
    if (formData.purchaseDate) data.purchaseDate = formData.purchaseDate;
    if (formData.purchaseCost) data.purchaseCost = parseFloat(formData.purchaseCost as string);
    if (formData.warrantyExpiry) data.warrantyExpiry = formData.warrantyExpiry;
    if (formData.vendor) data.vendor = formData.vendor;
    if (formData.poNumber) data.poNumber = formData.poNumber;
    if (formData.ipAddress) data.ipAddress = formData.ipAddress;
    if (formData.macAddress) data.macAddress = formData.macAddress;
    if (formData.hostname) data.hostname = formData.hostname;

    setSaveError('');
    try {
      await onSave(data);
    } catch (error) {
      setSaveError(getErrorMessage(error));
    }
  };

  const tabs = [
    { id: 'general', label: t('general') },
    { id: 'hardware', label: t('hardware') },
    { id: 'software', label: t('software') },
    { id: 'network', label: t('network') },
    { id: 'financial', label: t('financial') },
  ] as const;

  return (
    
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex items-center justify-center min-h-screen px-4">
        <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onClose} />
        <div className="relative bg-surface rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-hidden">
          <div className="flex items-center justify-between p-4 border-b">
            <h2 className="text-lg font-semibold">
              {asset ? t('editAsset') : t('createNewAsset')}
            </h2>
            <button onClick={onClose} className="p-1 hover:bg-background rounded">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="border-b">
            <nav className="flex px-4">
              {tabs.map(tab => (
                
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-3 text-sm font-medium border-b-2 -mb-px ${
                    activeTab === tab.id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted hover:text-secondary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>

          <form onSubmit={handleSubmit}>
          {saveError &&  <p role="alert" className="mb-4 rounded-md bg-error-subtle p-3 text-sm text-error">{saveError}</p>}
            <div className="p-4 max-h-[60vh] overflow-y-auto">
              {activeTab === 'general' && (
                
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('name')}</label>
                    <input
                      type="text"
                      required
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
                    <textarea
                      value={formData.description}
                      onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                      rows={3}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('type2')}</label>
                      <select
                        required
                        value={formData.assetType}
                        onChange={(e) => setFormData({ ...formData, assetType: e.target.value as AssetType })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      >
                        {assetTypeOptions.map(opt => (
                          
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('category2')}</label>
                      <select
                        required
                        value={formData.category}
                        onChange={(e) => setFormData({ ...formData, category: e.target.value as AssetCategory })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      >
                        {assetCategoryOptions.map(opt => (
                          
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('status')}</label>
                      <select
                        value={formData.status}
                        onChange={(e) => setFormData({ ...formData, status: e.target.value as AssetStatus })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      >
                        {assetStatusOptions.map(opt => (
                          
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('department')}</label>
                      <input
                        type="text"
                        value={formData.department}
                        onChange={(e) => setFormData({ ...formData, department: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('owner')}</label>
                      <select
                        value={formData.ownerId}
                        onChange={(e) => setFormData({ ...formData, ownerId: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      >
                        <option value="">{t('noOwner')}</option>
                        {users.map((user) => (
                          
                          <option key={user.id} value={user.id}>{user.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('assignedTo')}</label>
                      <select
                        value={formData.assignedToId}
                        onChange={(e) => setFormData({ ...formData, assignedToId: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      >
                        <option value="">{t('unassigned')}</option>
                        {users.map((user) => (
                          
                          <option key={user.id} value={user.id}>{user.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('location')}</label>
                    <input
                      type="text"
                      value={formData.location}
                      onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                      placeholder={t('eGBuildingARoom101')}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'hardware' && (
                
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('manufacturer')}</label>
                      <input
                        type="text"
                        value={formData.manufacturer}
                        onChange={(e) => setFormData({ ...formData, manufacturer: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('model')}</label>
                      <input
                        type="text"
                        value={formData.model}
                        onChange={(e) => setFormData({ ...formData, model: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('serialNumber')}</label>
                    <input
                      type="text"
                      value={formData.serialNumber}
                      onChange={(e) => setFormData({ ...formData, serialNumber: e.target.value })}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('warrantyExpiry')}</label>
                    <input
                      type="date"
                      value={formData.warrantyExpiry}
                      onChange={(e) => setFormData({ ...formData, warrantyExpiry: e.target.value })}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'software' && (
                
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('version')}</label>
                      <input
                        type="text"
                        value={formData.version}
                        onChange={(e) => setFormData({ ...formData, version: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('licenseType')}</label>
                      <input
                        type="text"
                        value={formData.licenseType}
                        onChange={(e) => setFormData({ ...formData, licenseType: e.target.value })}
                        placeholder={t('eGPerpetualSubscription')}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('licenseCount')}</label>
                      <input
                        type="number"
                        value={formData.licenseCount}
                        onChange={(e) => setFormData({ ...formData, licenseCount: e.target.value })}
                        min="0"
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('licenseExpiry')}</label>
                      <input
                        type="date"
                        value={formData.licenseExpiry}
                        onChange={(e) => setFormData({ ...formData, licenseExpiry: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'network' && (
                
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('ipAddress')}</label>
                    <input
                      type="text"
                      value={formData.ipAddress}
                      onChange={(e) => setFormData({ ...formData, ipAddress: e.target.value })}
                      placeholder="e.g., 192.168.1.100"
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('macAddress')}</label>
                    <input
                      type="text"
                      value={formData.macAddress}
                      onChange={(e) => setFormData({ ...formData, macAddress: e.target.value })}
                      placeholder="e.g., 00:1A:2B:3C:4D:5E"
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('hostname')}</label>
                    <input
                      type="text"
                      value={formData.hostname}
                      onChange={(e) => setFormData({ ...formData, hostname: e.target.value })}
                      placeholder={t('eGServerWeb01')}
                      className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'financial' && (
                
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('vendor')}</label>
                      <input
                        type="text"
                        value={formData.vendor}
                        onChange={(e) => setFormData({ ...formData, vendor: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('poNumber')}</label>
                      <input
                        type="text"
                        value={formData.poNumber}
                        onChange={(e) => setFormData({ ...formData, poNumber: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('purchaseDate')}</label>
                      <input
                        type="date"
                        value={formData.purchaseDate}
                        onChange={(e) => setFormData({ ...formData, purchaseDate: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-1">{t('purchaseCost')}</label>
                      <div className="relative">
                        <DollarSign className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                        <input
                          type="number"
                          step="0.01"
                          value={formData.purchaseCost}
                          onChange={(e) => setFormData({ ...formData, purchaseCost: e.target.value })}
                          className="w-full ps-8 pe-3 py-2 border border-border-strong rounded-lg focus:ring-2 focus:ring-primary/20 focus:border-primary"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 p-4 border-t bg-background">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-secondary bg-surface border border-border-strong rounded-lg hover:bg-background"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={isLoading}
                className="px-4 py-2 bg-primary text-white rounded-lg hover:hover:bg-primary-hover disabled:opacity-50"
              >
                {isLoading ? t('saving') : asset ? t('saveChanges') : t('createAsset')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

// Asset Detail Drawer Component
interface AssetDetailDrawerProps {
  asset: Asset;
  onClose: () => void;
  onEdit: () => void;
}

function AssetDetailDrawer({ asset, onClose, onEdit }: AssetDetailDrawerProps) {
  const locale = useLocale();
  const t = useTranslations('assets.list');
  const assetStatusOptions = makeAssetStatusOptions(t);
  const statusBadge = getStatusBadge(asset.status, assetStatusOptions);

  return (
    
    <div className="fixed inset-0 z-50 overflow-hidden">
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={onClose} />
      <div className="absolute inset-y-0 end-0 max-w-lg w-full bg-surface shadow-xl">
        <div className="flex flex-col h-full">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-background rounded-lg">
                <AssetIcon assetType={asset.asset_type} category={asset.category} className="h-6 w-6 text-secondary" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">{asset.name}</h2>
                <p className="text-sm text-muted">{asset.asset_tag}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={onEdit}
                className="p-2 hover:bg-background rounded-lg"
                title={t('edit')}
              >
                <Edit2 className="h-5 w-5 text-muted" />
              </button>
              <button
                onClick={onClose}
                className="p-2 hover:bg-background rounded-lg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4 space-y-6">
            {/* Status & Type */}
            <div className="flex items-center gap-3">
              <span className={`inline-flex px-3 py-1 text-sm font-medium rounded-full ${statusBadge.color}`}>
                {statusBadge.label}
              </span>
              <span className="text-sm text-muted capitalize">
                {asset.asset_type} / {asset.category.replace(/_/g, ' ')}
              </span>
            </div>

            {/* Description */}
            {asset.description && (
              
              <div>
                <h3 className="text-sm font-medium text-muted mb-1">{t('description')}</h3>
                <RichText className="text-foreground" value={asset.description} />
              </div>
            )}

            {/* Ownership & Location */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <h3 className="text-sm font-medium text-muted mb-1">{t('owner')}</h3>
                <p className="text-foreground">{asset.owner_name || '-'}</p>
              </div>
              <div>
                <h3 className="text-sm font-medium text-muted mb-1">{t('assignedTo')}</h3>
                <p className="text-foreground">{asset.assigned_to_name || '-'}</p>
              </div>
              <div>
                <h3 className="text-sm font-medium text-muted mb-1">{t('location')}</h3>
                <p className="text-foreground">{asset.location || '-'}</p>
              </div>
              <div>
                <h3 className="text-sm font-medium text-muted mb-1">{t('department')}</h3>
                <p className="text-foreground">{asset.department || '-'}</p>
              </div>
            </div>

            {/* Hardware Details */}
            {(asset.manufacturer || asset.model || asset.serial_number) && (
              
              <div>
                <h3 className="text-sm font-semibold text-foreground mb-3">{t('hardwareDetails')}</h3>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-muted">{t('manufacturer')}</p>
                    <p className="text-foreground">{asset.manufacturer || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted">{t('model')}</p>
                    <p className="text-foreground">{asset.model || '-'}</p>
                  </div>
                  <div className="col-span-2">
                    <p className="text-sm text-muted">{t('serialNumber')}</p>
                    <p className="text-foreground font-mono">{asset.serial_number || '-'}</p>
                  </div>
                </div>
              </div>
            )}

            {/* Network Details */}
            {(asset.ip_address || asset.mac_address || asset.hostname) && (
              
              <div>
                <h3 className="text-sm font-semibold text-foreground mb-3">{t('networkDetails')}</h3>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-muted">{t('ipAddress')}</p>
                    <p className="text-foreground font-mono">{asset.ip_address || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted">{t('hostname')}</p>
                    <p className="text-foreground font-mono">{asset.hostname || '-'}</p>
                  </div>
                  <div className="col-span-2">
                    <p className="text-sm text-muted">{t('macAddress')}</p>
                    <p className="text-foreground font-mono">{asset.mac_address || '-'}</p>
                  </div>
                </div>
              </div>
            )}

            {/* Software Details */}
            {(asset.version || asset.license_type) && (
              
              <div>
                <h3 className="text-sm font-semibold text-foreground mb-3">{t('softwareDetails')}</h3>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-muted">{t('version')}</p>
                    <p className="text-foreground">{asset.version || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted">{t('licenseType')}</p>
                    <p className="text-foreground">{asset.license_type || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted">{t('licenseCount')}</p>
                    <p className="text-foreground">{asset.license_count || '-'}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted">{t('licenseExpiry')}</p>
                    <div className="flex items-center gap-1">
                      <Calendar className="h-4 w-4 text-muted" />
                      <p className="text-foreground">{formatDate(asset.license_expiry)}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Financial Details */}
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-3">{t('financialDetails')}</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-muted">{t('vendor')}</p>
                  <p className="text-foreground">{asset.vendor || '-'}</p>
                </div>
                <div>
                  <p className="text-sm text-muted">{t('poNumber')}</p>
                  <p className="text-foreground">{asset.po_number || '-'}</p>
                </div>
                <div>
                  <p className="text-sm text-muted">{t('purchaseDate')}</p>
                  <p className="text-foreground">{formatDate(asset.purchase_date)}</p>
                </div>
                <div>
                  <p className="text-sm text-muted">{t('purchaseCost')}</p>
                  <p className="text-foreground font-medium">{formatCurrency(asset.purchase_cost)}</p>
                </div>
                <div>
                  <p className="text-sm text-muted">{t('warrantyExpiry')}</p>
                  <div className="flex items-center gap-1">
                    <Calendar className="h-4 w-4 text-muted" />
                    <p className="text-foreground">{formatDate(asset.warranty_expiry)}</p>
                  </div>
                </div>
              </div>
            </div>

            {/* Timestamps */}
            <div className="pt-4 border-t text-sm text-muted">
              <p>{t('createdDate', { date: new Date(asset.created_at).toLocaleString(locale) })}</p>
              <p>{t('updatedDate', { date: new Date(asset.updated_at).toLocaleString(locale) })}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
