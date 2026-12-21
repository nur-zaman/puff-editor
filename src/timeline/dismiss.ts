// Header menus and popup forms close on Escape and on a press outside them, like the context menu.
import { useEffect, useRef, type RefObject } from 'react';

/**
 * While `open`, a pointer press outside `root` (the toggle button and its popup) or Escape calls
 * `close`. Escape is the menu's alone (the editor doesn't also clear marks or the selection), and it
 * returns the focus to the toggle button when the focus was inside.
 */
export function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) latest.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const inside = !!root.current?.contains(document.activeElement);
      latest.current();
      if (inside) root.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, [open, root]);
}
