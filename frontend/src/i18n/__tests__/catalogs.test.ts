import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { check, exportLanguage, importLanguage, placeholders, validate } from '../../../scripts/i18n.mjs';
import { languages } from '../config';
import { loadMessages, withFallback, type Messages } from '../load';

const messagesDir = join(__dirname, '../../../messages');
const namespaces = readdirSync(join(messagesDir, 'en'));

describe('translation catalogs', () => {
  it('cover ten or more languages with the same namespace files', () => {
    expect(languages.length).toBeGreaterThanOrEqual(10);
    for (const language of languages) {
      expect(namespaces.filter((file) => !existsSync(join(messagesDir, language, file)))).toEqual([]);
    }
  });

  it('have no unknown keys or mismatched placeholders, in the web app and the API', () => {
    expect(check().problems).toEqual([]);
  });

  it.each(languages.filter((language) => language !== 'en'))('%s translates the navigation and formats every message', async (language) => {
    const messages = await loadMessages(language);
    const sidebar = JSON.parse(readFileSync(join(messagesDir, language, 'layout.json'), 'utf8')).sidebar;
    expect(sidebar.settings).toBeTruthy();

    const errors: string[] = [];
    const walk = (tree: Messages, path: string[]) => {
      for (const [key, value] of Object.entries(tree)) {
        if (typeof value !== 'string') {
          walk(value, [...path, key]);
          continue;
        }
        const names = placeholders(value).filter((name: string) => name.startsWith('{'));
        const values = Object.fromEntries(names.map((name: string) => [name.slice(1, -1), 2]));
        const t = createTranslator({ locale: language, messages: messages as never, onError: (error) => errors.push(error.message) });
        t([...path, key].join('.') as never, values as never);
      }
    };
    walk(messages, []);
    expect(errors).toEqual([]);
  });

  it('falls back to English for a missing translation', () => {
    expect(withFallback({ a: { b: 'Save', c: 'Close' } }, { a: { b: 'Guardar', c: '' } })).toEqual({ a: { b: 'Guardar', c: 'Close' } });
  });
});

describe('translator workflow', () => {
  it('exports source and translation, and refuses an import that breaks a placeholder', () => {
    const file = exportLanguage('de');
    const entry = Object.entries(file).find(([key]) => key === 'web:portal.layout.signOutUser')!;
    expect(entry[1]).toEqual({ source: 'Sign out {name}', translation: '{name} abmelden' });
    expect(() => importLanguage('de', { [entry[0]]: { source: 'Sign out {name}', translation: 'Abmelden' } })).toThrow(/expects \{name\}/);
    expect(() => importLanguage('de', { 'web:nope.key': 'x' })).toThrow(/not a known key/);
    expect(() => importLanguage('de', { [entry[0]]: { source: 'Old text', translation: '{name}' } })).toThrow(/changed/);
  });

  it('reads plural branches as wording, not as values', () => {
    expect(validate('{n, plural, one {# user} other {# users}}', '{n, plural, one {# utilisateur} other {# utilisateurs}}')).toBeUndefined();
    expect(validate('{a} of {b}', '{a}')).toMatch(/expects/);
  });
});
