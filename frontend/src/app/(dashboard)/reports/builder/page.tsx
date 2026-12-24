'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Save,
  Play,
  Plus,
  Trash2,
  Loader2,
  AlertCircle,
  Database,
  Filter,
  FileText,
  Table,
  ChevronDown,
  ChevronRight,
  GripVertical,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { reportsApi } from '@/lib/api';

type FieldType = 'string' | 'number' | 'date' | 'boolean';
type AggregationType = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'none';
type FilterOperator = 'equals' | 'not_equals' | 'contains' | 'gt' | 'lt' | 'gte' | 'lte' | 'in' | 'between';

interface DataSource {
  id: string;
  name: string;
  description: string;
  fields: DataField[];
}

interface DataField {
  name: string;
  label: string;
  type: FieldType;
  sortable: boolean;
  filterable: boolean;
  aggregatable: boolean;
}

interface SelectedColumn {
  id: string;
  field: string;
  label: string;
  aggregation: AggregationType;
  visible: boolean;
}

interface FilterCondition {
  id: string;
  field: string;
  operator: FilterOperator;
  value: string;
  value2?: string;
}

interface SortConfig {
  field: string;
  direction: 'asc' | 'desc';
}

// Available data sources
const makeDataSources = (t: Translator): DataSource[] => [
  {
    id: 'issues',
    name: t('issues'),
    description: t('incidentAndProblemTickets'),
    fields: [
      { name: 'id', label: 'ID', type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'title', label: t('title'), type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'priority', label: t('priority'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'status', label: t('status'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'assignee_name', label: t('assignee'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'application_name', label: t('application'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'created_at', label: t('createdAt'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'resolved_at', label: t('resolvedAt'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'resolution_time', label: t('resolutionTimeHrs'), type: 'number', sortable: true, filterable: true, aggregatable: true },
    ],
  },
  {
    id: 'changes',
    name: t('changes'),
    description: t('changeRequestsAndImplementations'),
    fields: [
      { name: 'id', label: 'ID', type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'title', label: t('title'), type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'risk_level', label: t('riskLevel'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'status', label: t('status'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'requester_name', label: t('requester'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'application_name', label: t('application'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'scheduled_start', label: t('scheduledStart'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'scheduled_end', label: t('scheduledEnd'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'success', label: t('success'), type: 'boolean', sortable: true, filterable: true, aggregatable: true },
    ],
  },
  {
    id: 'applications',
    name: t('applications'),
    description: t('applicationInventoryAndHealth'),
    fields: [
      { name: 'id', label: 'ID', type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'name', label: t('name'), type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'status', label: t('status'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'criticality', label: t('criticality'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'environment', label: t('environment'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'health_score', label: t('healthScore'), type: 'number', sortable: true, filterable: true, aggregatable: true },
      { name: 'owner_name', label: t('owner'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'support_group_name', label: t('supportGroup'), type: 'string', sortable: true, filterable: true, aggregatable: true },
    ],
  },
  {
    id: 'requests',
    name: t('serviceRequests'),
    description: t('serviceCatalogRequests'),
    fields: [
      { name: 'id', label: 'ID', type: 'string', sortable: true, filterable: true, aggregatable: false },
      { name: 'catalog_item_name', label: t('catalogItem'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'status', label: t('status'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'requester_name', label: t('requester'), type: 'string', sortable: true, filterable: true, aggregatable: true },
      { name: 'created_at', label: t('createdAt'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'completed_at', label: t('completedAt'), type: 'date', sortable: true, filterable: true, aggregatable: false },
      { name: 'fulfillment_time', label: t('fulfillmentTimeHrs'), type: 'number', sortable: true, filterable: true, aggregatable: true },
    ],
  },
];

const makeOperatorLabels = (t: Translator): Record<FilterOperator, string> => ({
  equals: t('operatorEquals'),
  not_equals: t('operatorNotEquals'),
  contains: t('operatorContains'),
  gt: t('operatorGt'),
  lt: t('operatorLt'),
  gte: t('operatorGte'),
  lte: t('operatorLte'),
  in: t('operatorIn'),
  between: t('operatorBetween'),
});

export default function ReportBuilderPage() {
  const t = useTranslations('reports.builder');
  const operatorLabels = makeOperatorLabels(t);
  const dataSources = useMemo(() => makeDataSources(t), [t]);
  const router = useRouter();

  // Report metadata
  const [reportName, setReportName] = useState('');
  const [reportDescription, setReportDescription] = useState('');

  // Data source selection
  const [selectedSource, setSelectedSource] = useState<DataSource | null>(null);

  // Column selection
  const [selectedColumns, setSelectedColumns] = useState<SelectedColumn[]>([]);
  const [expandedSection, setExpandedSection] = useState<'columns' | 'filters' | 'sort' | null>('columns');

  // Filters
  const [filters, setFilters] = useState<FilterCondition[]>([]);

  // Sorting
  const [sortConfig, setSortConfig] = useState<SortConfig | null>(null);

  // Output
  const [outputFormats, setOutputFormats] = useState<string[]>(['pdf', 'csv']);

  // State
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<Record<string, unknown>[] | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add column
  const addColumn = (field: DataField) => {
    if (selectedColumns.find((c) => c.field === field.name)) return;

    setSelectedColumns([
      ...selectedColumns,
      {
        id: field.name,
        field: field.name,
        label: field.label,
        aggregation: 'none',
        visible: true,
      },
    ]);
  };

  // Remove column
  const removeColumn = (id: string) => {
    setSelectedColumns(selectedColumns.filter((c) => c.id !== id));
  };

  // Update column
  const updateColumn = (id: string, updates: Partial<SelectedColumn>) => {
    setSelectedColumns(selectedColumns.map((c) => (c.id === id ? { ...c, ...updates } : c)));
  };

  // Add filter
  const addFilter = () => {
    if (!selectedSource) return;

    setFilters([
      ...filters,
      {
        id: crypto.randomUUID(),
        field: selectedSource.fields[0].name,
        operator: 'equals',
        value: '',
      },
    ]);
  };

  // Remove filter
  const removeFilter = (id: string) => {
    setFilters(filters.filter((f) => f.id !== id));
  };

  // Update filter
  const updateFilter = (id: string, updates: Partial<FilterCondition>) => {
    setFilters(filters.map((f) => (f.id === id ? { ...f, ...updates } : f)));
  };

  // Preview
  const handlePreview = async () => {
    if (!selectedSource || selectedColumns.length === 0) return;

    try {
      setIsPreviewLoading(true);
      setError(null);

      // Build query config
      const queryConfig = {
        dataSource: selectedSource.id,
        columns: selectedColumns.map((c) => ({
          field: c.field,
          label: c.label,
          aggregation: c.aggregation,
        })),
        filters: filters.map((f) => ({
          field: f.field,
          operator: f.operator,
          value: f.value,
          value2: f.value2,
        })),
        sort: sortConfig,
        limit: 20,
      };

      const data = await reportsApi.preview('custom', queryConfig);
      setPreviewData(data.rows || []);
    } catch (err) {
      console.error('Preview failed:', err);
      setError(t('failedToGeneratePreview'));
    } finally {
      setIsPreviewLoading(false);
    }
  };

  // Save
  const handleSave = async () => {
    if (!reportName.trim()) {
      setError(t('reportNameIsRequired'));
      return;
    }
    if (!selectedSource) {
      setError(t('pleaseSelectADataSource'));
      return;
    }
    if (selectedColumns.length === 0) {
      setError(t('pleaseSelectAtLeastOneColumn'));
      return;
    }

    try {
      setIsSaving(true);
      setError(null);

      const template = await reportsApi.createTemplate({
        name: reportName,
        description: reportDescription,
        type: selectedSource.id,
        queryConfig: {
          dataSource: selectedSource.id,
          columns: selectedColumns.map((c) => ({
            field: c.field,
            label: c.label,
            aggregation: c.aggregation,
          })),
          filters: filters.map((f) => ({
            field: f.field,
            operator: f.operator,
            value: f.value,
            value2: f.value2,
          })),
          sort: sortConfig,
        },
        outputFormat: outputFormats,
        parameters: [],
      });

      router.push(`/reports/${template.id}`);
    } catch (err) {
      console.error('Save failed:', err);
      setError(t('failedToSaveReportTemplate'));
    } finally {
      setIsSaving(false);
    }
  };

  const getFieldByName = (name: string): DataField | undefined => {
    return selectedSource?.fields.find((f) => f.name === name);
  };

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-start space-x-4">
          <Link href="/reports" className="mt-1">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('reportBuilder')}</h1>
            <p className="mt-1 text-sm text-muted">
              {t('createCustomReportsWithDragAnd')}
            </p>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <Button
            variant="outline"
            onClick={handlePreview}
            disabled={!selectedSource || selectedColumns.length === 0 || isPreviewLoading}
          >
            {isPreviewLoading ? (
              <Loader2 className="h-4 w-4 me-2 animate-spin" />
            ) : (
              <Play className="h-4 w-4 me-2" />
            )}
            {t('preview')}
          </Button>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? (
              <Loader2 className="h-4 w-4 me-2 animate-spin" />
            ) : (
              <Save className="h-4 w-4 me-2" />
            )}
            {t('saveReport')}
          </Button>
        </div>
      </div>

      {/* Error */}
      {error && (
        
        <div className="bg-error-subtle border border-red-200 rounded-lg p-4 flex items-start">
          <AlertCircle className="h-5 w-5 text-error me-3 flex-shrink-0" />
          <p className="text-sm text-error">{error}</p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Left Panel - Configuration */}
        <div className="lg:col-span-1 space-y-6">
          {/* Report Info */}
          <div className="bg-surface rounded-lg shadow p-4 space-y-4">
            <h2 className="font-medium text-foreground">{t('reportDetails')}</h2>
            <Input
              label={t('reportName')}
              value={reportName}
              onChange={(e) => setReportName(e.target.value)}
              placeholder={t('myCustomReport')}
              required
            />
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
              <textarea
                value={reportDescription}
                onChange={(e) => setReportDescription(e.target.value)}
                placeholder={t('describeWhatThisReportShows')}
                rows={2}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </div>

          {/* Data Source */}
          <div className="bg-surface rounded-lg shadow p-4">
            <h2 className="font-medium text-foreground flex items-center mb-4">
              <Database className="h-4 w-4 me-2 text-muted" />
              {t('dataSource')}
            </h2>
            <div className="space-y-2">
              {dataSources.map((source) => (
                
                <button
                  key={source.id}
                  onClick={() => {
                    setSelectedSource(source);
                    setSelectedColumns([]);
                    setFilters([]);
                    setSortConfig(null);
                  }}
                  className={`w-full text-start p-3 rounded-lg border-2 transition-colors ${
                    selectedSource?.id === source.id
                      ? 'border-primary bg-primary-subtle'
                      : 'border-border hover:border-border-strong'
                  }`}
                >
                  <div className="font-medium text-sm">{source.name}</div>
                  <div className="text-xs text-muted">{source.description}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Output Format */}
          <div className="bg-surface rounded-lg shadow p-4">
            <h2 className="font-medium text-foreground flex items-center mb-4">
              <FileText className="h-4 w-4 me-2 text-muted" />
              {t('outputFormat')}
            </h2>
            <div className="flex flex-wrap gap-2">
              {['pdf', 'csv', 'xlsx', 'json'].map((format) => (
                
                <button
                  key={format}
                  onClick={() => {
                    setOutputFormats((prev) =>
                      prev.includes(format)
                        ? prev.filter((f) => f !== format)
                        : [...prev, format]
                    );
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-medium uppercase ${
                    outputFormats.includes(format)
                      ? 'bg-primary-subtle text-primary'
                      : 'bg-surface-hover text-secondary hover:bg-surface-hover'
                  }`}
                >
                  {format}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Center Panel - Builder */}
        <div className="lg:col-span-2 space-y-4">
          {/* Columns Section */}
          <div className="bg-surface rounded-lg shadow">
            <button
              onClick={() => setExpandedSection(expandedSection === 'columns' ? null : 'columns')}
              className="w-full px-4 py-3 flex items-center justify-between text-start"
            >
              <span className="font-medium text-foreground flex items-center">
                <Table className="h-4 w-4 me-2 text-muted" />
                {t('columns')}
                <span className="ms-2 text-sm text-muted">{t('countSelected', { count: selectedColumns.length })}</span>
              </span>
              {expandedSection === 'columns' ? (
                <ChevronDown className="h-4 w-4 text-muted" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted" />
              )}
            </button>
            {expandedSection === 'columns' && selectedSource && (
              
              <div className="border-t border-border p-4">
                <div className="grid grid-cols-2 gap-4">
                  {/* Available Fields */}
                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">{t('availableFields')}</h3>
                    <div className="border border-border rounded-lg max-h-64 overflow-y-auto">
                      {selectedSource.fields
                        .filter((f) => !selectedColumns.find((c) => c.field === f.name))
                        .map((field) => (
                          
                          <button
                            key={field.name}
                            onClick={() => addColumn(field)}
                            className="w-full px-3 py-2 text-start text-sm hover:bg-surface-hover flex items-center justify-between"
                          >
                            <span>{field.label}</span>
                            <Plus className="h-3 w-3 text-muted" />
                          </button>
                        ))}
                    </div>
                  </div>

                  {/* Selected Columns */}
                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">{t('selectedColumns')}</h3>
                    <div className="border border-border rounded-lg max-h-64 overflow-y-auto">
                      {selectedColumns.length === 0 ? (
                        
                        <div className="p-4 text-center text-sm text-muted">
                          {t('clickFieldsToAddThem')}
                        </div>
                      ) : (
                        selectedColumns.map((col) => {
                          const field = getFieldByName(col.field);
                          return (
                            
                            <div
                              key={col.id}
                              className="px-3 py-2 flex items-center justify-between hover:bg-surface-hover"
                            >
                              <div className="flex items-center">
                                <GripVertical className="h-3 w-3 text-muted me-2" />
                                <span className="text-sm">{col.label}</span>
                              </div>
                              <div className="flex items-center space-x-2">
                                {field?.aggregatable && (
                                  
                                  <select
                                    value={col.aggregation}
                                    onChange={(e) =>
                                      updateColumn(col.id, { aggregation: e.target.value as AggregationType })
                                    }
                                    className="text-xs border border-border rounded px-1 py-0.5"
                                  >
                                    <option value="none">-</option>
                                    <option value="count">{t('count')}</option>
                                    <option value="sum">{t('sum')}</option>
                                    <option value="avg">{t('avg')}</option>
                                    <option value="min">{t('min')}</option>
                                    <option value="max">{t('max')}</option>
                                  </select>
                                )}
                                <button
                                  onClick={() => removeColumn(col.id)}
                                  className="text-error hover:text-error"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Filters Section */}
          <div className="bg-surface rounded-lg shadow">
            <button
              onClick={() => setExpandedSection(expandedSection === 'filters' ? null : 'filters')}
              className="w-full px-4 py-3 flex items-center justify-between text-start"
            >
              <span className="font-medium text-foreground flex items-center">
                <Filter className="h-4 w-4 me-2 text-muted" />
                {t('filters')}
                <span className="ms-2 text-sm text-muted">{t('countActive', { count: filters.length })}</span>
              </span>
              {expandedSection === 'filters' ? (
                <ChevronDown className="h-4 w-4 text-muted" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted" />
              )}
            </button>
            {expandedSection === 'filters' && selectedSource && (
              
              <div className="border-t border-border p-4 space-y-3">
                {filters.map((filter) => (
                  
                  <div key={filter.id} className="flex items-center space-x-2">
                    <select
                      value={filter.field}
                      onChange={(e) => updateFilter(filter.id, { field: e.target.value })}
                      className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
                    >
                      {selectedSource.fields
                        .filter((f) => f.filterable)
                        .map((f) => (
                          
                          <option key={f.name} value={f.name}>
                            {f.label}
                          </option>
                        ))}
                    </select>
                    <select
                      value={filter.operator}
                      onChange={(e) => updateFilter(filter.id, { operator: e.target.value as FilterOperator })}
                      className="px-2 py-1.5 border border-border rounded text-sm"
                    >
                      {Object.entries(operatorLabels).map(([op, label]) => (
                        
                        <option key={op} value={op}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={filter.value}
                      onChange={(e) => updateFilter(filter.id, { value: e.target.value })}
                      placeholder={t('value')}
                      className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
                    />
                    <button
                      onClick={() => removeFilter(filter.id)}
                      className="text-error hover:text-error"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addFilter}>
                  <Plus className="h-3 w-3 me-1" />
                  {t('addFilter')}
                </Button>
              </div>
            )}
          </div>

          {/* Sort Section */}
          <div className="bg-surface rounded-lg shadow">
            <button
              onClick={() => setExpandedSection(expandedSection === 'sort' ? null : 'sort')}
              className="w-full px-4 py-3 flex items-center justify-between text-start"
            >
              <span className="font-medium text-foreground flex items-center">
                {t('sortOrder')}
                {sortConfig && (
                  
                  <span className="ms-2 text-sm text-muted">
                    {t('byLabelDirection', { label: getFieldByName(sortConfig.field)?.label ?? '', direction: sortConfig.direction })}
                  </span>
                )}
              </span>
              {expandedSection === 'sort' ? (
                <ChevronDown className="h-4 w-4 text-muted" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted" />
              )}
            </button>
            {expandedSection === 'sort' && selectedSource && (
              
              <div className="border-t border-border p-4">
                <div className="flex items-center space-x-2">
                  <select
                    value={sortConfig?.field || ''}
                    onChange={(e) => {
                      if (e.target.value) {
                        setSortConfig({ field: e.target.value, direction: sortConfig?.direction || 'asc' });
                      } else {
                        setSortConfig(null);
                      }
                    }}
                    className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
                  >
                    <option value="">{t('noSorting')}</option>
                    {selectedSource.fields
                      .filter((f) => f.sortable)
                      .map((f) => (
                        
                        <option key={f.name} value={f.name}>
                          {f.label}
                        </option>
                      ))}
                  </select>
                  {sortConfig && (
                    
                    <select
                      value={sortConfig.direction}
                      onChange={(e) =>
                        setSortConfig({ ...sortConfig, direction: e.target.value as 'asc' | 'desc' })
                      }
                      className="px-2 py-1.5 border border-border rounded text-sm"
                    >
                      <option value="asc">{t('ascending')}</option>
                      <option value="desc">{t('descending')}</option>
                    </select>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Panel - Preview */}
        <div className="lg:col-span-1">
          <div className="bg-surface rounded-lg shadow sticky top-4">
            <div className="px-4 py-3 border-b border-border">
              <h2 className="font-medium text-foreground">{t('preview')}</h2>
            </div>
            <div className="p-4">
              {previewData === null ? (
                
                <div className="text-center py-8 text-muted text-sm">
                  <Table className="h-8 w-8 mx-auto mb-2 text-muted" />
                  <p>{t('configureYourReportAndClickPreview')}</p>
                </div>
              ) : previewData.length === 0 ? (
                
                <div className="text-center py-8 text-muted text-sm">
                  {t('noDataMatchesYourCriteria')}
                </div>
              ) : (
                
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead className="bg-surface-hover">
                      <tr>
                        {selectedColumns.map((col) => (
                          
                          <th
                            key={col.id}
                            className="px-2 py-1 text-start font-medium text-muted uppercase"
                          >
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {previewData.slice(0, 10).map((row, idx) => (
                        
                        <tr key={idx} className="hover:bg-surface-hover">
                          {selectedColumns.map((col) => (
                            
                            <td key={col.id} className="px-2 py-1 text-foreground whitespace-nowrap">
                              {String((row as Record<string, unknown>)[col.field] || '-')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {previewData.length > 10 && (
                    
                    <p className="text-xs text-muted text-center mt-2">
                      {t('showing10OfCountRows', { count: previewData.length })}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
