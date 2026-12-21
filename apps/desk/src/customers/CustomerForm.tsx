// Adding or changing a customer. The frame is the review screen's: focus goes
// in, Escape closes, and a refusal shows without losing what was typed.
import { apply, customerForm, customerOps, type CustomerEdit, type CustomerView } from '@open-construction/client';
import { useState } from 'react';
import { EditorForm } from '../review/EditorForm.tsx';
import { useCtx, useSession } from '../session.tsx';
import { Field } from '../ui/Field.tsx';

export function CustomerForm({ customer, onSaved, onClose }: { customer: CustomerView | null; onSaved?: (id: string) => void; onClose: () => void }) {
  const ctx = useCtx();
  const { company } = useSession();
  const [edit, setEdit] = useState(() => customerForm(customer, company));
  const set = (change: Partial<CustomerEdit>) => setEdit((e) => ({ ...e, ...change }));

  const save = async () => {
    const ops = customerOps(customer, edit, company);
    if (ops.length) await apply(ctx(), ops);
    // A new customer's id was made with the write.
    const created = ops[0]?.op === 'insert' ? (ops[0].rows[0]!.id as string) : null;
    if (created) onSaved?.(created);
  };

  return (
    <EditorForm label={customer ? 'Edit customer' : 'New customer'} save={save} onClose={onClose}>
      <div className="fields">
        <Field label="Name">
          <input value={edit.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Phone">
          <input type="tel" value={edit.phone} maxLength={40} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="Email">
          <input type="email" value={edit.email} maxLength={200} onChange={(e) => set({ email: e.target.value })} />
        </Field>
        <Field label="Address">
          <input value={edit.address} maxLength={500} onChange={(e) => set({ address: e.target.value })} />
        </Field>
      </div>
      <div className="fields">
        <Field label="Hourly rate" hint="Leave empty to use the company’s rate.">
          <input inputMode="decimal" value={edit.hourlyRate} onChange={(e) => set({ hourlyRate: e.target.value })} />
        </Field>
        <Field label="Language">
          <select value={edit.language} onChange={(e) => set({ language: e.target.value as CustomerEdit['language'] })}>
            <option value="">Company default</option>
            <option value="en">English</option>
            <option value="es">Spanish</option>
          </select>
        </Field>
      </div>
      <Field label="Notes">
        <textarea rows={3} maxLength={5000} value={edit.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </EditorForm>
  );
}
