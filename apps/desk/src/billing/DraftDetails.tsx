// What a draft says besides its lines: a note, when it's due, whether it
// shows how to pay, and which job photos go on it.
import { editDraft, jobPhotos, type DocView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { moment } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { useSave } from '../review/block.tsx';

export function DraftDetails({ view }: { view: DocView }) {
  const ctx = useCtx();
  const id = useId();
  const [notes, setNotes] = useState(view.notes ?? '');
  const [due, setDue] = useState(view.dueDate ?? '');
  const [pay, setPay] = useState(view.showPaymentMethods);
  const [photos, setPhotos] = useState(view.photoPaths);
  const library = useQuery({ queryKey: ['photos', ...view.jobIds], queryFn: () => jobPhotos(ctx(), view.jobIds) });
  // What the draft shows that the job's library no longer has (deleted since).
  const known = new Set((library.data ?? []).map((p) => p.path));
  const gone = photos.filter((p) => library.data && !known.has(p));
  const save = useSave(() =>
    editDraft(ctx(), view.kind, view.id, {
      notes: notes.trim() || null,
      ...(view.kind === 'invoice' ? { dueDate: due || null, showPaymentMethods: pay } : {}),
      photoPaths: photos.filter((p) => !gone.includes(p)),
    })
  );
  const tz = ctx().company.time_zone;
  return (
    <section className="block" aria-label="Details">
      <div className="block-head">
        <h2>Details</h2>
      </div>
      <form
        className="editor"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <div>
          <label htmlFor={`${id}n`}>Note to the customer</label>
          <textarea id={`${id}n`} rows={3} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {view.kind === 'invoice' && (
          <div className="fields">
            <div>
              <label htmlFor={`${id}d`}>Due date</label>
              <input id={`${id}d`} type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              <p className="muted">Left empty, it follows your payment terms when you issue it.</p>
            </div>
            <div>
              {view.paymentMethods.length ? (
                <label className="check">
                  <input type="checkbox" checked={pay} onChange={(e) => setPay(e.target.checked)} />
                  Show how to pay
                </label>
              ) : (
                <p className="muted">No payment methods are set up, so there is nothing to show on how to pay.</p>
              )}
            </div>
          </div>
        )}
        {(library.data?.length ?? 0) > 0 && (
          <fieldset>
            <legend>Photos on the page</legend>
            <ul className="photos">
              {library.data!.map((p) => (
                <li key={p.path}>
                  <label className="check">
                    <input type="checkbox" checked={photos.includes(p.path)} onChange={(e) => setPhotos(e.target.checked ? [...photos, p.path] : photos.filter((x) => x !== p.path))} />
                    Photo from {moment(p.at, tz)}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
        {gone.length > 0 && <p className="muted">{gone.length} chosen photo{gone.length === 1 ? ' is' : 's are'} no longer on the job and will be left out.</p>}
        {save.error && <Problem error={save.error} />}
        <div className="actions">
          <button className="primary" disabled={save.isPending}>
            Save details
          </button>
        </div>
      </form>
    </section>
  );
}
