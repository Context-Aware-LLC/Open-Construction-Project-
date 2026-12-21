// The business's details, rates and payment wording. Each section saves on
// its own button; a refusal shows the database's reason and keeps what was typed.
import { businessForm, businessPatch, saveBusiness, type BusinessEdit, type Row } from '@open-construction/client';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { useCtx, useSession } from '../session.tsx';
import { Field } from '../ui/Field.tsx';

// A titled form with its own Save, which stays off while nothing has changed.
export function Section({ title, dirty, save, children }: { title: string; dirty: boolean; save: () => Promise<unknown>; children: ReactNode }) {
  const id = useId();
  const saving = useSave(save);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (dirty && !saving.isPending) saving.mutate();
  };
  return (
    <section className="settings" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <form aria-label={title} noValidate onSubmit={submit}>
        {children}
        {saving.error && <Problem error={saving.error} />}
        <div className="actions">
          <button className="primary" disabled={!dirty || saving.isPending}>
            Save
          </button>
          {saving.isSuccess && !dirty && <span role="status">Saved</span>}
        </div>
      </form>
    </section>
  );
}

type Key = keyof BusinessEdit;

// One section's share of the company form: it changes and saves only its own fields.
function useBusinessSection(business: Row, keys: Key[]) {
  const ctx = useCtx();
  const { company } = useSession();
  const [edit, setEdit] = useState(() => businessForm(business));
  const set = (change: Partial<BusinessEdit>) => setEdit((e) => ({ ...e, ...change }));
  const patch = () => {
    const was = businessForm(business);
    const mine = Object.fromEntries(keys.map((k) => [k, edit[k]]));
    return businessPatch(business, { ...was, ...mine }, company);
  };
  const dirty = (() => {
    try {
      return Object.keys(patch()).length > 0;
    } catch {
      // Something typed that will be refused is still a change to save.
      return true;
    }
  })();
  return { edit, set, dirty, save: () => saveBusiness(ctx(), patch()) };
}

export function BusinessSection({ business }: { business: Row }) {
  const s = useBusinessSection(business, ['name', 'phone', 'email', 'address', 'licenseNumber']);
  return (
    <Section title="Business" dirty={s.dirty} save={s.save}>
      <div className="fields">
        <Field label="Name">
          <input value={s.edit.name} maxLength={200} onChange={(e) => s.set({ name: e.target.value })} />
        </Field>
        <Field label="Phone">
          <input type="tel" value={s.edit.phone} maxLength={40} onChange={(e) => s.set({ phone: e.target.value })} />
        </Field>
        <Field label="Email">
          <input type="email" value={s.edit.email} maxLength={200} onChange={(e) => s.set({ email: e.target.value })} />
        </Field>
        <Field label="Address">
          <input value={s.edit.address} maxLength={500} onChange={(e) => s.set({ address: e.target.value })} />
        </Field>
        <Field label="License number">
          <input value={s.edit.licenseNumber} maxLength={100} onChange={(e) => s.set({ licenseNumber: e.target.value })} />
        </Field>
      </div>
    </Section>
  );
}

export function RatesSection({ business }: { business: Row }) {
  const s = useBusinessSection(business, ['defaultRate', 'taxLabel', 'taxRate', 'termsDays']);
  return (
    <Section title="Rates and tax" dirty={s.dirty} save={s.save}>
      <div className="fields">
        <Field label="Hourly rate" hint="Used when neither the job nor the customer has one.">
          <input inputMode="decimal" value={s.edit.defaultRate} onChange={(e) => s.set({ defaultRate: e.target.value })} />
        </Field>
        <Field label="Tax label" hint="Like Sales tax. Leave empty for none.">
          <input value={s.edit.taxLabel} maxLength={40} onChange={(e) => s.set({ taxLabel: e.target.value })} />
        </Field>
        <Field label="Tax rate (%)">
          <input inputMode="decimal" value={s.edit.taxRate} onChange={(e) => s.set({ taxRate: e.target.value })} />
        </Field>
        <Field label="Payment terms (days)" hint="How long after issuing an invoice is due.">
          <input inputMode="numeric" value={s.edit.termsDays} onChange={(e) => s.set({ termsDays: e.target.value })} />
        </Field>
      </div>
      <p className="muted">
        Currency: {business.currency} · Time zone: {business.time_zone}. Set when the server was installed; changing them would reprice past records.
      </p>
    </Section>
  );
}

export function PaymentSection({ business }: { business: Row }) {
  const s = useBusinessSection(business, ['paymentMethods', 'invoiceNotes']);
  return (
    <Section title="Payment" dirty={s.dirty} save={s.save}>
      <Field label="Ways to pay" hint="One per line, up to 10. Each prints on invoices.">
        <textarea rows={4} value={s.edit.paymentMethods.join('\n')} onChange={(e) => s.set({ paymentMethods: e.target.value.split('\n') })} />
      </Field>
      <Field label="Invoice notes" hint="Printed on every invoice.">
        <textarea rows={3} maxLength={2000} value={s.edit.invoiceNotes} onChange={(e) => s.set({ invoiceNotes: e.target.value })} />
      </Field>
    </Section>
  );
}
