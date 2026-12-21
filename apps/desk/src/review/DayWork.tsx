import { dayWork, moneyText, type ExpenseView, type PunchFlag, type PunchView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { clock, count, moment, shortDay, span } from '../format.ts';
import { useCtx } from '../session.tsx';
import { Block, useHeading } from './block.tsx';
import { ExpenseEditor } from './ExpenseEditor.tsx';
import { PunchEditor } from './PunchEditor.tsx';
import { useEditing } from './useEditing.ts';
import { Who } from './Who.tsx';

type Item = { kind: 'punch'; id: string; punch: PunchView } | { kind: 'expense'; id: string; expense: ExpenseView };

export function DayWork({ day, title }: { day: string; title: string }) {
  const ctx = useCtx();
  const { heading, settle } = useHeading();
  const editing = useEditing<Item>((i) => i.id);
  const query = useQuery({ queryKey: ['day', day], queryFn: () => dayWork(ctx(), day) });
  const d = query.data;
  const sums = d && [`${d.hours} h`, count(d.jobs, 'job'), `${moneyText(ctx(), d.spent)} expenses`].join(' · ');
  const close = () => {
    editing.close();
    settle();
  };

  return (
    <Block title={title} aside={<p className="muted">{sums}</p>} query={query} heading={heading}>
      {({ punches, expenses }) => {
        const rows = editing.keep([
          ...punches.map((punch): Item => ({ kind: 'punch', id: punch.id, punch })),
          ...expenses.map((expense): Item => ({ kind: 'expense', id: expense.id, expense })),
        ]);
        if (!rows.length) return <p className="muted">No work recorded.</p>;
        return (
          <ul className="rows">
            {rows.map((i) => {
              const row = { id: i.id, open: editing.isOpen(i), onOpen: () => editing.open(i), onClose: close };
              return i.kind === 'punch' ? <PunchRow key={i.id} punch={i.punch} {...row} /> : <ExpenseRow key={i.id} expense={i.expense} {...row} />;
            })}
          </ul>
        );
      }}
    </Block>
  );
}

export interface RowProps {
  id: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}

const BILLED = { billed: 'On an invoice or report', paid: 'Paid' };

function WorkRow({
  id,
  open,
  onOpen,
  onClose,
  name,
  billing,
  editor,
  children,
}: RowProps & { name: string; billing: PunchView['billing']; editor: ReactNode; children: ReactNode }) {
  return (
    <li>
      <div className="row">
        <div className="what">{children}</div>
        {billing === 'unbilled' ? (
          <button type="button" aria-label={`Edit ${name}`} aria-expanded={open} data-edit={id} onClick={open ? onClose : onOpen}>
            Edit
          </button>
        ) : (
          <span className="muted">{BILLED[billing]}</span>
        )}
      </div>
      {open && editor}
    </li>
  );
}

const FLAGS: Record<PunchFlag, (p: PunchView) => string> = {
  running: () => 'still running from an earlier day',
  long: (p) => `${p.hours} h`,
  no_break: (p) => `${p.hours} h, no break`,
  overlap: () => 'overlaps another punch',
};

// `showDay` is for lists that span days; `flags` are the questions about it.
export function PunchRow({ punch, showDay, ...row }: RowProps & { punch: PunchView & { flags?: PunchFlag[] }; showDay?: boolean }) {
  const tz = useCtx()().company.time_zone;
  return (
    <WorkRow {...row} name={`${punch.jobName}, ${(showDay ? moment : clock)(punch.startAt, tz)}`} billing={punch.billing} editor={<PunchEditor punch={punch} onClose={row.onClose} />}>
      <Who name={punch.jobName} also={[punch.customer, punch.worker]} />
      <p>
        {showDay && `${shortDay(punch.startAt, tz)}, `}
        {span(punch.startAt, punch.endAt, tz)} · {punch.hours} h{punch.breaks.length > 0 && ` · ${count(punch.breaks.length, 'break')}`}
      </p>
      {!!punch.flags?.length && (
        <p className="reasons">
          {punch.flags.map((f) => (
            <span key={f}>{FLAGS[f](punch)}</span>
          ))}
        </p>
      )}
      {punch.notes && <p className="muted">{punch.notes}</p>}
    </WorkRow>
  );
}

export function ExpenseRow({ expense, showDay, ...row }: RowProps & { expense: ExpenseView; showDay?: boolean }) {
  const tz = useCtx()().company.time_zone;
  const ctx = useCtx();
  const name = expense.merchant ?? expense.description ?? 'Expense';
  return (
    <WorkRow {...row} name={name} billing={expense.billing} editor={<ExpenseEditor expense={expense} onClose={row.onClose} />}>
      <Who name={name} also={[expense.jobName]} />
      <p>{showDay ? `${shortDay(expense.spentAt, tz)}, ` : ''}{moneyText(ctx(), expense.amount)}</p>
      {expense.merchant && expense.description && <p className="muted">{expense.description}</p>}
    </WorkRow>
  );
}
