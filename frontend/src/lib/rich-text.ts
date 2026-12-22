import { decodeHTMLStrict } from 'entities';
import { marked } from 'marked';
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

export type RecordNode = DefaultTreeAdapterTypes.ChildNode;

const allowedTags = new Set(
  ('p br div span b strong i em u s del ins mark sub sup h1 h2 h3 h4 h5 h6 ul ol li dl dt dd ' +
    'table thead tbody tfoot tr th td caption a code pre kbd samp var blockquote q cite abbr ' +
    'address time details summary img hr').split(' ')
);
const hiddenTags = new Set(
  'script style iframe frame object embed svg math form input button select textarea template head link meta base noscript'.split(' ')
);
const htmlTag = new RegExp(
  '<\\/?(?:' + [...allowedTags, ...hiddenTags, 'article', 'section', 'main', 'header', 'footer'].join('|') + ')(?=[\\s/>])', 'i'
);
const markdownSyntax = /(?:^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|~~~|```|\|[^\n]+\|)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|(?:^|\s)[*_][^\s\n][^*_\n]*[*_](?=\s|[.,!?)]|$)|!?\[[^\]\n]*\]\([^\n]+\)/;
const blockTags = new Set('p div li tr h1 h2 h3 h4 h5 h6 ul ol blockquote pre dt dd'.split(' '));

function safeUrl(value: string, image = false) {
  if (!value || value !== value.trim() || value.includes('\\') || value.startsWith('//') ||
      Array.from(value).some(character => character.charCodeAt(0) < 32)) return false;
  try {
    const url = new URL(value, 'https://workspace.invalid/');
    if (url.username || url.password) return false;
    if (url.protocol === 'http:' || url.protocol === 'https:') return true;
    if (!image) return url.protocol === 'mailto:' || url.protocol === 'tel:';
    return value.length <= 1_400_000 && /^data:image\/(?:jpeg|png|gif|webp);base64,[a-z0-9+/=]+$/i.test(value);
  } catch {
    return false;
  }
}

function allowedAttribute(tag: string, name: string, value: string) {
  if (tag === 'a' && name === 'href') return safeUrl(value);
  if (tag === 'img' && name === 'src') return safeUrl(value, true);
  if (tag === 'img' && name === 'alt') return true;
  if (['img', 'a', 'abbr'].includes(tag) && name === 'title') return true;
  if (['td', 'th'].includes(tag) && ['rowspan', 'colspan'].includes(name)) return /^[1-9]\d?$/.test(value);
  return tag === 'ol' && name === 'start' && /^-?\d{1,6}$/.test(value);
}

function clean(nodes: RecordNode[]): RecordNode[] {
  const result: RecordNode[] = [];
  for (const node of nodes) {
    if (node.nodeName === '#text') {
      result.push(node);
      continue;
    }
    if (!('tagName' in node) || hiddenTags.has(node.tagName)) continue;
    node.childNodes = clean(node.childNodes);
    if (allowedTags.has(node.tagName)) {
      node.attrs = node.attrs.filter(attr => allowedAttribute(node.tagName, attr.name, attr.value));
      result.push(node);
    } else {
      result.push(...node.childNodes);
    }
  }
  return result;
}

function isStoredHtml(value: string) {
  // Markdown authors often quote HTML tag names inside code. Let the Markdown
  // parser handle those examples when the first block is ordinary prose.
  return htmlTag.test(value) && (value.trimStart().startsWith('<') || !markdownSyntax.test(value));
}

/** Existing records use plain text, authored Markdown, and sanitized HTML. */
export function recordFragment(value: string) {
  const fromHtml = isStoredHtml(value);
  if (!fromHtml && !markdownSyntax.test(value)) return null;
  const html = fromHtml ? value : marked.parse(value, {async: false, gfm: true, breaks: true});
  const fragment = parseFragment(html);
  fragment.childNodes = clean(fragment.childNodes);
  return fragment;
}

export function plainField(value?: string | null) {
  return decodeHTMLStrict(value ?? '');
}

function textOf(node: RecordNode): string {
  if ('value' in node) return node.value;
  if (!('tagName' in node)) return '';
  if (node.tagName === 'br') return '\n';
  if (node.tagName === 'img') return node.attrs.find(attr => attr.name === 'alt')?.value ?? '';
  const content = node.childNodes.map(textOf).join('');
  if (blockTags.has(node.tagName)) return content + '\n';
  if (['td','th'].includes(node.tagName)) return content + ' ';
  return content;
}

export function richTextPreview(value?: string | null) {
  if (!value) return '';
  const fragment = recordFragment(value);
  if (!fragment) return plainField(value);
  return fragment.childNodes.map(textOf).join('')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

let markdownEditor: TurndownService | undefined;
export function richTextForEdit(value?: string | null) {
  if (!value || !isStoredHtml(value)) return value ?? '';
  if (!markdownEditor) {
    markdownEditor = new TurndownService({
      headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*',
    });
    markdownEditor.use(gfm);
  }
  const fragment = recordFragment(value);
  return fragment ? markdownEditor.turndown(serialize(fragment)) : value;
}
