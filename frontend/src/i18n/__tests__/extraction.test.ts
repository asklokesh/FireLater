import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const src = join(__dirname, '../..');

function componentFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'test' ? [] : componentFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

/** Text that is the same in every language: the product name and query syntax examples. */
const SAME_EVERYWHERE = [
  /^FireLater$/,
  /^(vpn status:|disk full\s|type:kb )/,
  /^(from|to|subject|textBody|htmlBody|messageId|inReplyTo)$/, // field names of the inbound email webhook
];
const TEXT_ATTRIBUTES = new Set(['placeholder', 'title', 'aria-label', 'alt', 'label']);
/** Class component that cannot use hooks; rendered only if React itself fails. */
const EXEMPT = new Set(['components/ui/error-boundary.tsx']);

function hardCodedText(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    let text: string | undefined;
    if (ts.isJsxText(node)) text = node.text.replace(/&\w+;/g, ' ').trim();
    if (ts.isJsxAttribute(node) && TEXT_ATTRIBUTES.has(node.name.getText()) && node.initializer && ts.isStringLiteral(node.initializer)) {
      text = node.initializer.text.trim();
    }
    if (text && /[A-Za-z]{2}/.test(text) && !SAME_EVERYWHERE.some((pattern) => pattern.test(text))) {
      // Placeholders that are addresses, codes or sample values are not wording.
      const isSample = ts.isJsxAttribute(node) && !/(^|\s)[A-Za-z][a-z]+\s[a-z]/.test(text);
      if (!isSample) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('user-facing strings', () => {
  it('are not hard-coded in any component', () => {
    const offenders = componentFiles(src)
      .filter((file) => !EXEMPT.has(relative(src, file)))
      .flatMap((file) => hardCodedText(file).map((text) => `${relative(src, file)}: ${text}`));
    expect(offenders).toEqual([]);
  });
});
