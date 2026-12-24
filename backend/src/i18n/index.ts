/**
 * Backend localization: locale negotiation and message lookup.
 *
 * English is the source and the fallback. Error messages stay written in English where they are
 * thrown; `translateMessage` recognises them in the catalog when a response leaves the server.
 */
import en from './locales/en.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import de from './locales/de.json';
import pt from './locales/pt.json';
import it from './locales/it.json';
import ja from './locales/ja.json';
import zh from './locales/zh.json';
import ar from './locales/ar.json';
import he from './locales/he.json';

export const SUPPORTED_LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ar', 'he'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'en';
const RTL_LANGUAGES: ReadonlySet<Language> = new Set<Language>(['ar', 'he']);

type Section = keyof typeof en;
type Catalog = { [S in Section]?: Record<string, string> };
const catalogs: Record<Language, Catalog> = { en, es, fr, de, pt, it, ja, zh, ar, he };

export const textDirection = (language: Language): 'ltr' | 'rtl' => (RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr');

/** The supported language of a tag such as `pt-BR`, `zh_Hans` or `iw`, if there is one. */
export function languageOf(tag: string | null | undefined): Language | undefined {
  if (!tag) return undefined;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  const code = base === 'iw' ? 'he' : base;
  return SUPPORTED_LANGUAGES.find((language) => language === code);
}

/** Highest-priority supported language of an Accept-Language header. */
export function fromAcceptLanguage(header: string | string[] | undefined): Language | undefined {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return undefined;
  return value
    .slice(0, 500)
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { language: languageOf(tag), q: q ? Number(q.slice(2)) : 1 };
    })
    .filter((entry): entry is { language: Language; q: number } => !!entry.language && entry.q > 0)
    .sort((a, b) => b.q - a.q)[0]?.language;
}

const fill = (template: string, params: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));

/** A catalog entry in the given language, English when it has no translation. */
export function translate(
  language: Language,
  section: Section,
  key: string,
  params: Record<string, string | number> = {}
): string {
  const template = catalogs[language][section]?.[key] ?? (en[section] as Record<string, string>)[key] ?? key;
  return fill(template, params);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const exact = new Map<string, string>();
const patterns: Array<{ key: string; names: string[]; regexp: RegExp; weight: number }> = [];
for (const [key, english] of Object.entries(en.errors as Record<string, string>)) {
  const names = [...english.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  if (names.length === 0) {
    exact.set(english, key);
    continue;
  }
  const literals = english.split(/\{\w+\}/);
  patterns.push({
    key,
    names,
    regexp: new RegExp(`^${literals.map(escapeRegExp).join('(.+?)')}$`, 's'),
    weight: literals.join('').length,
  });
}
// Most literal text first, so a specific message wins over a generic one.
patterns.sort((a, b) => b.weight - a.weight);

const resourceKeys = new Map(Object.entries(en.resources as Record<string, string>).map(([key, name]) => [name, key]));

/** Translate an English server message. Messages the catalog does not know are returned unchanged. */
export function translateMessage(language: Language, message: string): string {
  if (language === DEFAULT_LANGUAGE) return message;
  const own = catalogs[language].errors ?? {};
  const key = exact.get(message);
  if (key) return own[key] ?? message;
  for (const pattern of patterns) {
    if (!own[pattern.key]) continue;
    const match = pattern.regexp.exec(message);
    if (!match) continue;
    const params: Record<string, string> = {};
    pattern.names.forEach((name, index) => {
      const value = match[index + 1];
      const resource = name === 'resource' ? resourceKeys.get(value) : undefined;
      params[name] = resource ? translate(language, 'resources', resource) : value;
    });
    return fill(own[pattern.key], params);
  }
  return message;
}

/** All email strings for one message, with its values filled in. */
export function emailStrings(language: Language, params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(en.email).map((key) => [key, translate(language, 'email', key, params)]));
}

const mailKeys = new Map(Object.entries(en.mail as Record<string, string>).map(([key, text]) => [text, key]));
const mailText = (language: Language, text: string) => {
  const key = mailKeys.get(text.trim());
  return key ? (catalogs[language].mail?.[key] ?? text) : text;
};

/**
 * Translate a built-in email template before its values are filled in: the subject and plain text
 * as a whole, the HTML one element at a time. Wording with no translation stays English.
 */
export function localizeEmailTemplate<T extends { subject: string; body: string; text: string }>(
  language: Language,
  template: T
): T {
  if (language === DEFAULT_LANGUAGE) return template;
  return {
    ...template,
    subject: mailText(language, template.subject),
    text: mailText(language, template.text),
    body: template.body.replace(
      /(<(h1|h2|h3|p|td|a|li)\b[^>]*>)((?:(?!<(?:h1|h2|h3|p|td|a|li|div|table|tr)\b)[\s\S])*?)(<\/\2>)/g,
      (all, open: string, _tag: string, inner: string, close: string) => open + mailText(language, inner) + close
    ),
  };
}

/** Built-in notification wording (template source, before values are filled in). */
export const translateMail = (language: Language, text: string) => mailText(language, text);

/**
 * Wording composed in code: chat messages, report files, stored notifications and catalog
 * descriptions. Use it as a template tag, `say\`Issue ${number} was closed\``, or with a fixed
 * string, `say('View Issue')`. The English is the key, with {0}, {1} where values go.
 */
export type Say = (wording: TemplateStringsArray | string, ...values: unknown[]) => string;

const textKeys = new Map(Object.entries(en.text as Record<string, string>).map(([key, text]) => [text, key]));

export function sayIn(language: Language): Say {
  return (wording, ...values) => {
    const source = typeof wording === 'string'
      ? wording
      : wording.reduce((text, part, index) => `${text}{${index - 1}}${part}`);
    const key = language === DEFAULT_LANGUAGE ? undefined : textKeys.get(source);
    const template = (key && catalogs[language].text?.[key]) || source;
    return values.length
      ? template.replace(/\{(\d+)\}/g, (match, index) => (Number(index) < values.length ? String(values[Number(index)]) : match))
      : template;
  };
}

/**
 * The language for a message several people read, such as a chat channel: theirs when they all
 * saved the same one, otherwise English.
 */
export function sharedLanguage(saved: Array<string | null | undefined>): Language {
  const languages = new Set(saved.map((value) => languageOf(value) ?? DEFAULT_LANGUAGE));
  return languages.size === 1 ? [...languages][0] : DEFAULT_LANGUAGE;
}
