import { apply, newId, punchForm, punchOps, type PunchEdit, type PunchView } from '@open-construction/client';
import { useId, useState } from 'react';
import { useCtx } from '../session.tsx';
import { EditorForm, JobPicker } from './EditorForm.tsx';

type BreakEdit = PunchEdit['breaks'][number];

// Where a new break starts out: noon for half an hour when that is inside the
// punch, else at the start with no length, for the owner to set.
function newBreak(edit: PunchEdit): BreakEdit {
  const day = edit.start.slice(0, 10);
  const lunch = { start: `${day}T12:00`, end: `${day}T12:30` };
  return day && edit.start <= lunch.start && (!edit.end || lunch.end <= edit.end) ? { id: newId(), ...lunch } : { id: newId(), start: edit.start, end: edit.start };
}

export function PunchEditor({ punch, onClose }: { punch: PunchView; onClose: () => void }) {
  const ctx = useCtx();
  const id = useId();
  const tz = ctx().company.time_zone;
  const [edit, setEdit] = useState(() => punchForm(punch, tz));
  const set = (change: Partial<PunchEdit>) => setEdit((e) => ({ ...e, ...change }));
  const setBreak = (i: number, change: Partial<BreakEdit>) => setEdit((e) => ({ ...e, breaks: e.breaks.map((b, n) => (n === i ? { ...b, ...change } : b)) }));

  const save = async () => {
    const ops = punchOps(punch, edit, tz);
    if (ops.length) await apply(ctx(), ops);
  };

  return (
    <EditorForm label={`Edit time on ${punch.jobName}`} save={save} onClose={onClose}>
      <div className="fields">
        <div>
          <label htmlFor={`${id}job`}>Job</label>
          <JobPicker id={`${id}job`} value={edit.jobId} current={{ id: punch.jobId, name: punch.jobName }} onChange={(jobId) => set({ jobId })} />
        </div>
        <div>
          <label htmlFor={`${id}start`}>Start</label>
          <input id={`${id}start`} type="datetime-local" value={edit.start} onChange={(e) => set({ start: e.target.value })} />
        </div>
        <div>
          <label htmlFor={`${id}end`}>End</label>
          <input id={`${id}end`} type="datetime-local" value={edit.end} onChange={(e) => set({ end: e.target.value })} />
        </div>
      </div>
      {edit.breaks.map((b, i) => (
        <div className="fields break" key={b.id ?? `new ${i}`}>
          <div>
            <label htmlFor={`${id}b${i}s`}>Break {i + 1} start</label>
            <input id={`${id}b${i}s`} type="datetime-local" value={b.start} onChange={(e) => setBreak(i, { start: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}b${i}e`}>Break {i + 1} end</label>
            <input id={`${id}b${i}e`} type="datetime-local" value={b.end} onChange={(e) => setBreak(i, { end: e.target.value })} />
          </div>
          <button type="button" className="quiet" aria-label={`Remove break ${i + 1}`} onClick={() => set({ breaks: edit.breaks.filter((_, n) => n !== i) })}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => set({ breaks: [...edit.breaks, newBreak(edit)] })}>
        Add a break
      </button>
      <div>
        <label htmlFor={`${id}notes`}>Notes</label>
        <textarea id={`${id}notes`} rows={2} maxLength={5000} value={edit.notes} onChange={(e) => set({ notes: e.target.value })} />
      </div>
    </EditorForm>
  );
}
