'use client';

import { useTranslations } from 'next-intl';

import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { AuthShell } from '@/components/auth/AuthShell';
import { AlertCircle, CheckCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authApi } from '@/lib/api';

export default function RegisterPage() {
  const t = useTranslations('auth.register');
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const [formData, setFormData] = useState({
    tenantName: '',
    tenantSlug: '',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
    confirmPassword: '',
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.tenantName.trim()) {
      newErrors.tenantName = t('organizationNameIsRequired');
    }

    if (!formData.tenantSlug.trim()) {
      newErrors.tenantSlug = t('organizationSlugIsRequired');
    } else if (!/^[a-z0-9-]+$/.test(formData.tenantSlug)) {
      newErrors.tenantSlug = t('slugCanOnlyContainLowercaseLetters');
    }

    if (!formData.adminName.trim()) {
      newErrors.adminName = t('nameIsRequired');
    }

    if (!formData.adminEmail.trim()) {
      newErrors.adminEmail = t('emailIsRequired');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.adminEmail)) {
      newErrors.adminEmail = t('invalidEmailFormat');
    }

    if (!formData.adminPassword) {
      newErrors.adminPassword = t('passwordIsRequired');
    } else if (formData.adminPassword.length < 8) {
      newErrors.adminPassword = t('passwordMustBeAtLeast8');
    }

    if (formData.adminPassword !== formData.confirmPassword) {
      newErrors.confirmPassword = t('passwordsDoNotMatch');
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!validateForm()) {
      return;
    }

    setIsLoading(true);

    try {
      await authApi.register({
        tenantName: formData.tenantName,
        tenantSlug: formData.tenantSlug,
        adminName: formData.adminName,
        adminEmail: formData.adminEmail,
        adminPassword: formData.adminPassword,
      });

      setSuccess(true);
      setTimeout(() => {
        router.push('/login');
      }, 2000);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('registrationFailedPleaseTryAgain');
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleChange = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, [field]: e.target.value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: '' }));
    }
  };

  if (success) {
    return (
      
      <AuthShell>
        <div className="text-center">
          <div className="flex justify-center mb-4">
            <CheckCircle className="h-16 w-16 text-success" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">{t('registrationSuccessful')}</h1>
          <p className="text-secondary">
            {t('yourAccountHasBeenCreatedRedirecting')}
          </p>
        </div>
      </AuthShell>
    );
  }

  return (
    
    <AuthShell>
        <header>
          <h1>{t('createYourAccount')}</h1>
          <p>{t('setUpYourOrganizationsServiceWorkspace')}</p>
        </header>
        <form className="space-y-6" onSubmit={handleSubmit}>
          {error && (
            
            <div className="flex items-center gap-2 bg-error-subtle border border-error/20 text-error rounded-lg px-4 py-3 text-sm">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              {error}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="tenantName" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('organizationName')}
              </label>
              <Input
                id="tenantName"
                type="text"
                placeholder={t('myCompanyInc')}
                value={formData.tenantName}
                onChange={handleChange('tenantName')}
                error={errors.tenantName}
                required
              />
            </div>

            <div>
              <label htmlFor="tenantSlug" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('organizationSlug')}
              </label>
              <Input
                id="tenantSlug"
                maxLength={56}
                type="text"
                placeholder={t('myCompany')}
                value={formData.tenantSlug}
                onChange={handleChange('tenantSlug')}
                error={errors.tenantSlug}
                required
              />
              <p className="text-xs text-muted mt-1.5">
                {t('thisWillBeYourUniqueOrganization')}
              </p>
            </div>

            <div>
              <label htmlFor="adminName" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('yourFullName')}
              </label>
              <Input
                id="adminName"
                type="text"
                placeholder={t('johnDoe')}
                value={formData.adminName}
                onChange={handleChange('adminName')}
                error={errors.adminName}
                required
              />
            </div>

            <div>
              <label htmlFor="adminEmail" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('emailAddress')}
              </label>
              <Input
                id="adminEmail"
                type="email"
                placeholder={t('youCompanyCom')}
                value={formData.adminEmail}
                onChange={handleChange('adminEmail')}
                error={errors.adminEmail}
                required
                autoComplete="email"
              />
            </div>

            <div>
              <label htmlFor="adminPassword" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('password')}
              </label>
              <Input
                id="adminPassword"
                type="password"
                placeholder={t('createAStrongPassword')}
                value={formData.adminPassword}
                onChange={handleChange('adminPassword')}
                error={errors.adminPassword}
                required
                autoComplete="new-password"
              />
            </div>

            <div>
              <label htmlFor="confirmPassword" className="text-sm font-medium text-secondary mb-1.5 block">
                {t('confirmPassword')}
              </label>
              <Input
                id="confirmPassword"
                type="password"
                placeholder={t('confirmYourPassword')}
                value={formData.confirmPassword}
                onChange={handleChange('confirmPassword')}
                error={errors.confirmPassword}
                required
                autoComplete="new-password"
              />
            </div>
          </div>

          <Button type="submit" className="w-full" isLoading={isLoading}>
            {t('createAccount')}
          </Button>

          <p className="text-center text-sm text-secondary">
            {t('alreadyHaveAnAccount')}{' '}
            <Link href="/login" className="font-medium text-primary hover:text-primary-hover transition-colors">
              {t('signIn')}
            </Link>
          </p>
        </form>
    </AuthShell>
  );
}
