'use client';

import { useState } from 'react';
import { Check, KeyRound, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageLoading } from '@/components/ui/loading';
import { useAiSettings, useDeleteAiSettings, useSaveAiSettings, getErrorMessage } from '@/hooks/useApi';
import type { AiProvider, AiSettings } from '@/lib/api';

const PROVIDERS: Array<{ id: AiProvider; name: string; hint: string; keyPlaceholder: string }> = [
  { id: 'anthropic', name: 'Anthropic', hint: 'Claude models', keyPlaceholder: 'sk-ant-...' },
  { id: 'openai', name: 'OpenAI', hint: 'GPT models', keyPlaceholder: 'sk-...' },
  { id: 'openrouter', name: 'OpenRouter', hint: 'Many models, one key', keyPlaceholder: 'sk-or-...' },
];

function SettingsForm({ settings }: { settings: AiSettings }) {
  const [provider, setProvider] = useState<AiProvider>(settings.provider ?? 'anthropic');
  const [model, setModel] = useState(settings.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const save = useSaveAiSettings();
  const remove = useDeleteAiSettings();

  const hasStoredKey = settings.configured && settings.provider === provider;
  const selected = PROVIDERS.find((p) => p.id === provider)!;

  const chooseProvider = (next: AiProvider) => {
    setProvider(next);
    setModel(next === settings.provider ? (settings.model ?? '') : '');
    setApiKey('');
    save.reset();
  };

  return (
    <form
      className="space-y-6 rounded-3xl border border-border bg-surface p-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { provider, model: model.trim() || undefined, apiKey: apiKey.trim() || undefined },
          {
            onSuccess: (saved) => {
              setApiKey('');
              setModel(saved.model ?? '');
            },
          }
        );
      }}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-secondary">Provider</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {PROVIDERS.map((p) => (
            <label
              key={p.id}
              className={`relative cursor-pointer rounded-2xl border p-4 transition-all duration-200 ease-spring hover:-translate-y-0.5 ${
                provider === p.id ? 'border-primary bg-primary-subtle shadow-md' : 'border-border-strong bg-surface'
              }`}
            >
              <input
                type="radio"
                name="provider"
                value={p.id}
                checked={provider === p.id}
                onChange={() => chooseProvider(p.id)}
                className="sr-only"
              />
              <span className="block text-sm font-semibold text-foreground">{p.name}</span>
              <span className="block text-xs text-muted">{p.hint}</span>
              {provider === p.id && <Check className="absolute right-3 top-3 h-4 w-4 text-primary" />}
            </label>
          ))}
        </div>
      </fieldset>

      <Input
        id="ai-model"
        label="Model"
        value={model}
        onChange={(e) => setModel(e.target.value)}
        placeholder={settings.defaultModels[provider]}
      />

      <div>
        <Input
          id="ai-api-key"
          label="API key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          required={!hasStoredKey}
          placeholder={hasStoredKey ? `${settings.apiKeyMasked} (leave empty to keep)` : selected.keyPlaceholder}
        />
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted">
          <KeyRound className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          Your key is stored encrypted and used only for your own chats. Your messages, and the records the
          assistant looks up for them, are sent to {selected.name}.
        </p>
      </div>

      {save.isError && <p role="alert" className="text-sm text-red-600">{getErrorMessage(save.error)}</p>}
      {save.isSuccess && <p role="status" className="text-sm text-green-600">Saved. Open the assistant to start chatting.</p>}
      {remove.isError && <p role="alert" className="text-sm text-red-600">{getErrorMessage(remove.error)}</p>}

      <div className="flex flex-wrap gap-3">
        <Button type="submit" isLoading={save.isPending}>
          Save
        </Button>
        {settings.configured && (
          <Button
            type="button"
            variant="ghost"
            isLoading={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: () => {
                  setModel('');
                  setApiKey('');
                  save.reset();
                },
              })
            }
          >
            Remove key
          </Button>
        )}
      </div>
    </form>
  );
}

export default function AiSettingsPage() {
  const { data, isLoading, error } = useAiSettings();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center gap-4">
        <span className="btn-gloss flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-accent text-white">
          <Sparkles className="h-6 w-6" />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">AI Assistant</h1>
          <p className="text-sm text-secondary">
            Chat to look things up and to create or update records. It can only do what your account can do.
          </p>
        </div>
      </div>

      {isLoading && <PageLoading />}
      {error && <p role="alert" className="text-sm text-red-600">{getErrorMessage(error)}</p>}
      {data && <SettingsForm settings={data} />}
    </div>
  );
}
