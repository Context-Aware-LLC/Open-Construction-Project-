import type { ReactNode } from 'react';

// A label tied to its control: the control is inside the label.
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="field">
      <label>
        <span>{label}</span>
        {children}
      </label>
      {hint && <small className="hint">{hint}</small>}
    </div>
  );
}
