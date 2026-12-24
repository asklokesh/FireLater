'use client';

import { useTranslations } from 'next-intl';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, UserPlus } from 'lucide-react';
import { getErrorMessage, rolesApi, usersApi } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

interface Role { id: string; name: string; display_name?: string }

export default function NewUserPage() {
  const t = useTranslations('admin.usersNew');
  const router = useRouter();
  const client = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: rolesApi.list });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const roleId = String(data.get('role') || '');
      await usersApi.create({
        name: String(data.get('name')).trim(), email: String(data.get('email')).trim().toLowerCase(),
        password: String(data.get('password')), roleIds: roleId ? [roleId] : undefined,
      });
      await client.invalidateQueries({ queryKey: ['users'] });
      router.push('/admin/users');
    } catch (e) {
      setError(getErrorMessage(e));
      setBusy(false);
    }
  }

  return  <div className="mx-auto max-w-2xl space-y-5">
    <Link href="/admin/users" className="inline-flex items-center gap-2 text-sm font-medium text-primary"><ArrowLeft size={16} />{' '}{t('users')}</Link>
    <header><h1 className="text-3xl font-semibold tracking-tight">{t('addUser')}</h1>
      <p className="mt-2 text-secondary">{t('createASignInForSomeone')}</p></header>
    <form onSubmit={submit} data-assistant-private className="space-y-5 rounded-xl border border-border bg-surface p-5 sm:p-7">
      <Input name="name" label={t('fullName')} autoComplete="name" minLength={2} maxLength={255} required />
      <Input name="email" label={t('workEmail')} type="email" autoComplete="email" required />
      <Input name="password" label={t('initialPassword')} type="password" autoComplete="new-password" minLength={8} required />
      <label className="block text-sm font-medium text-secondary">{t('workspaceRole')}
        <select name="role" className="mt-1.5 block w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-foreground">
          <option value="">{t('requesterDefault')}</option>
          {(roles.data?.data ?? []).filter((role: Role) => role.name !== 'requester').map((role: Role) =>
            
            <option key={role.id} value={role.id}>{role.display_name || role.name}</option>)}
        </select>
      </label>
      {roles.isError &&  <p role="alert" className="text-sm text-error">{t('additionalRolesCouldNotBeLoaded')}{' '}<button type="button" onClick={() => void roles.refetch()} className="underline">{t('retry')}</button></p>}
      {error &&  <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="flex items-center justify-end gap-4 border-t border-border pt-5">
        <Link href="/admin/users" className="text-sm font-medium text-secondary">{t('cancel')}</Link>
        <Button type="submit" isLoading={busy}><UserPlus size={16} />{' '}{t('createUser')}</Button>
      </div>
    </form>
  </div>;
}
