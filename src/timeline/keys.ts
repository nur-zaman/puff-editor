// Where a key press lands, for the Episode editor's shortcuts (spec §8). Pure (no DOM types needed).

/** The header menus, the Make short form and the timeline's context menu. */
export const POPUP = '.context-menu, [role="menu"], [role="dialog"]';

interface KeyTarget { tagName: string; isContentEditable?: boolean; closest?: (selector: string) => unknown }

/**
 * 'typing': a text box, select or editable text has focus, so keys are its own;
 * 'popup': focus is inside an open menu or popup form, which handles its own keys (Escape closes it);
 * 'page': the editor's shortcuts apply.
 */
export function keyPlace(target: KeyTarget | null | undefined): 'typing' | 'popup' | 'page' {
  if (!target || typeof target.tagName !== 'string') return 'page';
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return 'typing';
  if (target.closest?.(POPUP)) return 'popup';
  return 'page';
}

export type ClipboardAction = 'copy' | 'cut' | 'paste' | 'duplicate';
interface KeyPress { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * Ctrl (or Cmd) + C, X, V or D on the page: copy, cut, paste or duplicate timeline items. Never in a
 * text box or an open menu or popup form, whose keys are their own; null for any other key.
 */
export function clipboardAction(e: KeyPress, place: ReturnType<typeof keyPlace>): ClipboardAction | null {
  if (place !== 'page' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case 'c': return 'copy';
    case 'x': return 'cut';
    case 'v': return 'paste';
    case 'd': return 'duplicate';
    default: return null;
  }
}
