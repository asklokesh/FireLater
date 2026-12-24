import { activeTranslator } from '@/i18n/active';
// Direct user commands stay in the browser. Page content and field values are never model inputs.
interface PageControl {
  element: HTMLElement;
  label: string;
  kind: 'field' | 'button' | 'link';
}
export interface PageAction {
  control: PageControl;
  verb: 'click' | 'focus' | 'set';
  value?: string;
  path: string;
}
type LocalCommand = { message: string; action?: PageAction; label: string };

const sensitive = /password|passphrase|secret|token|credential|api.?key|access.?key|private.?key|authorization|one.time.code|credit.?card|cvv|pin.?code|certificate/i;
const selector = 'button,input,textarea,select,a[href],[role="button"]';
const fieldTags = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function displayName(element: HTMLElement) {
  const explicit = element.getAttribute('aria-label') || element.getAttribute('title');
  if (explicit) return explicit;
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) return labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
  if (fieldTags.has(element.tagName)) {
    const field = element as HTMLInputElement;
    return field.labels?.[0]?.textContent || field.placeholder || field.name;
  }
  return element.textContent ?? '';
}

function available(element: HTMLElement) {
  if (!element.isConnected || !element.closest('main') || element.closest('[hidden],[aria-hidden="true"],[data-assistant-private]')) return false;
  if (element.matches(':disabled,[aria-disabled="true"],[readonly]')) return false;
  if (!element.getClientRects().length || ['hidden', 'collapse'].includes(getComputedStyle(element).visibility)) return false;
  if (element instanceof HTMLInputElement && !['text', 'search', 'number', 'date', 'datetime-local', 'time', 'email', 'tel', 'url', 'checkbox', 'radio'].includes(element.type)) return false;
  const name = [element.id, element.getAttribute('name'), element.getAttribute('autocomplete'), displayName(element)].join(' ');
  if (sensitive.test(name)) return false;
  if (element.closest('form')?.querySelector('input[type="password"],[autocomplete="one-time-code"]')) return false;
  if (element instanceof HTMLAnchorElement && (!['http:', 'https:'].includes(element.protocol) || element.origin !== location.origin)) return false;
  return true;
}

function controls(path: string): PageControl[] {
  if (path.startsWith('/admin/')) return [];
  const counts = new Map<string, number>();
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('main ' + selector.split(',').join(',main ')));
  return nodes.filter(available).flatMap(element => {
    const label = displayName(element)?.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!label) return [];
    const count = (counts.get(label) || 0) + 1;
    counts.set(label, count);
    const toggle = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type);
    return [{ label: count === 1 ? label : label + ' (' + count + ')', element,
      kind: fieldTags.has(element.tagName) && !toggle ? 'field' : element instanceof HTMLAnchorElement ? 'link' : 'button' }];
  });
}

export function pageCommand(input: string, path: string): LocalCommand | undefined {
  const list = /^(?:show|list)(?: me)?(?: the)? (?:page controls|controls on (?:this|the) page)[.!]?$/i.test(input);
  const match = input.match(/^(click|focus)\s+(.+)$/i);
  const set = input.match(/^set field\s+(.+?)\s+to\s+([\s\S]+)$/i);
  if (!list && !match && !set) return;
  const fields = controls(path);
  const name = (set?.[1] || match?.[2] || '').trim().replace(/^["“]|["”]$/g, '');
  const control = fields.find(field => field.label.toLowerCase() === name.toLowerCase());
  const redact = sensitive.test(name);
  const label = list ? 'Show page controls' : set ? 'Fill a page field' : match![1] + ' ' + (redact ? 'private field' : name);
  if (redact) return { label, message: activeTranslator('assistant.pageControls')('enterPrivateInformationDirectlyInTheWorkspace') };
  if (list) {
    if (!fields.length) return { label, message: activeTranslator('assistant.pageControls')('thisPageHasNoControlsAvailableThrough') };
    const lines = fields.slice(0, 60).map(field => '• ' + field.label + ' (' + field.kind + ')');
    return { label, message: activeTranslator('assistant.pageControls')('useClickNameFocusNameOrSet') + '\n\n' + lines.join('\n') };
  }
  if (!control) {
    return { label, message: activeTranslator('assistant.pageControls')('thatControlIsUnavailableHereUseShow') };
  }
  const verb = set ? 'set' : match![1].toLowerCase() === 'focus' ? 'focus' : 'click';
  if (verb === 'set' && control.kind !== 'field') return { label, message: activeTranslator('assistant.pageControls')('useClickToActivateThisControl', { name: control.label }) };
  return {
    label, message: verb === 'set' ? activeTranslator('assistant.pageControls')('reviewTheFieldChangeBeforeApplyingIt') : activeTranslator('assistant.pageControls')('reviewThePageActionBeforeContinuing'),
    action: { control, path, verb, value: set?.[2]?.trim() },
  };
}

export function applyPageAction(action: PageAction, currentPath: string): string {
  const { control, verb } = action;
  const element = control.element;
  if (currentPath !== action.path || currentPath.startsWith('/admin/') || !available(element)) {
    throw new Error(activeTranslator('assistant.pageControls')('thePageHasChangedAskForThe'));
  }
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (verb === 'click') element.click();
  else if (verb === 'focus') element.focus();
  else {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) {
      throw new Error(activeTranslator('assistant.pageControls')('useTheWorkspaceFormToEditThis'));
    }
    const input = action.value ?? '';
    let value = input;
    if (element instanceof HTMLSelectElement) {
      const option = Array.from(element.options).find(o => !o.disabled && (o.text.trim().toLowerCase() === input.toLowerCase() || o.value === input));
      if (!option) throw new Error(activeTranslator('assistant.pageControls')('chooseAListedOptionInTheWorkspace'));
      value = option.value;
    }
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    if (!setter) throw new Error(activeTranslator('assistant.pageControls')('thisControlRequiresDirectInputInThe'));
    element.focus();
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const name = control.label;
  return verb === 'set' ? activeTranslator('assistant.pageControls')('filled', { name }) : verb === 'focus' ? activeTranslator('assistant.pageControls')('focused', { name }) : activeTranslator('assistant.pageControls')('activated', { name });
}
