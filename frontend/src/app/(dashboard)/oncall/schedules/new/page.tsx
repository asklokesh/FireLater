'use client';

import { useTranslations } from 'next-intl';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { defaultRotation, RotationFields, rotationPayload, scheduleField } from '@/components/oncall-schedule-fields';
import { useCreateOncallSchedule } from '@/hooks/useApi';
import { usePermission } from '@/stores/auth';
import { getErrorMessage } from '@/lib/errorMessages';

export default function NewSchedulePage() {
  const t = useTranslations('oncall.schedulesNew');
  const router = useRouter();
  const create = useCreateOncallSchedule();
  const canManage = usePermission('oncall:manage');
  const [settings, setSettings] = useState(defaultRotation);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canManage || !name.trim()) return;
    try {
      const schedule = await create.mutateAsync({ name: name.trim(), description: description.trim(), ...rotationPayload(settings) });
      router.push('/oncall/schedules/' + schedule.id);
    } catch { /* The form renders the mutation error below. */ }
  }
  if (!canManage) return  <p role="alert">{t('scheduleManagementPermissionIsRequiredTo')}</p>;
  return  <div className="mx-auto max-w-3xl space-y-5">
    <header><h1 className="text-3xl">{t('newOnCallSchedule')}</h1>
      <p className="mt-1 text-sm text-secondary">{t('chooseWhenYourTeamHandsOff')}</p>
    </header>
    <form className="space-y-5 rounded-xl border border-border bg-surface p-5" onSubmit={submit}>
      <Input label={t('scheduleName')} value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={255}/>
      <label className="block text-sm font-medium">{t('description')}
        <textarea className={scheduleField} rows={2} maxLength={1000} value={description} onChange={e => setDescription(e.target.value)} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2"><RotationFields value={settings} change={patch => setSettings(v => ({ ...v, ...patch }))}/></div>
      {create.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(create.error)}</p>}
      <div className="flex items-center gap-4"><Button type="submit" disabled={create.isPending}>{create.isPending ? t('creating') : t('createSchedule')}</Button>
        <Link href="/oncall" className="text-sm text-secondary hover:underline">{t('cancel')}</Link></div>
    </form>
  </div>;
}
