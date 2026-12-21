// Everything changed in a range of company days, by anyone, newest first.
import { changeRequests, changeSources, dayAfter, dayStart, today } from '@open-construction/client';
import { addDays } from '@open-construction/domain';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { count } from '../format.ts';
import { Problem } from '../problem.tsx';
import { Request } from '../review/Request.tsx';
import { useCtx } from '../session.tsx';
import { DateRange } from '../ui/DateRange.tsx';
import { Field } from '../ui/Field.tsx';
import { Page } from '../ui/Page.tsx';

export function ActivityPage() {
  const ctx = useCtx();
  const [range, setRange] = useState(() => {
    const to = today(ctx());
    return { from: addDays(to, -6), to };
  });
  const [by, setBy] = useState('');
  const sources = useQuery({ queryKey: ['change-sources'], queryFn: () => changeSources(ctx()) });
  const complete = !!range.from && !!range.to && range.from <= range.to;
  const query = useQuery({
    queryKey: ['activity', range.from, range.to, by],
    queryFn: () => {
      const c = ctx();
      return changeRequests(c, { from: dayStart(c, range.from), to: dayStart(c, dayAfter(range.to)), agentsOnly: false, by: by || undefined });
    },
    enabled: complete,
  });
  return (
    <Page title="Activity" aside={query.data && <p className="muted">{count(query.data.length, 'change')}</p>}>
      <div className="range">
        <DateRange from={range.from} to={range.to} onChange={setRange} />
        <Field label="Made by">
          <select value={by} onChange={(e) => setBy(e.target.value)}>
            <option value="">Everyone</option>
            {sources.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {query.data === undefined ? (
        query.isPending && complete && <p className="muted">Loading…</p>
      ) : query.data.length === 0 ? (
        <p className="muted">No changes in that range.</p>
      ) : (
        <ul className="rows">
          {query.data.map((r) => (
            <Request key={r.request} request={r} showDay />
          ))}
        </ul>
      )}
    </Page>
  );
}
