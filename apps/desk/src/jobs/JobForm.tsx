// Adding or changing a job. The frame is the review screen's: focus goes in,
// Escape closes, and a refusal shows without losing what was typed.
import { apply, customerChoices, jobForm, jobOps, type JobEdit, type JobView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EditorForm } from '../review/EditorForm.tsx';
import { useCtx, useSession } from '../session.tsx';
import { Field } from '../ui/Field.tsx';
import { Search } from '../ui/Search.tsx';

export function JobForm({ job, onSaved, onClose }: { job: JobView | null; onSaved?: (id: string) => void; onClose: () => void }) {
  const ctx = useCtx();
  const { company } = useSession();
  const [edit, setEdit] = useState(() => jobForm(job, company));
  const [text, setText] = useState('');
  const set = (change: Partial<JobEdit>) => setEdit((e) => ({ ...e, ...change }));
  const customers = useQuery({ queryKey: ['customer-choices', text], queryFn: () => customerChoices(ctx(), text) });

  // The job's own customer stays on the list even when the search leaves it out.
  const people = [...(customers.data ?? [])];
  if (edit.customerId && !people.some((c) => c.id === edit.customerId)) {
    people.unshift({ id: edit.customerId, name: job?.customer?.id === edit.customerId ? job.customer.name : 'Chosen customer' });
  }

  const save = async () => {
    const ops = jobOps(job, edit, company);
    if (ops.length) await apply(ctx(), ops);
    const created = ops[0]?.op === 'insert' ? (ops[0].rows[0]!.id as string) : null;
    if (created) onSaved?.(created);
  };

  return (
    <EditorForm label={job ? 'Edit job' : 'New job'} save={save} onClose={onClose}>
      <div className="fields">
        <Field label="Name">
          <input value={edit.name} maxLength={200} readOnly={job?.system} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Address">
          <input value={edit.address} maxLength={500} onChange={(e) => set({ address: e.target.value })} />
        </Field>
      </div>
      <div className="fields">
        <Field label="Find a customer">
          <Search label="Find a customer" value={text} onChange={setText} />
        </Field>
        <Field label="Customer">
          <select value={edit.customerId} onChange={(e) => set({ customerId: e.target.value })}>
            <option value="">No customer</option>
            {people.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="fields">
        <Field label="Hourly rate" hint="Leave empty to use the customer’s or company’s rate. 0 is free work.">
          <input inputMode="decimal" value={edit.hourlyRate} onChange={(e) => set({ hourlyRate: e.target.value })} />
        </Field>
        <Field label="Document language">
          <select value={edit.documentLanguage} onChange={(e) => set({ documentLanguage: e.target.value as JobEdit['documentLanguage'] })}>
            <option value="">Customer’s or company’s</option>
            <option value="en">English</option>
            <option value="es">Spanish</option>
          </select>
        </Field>
      </div>
      <div className="fields">
        <label className="check">
          <input type="checkbox" checked={edit.autoClockIn} onChange={(e) => set({ autoClockIn: e.target.checked })} />
          Clock in automatically at the job
        </label>
        <label className="check">
          <input type="checkbox" checked={edit.autoClockOut} onChange={(e) => set({ autoClockOut: e.target.checked })} />
          Clock out automatically when leaving
        </label>
      </div>
    </EditorForm>
  );
}
