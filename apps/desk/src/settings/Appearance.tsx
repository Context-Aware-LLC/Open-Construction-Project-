// How invoices and reports look. Saving rewrites the `branding` value with
// the keys edited here and keeps every other key in it.
import { appearanceForm, appearanceValue, loadSettings, logoFromFile, saveAppearance, type Appearance } from '@open-construction/client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { Field } from '../ui/Field.tsx';
import { Section } from './Business.tsx';

export function AppearanceSection({ values }: { values: Record<string, unknown> }) {
  const ctx = useCtx();
  const was = appearanceForm(values);
  const [edit, setEdit] = useState<Appearance>(was);
  const set = (change: Partial<Appearance>) => setEdit((e) => ({ ...e, ...change }));
  const dirty = JSON.stringify({ ...edit, accentColor: edit.accentColor.trim().toLowerCase() }) !== JSON.stringify(was);
  const pick = useMutation({
    mutationFn: (f: File) => logoFromFile(f),
    onSuccess: (logoDataUri) => set({ logoDataUri }),
  });

  // Read again just before writing, so keys the phone saved meanwhile are kept.
  const save = async () => {
    const fresh = await loadSettings(ctx());
    await saveAppearance(ctx(), appearanceValue(fresh.values, edit));
  };

  return (
    <Section title="Invoice appearance" dirty={dirty} save={save}>
      <p className="muted">Invoices already issued keep the look they were first printed with.</p>
      <div className="logo">
        {edit.logoDataUri ? <img src={edit.logoDataUri} alt="Logo preview" /> : <p className="muted">No logo.</p>}
        <Field label="Logo" hint="A PNG or JPEG; larger pictures are made smaller.">
          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              if (chosen) pick.mutate(chosen);
              // So choosing the same file again still counts.
              e.target.value = '';
            }}
          />
        </Field>
        {edit.logoDataUri && (
          <button type="button" onClick={() => set({ logoDataUri: null })}>
            Remove logo
          </button>
        )}
      </div>
      {pick.error && <Problem error={pick.error} />}
      <div className="fields">
        <Field label="Logo position">
          <select value={edit.logoPlacement} onChange={(e) => set({ logoPlacement: e.target.value as Appearance['logoPlacement'] })}>
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
          </select>
        </Field>
        <Field label="Accent color">
          <input type="color" value={edit.accentColor} onChange={(e) => set({ accentColor: e.target.value })} />
        </Field>
        <Field label="Font">
          <select value={edit.fontFamily} onChange={(e) => set({ fontFamily: e.target.value as Appearance['fontFamily'] })}>
            <option value="sans">Sans-serif</option>
            <option value="serif">Serif</option>
            <option value="mono">Monospace</option>
          </select>
        </Field>
        <Field label="Document title" hint="Printed at the top, like INVOICE. Empty prints none.">
          <input value={edit.documentTitle} maxLength={24} onChange={(e) => set({ documentTitle: e.target.value })} />
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={edit.showStatusBadge} onChange={(e) => set({ showStatusBadge: e.target.checked })} />
        <span>Show the status (paid, unpaid) on invoices</span>
      </label>
    </Section>
  );
}
