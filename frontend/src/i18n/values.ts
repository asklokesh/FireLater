'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';

/**
 * Wording for stored values such as `in_progress` or `critical`. A value with no label (a tenant's
 * own, or a new one) is shown as stored, with spaces for underscores.
 */
export function useValueLabel() {
  const t = useTranslations('common.values');
  return useCallback((value: string) => (t.has(value) ? t(value) : value.replaceAll('_', ' ')), [t]);
}
