'use client';

import { useTranslations } from 'next-intl';

import { FormEvent, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, KeyRound, LoaderCircle, Trash2 } from 'lucide-react';
import { assistantApi, errorText, providerNames, type Provider, type ProviderSettings } from './assistant-api';
import s from './workspace-assistant.module.css';

interface Props {
  settings: ProviderSettings;
  onSaved: (settings: ProviderSettings) => void;
}

export function ProviderForm({ settings, onSaved }: Props) {
  const t = useTranslations('assistant.providerForm');
  const [provider, setProvider] = useState<Provider>(settings.activeProvider ?? 'openai');
  return (
    
    <div className={s.settings}>
      <div className={s.introMark}><KeyRound size={22} aria-hidden="true" /></div>
      <h3>{t('modelConnection')}</h3>
      <p>{t('yourMessagesAndRequestedWorkspaceRecords')}</p>
      <label className={s.label} htmlFor="fl-ai-provider">{t('provider')}</label>
      <select id="fl-ai-provider" className={s.input} value={provider} onChange={e => setProvider(e.target.value as Provider)}>
        {settings.providers.map(item => (
          
          <option key={item.provider} value={item.provider}>
            {providerNames[item.provider]}{settings.activeProvider === item.provider ? t('active') : item.configured ? t('saved') : ''}
          </option>
        ))}
      </select>
      <ConnectionFields key={provider} provider={provider} {...{ settings, onSaved }} />
    </div>
  );
}

function ConnectionFields({ provider, settings, onSaved }: Props & { provider: Provider }) {
  const t = useTranslations('assistant.providerForm');
  const selected = settings.providers.find(entry => entry.provider === provider);
  const [model, setModel] = useState(selected?.model ?? '');
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deletePrompt, setDeletePrompt] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !model.trim() || (!selected?.configured && !key.trim())) return;
    setError('');
    setBusy(true);
    try {
      const next = await assistantApi.configure(provider, model.trim(), key.trim() || undefined);
      setKey('');
      onSaved(next);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  async function disconnect() {
    setBusy(true);
    setError('');
    try {
      onSaved(await assistantApi.disconnect(provider));
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  return (
    
    <form className={s.form} onSubmit={save}>
      <label className={s.label} htmlFor="fl-ai-model">{t('modelId')}</label>
      <input className={s.input} id="fl-ai-model" autoCapitalize="none" spellCheck={false}
        value={model} onChange={e => setModel(e.target.value)} required maxLength={120} />
      <label className={s.label} htmlFor="fl-ai-key">{t('apiKey')}</label>
      <div className={s.secret}>
        <input className={s.input} id="fl-ai-key" type={visible ? 'text' : 'password'} autoComplete="new-password"
          spellCheck={false} autoCapitalize="none" value={key} onChange={e => setKey(e.target.value)}
          required={!selected?.configured} placeholder={selected?.configured ? t('keepYourSavedKey') : t('enterYourProviderKey')} />
        <button type="button" className={s.fieldButton} aria-label={visible ? t('hideApiKey') : t('showApiKey')}
          onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </div>
      {error &&  <p className={s.error} role="alert">{error}</p>}
      <button className={s.primary} type="submit" disabled={busy}>
        {busy ? <LoaderCircle size={15} className={s.spin} /> : <Check size={15} />}
        {selected?.configured ? t('useThisConnection') : t('saveConnection')} <ArrowRight size={15} />
      </button>
      {selected?.configured && (
        deletePrompt ?  <div className={s.disconnect}>
          <p>{t('removeYourSavedValueKey', { value: providerNames[provider] })}</p>
          <div className={s.buttons}>
            <button type="button" className={s.danger} disabled={busy} onClick={disconnect}>{t('removeKey')}</button>
            <button type="button" className={s.quiet} disabled={busy} onClick={() => setDeletePrompt(false)}>{t('keepKey')}</button>
          </div>
        </div> :  <button type="button" className={s.remove} disabled={busy} onClick={() => setDeletePrompt(true)}>
          <Trash2 size={14} />{' '}{t('removeConnection')}
        </button>
      )}
    </form>
  );
}
