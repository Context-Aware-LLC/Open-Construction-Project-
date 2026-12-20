import { confirmPunch, finishAttention, moneyText, setDelivered, setJobRate, type NeedsItem, type Reason } from '@open-construction/client';
import { parseAmount } from '@open-construction/domain';
import type { UseQueryResult } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { clock, shortDay, span } from '../format.ts';
import { Problem } from '../problem.tsx';
import { screenHash } from '../server.ts';
import { useCtx } from '../session.tsx';
import { Block, useHeading, useSave } from './block.tsx';
import { ExpenseEditor } from './ExpenseEditor.tsx';
import { PunchEditor } from './PunchEditor.tsx';
import { useEditing } from './useEditing.ts';
import { Who } from './Who.tsx';

type PunchItem = Extract<NeedsItem, { kind: 'punch' }>;
const keyOf = (i: NeedsItem) => (i.kind === 'punch' ? i.punch.id : i.kind === 'expense' ? i.expense.id : i.kind === 'attention' || i.kind === 'unsent' ? i.id : i.jobId);

export function NeedsYou({ query }: { query: UseQueryResult<NeedsItem[]> }) {
  const { heading, settle } = useHeading();
  const editing = useEditing<NeedsItem>(keyOf);
  const close = () => {
    editing.close();
    settle();
  };
  return (
    <Block title="Needs you" query={query} heading={heading}>
      {(items) => {
        const rows = editing.keep(items);
        if (!rows.length) return <p className="muted">Nothing needs you tonight.</p>;
        return (
          <ul className="rows">
            {rows.map((i) => {
              if (i.kind === 'attention') return <Notice key={i.id} item={i} settle={settle} />;
              if (i.kind === 'rate') return <Rate key={i.jobId} item={i} settle={settle} />;
              if (i.kind === 'unsent') return <Unsent key={i.id} item={i} settle={settle} />;
              if (i.kind === 'expense') return <StrayExpense key={i.expense.id} item={i} open={editing.isOpen(i)} onFix={() => editing.open(i)} onClose={close} />;
              return <OddPunch key={i.punch.id} item={i} open={editing.isOpen(i)} onFix={() => editing.open(i)} onClose={close} settle={settle} />;
            })}
          </ul>
        );
      }}
    </Block>
  );
}

function OddPunch({ item, open, onFix, onClose, settle }: { item: PunchItem; open: boolean; onFix: () => void; onClose: () => void; settle: () => void }) {
  const ctx = useCtx();
  const tz = ctx().company.time_zone;
  const { punch } = item;
  const right = useSave(() => confirmPunch(ctx(), item), settle);
  const why = (r: Reason): string => {
    switch (r) {
      case 'auto_clock_out':
        return `clocked out by phone ${clock(punch.endAt!, tz)}`;
      case 'running':
        return `still running since ${shortDay(punch.startAt, tz)}`;
      case 'long':
        return `${punch.hours} h`;
      case 'no_break':
        return `${punch.hours} h, no break`;
      case 'overlap':
        return 'overlaps another punch';
      case 'no_job':
        return 'no job';
    }
  };
  const what = `${punch.jobName}, ${shortDay(punch.startAt, tz)}`;
  return (
    <li>
      <div className="row">
        <div className="what">
          <Who name={punch.jobName} also={[punch.customer, punch.worker]} />
          <p className="reasons">
            {item.reasons.map((r) => (
              <span key={r}>{why(r)}</span>
            ))}
          </p>
          <p className="muted">
            {shortDay(punch.startAt, tz)}, {span(punch.startAt, punch.endAt, tz)}
          </p>
        </div>
        <div className="actions">
          {item.canConfirm && (
            <button type="button" className="primary" aria-label={`Right: ${what}`} disabled={right.isPending || open} onClick={() => right.mutate()}>
              Right
            </button>
          )}
          <button type="button" aria-label={`Fix: ${what}`} aria-expanded={open} data-edit={punch.id} disabled={right.isPending} onClick={open ? onClose : onFix}>
            Fix
          </button>
        </div>
      </div>
      {right.error && <Problem error={right.error} />}
      {open && <PunchEditor punch={punch} onClose={onClose} />}
    </li>
  );
}

// An expense in the "no job" bucket: only a job can bill it.
function StrayExpense({ item, open, onFix, onClose }: { item: Extract<NeedsItem, { kind: 'expense' }>; open: boolean; onFix: () => void; onClose: () => void }) {
  const ctx = useCtx();
  const { expense } = item;
  const name = expense.merchant ?? expense.description ?? 'Expense';
  const day = shortDay(expense.spentAt, ctx().company.time_zone);
  return (
    <li>
      <div className="row">
        <div className="what">
          <Who name={name} />
          <p className="reasons">{moneyText(ctx(), expense.amount)}, no job</p>
          <p className="muted">{day}</p>
        </div>
        <div className="actions">
          <button type="button" aria-label={`Fix: ${name}, ${day}`} aria-expanded={open} data-edit={expense.id} onClick={open ? onClose : onFix}>
            Fix
          </button>
        </div>
      </div>
      {open && <ExpenseEditor expense={expense} onClose={onClose} />}
    </li>
  );
}

// The item's body is written to agents ("ask whether…"), so only the title
// shows here.
function Notice({ item, settle }: { item: Extract<NeedsItem, { kind: 'attention' }>; settle: () => void }) {
  const ctx = useCtx();
  const done = useSave(() => finishAttention(ctx(), item.id), settle);
  return (
    <li>
      <div className="row">
        <div className="what">
          <strong>{item.title}</strong>
        </div>
        <div className="actions">
          <button type="button" aria-label={`Done: ${item.title}`} disabled={done.isPending} onClick={() => done.mutate()}>
            Done
          </button>
        </div>
      </div>
      {done.error && <Problem error={done.error} />}
    </li>
  );
}

function Rate({ item, settle }: { item: Extract<NeedsItem, { kind: 'rate' }>; settle: () => void }) {
  const ctx = useCtx();
  const id = useId();
  const [text, setText] = useState('');
  const save = useSave(async () => {
    const rate = parseAmount(text, ctx().company.currency);
    if (!rate) throw new Error('Enter a rate above zero.');
    await setJobRate(ctx(), item.jobId, rate);
  }, settle);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };
  return (
    <li>
      <div className="row">
        <div className="what">
          <strong>{item.jobName}</strong>
          <p className="reasons">
            <span>{item.hours} h with no hourly rate</span>
          </p>
        </div>
        <form className="actions" onSubmit={submit}>
          <label htmlFor={id} className="inline">
            Hourly rate<span className="sr"> for {item.jobName}</span>
          </label>
          <input id={id} className="short" inputMode="decimal" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
          <button disabled={save.isPending || !text.trim()}>Set rate</button>
        </form>
      </div>
      {save.error && <Problem error={save.error} />}
    </li>
  );
}

// Issued, and nothing says it reached the customer.
function Unsent({ item, settle }: { item: Extract<NeedsItem, { kind: 'unsent' }>; settle: () => void }) {
  const ctx = useCtx();
  const sent = useSave(() => setDelivered(ctx(), item.docKind, item.id, true), settle);
  return (
    <li>
      <div className="row">
        <div className="what">
          <a href={screenHash(`${item.docKind}/${item.id}`)}>
            <strong>{item.title}</strong>
          </a>
          <p className="reasons">
            <span>issued, not sent to the customer</span>
          </p>
          <p className="muted">{moneyText(ctx(), item.total)}</p>
        </div>
        <div className="actions">
          <button type="button" className="primary" aria-label={`Mark sent: ${item.title}`} disabled={sent.isPending} onClick={() => sent.mutate()}>
            Mark sent
          </button>
        </div>
      </div>
      {sent.error && <Problem error={sent.error} />}
    </li>
  );
}
