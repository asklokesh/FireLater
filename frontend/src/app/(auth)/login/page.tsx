'use client';

import { useTranslations } from 'next-intl';

import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { destinationAfterSignIn } from '@/lib/cab-invitation-return';
import { homeFor } from '@/lib/portal';
import { AlertCircle, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { EnterpriseSignIn } from '@/components/auth/EnterpriseSignIn';
import { AuthShell } from '@/components/auth/AuthShell';
import styles from '@/components/auth/AuthShell.module.css';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '@/stores/auth';

const identityKey = 'firelater.rememberedIdentity';

function readIdentity() {
  try {
    return localStorage.getItem(identityKey);
  } catch {
    return null;
  }
}

function subscribeIdentity(listener: () => void) {
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

function parseIdentity(raw: string | null): { tenant: string; email: string } | null {
  try {
    const saved = raw && JSON.parse(raw);
    return saved && typeof saved.tenant === 'string' && typeof saved.email === 'string' ? saved : null;
  } catch {
    return null;
  }
}

export default function LoginPage() {
  const t = useTranslations('auth.login');
  const router = useRouter();
  const { login, isLoading, error, clearError } = useAuthStore();
  const saved = parseIdentity(useSyncExternalStore(subscribeIdentity, readIdentity, () => null));
  const [tenantInput, setTenant] = useState<string | null>(null);
  const [emailInput, setEmail] = useState<string | null>(null);
  const tenant = tenantInput ?? saved?.tenant ?? '';
  const email = emailInput ?? saved?.email ?? '';
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [rememberInput, setRemember] = useState<boolean | null>(null);
  const remember = rememberInput ?? Boolean(saved);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    clearError();
    let user;
    try {
      user = await login(tenant.trim(), email.trim(), password);
    } catch {
      return;
    }
    try {
      if (remember)
        localStorage.setItem(identityKey, JSON.stringify({ tenant: tenant.trim(), email: email.trim() }));
      else localStorage.removeItem(identityKey);
    } catch {
      /* A storage restriction must not prevent sign-in. */
    }
    router.push(destinationAfterSignIn(homeFor(user)));
  }

  return (
    
    <AuthShell>
      <header>
        <h1>{t('signInToYourAccount')}</h1>
        <p>{t('useYourOrganizationAndWorkEmail')}</p>
      </header>
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md bg-error-subtle p-3 text-sm text-error"
          >
            <AlertCircle size={16} />
            {error}
          </div>
        )}
        <div>
          <Input
            label={t('organization')}
            id="tenant"
            placeholder={t('yourOrganization')}
            autoCapitalize="none"
            spellCheck={false}
            value={tenant}
            onChange={(e) => setTenant(e.target.value.toLowerCase())}
            required
            aria-describedby="organization-help"
          />
          <p id="organization-help" className="mt-1.5 text-xs text-secondary">
            {t('enterYourOrganizationSlug')}
          </p>
        </div>
        <Input
          label={t('emailAddress')}
          id="email"
          type="email"
          placeholder={t('youCompanyCom')}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <div className="relative">
          <Input
            label={t('password')}
            id="password"
            className="pe-12"
            type={visible ? 'text' : 'password'}
            placeholder={t('enterYourPassword')}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button
            type="button"
            className="absolute end-2 bottom-1.5 grid size-8 place-items-center rounded text-secondary hover:bg-surface-hover"
            aria-label={visible ? t('hidePassword') : t('showPassword')}
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={remember}
              className="accent-primary"
              onChange={(e) => {
                setRemember(e.target.checked);
                if (!e.target.checked) {
                  setTenant(tenant);
                  setEmail(email);
                  try { localStorage.removeItem(identityKey); } catch { /* Storage is optional. */ }
                }
              }}
            />
            {t('rememberMe')}
          </label>
          <Link href="/forgot-password" className={styles.link}>
            {t('forgotYourPassword')}
          </Link>
        </div>
        <Button type="submit" className="w-full" isLoading={isLoading}>
          {t('signIn')}{' '}<ArrowRight aria-hidden size={16} />
        </Button>
      </form>
      <EnterpriseSignIn organization={tenant} />
      <p className="mt-8 border-t border-border pt-6 text-sm text-secondary">
        {t('newToFirelater')}{' '}
        <Link href="/register" className={styles.link}>
          {t('signUp')}
        </Link>
      </p>
    </AuthShell>
  );
}
