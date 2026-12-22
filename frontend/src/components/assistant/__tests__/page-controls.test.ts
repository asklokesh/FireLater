import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPageAction, pageCommand } from '../page-controls';
import { contextForChat } from '../use-assistant-thread';

describe('local workspace controls', () => {
  let main: HTMLElement;
  beforeEach(() => {
    main = document.createElement('main');
    main.innerHTML = '<form><label>Title<input type="text" value="existing"/></label><button type="button">Preview</button>' +
      '<label>API key<input name="apiKey" value="private"/></label><button type="button" hidden>Hidden action</button></form>';
    document.body.appendChild(main);
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{} as DOMRect] as unknown as DOMRectList);
  });
  afterEach(() => { main.remove(); vi.restoreAllMocks(); });

  it('lists visible names without exposing input values or private and hidden fields', () => {
    const list = pageCommand('show page controls', '/issues/new');
    expect(list?.message).toContain('Title (field)');
    expect(list?.message).not.toMatch(/private|existing|API key|Hidden action/);
    expect(pageCommand('show page controls', '/admin/settings')?.message).toMatch(/no controls/);
    expect(pageCommand('set field API key to test-key', '/issues/new')?.action).toBeUndefined();
  });

  it('applies a reviewed native control and rejects previously navigated or hidden targets', () => {
    const prepared = pageCommand('set field Title to Updated', '/issues/new')?.action;
    expect(prepared).toBeDefined();
    const title = main.querySelector('input')!;
    expect(title.value).toBe('existing');
    expect(() => applyPageAction(prepared!, '/dashboard')).toThrow('page has changed');
    const change = vi.fn();
    title.addEventListener('input', change);
    applyPageAction(prepared!, '/issues/new');
    expect(title.value).toBe('Updated');
    expect(change).toHaveBeenCalledOnce();
    title.hidden = true;
    expect(() => applyPageAction(prepared!, '/issues/new')).toThrow('page has changed');
  });

  it('excludes local controls and results from the conversation sent to a provider', () => {
    const command = pageCommand('show page controls', '/issues/new')!;
    expect(contextForChat([
      { id: '1', role: 'user', content: command.label, local: true },
      { id: '2', role: 'assistant', content: command.message, local: true },
    ], 'Summarize the queue')).toEqual([{ role: 'user', content: 'Summarize the queue' }]);
  });
});
