'use client';

import { useTranslations } from 'next-intl';

import { useState, FormEvent } from 'react';
import Link from 'next/link';
import { AuthShell } from '@/components/auth/AuthShell';
import { AlertCircle, CheckCircle, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authApi } from '@/lib/api';
import { AxiosError } from 'axios';

export default function ForgotPasswordPage() {
  const t = useTranslations('auth.forgotPassword');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [email, setEmail] = useState('');
  const [tenant, setTenant] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!tenant.trim()) {
      setError(t('organizationSlugIsRequired'));
      return;
    }

    if (!email.trim()) {
      setError(t('emailIsRequired'));
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError(t('pleaseEnterAValidEmailAddress'));
      return;
    }

    setIsLoading(true);

    try {
      await authApi.forgotPassword(tenant, email);
      setSuccess(true);
    } catch (err: unknown) {
      if (err instanceof AxiosError && err.response?.data?.message) {
        setError(err.response.data.message);
      } else {
        const message = err instanceof Error ? err.message : t('failedToSendResetEmailPlease');
        setError(message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (success) {
    return (
      
      <AuthShell>
        <div className="text-center">
          <div className="flex justify-center mb-4">
            <CheckCircle className="h-16 w-16 text-success" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('checkYourEmail')}</h1>
          <p className="text-secondary mb-6">
            {t('weveSentAPasswordResetLink')}{' '}<strong>{email}</strong>{t('pleaseCheckYourInboxAndFollow')}
          </p>
          <p className="text-sm text-muted mb-6">
            {t('didntReceiveTheEmailCheckYour')}{' '}
            <button
              onClick={() => setSuccess(false)}
              className="text-primary hover:text-primary-hover transition-colors"
            >
              {t('tryAgain')}
            </button>
          </p>
          <Link href="/login">
            <Button variant="outline">
              <ArrowLeft className="h-4 w-4 me-2" />
              {t('backToLogin')}
            </Button>
          </Link>
        </div>
      </AuthShell>
    );
  }

  return (
    
    <AuthShell>
      <div>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mt-6 mb-1">
            {t('resetYourPassword')}
          </h1>
          <p className="text-sm text-secondary mb-6">
            {t('enterYourEmailAddressAndWell')}
          </p>
        </div>

        <form className="space-y-6" onSubmit={handleSubmit}>
          {error && (
            
            <div className="flex items-center gap-2 bg-error-subtle border border-error/20 text-error rounded-lg px-4 py-3 text-sm">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              {error}
            </div>
          )}

          <div>
            <label htmlFor="tenant" className="text-sm font-medium text-secondary mb-1.5 block">
              {t('organizationSlug')}
            </label>
            <Input
              id="tenant"
              type="text"
              placeholder={t('yourOrg')}
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="email" className="text-sm font-medium text-secondary mb-1.5 block">
              {t('emailAddress')}
            </label>
            <Input
              id="email"
              type="email"
              placeholder={t('youCompanyCom')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </div>

          <Button type="submit" isLoading={isLoading}>
            {t('sendResetLink')}
          </Button>

          <div className="text-center">
            <Link
              href="/login"
              className="text-sm font-medium text-primary hover:text-primary-hover transition-colors flex items-center justify-center"
            >
              <ArrowLeft className="h-4 w-4 me-1" />
              {t('backToLogin')}
            </Link>
          </div>
        </form>
      </div>
    </AuthShell>
  );
}
