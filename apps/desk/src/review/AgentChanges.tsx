import { changeRequests, dayAfter, dayStart } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useCtx } from '../session.tsx';
import { Block, useHeading } from './block.tsx';
import { Request } from './Request.tsx';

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
