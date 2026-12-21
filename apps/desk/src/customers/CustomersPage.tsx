// Everyone the business works for, by name, a page at a time.
import { customerList, moneyText, RANK } from '@open-construction/client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Problem } from '../problem.tsx';
import { screenHash } from '../server.ts';
import { useCtx, useSession } from '../session.tsx';
import { Page } from '../ui/Page.tsx';
import { Search } from '../ui/Search.tsx';
import { CustomerForm } from './CustomerForm.tsx';

export function CustomersPage() {
  const ctx = useCtx();
  const canChange = RANK[useSession().company.level] >= RANK.paperwork;
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['customers', text],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => customerList(ctx(), { text, page: pageParam }),
    getNextPageParam: (last, _all, page) => (last.more ? page + 1 : undefined),
  });
  const rows = query.data?.pages.flatMap((p) => p.rows);

  return (
    <Page
      title="Customers"
      aside={
        canChange && (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            Add customer
          </button>
        )
      }
    >
      <Search label="Find a customer" value={text} onChange={setText} />
      {adding && <CustomerForm customer={null} onSaved={(id) => (location.hash = screenHash(`customer/${id}`))} onClose={() => setAdding(false)} />}
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {rows === undefined ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">{text.trim() ? 'No customer matches that.' : 'No customers yet.'}</p>
      ) : (
        <ul className="rows">
          {rows.map((c) => (
            <li key={c.id}>
              <div className="row">
                <div className="what">
                  <a href={screenHash(`customer/${c.id}`)}>{c.name}</a>
                  <p className="muted">{[c.phone, c.email, c.address].filter(Boolean).join(' · ')}</p>
                </div>
                <span className="muted">
                  {[c.owed > 0 && `owes ${moneyText(ctx(), c.owed)}`, c.unbilled > 0 && `${moneyText(ctx(), c.unbilled)} unbilled`].filter(Boolean).join(' · ')}
                </span>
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
