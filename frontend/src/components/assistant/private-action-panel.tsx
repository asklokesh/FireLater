'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, Download, LockKeyhole, Search } from 'lucide-react';
import { api } from '@/lib/api';
import {
  branchSchemas,
  caption,
  isPrivateAction,
  nullable,
  preparePrivate,
  runPrivate,
  schemaKind,
  sections,
  selectedSchema,
  sensitive,
  tenantField,
  type LocalInput,
  type PrivateAction,
  type Schema,
} from './private-actions';
import { allowedDestination } from './workspace-navigation';
import s from './workspace-assistant.module.css';

type Fields = Record<string, string>;
interface InputProps {
  schema: Schema;
  path: string;
  fields: Fields;
  set: (path: string, value: string) => void;
  needed?: boolean;
}

function branchName(schema: Schema, index: number) {
  const discriminator = Object.values(schema.properties ?? {}).find((child) => child.const !== undefined);
  return (
    schema.title ||
    (discriminator
      ? String(discriminator.const).toUpperCase()
      : caption(schema.type?.toString() ?? 'Option ' + (index + 1)))
  );
}

function SchemaInput({ schema, path, fields, set, needed = false }: InputProps) {
  const t = useTranslations('assistant.privateActionPanel');
  const id = useId();
  const [visible, setVisible] = useState(false);
  const name = path.split('.').at(-1)!;
  if (path.split('.').length === 2 && tenantField.test(name)) return null;
  const active = selectedSchema(schema, fields, path);
  const title = active.title || caption(name);
  const kind = schemaKind(active);
  const variants = branchSchemas(schema);
  const nested = Object.entries(active.properties ?? {});
  const json = kind === 'object' || kind === 'array';
  const secret = path.split('.').some((key) => sensitive.test(key));
  const multiline =
    json ||
    (kind === 'any' && path.startsWith('body.')) ||
    /certificate|^cert$|pem|private.?key|description|message|template|content/i.test(name);
  const empty = fields['null:' + path] === 'true';
  const label = (
    
    <label htmlFor={id} className={s.label}>
      {title}
      {needed &&  <span aria-hidden="true"> *</span>}
    </label>
  );
  const props = {
    id,
    value: fields[path] || '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      set(path, e.target.value),
    disabled: empty,
    autoComplete: 'off',
    spellCheck: false,
  };
  if ('const' in active && variants.length < 2) return null;
  return (
    
    <>
      {variants.length > 1 && (
        
        <label className={s.label}>
          {path === 'body' ? t('configurationType') : t('titleFormat', { title })}
          <select
            className={s.input}
            value={fields['branch:' + path] || '0'}
            onChange={(e) => set('branch:' + path, e.target.value)}
          >
            {variants.map((branch, index) => (
              
              <option key={index} value={index}>
                {branchName(branch, index)}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === 'object' && nested.length > 0 ? (
        
        <fieldset className={s.privateFieldset} disabled={empty}>
          {path.includes('.') &&  <legend>{title}</legend>}
          {nested.map(([key, child]) => (
            <SchemaInput
              key={key}
              schema={child}
              path={path + '.' + key}
              fields={fields}
              set={set}
              needed={active.required?.includes(key)}
            />
          ))}
        </fieldset>
      ) : (
        
        <div>
          {label}
          {active.enum || kind === 'boolean' ? (
            
            <select {...props} className={s.input}>
              <option value="">{needed ? t('chooseAValue') : t('default')}</option>
              {(active.enum ?? [true, false]).map((value) => (
                
                <option key={String(value)} value={String(value)}>
                  {String(value)}
                </option>
              ))}
            </select>
          ) : multiline ? (
            <textarea
              {...props}
              rows={json ? 3 : 4}
              className={s.input + ' ' + (secret && !visible ? s.maskValue : '')}
              placeholder={
                json
                  ? kind === 'array'
                    ? t('jsonListEGValue')
                    : t('jsonObjectEGNameValue')
                  : undefined
              }
              maxLength={active.maxLength}
            />
          ) : (
            <input
              {...props}
              className={s.input}
              type={
                secret && !visible
                  ? 'password'
                  : kind === 'number' || kind === 'integer'
                    ? 'number'
                    : active.format === 'email'
                      ? 'email'
                      : 'text'
              }
              autoComplete={secret ? 'new-password' : 'off'}
              min={active.minimum}
              max={active.maximum}
              step={kind === 'integer' ? 1 : kind === 'number' ? 'any' : undefined}
              maxLength={active.maxLength}
            />
          )}
          {active.description &&  <small className={s.fieldHint}>{active.description}</small>}
          {secret && (
            
            <button type="button" className={s.resultLink} onClick={() => setVisible(!visible)}>
              {visible ? t('hide') : t('show')} {title.toLowerCase()}
            </button>
          )}
        </div>
      )}
      {nullable(schema) && (
        
        <label className={s.nullField}>
          <input type="checkbox" checked={empty} onChange={(e) => set('null:' + path, String(e.target.checked))} />{' '}{t('clearValue', { value: title.toLowerCase() })}
        </label>
      )}
    </>
  );
}

function download(blob: Blob, header?: string) {
  const filename =
    header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ||
    header?.match(/filename="?([^";]+)/i)?.[1] ||
    'workspace-export';
  let decoded = filename;
  try {
    decoded = decodeURIComponent(filename);
  } catch {
    /* Fall back to the literal filename. */
  }
  const last = decoded.split(/[\\/]/).at(-1) ?? '';
  const safe =
    last
      .replace(/[^a-zA-Z0-9_. -]/g, '_')
      .slice(0, 150)
      .replace(/^\.+/, '') || 'workspace-export';
  const objectUrl = URL.createObjectURL(blob);
  const element = document.createElement('a');
  element.href = objectUrl;
  element.download = safe;
  document.body.appendChild(element);
  element.click();
  element.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function requestError(err: unknown, t: Translator) {
  const status = isAxiosError(err) ? err.response?.status : undefined;
  if (status === 401 || status === 403)
    return t('errorYourSessionLacksAccess');
  if (status === 404) return t('errorTheRequestedRecordCould');
  if (status === 400 || status === 422)
    return t('errorTheWorkspaceRejectedThese');
  if (status === 409)
    return t('errorTheActionConflictsWith');
  if (status === 413) return t('errorThisFileExceedsThe');
  if (status === 429) return t('errorYourWorkspaceIsReceiving');
  return t('errorTheActionCouldNot');
}

function Review({ action, input }: { action: PrivateAction; input: LocalInput }) {
  const locale = useLocale();
  const t = useTranslations('assistant.privateActionPanel');
  return (
    
    <section className={s.review} aria-label={t('reviewPrivateAction')}>
      <h4>
        <LockKeyhole size={15} />{' '}{t('reviewAction')}
      </h4>
      <div className={s.endpoint}>
        <b>{action.method}</b> <code>{input.url}</code>
      </div>
      <dl className={s.privateSummary}>
        {Object.entries({ ...input.query, ...input.body }).map(([key, value]) => (
          
          <div key={key}>
            <dt>{caption(key)}</dt>
            <dd>
              {sensitive.test(key)
                ? t('hidden')
                : typeof value === 'object' && value !== null
                  ? t('structuredValueEntered')
                  : String(value)}
            </dd>
          </div>
        ))}
        {input.file && (
          
          <div>
            <dt>{t('file')}</dt>
            <dd>
              {t('filenameDateBytes', { fileName: input.file.name, date: input.file.size.toLocaleString(locale) })}
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}

interface FormProps {
  action: PrivateAction;
  catalog: PrivateAction[];
  identity: string;
  cancel: () => void;
}

function ActionForm({ action, catalog, identity, cancel }: FormProps) {
  const locale = useLocale();
  const t = useTranslations('assistant.privateActionPanel');
  const [fields, setFields] = useState<Fields>({});
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<LocalInput>();
  const [result, setResult] = useState<{ data?: unknown; downloaded: boolean }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const queryClient = useQueryClient();
  const schema = sections(action);
  const read = action.method === 'GET';
  function set(path: string, value: string) {
    setFields((previous) => {
      if (!path.startsWith('branch:')) return { ...previous, [path]: value };
      const prefix = path.slice(7) + '.';
      return {
        ...Object.fromEntries(
          Object.entries(previous).filter(([key]) => !key.replace(/^(?:branch:|null:)/, '').startsWith(prefix)),
        ),
        [path]: value,
      };
    });
    setError('');
  }
  async function execute() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await runPrivate(action, catalog, fields, file, identity);
      const downloaded = action.responseType === 'download';
      if (downloaded) download(response.data, response.headers?.['content-disposition']);
      setResult({ data: action.responseType === 'json' ? response.data : undefined, downloaded });
      setFile(undefined);
      setReview(undefined);
      setFields({});
      if (!read)
        void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'private-operations' });
    } catch (err) {
      setError(requestError(err, t));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    setError('');
    try {
      const input = preparePrivate(action, catalog, fields, identity.split('/')[0], file);
      if (read) void execute();
      else setReview(input);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('checkTheFormValues'));
    }
  }
  if (result)
    return (
      
      <section className={s.privateResult}>
        <h4 role="status">
          <Check size={16} /> {result.downloaded ? t('downloadStarted') : t('actionCompleted')}
        </h4>
        {result.data != null && (
          
          <details>
            <summary>{t('showPrivateResult')}</summary>
            <pre className={s.payload} tabIndex={0} aria-label={t('privateResult')}>
              {JSON.stringify(result.data, null, 2)}
            </pre>
          </details>
        )}
        <button type="button" className={s.quiet} onClick={cancel}>
          {t('done')}
        </button>
      </section>
    );
  return (
    
    <form className={s.form} onSubmit={submit} autoComplete="off">
      {review ? (
        <Review action={action} input={review} />
      ) : (
        
        <>
          {schema.params.required?.length ? (
            <SchemaInput schema={schema.params} path="params" fields={fields} set={set} />
          ) : null}
          {schema.query && <SchemaInput schema={schema.query} path="query" fields={fields} set={set} />}
          {schema.body && <SchemaInput schema={schema.body} path="body" fields={fields} set={set} />}
          {action.encoding === 'multipart' && (
            
            <label className={s.label}>
              {t('file2')}
              <input
                type="file"
                className={s.fileInput}
                onChange={(e) => {
                  setFile(e.target.files?.[0]);
                  setError('');
                }}
              />
              {file && (
                
                <small className={s.fieldHint}>
                  {t('nameDateBytes', { name: file.name, date: file.size.toLocaleString(locale) })}
                </small>
              )}
            </label>
          )}
        </>
      )}
      {error && (
        
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      <div className={s.buttons}>
        {review ? (
          
          <>
            <button type="button" className={s.primary} disabled={busy} onClick={() => void execute()}>
              <Check size={15} />
              {busy ? t('running') : t('confirmAndRun')}
            </button>
            <button
              type="button"
              className={s.quiet}
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                setError('');
              }}
            >
              {t('editInputs')}
            </button>
          </>
        ) : (
          
          <button type="submit" className={s.primary} disabled={busy}>
            {action.responseType === 'download' && <Download size={15} />}
            {busy
              ? t('running')
              : read
                ? action.responseType === 'download'
                  ? t('downloadFile')
                  : t('runPrivateAction')
                : t('reviewAction')}
          </button>
        )}
        <button type="button" className={s.quiet} disabled={busy} onClick={cancel}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

interface Props {
  identity: string;
  isAdmin: boolean;
  initialOperation?: string;
  initialFilter?: string;
  openLink: (href: string) => void;
}

export function PrivateActionPanel({ identity, isAdmin, initialOperation, initialFilter = '', openLink }: Props) {
  const t = useTranslations('assistant.privateActionPanel');
  const [selected, setSelected] = useState(initialOperation);
  const [filter, setFilter] = useState(initialFilter);
  const catalog = useQuery({
    queryKey: ['private-operations', identity],
    queryFn: async ({ signal }) =>
      (
        await api.get<{ operations: PrivateAction[] }>('/v1/assistant/private-operations', { signal })
      ).data.operations.filter(isPrivateAction),
    retry: false,
    staleTime: 0,
  });
  const allowed = catalog.data?.some((action) => action.operation === selected);
  const detail = useQuery({
    queryKey: ['private-operations', identity, selected],
    queryFn: async ({ signal }) => {
      const { data } = await api.get<{ action: PrivateAction }>('/v1/assistant/private-operations', {
        params: { operation: selected },
        signal,
      });
      if (!data.action || data.action.operation !== selected || !isPrivateAction(data.action))
        throw new Error('Action unavailable.');
      return data.action;
    },
    enabled: !!selected && !!allowed,
    retry: false,
    staleTime: 0,
  });
  const action = detail.data;
  const words = filter.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (catalog.data ?? []).filter((row) =>
    words.every((word) => (row.title + ' ' + row.area + ' ' + row.template).toLowerCase().includes(word)),
  );
  return (
    
    <div className={s.settings} data-assistant-private="">
      <p className={s.privateNote}>
        <LockKeyhole size={15} />{' '}{t('inputsAndResultsStayOutOf')}
      </p>
      {selected ? (
        
        <>
          <button type="button" className={s.resultLink} onClick={() => setSelected(undefined)}>
            <ArrowLeft size={14} />{' '}{t('browseActions')}
          </button>
          {catalog.isPending || (allowed && detail.isPending) ? (
            
            <p role="status" className={s.loading}>
              {t('loadingAction')}
            </p>
          ) : !allowed || detail.isError || !action ? (
            
            <p role="alert" className={s.error}>
              {t('thisActionIsUnavailableInYour')}
            </p>
          ) : (
            
            <>
              <h3>{action.title}</h3>
              {action.destination && allowedDestination(action.destination, isAdmin) && (
                
                <button className={s.resultLink} onClick={() => openLink(action.destination!)}>
                  {t('openWorkspacePage')}{' '}<ArrowUpRight size={14} />
                </button>
              )}
              <ActionForm
                key={action.operation}
                action={action}
                catalog={catalog.data!}
                identity={identity}
                cancel={() => setSelected(undefined)}
              />
            </>
          )}
        </>
      ) : (
        
        <>
          <h3>{t('workspaceActions')}</h3>
          <label className={s.privateSearch}>
            <Search size={16} />
            <input
              aria-label={t('searchPrivateActions')}
              type="search"
              placeholder={t('searchActions')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          {catalog.isPending ? (
            
            <p role="status" className={s.loading}>
              {t('loadingYourActions')}
            </p>
          ) : catalog.isError ? (
            
            <p role="alert" className={s.error}>
              {t('couldNotLoadYourActions')}{' '}
              <button type="button" onClick={() => void catalog.refetch()}>
                {t('retry')}
              </button>
            </p>
          ) : (
            
            <div className={s.actionList}>
              {matches.length ? (
                matches.map((row) => (
                  
                  <button type="button" key={row.operation} onClick={() => setSelected(row.operation)}>
                    <span>
                      {row.title}
                      <small>{caption(row.area)}</small>
                    </span>
                    <ArrowRight size={15} />
                  </button>
                ))
              ) : (
                
                <p role="status">{t('noMatchingActions')}</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
