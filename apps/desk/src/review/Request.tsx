import { undo, type ChangeRequest } from '@open-construction/client';
import { useState } from 'react';
import { clock, moment } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { useSave } from './block.tsx';
import { changeLines, changeTitle } from './changeText.ts';

// An import can be hundreds of rows; undo covers them all either way.
const SHOWN = 20;

// `showDay` when the list spans days, so a time isn't all it says.
export function Request({ request, showDay }: { request: ChangeRequest; showDay?: boolean }) {
  const ctx = useCtx();
  const [sure, setSure] = useState(false);
  const undoing = useSave(() => undo(ctx(), request.undoId));
  const at = (showDay ? moment : clock)(request.at, ctx().company.time_zone);
  const more = request.changes.length - SHOWN;
  return (
    <li>
      <div className="row">
        <div className="what">
          <p className="muted">
            {at} · {request.by}
          </p>
          <ul className="changes">
            {request.changes.slice(0, SHOWN).map((c) => (
              <li key={c.eventId}>
                <p>{changeTitle(c)}</p>
                {changeLines(ctx(), c).map((line) => (
                  <p className="muted" key={line}>
                    {line}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          {more > 0 && <p className="muted">and {more} more</p>}
        </div>
        {request.undone ? (
          <span className="muted">Undone</span>
        ) : (
          <button
            type="button"
            className={sure ? 'primary' : undefined}
            aria-label={sure ? undefined : `Undo what ${request.by} did at ${at}`}
            disabled={undoing.isPending}
            // Second press confirms; no browser dialog.
            onClick={() => {
              if (sure) undoing.mutate();
              setSure(!sure);
            }}
            onBlur={() => setSure(false)}
          >
            {sure ? 'Press again to undo' : 'Undo'}
          </button>
        )}
      </div>
      {undoing.error && <Problem error={undoing.error} />}
    </li>
  );
}
