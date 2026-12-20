import { useState } from 'react';

// A button for something that changes the books: the first press asks, the
// second does it, and leaving the button takes the question back. No browser
// dialog.
export function ConfirmButton({
  label,
  confirmLabel,
  aria,
  primary,
  disabled,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  // What the button does, for someone who can't see what's around it.
  aria?: string;
  primary?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [sure, setSure] = useState(false);
  return (
    <button
      type="button"
      className={sure || primary ? 'primary' : undefined}
      aria-label={sure ? undefined : aria}
      disabled={disabled}
      onClick={() => {
        if (sure) onConfirm();
        setSure(!sure);
      }}
      onBlur={() => setSure(false)}
    >
      {sure ? confirmLabel : label}
    </button>
  );
}
