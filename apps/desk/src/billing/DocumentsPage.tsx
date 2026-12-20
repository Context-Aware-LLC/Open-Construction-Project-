// Every invoice and work report, by where it stands.
import { listDocuments, moneyText, type DocListItem, type DocState } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { dayName, shortDay } from '../format.ts';
import { Problem } from '../problem.tsx';
import { screenHash } from '../server.ts';
import { useCtx } from '../session.tsx';

const TABS: { state: DocState | null; label: string }[] = [
  { state: null, label: 'All' },
  { state: 'draft', label: 'Drafts' },
  { state: 'issued', label: 'Issued' },
  { state: 'paid', label: 'Paid' },
  { state: 'void', label: 'Void' },
];

export const STATE_WORDS: Record<DocState, string> = { draft: 'Draft', issued: 'Issued', paid: 'Paid', void: 'Void' };

export function DocumentsPage() {
  const ctx = useCtx();
  const [state, setState] = useState<DocState | null>(null);
  const query = useQuery({ queryKey: ['documents', state], queryFn: () => listDocuments(ctx(), state ? { state } : {}) });
  return (
    <div className="review">
      <div className="review-head">
        <h1>Invoices and reports</h1>
      </div>
      <div className="tabs" role="group" aria-label="Show">
        {TABS.map((t) => (
          <button key={t.label} type="button" aria-pressed={state === t.state} onClick={() => setState(t.state)}>
            {t.label}
          </button>
        ))}
      </div>
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {query.data === undefined ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : query.data.length === 0 ? (
        <p className="muted">{state ? `No ${TABS.find((t) => t.state === state)!.label.toLowerCase()} yet.` : 'Nothing yet. Draft an invoice from the review page.'}</p>
      ) : (
        <ul className="rows">
          {query.data.map((d) => (
            <Item key={d.id} item={d} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function docName(d: Pick<DocListItem, 'kind' | 'number' | 'state'>): string {
  if (d.kind === 'report') return 'Work report';
  return d.number ? `Invoice ${d.number}` : 'Invoice';
}

function Item({ item }: { item: DocListItem }) {
  const ctx = useCtx();
  const tz = ctx().company.time_zone;
  return (
    <li>
      <div className="row">
        <div className="what">
          <a href={screenHash(`${item.kind}/${item.id}`)}>
            <strong>{docName(item)}</strong>
            {item.title && `, ${item.title}`}
          </a>
          <p className="muted">
            {[item.customer, STATE_WORDS[item.state], item.issuedAt && shortDay(item.issuedAt, tz), item.dueDate && item.state === 'issued' && `due ${dayName(item.dueDate)}`].filter(Boolean).join(' · ')}
          </p>
          {(item.unsent || item.overdue) && (
            <p className="reasons">
              {item.unsent && <span>not sent to the customer</span>}
              {item.overdue && <span>overdue</span>}
            </p>
          )}
        </div>
        <span>{moneyText(ctx(), item.total)}</span>
      </div>
    </li>
  );
}
