'use client';

import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Network } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuthStore, usePermission } from '@/stores/auth';
import { getErrorMessage } from '@/lib/errorMessages';
import { Button } from '@/components/ui/button';

interface Settings {
  token_enabled: boolean;
  graph_configured: boolean;
  tenant_id: string | null;
  client_id: string | null;
  reconciled_at: string | null;
  users: number;
  groups: number;
}
interface Preview {
  id: string;
  users: number;
  groups: number;
  changes: { kind: string; externalId: string; name: string; action: string; reason?: string }[];
}
const inputClass = 'mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-foreground';
const panel = 'rounded-xl border border-border bg-surface p-5 space-y-4';
export default function DirectoryPage() {
  const admin = usePermission('admin:write');
  const tenant = useAuthStore((s) => s.user?.tenantSlug);
  const cache = useQueryClient();
  const key = ['directory', tenant];
  const settings = useQuery({
    queryKey: key,
    enabled: admin && Boolean(tenant),
    queryFn: async () => (await api.get<Settings>('/v1/directory')).data,
  });
  const [token, showToken] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState('');
  const action = useMutation({
    mutationFn: async (work: () => Promise<string>) => work(),
    onSuccess: async (message) => {
      setNotice(message);
      setConfirm('');
      await cache.invalidateQueries({ queryKey: key });
    },
  });
  const config = settings.data;
  const invoke = (run: () => Promise<string>) => {
    setNotice('');
    action.mutate(run);
  };
  if (!admin)
    return (
      <main className={panel}>
        <h1 className="text-2xl font-semibold">Directory provisioning</h1>
        <p>Workspace administrator access is required.</p>
      </main>
    );
  if (settings.isLoading) return <p role="status">Loading directory settings…</p>;
  if (!config) return <p role="alert">{getErrorMessage(settings.error)}</p>;
  const endpoint = new URL(
    '/scim/v2/' + encodeURIComponent(tenant ?? ''),
    api.defaults.baseURL ?? window.location.origin,
  ).href;
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    invoke(async () => {
      await api.put('/v1/directory/connection', {
        tenantId: data.get('tenantId'),
        clientId: data.get('clientId'),
        clientSecret: data.get('secret') || undefined,
      });
      form.reset();
      setPreview(null);
      return 'Microsoft Graph settings saved.';
    });
  };
  return (
    <main className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-3xl font-semibold text-foreground">Directory provisioning</h1>
        <p className="mt-2 text-secondary">
          Manage Microsoft Entra users and group memberships in this workspace.
        </p>
      </header>
      {action.isError && (
        <p role="alert" className="rounded-lg bg-error-subtle p-3 text-error">
          {getErrorMessage(action.error)}
        </p>
      )}
      {notice && (
        <p role="status" className="text-success">
          {notice}
        </p>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className={panel}>
          <KeyRound size={22} />
          <h2 className="text-xl font-semibold">Automatic provisioning</h2>
          <p className="text-sm text-secondary">
            In the Entra enterprise application, open Provisioning. Enter this tenant URL and a FireLater
            secret token, then test the connection and assign the users and groups to provision.
          </p>
          <label className="block text-sm font-medium">
            SCIM tenant URL
            <input readOnly value={endpoint} className={inputClass} onFocus={(e) => e.target.select()} />
          </label>
          <p className="text-sm">
            {config.token_enabled ? 'Provisioning token enabled' : 'Provisioning token inactive'} ·{' '}
            {config.users} {config.users === 1 ? 'user' : 'users'} · {config.groups}{' '}
            {config.groups === 1 ? 'group' : 'groups'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={action.isPending}
              onClick={() => {
                if (config.token_enabled && confirm !== 'rotate') {
                  setConfirm('rotate');
                  return;
                }
                invoke(async () => {
                  const response = await api.post('/v1/directory/token', {});
                  showToken(response.data.token);
                  return 'Copy the token into Entra before leaving this page.';
                });
              }}
            >
              {confirm === 'rotate'
                ? 'Confirm token rotation'
                : config.token_enabled
                  ? 'Rotate token'
                  : 'Generate token'}
            </Button>
            {config.token_enabled && (
              <Button
                variant="outline"
                disabled={action.isPending}
                onClick={() => {
                  if (confirm !== 'revoke') {
                    setConfirm('revoke');
                    return;
                  }
                  invoke(async () => {
                    await api.delete('/v1/directory/token');
                    showToken('');
                    return 'Provisioning token revoked.';
                  });
                }}
              >
                {confirm === 'revoke' ? 'Confirm revocation' : 'Revoke token'}
              </Button>
            )}
          </div>
          {token && (
            <div>
              <label className="block text-sm">
                New secret token
                <input
                  className={inputClass}
                  type="password"
                  readOnly
                  value={token}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <div className="mt-2 flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard
                      .writeText(token)
                      .then(() => setNotice('Token copied.'))
                      .catch(() => setNotice('Select the secret token field and copy it manually.'));
                  }}
                >
                  Copy token
                </Button>
                <Button variant="outline" onClick={() => showToken('')}>
                  Dismiss token
                </Button>
              </div>
            </div>
          )}
        </section>
        <section className={panel}>
          <Network size={22} />
          <h2 className="text-xl font-semibold">Microsoft Graph connection</h2>
          <p className="text-sm text-secondary">
            For administrator-reviewed reconciliation, register an application in Entra. Grant and consent to
            the application permissions User.Read.All and Group.Read.All.
          </p>
          <form className="space-y-3" onSubmit={save} key={config.client_id ?? 'new'}>
            <label className="block text-sm font-medium">
              Directory tenant ID
              <input name="tenantId" defaultValue={config.tenant_id ?? ''} className={inputClass} required />
            </label>
            <label className="block text-sm font-medium">
              Application client ID
              <input name="clientId" defaultValue={config.client_id ?? ''} className={inputClass} required />
            </label>
            <label className="block text-sm font-medium">
              Client secret
              <input
                name="secret"
                type="password"
                autoComplete="new-password"
                placeholder={config.graph_configured ? 'Stored securely' : ''}
                className={inputClass}
                required={!config.graph_configured}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={action.isPending}>
                Save connection
              </Button>
              {config.graph_configured && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={action.isPending}
                  onClick={() =>
                    invoke(async () => {
                      await api.post('/v1/directory/test', {});
                      return 'Microsoft Graph can read users and groups.';
                    })
                  }
                >
                  Test connection
                </Button>
              )}
            </div>
          </form>
          {config.graph_configured && (
            <Button
              variant="outline"
              disabled={action.isPending}
              onClick={() => {
                if (confirm !== 'disconnect') {
                  setConfirm('disconnect');
                  return;
                }
                invoke(async () => {
                  await api.delete('/v1/directory/connection');
                  setPreview(null);
                  return 'Microsoft Graph disconnected.';
                });
              }}
            >
              {confirm === 'disconnect' ? 'Confirm disconnect' : 'Disconnect Graph'}
            </Button>
          )}
        </section>
      </div>
      <section className={panel}>
        <h2 className="text-xl font-semibold">Review directory changes</h2>
        <p className="text-sm text-secondary">
          Compare this workspace with the connected Microsoft directory. New users receive the Requester role.
          Review name conflicts and deactivations before applying the preview.
        </p>
        {config.reconciled_at && (
          <p className="text-sm">Last applied {new Date(config.reconciled_at).toLocaleString()}</p>
        )}
        <Button
          disabled={!config.graph_configured || action.isPending}
          onClick={() =>
            invoke(async () => {
              setPreview(null);
              const response = await api.post<Preview>('/v1/directory/preview', {});
              setPreview(response.data);
              setPage(0);
              return 'Directory preview ready.';
            })
          }
        >
          Preview changes
        </Button>
        {preview && (
          <div className="space-y-3">
            <p className="font-medium">
              {preview.changes.length} changes across {preview.users} directory users and {preview.groups}{' '}
              groups
            </p>
            {preview.changes.length > 0 && (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th>Resource</th>
                        <th>Name</th>
                        <th>Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.changes.slice(page * 50, (page + 1) * 50).map((c, i) => (
                        <tr key={c.kind + c.externalId + i} className="border-t border-border">
                          <td className="py-2">{c.kind}</td>
                          <td className="px-2">{c.name}</td>
                          <td>
                            {c.action}
                            {c.reason ? ' · ' + c.reason : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.changes.length > 50 && (
                  <div className="flex items-center gap-3">
                    <Button variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                      Previous
                    </Button>
                    <span>
                      Page {page + 1} of {Math.ceil(preview.changes.length / 50)}
                    </span>
                    <Button
                      variant="outline"
                      disabled={(page + 1) * 50 >= preview.changes.length}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                )}
                <Button
                  disabled={action.isPending || preview.changes.some((c) => c.action === 'conflict')}
                  onClick={() =>
                    invoke(async () => {
                      const r = await api.post('/v1/directory/apply', { previewId: preview.id });
                      setPreview(null);
                      return r.data.applied + ' directory changes applied.';
                    })
                  }
                >
                  Apply reviewed changes
                </Button>
              </>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
