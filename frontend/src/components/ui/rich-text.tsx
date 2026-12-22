import { createElement, type ReactNode } from 'react';
import { plainField, recordFragment, type RecordNode } from '@/lib/rich-text';

function renderNode(node: RecordNode, key: number): ReactNode {
  if ('value' in node) return node.value;
  if (!('tagName' in node)) return null;

  const attrs: Record<string, string | number> = {key};
  for (const attr of node.attrs) {
    const name = {colspan: 'colSpan', rowspan: 'rowSpan'}[attr.name] ?? attr.name;
    attrs[name] = attr.value;
  }
  if (node.tagName === 'img') {
    if (!attrs.src) return attrs.alt ?? null;
    return createElement('img', {...attrs, alt: attrs.alt ?? '', loading: 'lazy', referrerPolicy: 'no-referrer'});
  }
  if (node.tagName === 'a') {
    if (!attrs.href) return createElement('span', {key}, node.childNodes.map(renderNode));
    attrs.rel = 'noopener noreferrer';
  }
  if (node.tagName === 'br' || node.tagName === 'hr') return createElement(node.tagName, attrs);
  return createElement(node.tagName, attrs, node.childNodes.map(renderNode));
}

export function RichText({value, className = ''}: {value?: string | null; className?: string}) {
  const fragment = recordFragment(value ?? '');
  return (
    <div className={'record-rich-text min-w-0 ' + className}>
      {fragment ? fragment.childNodes.map(renderNode) : <span className="whitespace-pre-wrap">{plainField(value)}</span>}
    </div>
  );
}
