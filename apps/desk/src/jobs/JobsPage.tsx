// Every job, active or archived, newest first, a page at a time.
import { jobList, moneyText, RANK } from '@open-construction/client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Problem } from '../problem.tsx';
import { screenHash } from '../server.ts';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { Search } from '../ui/Search.tsx';
import { JobForm } from './JobForm.tsx';

const TABS = [
  { label: 'Active', status: 'active' },
  { label: 'Archived', status: 'archived' },
] as const;

export function JobsPage() {
  const ctx = useCtx();
  const canChange = RANK[useSession().company.level] >= RANK.paperwork;
  const [text, setText] = useState('');
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [adding, setAdding] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['jobs-list', status, text],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => jobList(ctx(), { text, status, page: pageParam }),
    getNextPageParam: (last, _all, page) => (last.more ? page + 1 : undefined),
  });
  const rows = query.data?.pages.flatMap((p) => p.rows);

  return (
    <Page
      title="Jobs"
      aside={
        canChange && (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            Add job
          </button>
        )
      }
    >
      <div className="tabs" role="group" aria-label="Show">
        {TABS.map((t) => (
          <button key={t.status} type="button" aria-pressed={status === t.status} onClick={() => setStatus(t.status)}>
            {t.label}
          </button>
        ))}
      </div>
      <Search label="Find a job" value={text} onChange={setText} />
      {adding && <JobForm job={null} onSaved={(id) => (location.hash = screenHash(`job/${id}`))} onClose={() => setAdding(false)} />}
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {rows === undefined ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">{text.trim() ? 'No job matches that.' : status === 'active' ? 'No active jobs.' : 'No archived jobs.'}</p>
      ) : (
        <ul className="rows">
          {rows.map((j) => (
            <li key={j.id}>
              <div className="row">
                <div className="what">
                  <a href={screenHash(`job/${j.id}`)}>{j.name}</a>
                  <p className="muted">{[j.customer?.name, j.address].filter(Boolean).join(' · ')}</p>
                </div>
                <span className="muted">{j.unbilled > 0 ? `${moneyText(ctx(), j.unbilled)} unbilled` : ''}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Show more
        </button>
      )}
    </Page>
  );
}
