// Every punch in a range of company days, oldest first.
import { punchesIn } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { count } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { PunchRow } from '../review/DayWork.tsx';
import { useEditing } from '../review/useEditing.ts';
import { Page } from '../ui/Page.tsx';
import { complete, FilterBar, useFilters } from './Filters.tsx';

export function TimePage() {
  const ctx = useCtx();
  const [filters, setFilters] = useFilters();
  const editing = useEditing<{ id: string; punch: Awaited<ReturnType<typeof punchesIn>>['punches'][number] }>((i) => i.id);
  const query = useQuery({
    queryKey: ['time', filters.from, filters.to, filters.jobId],
    queryFn: () => punchesIn(ctx(), { from: filters.from, to: filters.to, jobId: filters.jobId || undefined }),
    enabled: complete(filters),
  });
  const rows = query.data && editing.keep(query.data.punches.map((punch) => ({ id: punch.id, punch })));
  return (
    <Page title="Time" aside={query.data && <p className="muted">{`${query.data.hours} h · ${count(query.data.punches.length, 'entry', 'entries')}`}</p>}>
      <FilterBar filters={filters} onChange={setFilters} />
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {rows === undefined ? (
        query.isPending && complete(filters) && <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No time in that range.</p>
      ) : (
        <ul className="rows">
          {rows.map((i) => (
            <PunchRow key={i.id} id={i.id} punch={i.punch} showDay open={editing.isOpen(i)} onOpen={() => editing.open(i)} onClose={editing.close} />
          ))}
        </ul>
      )}
    </Page>
  );
}
