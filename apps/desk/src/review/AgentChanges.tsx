import { changeRequests, dayAfter, dayStart, undo, type ChangeRequest } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { clock } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { Block, useHeading, useSave } from './block.tsx';
import { changeLines, changeTitle } from './changeText.ts';

// An import can be hundreds of rows; undo covers them all either way.
const SHOWN = 20;

export function AgentChanges({ day, title }: { day: string; title: string }) {
  const ctx = useCtx();
  const { heading } = useHeading();
  const [open, setOpen] = useState(false);
  const id = useId();
  const query = useQuery({
    queryKey: ['changes', day],
    queryFn: () => {
      const c = ctx();
      return changeRequests(c, { from: dayStart(c, day), to: dayStart(c, dayAfter(day)), agentsOnly: true });
    },
  });
  const aside = (
    <>
      <span className="total">{query.data?.filter((r) => !r.undone).length}</span>
      {!!query.data?.length && (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'See'}
        </button>
      )}
    </>
  );
  return (
    <Block title={title} aside={aside} query={query} heading={heading}>
      {(requests) =>
        !requests.length ? (
          <p className="muted">No changes by agents.</p>
        ) : (
          <ul className="rows" id={id} hidden={!open}>
            {open && requests.map((r) => <Request key={r.request} request={r} />)}
          </ul>
        )
      }
    </Block>
  );
}

function Request({ request }: { request: ChangeRequest }) {
  const ctx = useCtx();
  const [sure, setSure] = useState(false);
  const undoing = useSave(() => undo(ctx(), request.undoId));
  const at = clock(request.at, ctx().company.time_zone);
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
