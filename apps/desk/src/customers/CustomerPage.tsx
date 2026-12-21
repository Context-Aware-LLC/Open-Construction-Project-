// One customer: their details, jobs, coming visits and what they owe.
import { apply, archiveJobsOps, moneyText, removeOps, RANK, Refusal, customerView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmButton } from '../billing/ConfirmButton.tsx';
import { dayName } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { screenHash } from '../server.ts';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { CustomerForm } from './CustomerForm.tsx';

// "8:30 AM" from "08:30".
function clock(t: string): string {
  const h = Number(t.slice(0, 2));
  return `${h % 12 || 12}:${t.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}

export function CustomerPage({ id }: { id: string }) {
  const ctx = useCtx();
  const canChange = RANK[useSession().company.level] >= RANK.paperwork;
  const [editing, setEditing] = useState(false);
  const query = useQuery({ queryKey: ['customer', id], queryFn: () => customerView(ctx(), id) });
  const remove = useSave(() => apply(ctx(), removeOps('customers', id)), () => (location.hash = screenHash('customers')));
  const archive = useSave(() => apply(ctx(), archiveJobsOps(query.data!, ctx().now)));
  const c = query.data;

  if (!c) {
    return (
      <Page title="Customer">
        {query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <p className="muted">Loading…</p>}
      </Page>
    );
  }
  const inUse = remove.error instanceof Refusal && remove.error.code === 'in_use';
  const active = c.jobs.some((j) => j.status === 'active');

  return (
    <Page
      title={c.name}
      aside={
        canChange && (
          <div className="actions">
            <button type="button" onClick={() => setEditing(true)}>
              Edit
            </button>
            <ConfirmButton
              label="Delete"
              confirmLabel="Sure? Press again to delete"
              aria={`Delete ${c.name}`}
              disabled={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
          </div>
        )
      }
    >
      {editing && <CustomerForm customer={c} onClose={() => setEditing(false)} />}
      {remove.error && <Problem error={remove.error} />}
      {inUse && (
        <p>
          {c.name} can’t be deleted while their jobs and records stay.{' '}
          {active && (
            <ConfirmButton label="Archive jobs" confirmLabel="Sure? Press again to archive" disabled={archive.isPending} onConfirm={() => archive.mutate()} />
          )}
        </p>
      )}
      {archive.error && <Problem error={archive.error} />}

      <section className="block" aria-label="Details">
        {[c.phone, c.email, c.address].filter(Boolean).map((line, i) => (
          <p key={`${i} ${line}`}>{line}</p>
        ))}
        {c.hourlyRate != null && <p className="muted">{`Rate ${moneyText(ctx(), c.hourlyRate)} an hour`}</p>}
        {c.notes && <p>{c.notes}</p>}
        <p>{`Owes ${moneyText(ctx(), c.owed)}`}</p>
        <p>{`Unbilled ${moneyText(ctx(), c.unbilled)}`}</p>
      </section>

      <section className="block" aria-label="Jobs">
        <h2>Jobs</h2>
        {c.jobs.length === 0 ? (
          <p className="muted">No jobs yet.</p>
        ) : (
          <ul className="rows">
            {c.jobs.map((j) => (
              <li key={j.id}>
                <div className="row">
                  <a href={screenHash(`job/${j.id}`)}>{j.name}</a>
                  <span className="muted">{[j.status === 'archived' && 'Archived', j.rate != null && `${moneyText(ctx(), j.rate)} an hour`].filter(Boolean).join(' · ')}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-label="Coming visits">
        <h2>Coming visits</h2>
        {c.upcoming.length === 0 ? (
          <p className="muted">None booked.</p>
        ) : (
          <ul className="rows">
            {c.upcoming.map((a) => (
              <li key={a.id}>
                <div className="row">
                  <span>{`${dayName(a.date)}, ${a.time ? clock(a.time) : a.half === 'morning' ? 'morning' : 'afternoon'}`}</span>
                  {a.job && <span className="muted">{a.job.name}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-label="Unpaid invoices">
        <h2>Unpaid invoices</h2>
        {c.unpaid.length === 0 ? (
          <p className="muted">Nothing owed.</p>
        ) : (
          <ul className="rows">
            {c.unpaid.map((i) => (
              <li key={i.id}>
                <div className="row">
                  <a href={screenHash(`invoice/${i.id}`)}>{i.number ? `Invoice ${i.number}` : 'Invoice'}</a>
                  <span>{moneyText(ctx(), i.total)}</span>
                  {i.dueDate && <span className="muted">{`due ${dayName(i.dueDate)}`}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
