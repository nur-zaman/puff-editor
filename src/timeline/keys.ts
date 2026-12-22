// Where a key press lands, for the Episode editor's shortcuts (spec §8). Pure (no DOM types needed).

/** The header menus, the Make short form and the timeline's context menu. */
export const POPUP = '.context-menu, [role="menu"], [role="dialog"]';

interface KeyTarget { tagName: string; type?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown }

/** Input types with no text to edit, so no text undo of their own (#105). */
const CONTROL_INPUTS = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image']);

export type KeyPlace = 'typing' | 'popup' | 'control' | 'page';

/**
 * 'typing': a text box, textarea or editable text has focus, so every key is its own, Ctrl+Z included;
 * 'popup': focus is inside an open menu or popup form, which handles its own keys (Escape closes it);
 * 'control': a checkbox, radio button, slider, select or other non-text input has focus: the Ctrl
 *   shortcuts (undo, redo, save, loop, clipboard) apply, and so do the plain keys it doesn't use
 *   itself (see controlKeepsKey);
 * 'page': the editor's shortcuts apply.
 */
export function keyPlace(target: KeyTarget | null | undefined): KeyPlace {
  if (!target || typeof target.tagName !== 'string') return 'page';
  const tag = target.tagName;
  const textInput = tag === 'INPUT' && !CONTROL_INPUTS.has((target.type || 'text').toLowerCase());
  if (textInput || tag === 'TEXTAREA' || target.isContentEditable) return 'typing';
  if (target.closest?.(POPUP)) return 'popup';
  if (tag === 'INPUT' || tag === 'SELECT') return 'control';
  return 'page';
}

const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

/**
 * Whether a focused non-text control uses this unmodified key itself, so the editor's shortcut for
 * it doesn't run: a select keeps every key (type-ahead, arrows); a slider its arrows, Home, End and
 * Page keys; a radio button its arrows and Space; a checkbox and the other inputs Space and Enter.
 */
export function controlKeepsKey(target: KeyTarget, key: string): boolean {
  if (target.tagName === 'SELECT') return true;
  const type = (target.type || 'text').toLowerCase();
  if (type === 'range') return [...ARROWS, 'Home', 'End', 'PageUp', 'PageDown'].includes(key);
  if (type === 'radio') return [...ARROWS, ' '].includes(key);
  return key === ' ' || key === 'Enter';
}

export type ClipboardAction = 'copy' | 'cut' | 'paste' | 'duplicate';
interface KeyPress { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * Ctrl (or Cmd) + C, X, V or D on the page or a non-text control: copy, cut, paste or duplicate
 * timeline items. Never in a text box or an open menu or popup form, whose keys are their own; null
 * for any other key.
 */
export function clipboardAction(e: KeyPress, place: KeyPlace): ClipboardAction | null {
  if ((place !== 'page' && place !== 'control') || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case 'c': return 'copy';
    case 'x': return 'cut';
    case 'v': return 'paste';
    case 'd': return 'duplicate';
    default: return null;
  }
}
