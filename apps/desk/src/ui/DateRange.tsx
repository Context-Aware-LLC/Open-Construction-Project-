import { Field } from './Field.tsx';

// Two calendar dates, YYYY-MM-DD.
export function DateRange({ from, to, onChange }: { from: string; to: string; onChange(r: { from: string; to: string }): void }) {
  return (
    <div className="range">
      <Field label="From">
        <input type="date" value={from} max={to || undefined} onChange={(e) => onChange({ from: e.target.value, to })} />
      </Field>
      <Field label="To">
        <input type="date" value={to} min={from || undefined} onChange={(e) => onChange({ from, to: e.target.value })} />
      </Field>
    </div>
  );
}
