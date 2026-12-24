'use client';

import { useTranslations } from 'next-intl';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AuthShell } from '@/components/auth/AuthShell';
import { CheckCircle, XCircle, Loader2, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authApi } from '@/lib/api';

function VerifyEmailContent() {
  const t = useTranslations('auth.verifyEmail');
  const searchParams = useSearchParams();
  const router = useRouter();
  const [verificationStatus, setStatus] = useState<'verifying' | 'success' | 'error' | 'resend'>('verifying');
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);

  const token = searchParams.get('token');
  const tenant = searchParams.get('tenant');
  const [enteredTenant, setEnteredTenant] = useState('');
  const status = token && tenant ? verificationStatus : 'resend';

  useEffect(() => {
    if (!token || !tenant) return;

    const verifyEmail = async () => {
      try {
        await authApi.verifyEmail(tenant, token);
        setStatus('success');
        setTimeout(() => {
          router.push('/login');
        }, 3000);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : t('verificationFailedTheLinkMayBe');
        setError(message);
        setStatus('error');
      }
    };

    verifyEmail();
  }, [token, tenant, router, t]);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    const organization = tenant || enteredTenant.trim();
    if (!email || !organization) return;

    setIsLoading(true);
    setError(null);

    try {
      await authApi.resendVerification(organization, email.trim());
      setResendSuccess(true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToSendVerificationEmail');
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  if (status === 'verifying') {
    return (
      
      <AuthShell>
        <div className="text-center">
          <div className="flex justify-center mb-4">
            <Loader2 className="h-12 w-12 text-primary animate-spin" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('verifyingYourEmail')}</h1>
          <p className="text-secondary">{t('pleaseWaitWhileWeVerifyYour')}</p>
        </div>
      </AuthShell>
    );
  }

  if (status === 'success') {
    return (
      
      <AuthShell>
        <div className="text-center">
          <div className="flex justify-center mb-4">
            <CheckCircle className="h-16 w-16 text-success" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('emailVerified')}</h1>
          <p className="text-secondary mb-6">
            {t('yourEmailHasBeenVerifiedSuccessfully')}
          </p>
          <Link href="/login">
            <Button>{t('goToLogin')}</Button>
          </Link>
        </div>
      </AuthShell>
    );
  }

  if (status === 'error') {
    return (
      
      <AuthShell>
        <div className="text-center">
          <div className="flex justify-center mb-4">
            <XCircle className="h-16 w-16 text-error" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('verificationFailed')}</h1>
          <p className="text-secondary mb-6">
            {error || t('theVerificationLinkIsInvalidOr')}
          </p>
          <div className="space-y-4">
            <Button onClick={() => setStatus('resend')} variant="outline">
              {t('requestNewVerificationLink')}
            </Button>
            <Link href="/login">
              <Button variant="ghost">{t('backToLogin')}</Button>
            </Link>
          </div>
        </div>
      </AuthShell>
    );
  }

  // Resend form
  return (
    
    <AuthShell>
      <div>
        <div>
          <div className="flex justify-center mt-6">
            <Mail className="h-16 w-16 text-primary" />
          </div>
          <h1 className="mt-4 text-center text-2xl font-semibold tracking-tight text-foreground">
            {t('verifyYourEmail')}
          </h1>
          <p className="mt-2 text-center text-sm text-secondary">
            {t('enterYourEmailToReceiveA')}
          </p>
        </div>

        {resendSuccess ? (
          
          <div className="mt-8 bg-success-subtle border border-success/20 rounded-lg p-4 text-center">
            <CheckCircle className="h-8 w-8 text-success mx-auto mb-2" />
            <p className="text-success">
              {t('ifYourEmailIsRegisteredAnd')}
            </p>
            <Link href="/login" className="mt-4 inline-block">
              <Button>{t('backToLogin')}</Button>
            </Link>
          </div>
        ) : (
          
          <form className="mt-8 space-y-6" onSubmit={handleResend}>
            {error && (
              
              <div className="flex items-center gap-2 bg-error-subtle border border-error/20 text-error rounded-lg px-4 py-3 text-sm">
                <XCircle className="h-4 w-4 flex-shrink-0" />
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label htmlFor="tenant" className="text-sm font-medium text-secondary mb-1.5 block">
                  {t('organizationSlug')}
                </label>
                <Input
                  id="tenant"
                  type="text"
                  placeholder={t('myCompany')}
                  value={tenant || enteredTenant}
                  disabled={!!tenant}
                  onChange={(event) => setEnteredTenant(event.target.value.toLowerCase())}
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
                  autoComplete="email"
                  required
                />
              </div>
            </div>

            <Button type="submit" isLoading={isLoading}>
              {t('sendVerificationLink')}
            </Button>

            <p className="text-center text-sm text-secondary">
              <Link href="/login" className="font-medium text-primary hover:text-primary-hover transition-colors">
                {t('backToLogin')}
              </Link>
            </p>
          </form>
        )}
      </div>
    </AuthShell>
  );
}

export default function VerifyEmailPage() {
  const t = useTranslations('auth.verifyEmail');
  return (
    
    <Suspense fallback={
      
      <div className="min-h-screen flex items-center justify-center bg-background py-12 px-4">
        <div className="w-full max-w-md text-center">
          <div className="flex justify-center mb-4">
            <Loader2 className="h-12 w-12 text-primary animate-spin" />
          </div>
          <p className="text-secondary">{t('loading')}</p>
        </div>
      </div>
    }>
      <VerifyEmailContent />
    </Suspense>
  );
}
