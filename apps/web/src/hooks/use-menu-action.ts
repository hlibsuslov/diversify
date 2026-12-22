import { useRef } from "react";

/**
 * For a dropdown item that opens a dialog: it waits until the menu has closed and focus is back on the menu's trigger, so that
 * closing the dialog returns the keyboard user to where they came from.
 */
export function useMenuAction() {
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  const choose = (action: () => void) => () => {
    chosen.current = action;
  };
  const afterClose = (event: Event) => {
    const action = chosen.current;
    if (!action) return;
    chosen.current = null;
    event.preventDefault();
    trigger.current?.focus({ preventScroll: true });
    action();
  };
  return { trigger, choose, afterClose };
}
