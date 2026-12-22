import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichText } from '@/components/ui/rich-text';
import { HighlightedText } from '@/components/search/HighlightedText';
import { plainField, richTextForEdit, richTextPreview } from '@/lib/rich-text';
import { HIGHLIGHT_START, HIGHLIGHT_END } from '@/lib/search';

describe('record text', () => {
  it('reads sanitized comments and imported HTML using accessible text, emphasis, links and lists', () => {
    const body = '<p>Network <strong>available</strong> for R&amp;D.</p><ol start="4"><li>See <a href="/issues/123">the ticket</a></li></ol>';
    const {container} = render(<RichText value={body} />);
    expect(screen.getByText('available').tagName).toBe('STRONG');
    expect(container).toHaveTextContent('Network available for R&D.');
    expect(screen.getByRole('link', {name:'the ticket'})).toHaveAttribute('href', '/issues/123');
    expect(screen.getByRole('list')).toHaveAttribute('start','4');
    expect(screen.getByRole('listitem')).toHaveTextContent('See the ticket');
  });

  it('preserves literal comparisons, line breaks and encoded examples without interpreting a second layer', () => {
    const plain = 'if (2 < 3 && 8 > 1)\n  return true';
    const {container, rerender} = render(<RichText value={plain} />);
    expect(container.textContent).toBe(plain);
    rerender(<RichText value={'<pre><code>&lt;p&gt;&amp;&lt;/p&gt;</code></pre>'} />);
    expect(container.querySelector('pre code')?.textContent).toBe('<p>&</p>');
    const example = 'Use `<strong>` to label the entry.';
    rerender(<RichText value={example} />);
    expect(container.querySelector('code')?.textContent).toBe('<strong>');
    expect(richTextForEdit(example)).toBe(example);
    expect(plainField('R&amp;D &#x2F; A')).toBe('R&D / A');
    expect(richTextPreview('&lt;strong&gt;text&lt;/strong&gt;')).toBe('<strong>text</strong>');
  });

  it('retains readable content around blocked controls and ignores active URL schemes', () => {
    const body = '<p id="foreign" style="position:fixed" onclick="x()">Keep ' +
      '<a href="javascript:example()">label</a> and <a href="https://example.com/help">help</a></p>' +
      '<svg><title>Hidden</title></svg><script>hidden()</script><iframe>Hidden frame</iframe>' +
      '<img src="data:text/html;base64,QQ==" alt="Diagram" onerror="x()">';
    const {container} = render(<RichText value={body}/>);
    expect(container.querySelector('[id], [style], [onclick], [onerror], script, iframe, svg, img')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link')).toHaveAccessibleName('help');
    expect(container).toHaveTextContent('Keep label and helpDiagram');
    expect(container.textContent).not.toMatch(/hidden/i);
  });

  it('retains formatted content when opened for editing and saved as Markdown', () => {
    const html = '<h2>Rollout</h2><p><strong>Confirm</strong> the <a href="https://example.com">status</a>.</p>' +
      '<ul><li>Inspect logs</li></ul><table><thead><tr><th>Region</th></tr></thead><tbody><tr><td>East</td></tr></tbody></table>';
    const draft = richTextForEdit(html);
    expect(draft).toContain('## Rollout');
    expect(draft).toContain('**Confirm**');
    expect(draft).toContain('[status](https://example.com)');
    expect(draft).not.toContain('<table>');
    render(<RichText value={draft}/>);
    expect(screen.getByRole('heading', {name:'Rollout'})).toBeInTheDocument();
    expect(screen.getByRole('cell')).toHaveTextContent('East');
    expect(screen.getByRole('listitem')).toHaveTextContent('Inspect logs');
    expect(richTextForEdit('2 < 3 & 4 > 1')).toBe('2 < 3 & 4 > 1');
  });

  it('preserves search highlights when the database returns HTML around the matched term', () => {
    render(<HighlightedText text={'<p>Open <strong>' + HIGHLIGHT_START + 'tickets' + HIGHLIGHT_END + '</strong> &amp; changes.</p>'}/>);
    expect(screen.getByText('tickets').tagName).toBe('MARK');
    expect(screen.getByText(/changes/)).toHaveTextContent('& changes.');
    expect(richTextPreview('<ul><li>One</li><li>Two</li></ul>')).toBe('One\nTwo');
  });
});
