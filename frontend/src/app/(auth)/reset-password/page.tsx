'use client';

import { useTranslations } from 'next-intl';

import { Suspense } from 'react';
import { useState, FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AuthShell } from '@/components/auth/AuthShell';
import { AlertCircle, CheckCircle, ArrowLeft, Eye, EyeOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authApi } from '@/lib/api';
import { AxiosError } from 'axios';

function ResetPasswordContent() {
  const t = useTranslations('auth.resetPassword');
  const searchParams = useSearchParams();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [enteredTenant, setTenant] = useState('');
  const [enteredToken, setToken] = useState('');
  const tenant = searchParams.get('tenant') || enteredTenant;
  const token = searchParams.get('token') || enteredToken;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!tenant.trim()) {
      setError(t('organizationSlugIsRequired'));
      return;
    }

    if (!token.trim()) {
      setError(t('resetTokenIsRequired'));
      return;
    }

    if (password.length < 8) {
      setError(t('passwordMustBeAtLeast8'));
      return;
    }

    if (password !== confirmPassword) {
      setError(t('passwordsDoNotMatch'));
      return;
    }

    setIsLoading(true);

    try {
      await authApi.resetPassword(tenant, token, password);
      setSuccess(true);
    } catch (err: unknown) {
      if (err instanceof AxiosError && err.response?.data?.message) {
        setError(err.response.data.message);
      } else {
        const message = err instanceof Error ? err.message : t('failedToResetPasswordPleaseTry');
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
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('passwordResetSuccessful')}</h1>
          <p className="text-secondary mb-6">
            {t('yourPasswordHasBeenResetSuccessfully')}
          </p>
          <Link href="/login">
            <Button>
              {t('goToLogin')}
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
            {t('setNewPassword')}
          </h1>
          <p className="text-sm text-secondary mb-6">
            {t('enterYourNewPasswordBelow')}
          </p>
        </div>

        <form className="space-y-6" onSubmit={handleSubmit}>
          {error && (
            
            <div className="flex items-center gap-2 bg-error-subtle border border-error/20 text-error rounded-lg px-4 py-3 text-sm">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              {error}
            </div>
          )}

          {!searchParams.get('tenant') && (
            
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
          )}

          {!searchParams.get('token') && (
            
            <div>
              <label htmlFor="token" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('resetToken')}
              </label>
              <Input
                id="token"
                type="text"
                placeholder={t('enterTheTokenFromYourEmail')}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
            </div>
          )}

          <div>
            <label htmlFor="password" className="text-sm font-medium text-secondary mb-1.5 block">
              {t('newPassword')}
            </label>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? 'text' : 'password'}
                placeholder={t('enterNewPassword')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="new-password"
              />
              <button
                type="button"
                className="absolute end-3 top-2.5 text-muted hover:text-secondary transition-colors"
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="confirmPassword" className="text-sm font-medium text-secondary mb-1.5 block">
              {t('confirmPassword')}
            </label>
            <Input
              id="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              placeholder={t('confirmNewPassword')}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              autoComplete="new-password"
            />
          </div>

          <Button type="submit" isLoading={isLoading}>
            {t('resetPassword')}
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

export default function ResetPasswordPage() {
  return (
    
    <Suspense fallback={
      
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    }>
      <ResetPasswordContent />
    </Suspense>
  );
}
