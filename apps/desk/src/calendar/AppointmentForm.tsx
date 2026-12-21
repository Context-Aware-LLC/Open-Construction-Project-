// Booking or changing one visit. The frame is the review screen's: focus goes
// in, Escape closes, and a refusal shows without losing what was typed.
import { appointmentForm, appointmentOps, apply, customerChoices, jobsOf, type AppointmentEdit, type AppointmentView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EditorForm } from '../review/EditorForm.tsx';
import { useCtx } from '../session.tsx';
import { Field } from '../ui/Field.tsx';
import { Search } from '../ui/Search.tsx';

export function AppointmentForm({ appointment, day, onClose }: { appointment: AppointmentView | null; day: string; onClose: () => void }) {
  const ctx = useCtx();
  const [edit, setEdit] = useState(() => appointmentForm(appointment, day));
  const [text, setText] = useState('');
  const set = (change: Partial<AppointmentEdit>) => setEdit((e) => ({ ...e, ...change }));

  const customers = useQuery({ queryKey: ['customer-choices', text], queryFn: () => customerChoices(ctx(), text) });
  const jobs = useQuery({ queryKey: ['customer-jobs', edit.customerId], queryFn: () => jobsOf(ctx(), edit.customerId), enabled: !!edit.customerId });

  // The visit's own customer and job stay on the list even when the search or
  // the job's status would leave them out.
  const people = [...(customers.data ?? [])];
  if (edit.customerId && !people.some((c) => c.id === edit.customerId)) {
    people.unshift({ id: edit.customerId, name: appointment?.customer.id === edit.customerId ? appointment.customer.name : 'Chosen customer' });
  }
  const jobList = [...(jobs.data ?? [])];
  if (appointment?.job && appointment.customer.id === edit.customerId && !jobList.some((j) => j.id === appointment.job!.id)) jobList.unshift(appointment.job);

  const save = async () => {
    const ops = appointmentOps(appointment, edit);
    if (ops.length) await apply(ctx(), ops);
  };

  return (
    <EditorForm label={appointment ? 'Edit appointment' : 'New appointment'} save={save} onClose={onClose}>
      <div className="fields">
        <Field label="Find a customer">
          <Search label="Find a customer" value={text} onChange={setText} />
        </Field>
        <Field label="Customer">
          <select value={edit.customerId} onChange={(e) => set({ customerId: e.target.value, jobId: '' })}>
            <option value="">Choose a customer</option>
            {people.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Job">
          <select value={edit.jobId} disabled={!edit.customerId} onChange={(e) => set({ jobId: e.target.value })}>
            <option value="">No job yet</option>
            {jobList.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="fields">
        <Field label="Date">
          <input type="date" value={edit.date} onChange={(e) => set({ date: e.target.value })} />
        </Field>
        <Field label="Starts" hint="Leave empty to book the morning or afternoon.">
          <input type="time" value={edit.time} onChange={(e) => set({ time: e.target.value, ...(e.target.value ? {} : { endTime: '' }) })} />
        </Field>
        <Field label="Ends">
          <input type="time" value={edit.endTime} disabled={!edit.time} onChange={(e) => set({ endTime: e.target.value })} />
        </Field>
        {!edit.time && (
          <Field label="Part of the day">
            <select value={edit.half} onChange={(e) => set({ half: e.target.value as AppointmentEdit['half'] })}>
              <option value="morning">Morning</option>
              <option value="afternoon">Afternoon</option>
            </select>
          </Field>
        )}
        <Field label="Kind">
          <select value={edit.kind} onChange={(e) => set({ kind: e.target.value as AppointmentEdit['kind'] })}>
            <option value="work">Work</option>
            <option value="walkthrough">Walkthrough</option>
            <option value="other">Other</option>
          </select>
        </Field>
      </div>
      <Field label="Notes">
        <textarea rows={2} maxLength={5000} value={edit.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
      <Field label="Tasks" hint="One per line.">
        <textarea rows={3} value={edit.tasks.join('\n')} onChange={(e) => set({ tasks: e.target.value.split('\n') })} />
      </Field>
    </EditorForm>
  );
}
