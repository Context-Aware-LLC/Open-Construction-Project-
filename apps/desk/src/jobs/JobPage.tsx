// One job: its details, tasks with hours, time, expenses, documents and photos.
import { apply, archiveOps, jobView, moneyText, removeOps, RANK, Refusal, type ExpenseView, type PunchView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmButton } from '../billing/ConfirmButton.tsx';
import { dayName } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { ExpenseRow, PunchRow } from '../review/DayWork.tsx';
import { useEditing } from '../review/useEditing.ts';
import { screenHash } from '../server.ts';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { JobForm } from './JobForm.tsx';
import { Photos } from './Photos.tsx';
import { Tasks } from './Tasks.tsx';

export function JobPage({ id }: { id: string }) {
  const ctx = useCtx();
  const canChange = RANK[useSession().company.level] >= RANK.paperwork;
  const [editing, setEditing] = useState(false);
  const punches = useEditing<PunchView>((i) => i.id);
  const expenses = useEditing<ExpenseView>((i) => i.id);
  const query = useQuery({ queryKey: ['job', id], queryFn: () => jobView(ctx(), id) });
  const j = query.data;
  const remove = useSave(() => apply(ctx(), removeOps('jobs', j!)), () => (location.hash = screenHash('jobs')));
  const archive = useSave((archived: boolean) => apply(ctx(), archiveOps(j!, archived, ctx().now)));

  if (!j) {
    return (
      <Page title="Job">
        {query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <p className="muted">Loading…</p>}
      </Page>
    );
  }
  const tz = ctx().company.time_zone;
  const archived = j.status === 'archived';
  const kept = remove.error instanceof Refusal && (remove.error.code === 'in_use' || remove.error.code === 'billing_locked');
  const tasksKey = JSON.stringify(j.tasks.map((t) => [t.id, t.text, t.done, t.categoryId]));

  return (
    <Page
      title={j.name}
      aside={
        canChange &&
        !j.system && (
          <div className="actions">
            <button type="button" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" disabled={archive.isPending} onClick={() => archive.mutate(!archived)}>
              {archived ? 'Unarchive' : 'Archive'}
            </button>
            <ConfirmButton label="Delete" confirmLabel="Sure? Press again to delete" aria={`Delete ${j.name}`} disabled={remove.isPending} onConfirm={() => remove.mutate()} />
          </div>
        )
      }
    >
      {editing && <JobForm job={j} onClose={() => setEditing(false)} />}
      {remove.error && <Problem error={remove.error} />}
      {kept && !archived && (
        <p>
          {j.name} can’t be deleted while its records stay. Archive it to take it off the list.{' '}
          <ConfirmButton label="Archive job" confirmLabel="Sure? Press again to archive" disabled={archive.isPending} onConfirm={() => archive.mutate(true)} />
        </p>
      )}
      {archive.error && <Problem error={archive.error} />}

      <section className="block" aria-label="Details">
        {archived && <p className="muted">Archived</p>}
        {j.customer && (
          <p>
            <a href={screenHash(`customer/${j.customer.id}`)}>{j.customer.name}</a>
          </p>
        )}
        {j.address && <p>{j.address}</p>}
        {j.rate != null && <p className="muted">{`Rate ${moneyText(ctx(), j.rate)} an hour`}</p>}
        <p>{`${j.totalHours} h in all`}</p>
        <p>{`Unbilled ${moneyText(ctx(), j.unbilled)}`}</p>
      </section>

      <section className="block" aria-label="Tasks">
        <h2>Tasks</h2>
        <Tasks key={tasksKey} job={j} canChange={canChange} />
      </section>

      <section className="block" aria-label="Time">
        <h2>Time</h2>
        {j.punches.length === 0 ? (
          <p className="muted">No time recorded.</p>
        ) : (
          <ul className="rows">
            {punches.keep(j.punches).map((punch) => (
              <PunchRow key={punch.id} punch={punch} id={punch.id} open={punches.isOpen(punch)} onOpen={() => punches.open(punch)} onClose={punches.close} />
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-label="Expenses">
        <h2>Expenses</h2>
        {j.expenses.length === 0 ? (
          <p className="muted">No expenses.</p>
        ) : (
          <ul className="rows">
            {expenses.keep(j.expenses).map((expense) => (
              <ExpenseRow key={expense.id} expense={expense} id={expense.id} open={expenses.isOpen(expense)} onOpen={() => expenses.open(expense)} onClose={expenses.close} />
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-label="Documents">
        <h2>Invoices and reports</h2>
        {j.documents.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <ul className="rows">
            {j.documents.map((d) => (
              <li key={`${d.kind} ${d.id}`}>
                <div className="row">
                  <a href={screenHash(`${d.kind}/${d.id}`)}>{d.kind === 'invoice' ? (d.number ? `Invoice ${d.number}` : 'Invoice') : `Report ${d.title}`}</a>
                  <span className="muted">{d.state}</span>
                  <span>{moneyText(ctx(), d.total)}</span>
                  {d.dueDate && <span className="muted">{`due ${dayName(d.dueDate)}`}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-label="Photos">
        <h2>Photos</h2>
        <Photos photos={j.photos} />
      </section>
    </Page>
  );
}
