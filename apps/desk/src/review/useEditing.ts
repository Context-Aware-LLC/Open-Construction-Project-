import { useState } from 'react';

// The one row of a list being edited, as it was when the editor opened. A
// refresh may change the row or take it off the list (an agent billed it);
// what is being typed stays until it is saved or cancelled.
export function useEditing<T>(keyOf: (item: T) => string) {
  const [item, setItem] = useState<T | null>(null);
  return {
    isOpen: (i: T) => item != null && keyOf(i) === keyOf(item),
    open: (i: T) => setItem(i),
    close: () => {
      const key = item && keyOf(item);
      setItem(null);
      // Back to the button that opened it, if its row is still there.
      setTimeout(() => {
        if (key) document.querySelector<HTMLElement>(`[data-edit="${key}"]`)?.focus();
      });
    },
    // The list to show, with the open row as it was opened.
    keep: (items: T[]): T[] => {
      if (!item) return items;
      const key = keyOf(item);
      return items.some((i) => keyOf(i) === key) ? items.map((i) => (keyOf(i) === key ? item : i)) : [item, ...items];
    },
  };
}
