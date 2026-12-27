/** Wording the server composes itself: chat messages, report files, stored notices, built-in catalogs. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { strFromU8, unzipSync } from 'fflate';

const mockWebhook = vi.hoisted(() => vi.fn());
const mockQuery = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/public-webhook.js', () => ({ requestPublicWebhook: mockWebhook }));
vi.mock('../../src/config/database.js', () => ({ pool: { query: mockQuery } }));

import { SUPPORTED_LANGUAGES, sayIn, sharedLanguage } from '../../src/i18n/index.js';
import en from '../../src/i18n/locales/en.json';
import { slackService } from '../../src/services/slack/index.js';
import { teamsService } from '../../src/services/teams/index.js';
import { reportExportService } from '../../src/services/report-export.js';
import { localizedCabTitle } from '../../src/services/cab-invitations.js';

beforeEach(() => {
  mockQuery.mockReset().mockResolvedValue({ rows: [{ exists: false }] });
  mockWebhook.mockReset().mockResolvedValue({ ok: true, text: async () => '' });
});

const sent = () => JSON.parse(mockWebhook.mock.calls.at(-1)![1].body);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'i18n' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

/** Fixed wording handed to `say` anywhere in the source. */
function saidInSource(): string[] {
  const found = new Set<string>();
  for (const file of sourceFiles(join(__dirname, '../../src'))) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const isSay = (node: ts.Node) => (ts.isIdentifier(node) && node.text === 'say')
      || (ts.isCallExpression(node) && node.expression.getText() === 'sayIn');
    const visit = (node: ts.Node) => {
      if (ts.isTaggedTemplateExpression(node) && isSay(node.tag)) {
        const template = node.template;
        found.add(ts.isNoSubstitutionTemplateLiteral(template) ? template.text
          : template.head.text + template.templateSpans.map((span, i) => `{${i}}` + span.literal.text).join(''));
      }
      const first = ts.isCallExpression(node) && isSay(node.expression) ? node.arguments[0] : undefined;
      // oncall-alerts.ts has a local `say` over email keys; those are camelCase identifiers, not wording.
      if (first && ts.isStringLiteral(first) && !/^page[A-Z]\w+$/.test(first.text)) found.add(first.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...found];
}

describe('server wording catalog', () => {
  const catalog = Object.values(en.text as Record<string, string>);

  it('lists everything the source hands to say', () => {
    const said = saidInSource();
    expect(said.length).toBeGreaterThan(150);
    expect(said.filter((wording) => !catalog.includes(wording))).toEqual([]);
  });

  it.each(SUPPORTED_LANGUAGES.filter((language) => language !== 'en'))('%s translates all of it, keeping the values', (language) => {
    const file = JSON.parse(readFileSync(join(__dirname, `../../src/i18n/locales/${language}.json`), 'utf8'));
    const holes = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join();
    const wrong = Object.entries(en.text as Record<string, string>)
      .filter(([key, english]) => !file.text[key] || holes(file.text[key]) !== holes(english));
    expect(wrong).toEqual([]);
  });

  it('fills values in the translation and leaves English exactly as written', () => {
    expect(sayIn('en')`Issue ${'ISS-1'} has been assigned`).toBe('Issue ISS-1 has been assigned');
    expect(sayIn('es')`Issue ${'ISS-1'} has been assigned`).toBe('Se ha asignado la incidencia ISS-1');
    expect(sayIn('es')('Something never catalogued')).toBe('Something never catalogued');
  });

  it('uses a shared channel language only when everyone has the same one', () => {
    expect(sharedLanguage(['de', 'de-CH'])).toBe('de');
    expect(sharedLanguage(['de', 'fr'])).toBe('en');
    expect(sharedLanguage(['de', null])).toBe('en');
    expect(sharedLanguage([])).toBe('en');
  });
});

describe('chat messages', () => {
  const data = { issueNumber: 'ISS-1', priority: 'high', title: 'View Issue', slackUserId: 'U1' };
  const webhookUrl = 'https://receiver.example.test/hook';

  it('translates Slack wording but never the data in it', async () => {
    await slackService.send({ webhookUrl, type: 'issue.assigned', data, language: 'fr' });
    const body = JSON.stringify(sent());
    expect(sent().text).toBe('L’incident ISS-1 a été attribué');
    expect(body).toContain('Voir l’incident');
    // A ticket title that happens to read like a button stays as the person typed it.
    expect(body).toContain('*Titre :*\\nView Issue');
  });

  it('stays English without a language', async () => {
    await slackService.send({ webhookUrl, type: 'issue.assigned', data });
    expect(sent().text).toBe('Issue ISS-1 has been assigned');
  });

  it('translates Teams cards', async () => {
    await teamsService.send({ webhookUrl, type: 'issue.assigned', data: { ...data, assigneeName: 'Ana' }, language: 'ja' });
    const body = JSON.stringify(sent());
    expect(body).toContain('インシデントの割り当て');
    expect(body).toContain('インシデント **ISS-1** は **Ana** に割り当てられました。');
  });
});

describe('report files and stored notices', () => {
  const report = { title: 'Weekly', generatedAt: new Date('2026-01-02T03:04:05Z'), data: [{ status: 'open' }] };
  const html = (language: 'en' | 'he') =>
    (reportExportService as unknown as { generatePdfHtml(r: typeof report, l: string): string }).generatePdfHtml(report, language);

  it('writes PDF headings in the language, right to left where needed, and keeps the values', () => {
    expect(html('he')).toContain('<html lang="he" dir="rtl">');
    expect(html('he')).toContain('<th>סטטוס</th>');
    expect(html('he')).toContain('<td>open</td>');
    expect(html('en')).toContain('<th>Status</th>');
    expect(html('en')).toContain('Generated: 2026-01-02 03:04:05 UTC');
  });

  it('translates spreadsheet headings named after fields, and keeps English as it was', async () => {
    const sheet = async (language: 'en' | 'fr') => {
      const { content } = await reportExportService.export(report, 'xlsx', language);
      return Object.values(unzipSync(content as Buffer)).map((part) => strFromU8(part)).join('');
    };
    expect(await sheet('fr')).toContain('Statut');
    expect(await sheet('en')).toContain('>status<');
  });

  it('leaves CSV as data', async () => {
    expect((await reportExportService.export(report, 'csv', 'de')).content).toBe('status\nopen');
  });

  it('shows a stored CAB notice in the reader’s language', () => {
    const notice = { title: 'CAB invitation · Friday board', metadata: { action: 'invited', title: 'Friday board' } };
    expect(localizedCabTitle(notice, 'de')).toBe('CAB-Einladung · Friday board');
    expect(localizedCabTitle(notice, 'en')).toBe(notice.title);
  });
});
