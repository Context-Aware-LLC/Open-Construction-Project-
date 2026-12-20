// The frame of both editors: focus goes in when it opens, Escape closes it,
// and a refusal shows without losing what was typed.
import { jobChoices } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { useSave } from './block.tsx';

export function EditorForm({ label, save, onClose, children }: { label: string; save: () => Promise<unknown>; onClose: () => void; children: ReactNode }) {
  const form = useRef<HTMLFormElement>(null);
  const saving = useSave(save, onClose);
  useEffect(() => form.current?.querySelector<HTMLElement>('select, input, textarea')?.focus(), []);
  return (
    <form
      ref={form}
      className="editor"
      aria-label={label}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!saving.isPending) saving.mutate();
      }}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !saving.isPending) onClose();
      }}
    >
      {children}
      {saving.error && <Problem error={saving.error} />}
      <div className="actions">
        <button className="primary" disabled={saving.isPending}>
          Save
        </button>
        <button type="button" disabled={saving.isPending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function JobPicker({ id, value, current, onChange }: { id: string; value: string; current: { id: string; name: string }; onChange: (jobId: string) => void }) {
  const ctx = useCtx();
  const { data: jobs = [] } = useQuery({ queryKey: ['jobs'], queryFn: () => jobChoices(ctx()) });
  // The record's own job first when the list lacks it: archived, or "no job".
  const all = jobs.some((j) => j.id === current.id) ? jobs : [{ ...current, customer: null }, ...jobs];
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {all.map((j) => (
        <option key={j.id} value={j.id}>
          {j.customer ? `${j.name} (${j.customer})` : j.name}
        </option>
      ))}
    </select>
  );
}
