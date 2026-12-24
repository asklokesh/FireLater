'use client';

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isAxiosError } from 'axios';
import { formLabels, credentialField, providerSnapshot, providerUpdate, providerValues, rebaseProvider, type ProviderValues } from './provider-draft';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/errorMessages';
import type { Provider, Protocol } from '@/lib/sso';

const queryKey = ['sso', 'providers'] as const;
const endpoint = '/v1/sso/providers';
const card = 'rounded-xl border border-border bg-surface p-5';
const sectionHeading = 'text-lg font-semibold text-foreground';

function ProviderEditor({ provider, onClose }: { provider?: Provider; onClose: () => void }) {
  const cache = useQueryClient();
  const [base, setBase] = useState(provider);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [review, setReview] = useState('');
  const [type, setType] = useState<Protocol>(provider?.providerType ?? 'oidc');
  const [name, setName] = useState(provider?.name ?? '');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [provision, setProvision] = useState(provider?.autoCreateUsers ?? false);
  const [fields, setFields] = useState<Record<string, string>>({ ...provider?.configuration });
  const field = (key: string, value: string) => setFields((old) => ({ ...old, [key]: value }));
  const draft = providerValues(type, name, enabled, provision, fields);
  function populate(values: ProviderValues) {
    setName(String(values.name));
    setEnabled(Boolean(values.enabled));
    setProvision(Boolean(values.autoCreateUsers));
    setFields(Object.fromEntries(Object.entries(values).filter(([key, value]) =>
      typeof value === 'string' && key !== 'name').map(([key,value]) => [key, String(value)])));
  }
  function resolve(key: string, useLatest: boolean) {
    if (!base) return;
    if (useLatest) populate({ ...draft, [key]: providerSnapshot(base)[key] });
    setConflicts(current => current.filter(field => field !== key));
  }
  const save = useMutation({
    mutationFn: async () => {
      const payload = providerUpdate(type, draft, base);
      if (!base) {
        await api.post(endpoint, { ...payload, providerType: type });
        return true;
      }
      if (!Object.keys(payload).length) return true;
      try {
        if (base.revision) {
          await api.patch(endpoint + '/' + base.id, { ...payload, expectedRevision: base.revision });
          return true;
        }
      } catch (error) {
        if (!isAxiosError(error) || error.response?.status !== 409) throw error;
      }
      const {data} = await api.get<{data: Provider[]}>(endpoint);
      const latest = data.data.find(item => item.id === base.id);
      if (!latest || !latest.revision) {
        setReview('A current version of this provider is unavailable. Your draft is here.');
        return false;
      }
      const merged = rebaseProvider(base, draft, latest);
      setBase(latest);
      populate(merged.values);
      setConflicts(merged.conflicts);
      setReview('This provider changed while you were editing. Review the latest settings before saving.');
      return false;
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await cache.invalidateQueries({ queryKey });
      onClose();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!save.isPending && !conflicts.length) save.mutate();
  }
  return (
    <form className={card} onSubmit={submit}>
      <fieldset className="min-w-0 space-y-4" disabled={save.isPending}>
      <h2 className={sectionHeading}>{provider ? 'Edit identity provider' : 'New identity provider'}</h2>
      <Input
        label="Display name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
        maxLength={100}
      />
      <label className="block text-sm font-medium">
        Protocol
        <select
          value={type}
          disabled={!!provider}
          onChange={(e) => {
            setFields({});
            setType(e.target.value as Protocol);
          }}
          className="mt-1.5 block w-full rounded-lg border border-border bg-surface p-2"
        >
          <option value="oidc">OpenID Connect</option>
          <option value="saml">SAML 2.0</option>
        </select>
      </label>
      <Input
        label="Manager email attribute (optional)"
        value={fields.managerAttribute ?? ''}
        onChange={(e) => field('managerAttribute', e.target.value)}
        placeholder="manager"
      />
      {type === 'oidc' ? (
        <>
          <Input
            label="Issuer URL"
            type="url"
            placeholder="https://identity.example.com"
            value={fields.issuer ?? ''}
            onChange={(e) => field('issuer', e.target.value)}
            required
          />
          <Input
            label="Client ID"
            value={fields.clientID ?? ''}
            onChange={(e) => field('clientID', e.target.value)}
            required
          />
          <Input
            label={provider?.hasSecret ? 'Replace client secret' : 'Client secret'}
            type="password"
            autoComplete="new-password"
            value={fields.clientSecret ?? ''}
            onChange={(e) => field('clientSecret', e.target.value)}
            required={!base?.hasSecret}
          />
        </>
      ) : (
        <>
          <Input
            label="Identity provider entity ID"
            value={fields.idpIssuer ?? ''}
            onChange={(e) => field('idpIssuer', e.target.value)}
            required
          />
          <Input
            label="Sign-in URL"
            type="url"
            value={fields.entryPoint ?? ''}
            onChange={(e) => field('entryPoint', e.target.value)}
            required
          />
          <Input
            label="Email attribute"
            value={fields.emailAttribute ?? ''}
            onChange={(e) => field('emailAttribute', e.target.value)}
            placeholder="email"
          />
          <label className="block text-sm font-medium">
            {provider?.hasSecret ? 'Replace signing certificate (PEM)' : 'Signing certificate (PEM)'}
            <textarea
              className="mt-1.5 block w-full rounded-lg border border-border bg-surface p-2 font-mono"
              rows={4}
              value={fields.cert ?? ''}
              onChange={(e) => field('cert', e.target.value)}
              required={!base?.hasSecret}
            />
          </label>
        </>
      )}
      <label className="block text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enable
        sign-in
      </label>
      <label className="block text-sm">
        <input type="checkbox" checked={provision} onChange={(e) => setProvision(e.target.checked)} /> Create
        accounts for new users from this provider
      </label>
      {review && <p role="status" className="text-sm text-secondary">{review}</p>}
      {base && conflicts.length > 0 && <section aria-label="Provider edit conflicts" className="space-y-3 rounded-lg bg-warning-subtle p-4">
        <h3 className="font-semibold">Choose which changes to save</h3>
        {conflicts.map(key => {
          const label = formLabels[key as keyof typeof formLabels] ?? key;
          return <div key={key} className="space-y-2">
            <p className="text-sm font-medium">{label}</p>
            {key === credentialField(type)
              ? <p className="text-sm">The saved credential is hidden. Choose whether to use your replacement.</p>
              : <dl className="break-words text-sm"><dt>Latest saved value</dt><dd>{String(providerSnapshot(base)[key])}</dd></dl>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" aria-label={'Keep my ' + label.toLowerCase()} onClick={() => resolve(key, false)}>Keep my edit</Button>
              <Button type="button" variant="outline" aria-label={'Use latest ' + label.toLowerCase()} onClick={() => resolve(key, true)}>Use latest value</Button>
            </div>
          </div>;
        })}
      </section>}
      {save.error && (
        <p role="alert" className="text-error">
          {getErrorMessage(save.error)}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" isLoading={save.isPending} disabled={Boolean(conflicts.length)}>
          Save provider
        </Button>
        <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
          Cancel
        </Button>
      </div>
      </fieldset>
    </form>
  );
}

export default function IdentityProvidersPage() {
  const cache = useQueryClient();
  const [editor, setEditor] = useState<Provider | 'new' | null>(null);
  const [removal, setRemoval] = useState<string | null>(null);
  const providers = useQuery({
    queryKey,
    queryFn: async () => (await api.get<{ data: Provider[] }>(endpoint)).data.data,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(endpoint + '/' + id),
    onSuccess: async () => {
      setRemoval(null);
      await cache.invalidateQueries({ queryKey });
    },
  });
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <header>
          <h1 className="text-3xl font-semibold tracking-tight">Enterprise sign-in</h1>
          <p className="mt-1 text-secondary">Manage the identity providers available to your organization.</p>
        </header>
        {!editor && (
          <Button onClick={() => setEditor('new')}>
            <Plus size={16} /> Add provider
          </Button>
        )}
      </div>
      {editor && (
        <ProviderEditor
          key={editor === 'new' ? 'new' : editor.id}
          provider={editor === 'new' ? undefined : editor}
          onClose={() => setEditor(null)}
        />
      )}
      {providers.isLoading && <p role="status">Loading identity providers…</p>}
      {providers.error && (
        <div role="alert" className={card}>
          {getErrorMessage(providers.error)}{' '}
          <Button variant="ghost" onClick={() => providers.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {providers.data?.length === 0 && !editor && (
        <div className={card}>
          <KeyRound size={22} />
          <h2 className={sectionHeading + ' mt-3'}>No identity providers yet</h2>
          <p className="mt-1 text-secondary">
            Add an OpenID Connect or SAML provider to offer enterprise sign-in.
          </p>
        </div>
      )}
      {providers.data?.map((p) => (
        <section key={p.id} className={card + ' space-y-3'}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className={sectionHeading}>{p.name}</h2>
              <p className="text-sm text-secondary">
                {p.providerType === 'saml' ? 'SAML 2.0' : 'OpenID Connect'} ·{' '}
                {p.enabled ? 'Enabled' : 'Disabled'}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setEditor(p)}>
                <Pencil size={14} /> Edit
              </Button>
              <Button
                variant="ghost"
                aria-label={'Remove ' + p.name}
                onClick={() => {
                  setRemoval(p.id);
                  remove.reset();
                }}
              >
                <Trash2 size={15} />
              </Button>
            </div>
          </div>
          <dl className="grid gap-2 text-sm">
            {[
              ['Callback URL', p.callbackUrl],
              ['Service provider entity ID', p.entityId],
              ['Metadata URL', p.metadataUrl],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <dt className="font-semibold">{k}</dt>
                  <dd className="break-all select-all text-secondary">{v}</dd>
                </div>
              ))}
          </dl>
          {removal === p.id && (
            <div className="space-y-2">
              <p>Remove {p.name} from this organization?</p>
              {remove.error && <p role="alert">{getErrorMessage(remove.error)}</p>}
              <Button variant="danger" isLoading={remove.isPending} onClick={() => remove.mutate(p.id)}>
                Remove provider
              </Button>{' '}
              <Button variant="ghost" onClick={() => setRemoval(null)}>
                Cancel
              </Button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
