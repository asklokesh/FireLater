#!/usr/bin/env node
/**
 * Translator workflow for the web app and the API. See docs/I18N.md.
 *
 *   node scripts/i18n.mjs export <language> [--out file.json] [--missing]
 *   node scripts/i18n.mjs import <language> <file.json>
 *   node scripts/i18n.mjs check
 *
 * An export file is flat JSON: { "<key>": { "source": "English", "translation": "" } }.
 * Keys start with "web:" (frontend/messages) or "api:" (backend/src/i18n/locales).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = join(frontend, 'messages');
const apiDir = resolve(frontend, '../backend/src/i18n/locales');
export const languages = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ar', 'he'];

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

function flatten(tree, prefix, out = new Map()) {
  for (const [key, value] of Object.entries(tree)) {
    if (value && typeof value === 'object') flatten(value, [...prefix, key], out);
    else out.set([...prefix, key].join('.'), value);
  }
  return out;
}

/** Every message of one language as a flat map of "web:ns.key" / "api:section.key". */
export function readCatalog(language) {
  const all = new Map();
  for (const file of readdirSync(join(webDir, 'en')).filter((name) => name.endsWith('.json')).sort()) {
    const namespace = file.slice(0, -'.json'.length);
    for (const [key, value] of flatten(readJson(join(webDir, language, file)), [namespace])) all.set(`web:${key}`, value);
  }
  for (const [key, value] of flatten(readJson(join(apiDir, `${language}.json`)), [])) all.set(`api:${key}`, value);
  return all;
}

/**
 * The values and tags an ICU message (web) needs. Follows plural/select branches, so their wording
 * is not mistaken for a value, and skips text quoted as literal ('{{').
 */
function icuValues(message, found) {
  let index = 0;
  const skipSpace = () => {
    while (/\s/.test(message[index] ?? '')) index += 1;
  };
  const word = () => {
    const match = /^[^\s,{}]*/.exec(message.slice(index))[0];
    index += match.length;
    return match;
  };
  const text = (nested) => {
    while (index < message.length) {
      const char = message[index];
      if (char === "'" && /['{}<#]/.test(message[index + 1] ?? '')) {
        const close = message.indexOf("'", index + 1);
        index = close < 0 ? message.length : close + 1;
      } else if (char === '{') {
        index += 1;
        argument();
      } else if (char === '}') {
        if (!nested) throw new Error('unbalanced braces');
        return;
      } else {
        const tag = char === '<' && /^<\/?(\w+)>/.exec(message.slice(index));
        if (tag) found.add(`<${tag[1]}>`);
        index += 1;
      }
    }
    if (nested) throw new Error('unbalanced braces');
  };
  const argument = () => {
    skipSpace();
    const name = word();
    if (!name) throw new Error('empty placeholder');
    found.add(`{${name}}`);
    skipSpace();
    if (message[index] === ',') {
      index += 1;
      skipSpace();
      const type = word();
      skipSpace();
      if (message[index] === ',') index += 1;
      if (type === 'plural' || type === 'select' || type === 'selectordinal') {
        for (;;) {
          skipSpace();
          if (message[index] === '}' || index >= message.length) break;
          word();
          skipSpace();
          if (message[index] !== '{') throw new Error(`malformed ${type}`);
          index += 1;
          text(true);
          index += 1;
        }
      } else {
        while (index < message.length && message[index] !== '}') index += 1;
      }
    }
    if (message[index] !== '}') throw new Error('unbalanced braces');
    index += 1;
  };
  text(false);
}

/** API and email strings are plain templates: {name}, and {{handlebars}} in notification wording. */
function templateValues(message, found) {
  for (const match of message.matchAll(/\{\{\{?\s*([^{}]+?)\s*\}?\}\}/g)) found.add(`{{${match[1]}}}`);
  for (const match of message.replace(/\{\{\{?[^{}]*\}?\}\}/g, '').matchAll(/\{(\w+)\}/g)) found.add(`{${match[1]}}`);
  for (const match of message.matchAll(/<\/?(\w+)>/g)) found.add(`<${match[1]}>`);
}

export function placeholders(message, key = 'web:') {
  const found = new Set();
  (key.startsWith('api:') ? templateValues : icuValues)(message, found);
  return [...found].sort();
}

export function validate(source, translation, key = 'web:') {
  let want;
  let got;
  try {
    want = placeholders(source, key);
    got = placeholders(translation, key);
  } catch (error) {
    return error.message;
  }
  return want.join() === got.join() ? undefined : `expects ${want.join(' ') || 'no values'}, has ${got.join(' ') || 'none'}`;
}

function assertLanguage(language) {
  if (!languages.includes(language) || language === 'en') {
    throw new Error(`Choose one of: ${languages.filter((code) => code !== 'en').join(', ')}`);
  }
}

export function exportLanguage(language, { missingOnly = false } = {}) {
  assertLanguage(language);
  const translated = readCatalog(language);
  const file = {};
  for (const [key, source] of readCatalog('en')) {
    const translation = translated.get(key) ?? '';
    if (!missingOnly || !translation) file[key] = { source, translation };
  }
  return file;
}

/** Merge a translator's file into the message files. Nothing is written if any entry is invalid. */
export function importLanguage(language, file) {
  assertLanguage(language);
  const english = readCatalog('en');
  const problems = [];
  const accepted = new Map();
  for (const [key, entry] of Object.entries(file)) {
    const translation = typeof entry === 'string' ? entry : entry?.translation;
    if (!translation) continue;
    const source = english.get(key);
    if (source === undefined) problems.push(`${key}: not a known key`);
    else if (typeof entry === 'object' && entry.source !== undefined && entry.source !== source) {
      problems.push(`${key}: the English text changed since this file was exported`);
    } else {
      const problem = validate(source, translation, key);
      if (problem) problems.push(`${key}: ${problem}`);
      else accepted.set(key, translation);
    }
  }
  if (problems.length) throw new Error(`Nothing was imported:\n  ${problems.join('\n  ')}`);

  const merged = new Map([...readCatalog(language), ...accepted]);
  // Rebuild each file in the English order so diffs stay readable.
  const build = (tree, prefix) => {
    const out = {};
    for (const [key, value] of Object.entries(tree)) {
      if (value && typeof value === 'object') out[key] = build(value, `${prefix}${key}.`);
      else if (merged.has(prefix + key)) out[key] = merged.get(prefix + key);
    }
    return out;
  };
  for (const name of readdirSync(join(webDir, 'en')).filter((entry) => entry.endsWith('.json'))) {
    const namespace = name.slice(0, -'.json'.length);
    writeJson(join(webDir, language, name), build(readJson(join(webDir, 'en', name)), `web:${namespace}.`));
  }
  writeJson(join(apiDir, `${language}.json`), build(readJson(join(apiDir, 'en.json')), 'api:'));
  return accepted.size;
}

export function check() {
  const english = readCatalog('en');
  const problems = [];
  const coverage = {};
  for (const language of languages.filter((code) => code !== 'en')) {
    const translated = readCatalog(language);
    for (const [key, translation] of translated) {
      const source = english.get(key);
      const problem = source === undefined ? 'not in the English source' : validate(source, translation, key);
      if (problem) problems.push(`${language} ${key}: ${problem}`);
    }
    coverage[language] = `${translated.size}/${english.size}`;
  }
  return { problems, coverage };
}

function main([command, language, ...rest]) {
  if (command === 'check') {
    const { problems, coverage } = check();
    console.log('Translated messages:', coverage);
    if (problems.length) {
      console.error(problems.join('\n'));
      process.exitCode = 1;
    }
  } else if (command === 'export') {
    const out = rest.includes('--out') ? rest[rest.indexOf('--out') + 1] : `translations/${language}.json`;
    const file = exportLanguage(language, { missingOnly: rest.includes('--missing') });
    writeJson(resolve(out), file);
    console.log(`Wrote ${Object.keys(file).length} messages to ${out}`);
  } else if (command === 'import' && rest[0]) {
    console.log(`Imported ${importLanguage(language, readJson(resolve(rest[0])))} translations into ${language}`);
  } else {
    console.log('Usage: i18n.mjs export <language> [--out file] [--missing] | import <language> <file> | check');
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
