// The lines of a draft: take one off, reword it, add your own, or pull in work
// that wasn't billed yet.
import { addableWork, editDraft, jobChoices, moneyText, type DocLineView, type DocView, type DraftEdit } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { shortDay } from '../format.ts';
import { Problem } from '../problem.tsx';
import { screenHash } from '../server.ts';
import { useCtx } from '../session.tsx';
import { useSave } from '../review/block.tsx';
import { parseSigned, signedText } from './amount.ts';

const FLAG_WORDS = { running: 'still running', long: 'a very long day', no_break: 'a long day with no break', overlap: 'overlaps another punch' } as const;

// One write to the draft, then everything on the page read again.
function useEdit(view: DocView, edit: () => DraftEdit, done?: () => void) {
  const ctx = useCtx();
  return useSave(() => editDraft(ctx(), view.kind, view.id, edit()), done);
}

export function DraftLines({ view }: { view: DocView }) {
  const ctx = useCtx();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="block" aria-label="Lines">
      <div className="block-head">
        <h2>Lines</h2>
      </div>
      {view.lines.length === 0 && <p className="muted">Nothing on this draft yet.</p>}
      <ul className="rows">
        {view.lines.map((line) => (
          <Line key={line.id} view={view} line={line} open={editing === line.id} onOpen={() => setEditing(line.id)} onClose={() => setEditing(null)} />
        ))}
      </ul>
      <div className="actions">
        <AddWork view={view} />
      </div>
      <AddLine view={view} key={`${view.lines.length} ${ctx().company.currency}`} />
    </section>
  );
}

function Line({ view, line, open, onOpen, onClose }: { view: DocView; line: DocLineView; open: boolean; onOpen: () => void; onClose: () => void }) {
  const ctx = useCtx();
  const tz = ctx().company.time_zone;
  const off = useEdit(view, () => ({ removeLineIds: [line.id] }));
  const odd = line.flags.length > 0;
  return (
    <li>
      <div className="row">
        <div className="what">
          <strong>{line.description}</strong>
          <p className="muted">{[line.serviceDate && shortDay(line.serviceDate, tz), line.hours != null && `${line.hours} h`].filter(Boolean).join(' · ')}</p>
          {odd && (
            <p className="reasons">
              {line.flags.map((f) => (
                <span key={f}>{FLAG_WORDS[f]}</span>
              ))}
            </p>
          )}
        </div>
        <span>{moneyText(ctx(), line.amount)}</span>
        <div className="actions">
          <button type="button" aria-expanded={open} aria-label={`Edit: ${line.description}`} onClick={open ? onClose : onOpen}>
            Edit
          </button>
          <button type="button" aria-label={odd ? `Take off to fix: ${line.description}` : `Take off: ${line.description}`} disabled={off.isPending} onClick={() => off.mutate()}>
            {odd ? 'Take off to fix' : 'Take off'}
          </button>
        </div>
      </div>
      {odd && (
        <p className="muted">
          Taking it off puts the time back on the <a href={screenHash('review')}>review page</a>, where you can fix it and bill it again.
        </p>
      )}
      {off.error && <Problem error={off.error} />}
      {open && <LineForm view={view} line={line} onClose={onClose} />}
    </li>
  );
}

function LineForm({ view, line, onClose }: { view: DocView; line: DocLineView; onClose: () => void }) {
  const ctx = useCtx();
  const id = useId();
  const { currency } = ctx().company;
  const custom = line.type === 'custom';
  const [description, setDescription] = useState(line.description);
  const [amount, setAmount] = useState(signedText(line.amount, currency));
  const save = useEdit(
    view,
    () => {
      const next = custom ? parseSigned(amount, currency) : line.amount;
      if (next == null) throw new Error('Enter an amount, with a minus for a discount.');
      return { changeLines: [{ id: line.id, description, ...(custom ? { amount: next } : {}) }] };
    },
    onClose
  );
  return (
    <form
      className="editor"
      aria-label={`Edit line: ${line.description}`}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!save.isPending) save.mutate();
      }}
      onKeyDown={(ev) => ev.key === 'Escape' && !save.isPending && onClose()}
    >
      <div className="fields">
        <div>
          <label htmlFor={`${id}d`}>Words on the invoice</label>
          <input id={`${id}d`} maxLength={500} autoFocus value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {custom ? (
          <div>
            <label htmlFor={`${id}a`}>Amount</label>
            <input id={`${id}a`} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        ) : (
          <p className="muted">This line comes from recorded work, so its amount follows the work.</p>
        )}
      </div>
      {save.error && <Problem error={save.error} />}
      <div className="actions">
        <button className="primary" disabled={save.isPending}>
          Save
        </button>
        <button type="button" disabled={save.isPending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AddLine({ view }: { view: DocView }) {
  const ctx = useCtx();
  const id = useId();
  const { currency } = ctx().company;
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [jobId, setJobId] = useState(view.jobIds[0] ?? '');
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => jobChoices(ctx()), enabled: view.kind === 'report' && open });
  const save = useEdit(
    view,
    () => {
      const value = parseSigned(amount, currency);
      if (!description.trim()) throw new Error('Say what the line is for.');
      if (value == null) throw new Error('Enter an amount, with a minus for a discount.');
      return { addLines: [{ description: description.trim(), amount: value, jobId: view.kind === 'report' ? jobId : undefined }] };
    },
    () => {
      setDescription('');
      setAmount('');
      setOpen(false);
    }
  );
  if (!open) {
    return (
      <div className="actions">
        <button type="button" onClick={() => setOpen(true)}>
          Add your own line
        </button>
      </div>
    );
  }
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!save.isPending) save.mutate();
  };
  return (
    <form className="editor" aria-label="Add a line" noValidate onSubmit={submit} onKeyDown={(ev) => ev.key === 'Escape' && !save.isPending && setOpen(false)}>
      <div className="fields">
        <div>
          <label htmlFor={`${id}d`}>What it’s for</label>
          <input id={`${id}d`} maxLength={500} autoFocus placeholder="Trip charge, discount…" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <label htmlFor={`${id}a`}>Amount</label>
          <input id={`${id}a`} inputMode="decimal" autoComplete="off" placeholder="-25.00 for a discount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        {view.kind === 'report' && (
          <div>
            <label htmlFor={`${id}j`}>Job</label>
            <select id={`${id}j`} value={jobId} onChange={(e) => setJobId(e.target.value)}>
              {(jobs.data ?? []).map((j) => (
                <option key={j.id} value={j.id}>
                  {j.customer ? `${j.name} (${j.customer})` : j.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {save.error && <Problem error={save.error} />}
      <div className="actions">
        <button className="primary" disabled={save.isPending}>
          Add line
        </button>
        <button type="button" disabled={save.isPending} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// What isn't billed yet on this draft's job, one tap each.
function AddWork({ view }: { view: DocView }) {
  const ctx = useCtx();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const work = useQuery({ queryKey: ['addable', view.kind, view.id], queryFn: () => addableWork(ctx(), view.kind, view.id), enabled: open });
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        Add unbilled work
      </button>
      <div id={panel} hidden={!open} style={{ width: '100%' }}>
        {open && work.error && <Problem error={work.error} retry={() => void work.refetch()} />}
        {open && work.data && work.data.length === 0 && <p className="muted">Nothing else to bill on this job.</p>}
        {open && work.data && work.data.length > 0 && (
          <ul className="rows">
            {work.data.map((w) => (
              <Addable key={w.timeId ?? w.expenseId} view={view} item={w} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Addable({ view, item }: { view: DocView; item: { timeId: string | null; expenseId: string | null; description: string; date: string | null; amount: number } }) {
  const ctx = useCtx();
  const what = [item.description, item.date && shortDay(item.date, ctx().company.time_zone)].filter(Boolean).join(', ');
  const add = useEdit(view, () => ({ ...(item.timeId ? { addTimeIds: [item.timeId] } : { addExpenseIds: [item.expenseId!] }) }));
  return (
    <li>
      <div className="row">
        <div className="what">{what}</div>
        <span>{moneyText(ctx(), item.amount)}</span>
        <button type="button" aria-label={`Add: ${what}`} disabled={add.isPending} onClick={() => add.mutate()}>
          Add
        </button>
      </div>
      {add.error && <Problem error={add.error} />}
    </li>
  );
}
