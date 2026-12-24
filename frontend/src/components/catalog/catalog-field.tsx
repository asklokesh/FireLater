'use client';

import { useTranslations } from 'next-intl';

import { useQuery } from '@tanstack/react-query';
import { applicationsApi, groupsApi, usersApi } from '@/lib/api';
import type { CatalogItemOption } from '@/hooks/useApi';

export type CatalogValue = string | boolean | number | string[] | File | null;
type FieldProps = {
  option: CatalogItemOption;
  value: CatalogValue;
  error?: string;
  onChange: (value: CatalogValue) => void;
};
const control =
  'w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:ring-2 focus:ring-primary/20';

function DirectoryField({ option, value, onChange }: FieldProps) {
  const t = useTranslations('catalog.catalogField');
  const directory = useQuery({
    queryKey: ['catalog-directory', option.type],
    queryFn: async () => {
      const endpoint =
        option.type === 'user_picker'
          ? usersApi
          : option.type === 'group_picker'
            ? groupsApi
            : applicationsApi;
      const response = await endpoint.list({ limit: 100 });
      return response.data as { id: string; name: string }[];
    },
  });
  return (
    
    <>
      <select
        id={option.id}
        required={option.required}
        className={control}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{directory.isLoading ? t('loadingChoices') : t('selectAnOption')}</option>
        {directory.data?.map((item) => (
          
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {directory.isError && (
        
        <p role="alert" className="text-sm text-error">
          {t('unableToLoadChoices')}
        </p>
      )}
    </>
  );
}

export default function CatalogField({ option, value, error, onChange }: FieldProps) {
  const t = useTranslations('catalog.catalogField');
  const attributes = {
    id: option.id,
    required: option.required,
    placeholder: option.placeholder,
    className: control,
    'aria-invalid': !!error,
  };
  const scalar = typeof value === 'string' || typeof value === 'number' ? value : '';
  let field;
  if (option.type.endsWith('_picker')) {
    field = <DirectoryField option={option} value={value} onChange={onChange} />;
  } else if (['select', 'radio', 'multi_select'].includes(option.type)) {
    const multiple = option.type === 'multi_select';
    field = (
      
      <select
        {...attributes}
        multiple={multiple}
        value={multiple ? (Array.isArray(value) ? value : []) : scalar}
        onChange={(e) =>
          onChange(multiple ? Array.from(e.target.selectedOptions, (item) => item.value) : e.target.value)
        }
      >
        {!multiple &&  <option value="">{t('selectAnOption')}</option>}
        {option.choices?.map((item) => (
          
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    );
  } else if (option.type === 'textarea') {
    field = (
      <textarea
        {...attributes}
        rows={4}
        value={scalar}
        minLength={option.validation?.minLength}
        maxLength={option.validation?.maxLength}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  } else if (option.type === 'checkbox') {
    field = (
      <input
        id={option.id}
        required={option.required}
        type="checkbox"
        checked={value === true}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  } else if (option.type === 'file') {
    field = <input {...attributes} type="file" onChange={(e) => onChange(e.target.files?.[0] ?? null)} />;
  } else {
    field = (
      <input
        {...attributes}
        type={option.type === 'datetime' ? 'datetime-local' : option.type === 'phone' ? 'tel' : option.type}
        value={scalar}
        {...option.validation}
        onChange={(e) =>
          onChange(
            option.type === 'number' && e.target.value !== '' ? e.target.valueAsNumber : e.target.value,
          )
        }
      />
    );
  }
  return (
    
    <div>
      <label htmlFor={option.id} className="mb-1 block text-sm font-medium text-secondary">
        {option.name}
        {option.required &&  <span className="ms-1 text-error">*</span>}
      </label>
      {field}
      {option.helpText &&  <p className="mt-1 text-sm text-muted">{option.helpText}</p>}
      {error && (
        
        <p role="alert" className="mt-1 text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}
