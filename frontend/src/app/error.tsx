'use client';

import { useTranslations } from 'next-intl';

import { useEffect } from 'react';
import { ErrorDisplay, describeError } from '@/components/ui/error-boundary';
import { reportClientError } from '@/lib/api';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('app.errorView');
  useEffect(() => {
    console.error('Application error:', error);
    reportClientError(error);
  }, [error]);

  const known = describeError(error);

  return (
    
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <ErrorDisplay
        error={error}
        reset={reset}
        title={t('applicationError')}
        message={known.message ?? t('weEncounteredAnUnexpectedErrorOur')}
        code={known.code}
        requestId={known.requestId}
      />
    </div>
  );
}
