'use client';

import { FormEvent, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, KeyRound, LoaderCircle, Trash2 } from 'lucide-react';
import { assistantApi, errorText, providerNames, type Provider, type ProviderSettings } from './assistant-api';
import s from './workspace-assistant.module.css';

interface Props {
  settings: ProviderSettings;
  onSaved: (settings: ProviderSettings) => void;
}

export function ProviderForm({ settings, onSaved }: Props) {
  const [provider, setProvider] = useState<Provider>(settings.activeProvider ?? 'openai');
  return (
    <div className={s.settings}>
      <div className={s.introMark}><KeyRound size={22} aria-hidden="true" /></div>
      <h3>Model connection</h3>
      <p>Your messages and requested workspace records go to your active provider. Keys are encrypted for your account.</p>
      <label className={s.label} htmlFor="fl-ai-provider">Provider</label>
      <select id="fl-ai-provider" className={s.input} value={provider} onChange={e => setProvider(e.target.value as Provider)}>
        {settings.providers.map(item => (
          <option key={item.provider} value={item.provider}>
            {providerNames[item.provider]}{settings.activeProvider === item.provider ? ' · Active' : item.configured ? ' · Saved' : ''}
          </option>
        ))}
      </select>
      <ConnectionFields key={provider} provider={provider} {...{ settings, onSaved }} />
    </div>
  );
}

function ConnectionFields({ provider, settings, onSaved }: Props & { provider: Provider }) {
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
      <label className={s.label} htmlFor="fl-ai-model">Model ID</label>
      <input className={s.input} id="fl-ai-model" autoCapitalize="none" spellCheck={false}
        value={model} onChange={e => setModel(e.target.value)} required maxLength={120} />
      <label className={s.label} htmlFor="fl-ai-key">API key</label>
      <div className={s.secret}>
        <input className={s.input} id="fl-ai-key" type={visible ? 'text' : 'password'} autoComplete="new-password"
          spellCheck={false} autoCapitalize="none" value={key} onChange={e => setKey(e.target.value)}
          required={!selected?.configured} placeholder={selected?.configured ? 'Keep your saved key' : 'Enter your provider key'} />
        <button type="button" className={s.fieldButton} aria-label={visible ? 'Hide API key' : 'Show API key'}
          onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </div>
      {error && <p className={s.error} role="alert">{error}</p>}
      <button className={s.primary} type="submit" disabled={busy}>
        {busy ? <LoaderCircle size={15} className={s.spin} /> : <Check size={15} />}
        {selected?.configured ? 'Use this connection' : 'Save connection'} <ArrowRight size={15} />
      </button>
      {selected?.configured && (
        deletePrompt ? <div className={s.disconnect}>
          <p>Remove your saved {providerNames[provider]} key?</p>
          <div className={s.buttons}>
            <button type="button" className={s.danger} disabled={busy} onClick={disconnect}>Remove key</button>
            <button type="button" className={s.quiet} disabled={busy} onClick={() => setDeletePrompt(false)}>Keep key</button>
          </div>
        </div> : <button type="button" className={s.remove} disabled={busy} onClick={() => setDeletePrompt(true)}>
          <Trash2 size={14} /> Remove connection
        </button>
      )}
    </form>
  );
}
