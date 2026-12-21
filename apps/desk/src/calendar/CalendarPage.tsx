// The week's calendar: a column per day, Monday first, with the visits booked.
import { cancelOps, apply, today, weekOf, RANK, type AppointmentView } from '@open-construction/client';
import { addDays } from '@open-construction/domain';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmButton } from '../billing/ConfirmButton.tsx';
import { dayName } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { AppointmentForm } from './AppointmentForm.tsx';

// "8:30 AM" from "08:30".
function clock(t: string): string {
  const h = Number(t.slice(0, 2));
  return `${h % 12 || 12}:${t.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}

function when(a: AppointmentView): string {
  if (!a.time) return a.half === 'morning' ? 'Morning' : 'Afternoon';
  return a.endTime ? `${clock(a.time)} to ${clock(a.endTime)}` : clock(a.time);
}

type Editing = { appointment: AppointmentView | null; day: string };

export function CalendarPage() {
  const ctx = useCtx();
  const canChange = RANK[useSession().company.level] >= RANK.paperwork;
  const now = today(ctx());
  // null follows today.
  const [picked, setPicked] = useState<string | null>(null);
  const anyDay = picked ?? now;
  const [cancelled, setCancelled] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const week = useQuery({ queryKey: ['week', anyDay, cancelled], queryFn: () => weekOf(ctx(), anyDay, { cancelled }) });
  const cancel = useSave((a: AppointmentView) => apply(ctx(), cancelOps(a)));

  const move = (days: number) => setPicked(addDays(anyDay, days));
  const days = week.data?.days;

  return (
    <Page
      title="Calendar"
      aside={
        <div className="actions">
          <button type="button" aria-label="Previous week" onClick={() => move(-7)}>
            ‹
          </button>
          <button type="button" aria-label="Next week" onClick={() => move(7)}>
            ›
          </button>
          <button type="button" className="quiet" onClick={() => setPicked(null)}>
            This week
          </button>
          <label className="check">
            <input type="checkbox" checked={cancelled} onChange={(e) => setCancelled(e.target.checked)} />
            Show cancelled
          </label>
        </div>
      }
    >
      {days && <p className="muted">{`${dayName(days[0]!)} to ${dayName(days[6]!)}`}</p>}
      {editing && (
        <AppointmentForm key={editing.appointment?.id ?? `new ${editing.day}`} appointment={editing.appointment} day={editing.day} onClose={() => setEditing(null)} />
      )}
      {cancel.error && <Problem error={cancel.error} />}
      {week.error && <Problem error={week.error} retry={() => void week.refetch()} />}
      {week.isPending && <p className="muted">Loading…</p>}
      {week.data && (
        <ol className="week" aria-label="Week">
          {week.data.days.map((day) => {
            const visits = week.data.appointments.filter((a) => a.date === day);
            const label = dayName(day);
            return (
              <li key={day} className="day" aria-current={day === now ? 'date' : undefined}>
                <div className="day-head">
                  <h2>{label}</h2>
                  {day === now && <span className="today">Today</span>}
                </div>
                {visits.length > 0 && (
                  <ul className="visits">
                    {visits.map((a) => (
                      <li key={a.id} className={a.status === 'cancelled' ? 'visit cancelled' : 'visit'}>
                        <strong>{when(a)}</strong>
                        <span>{a.customer.name}</span>
                        {a.job && <span className="muted">{a.job.name}</span>}
                        {a.status === 'cancelled' && <span className="muted">Cancelled</span>}
                        {a.source === 'web' && <span className="muted">Booked online</span>}
                        {canChange && a.status === 'booked' && (
                          <span className="actions">
                            <button type="button" data-edit={a.id} aria-label={`Edit ${a.customer.name} on ${label}`} onClick={() => setEditing({ appointment: a, day })}>
                              Edit
                            </button>
                            <ConfirmButton
                              label="Cancel"
                              confirmLabel="Sure? Press again"
                              aria={`Cancel ${a.customer.name} on ${label}`}
                              disabled={cancel.isPending}
                              onConfirm={() => cancel.mutate(a)}
                            />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {canChange && (
                  <button type="button" className="quiet" aria-label={`Add on ${label}`} onClick={() => setEditing({ appointment: null, day })}>
                    Add
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Page>
  );
}
