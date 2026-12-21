// A job's to-do list: add, tick, rename and remove, then one save.
import { apply, taskOps, type JobView } from '@open-construction/client';
import { useState } from 'react';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { useCtx } from '../session.tsx';

interface Draft {
  id?: string;
  // Only for rows the owner added, which have no id yet.
  key: string;
  text: string;
  done: boolean;
  categoryId: string | null;
}

let added = 0;

export function Tasks({ job, canChange }: { job: JobView; canChange: boolean }) {
  const ctx = useCtx();
  const [rows, setRows] = useState<Draft[]>(() => job.tasks.map((t) => ({ id: t.id, key: t.id, text: t.text, done: t.done, categoryId: t.categoryId })));
  const [next, setNext] = useState('');
  const hours = new Map(job.tasks.map((t) => [t.id, t.hours]));
  const change = (key: string, set: Partial<Draft>) => setRows((r) => r.map((t) => (t.key === key ? { ...t, ...set } : t)));
  const add = () => {
    const text = next.trim();
    if (!text) return;
    setRows((r) => [...r, { key: `new ${++added}`, text, done: false, categoryId: null }]);
    setNext('');
  };
  const save = useSave(() => {
    const pending = next.trim();
    const all = pending ? [...rows, { key: 'pending', text: pending, done: false, categoryId: null }] : rows;
    const ops = taskOps(job, all.map(({ id, text, done, categoryId }) => ({ id, text, done, categoryId })));
    return ops.length ? apply(ctx(), ops) : Promise.resolve();
  });

  return (
    <form
      className="tasks"
      aria-label="Tasks"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        if (canChange && !save.isPending) save.mutate();
      }}
    >
      {rows.length === 0 && <p className="muted">No tasks yet.</p>}
      {rows.length > 0 && (
        <ul className="rows">
          {rows.map((t, i) => (
            <li key={t.key}>
              <div className="row">
                <input type="checkbox" aria-label={`Done: ${t.text}`} checked={t.done} disabled={!canChange} onChange={(e) => change(t.key, { done: e.target.checked })} />
                <input className="grow" aria-label={`Task ${i + 1}`} value={t.text} maxLength={500} readOnly={!canChange} onChange={(e) => change(t.key, { text: e.target.value })} />
                <span className="muted">{t.id ? `${hours.get(t.id) ?? 0} h` : ''}</span>
                {canChange && (
                  <button type="button" className="quiet" aria-label={`Remove ${t.text}`} onClick={() => setRows((r) => r.filter((x) => x.key !== t.key))}>
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <div className="row">
          <input
            className="grow"
            aria-label="New task"
            value={next}
            maxLength={500}
            onChange={(e) => setNext(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          <button type="button" onClick={add}>
            Add task
          </button>
        </div>
      )}
      {save.error && <Problem error={save.error} />}
      {canChange && (
        <div className="actions">
          <button className="primary" disabled={save.isPending}>
            Save tasks
          </button>
        </div>
      )}
    </form>
  );
}
