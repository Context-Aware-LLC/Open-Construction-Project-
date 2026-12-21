// Every expense in a range of company days, oldest first.
import { expensesIn, moneyText, type ExpenseView } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { count } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { ExpenseRow } from '../review/DayWork.tsx';
import { useEditing } from '../review/useEditing.ts';
import { Page } from '../ui/Page.tsx';
import { complete, FilterBar, useFilters } from './Filters.tsx';

export function ExpensesPage() {
  const ctx = useCtx();
  const [filters, setFilters] = useFilters();
  const editing = useEditing<{ id: string; expense: ExpenseView }>((i) => i.id);
  const query = useQuery({
    queryKey: ['expenses', filters.from, filters.to, filters.jobId],
    queryFn: () => expensesIn(ctx(), { from: filters.from, to: filters.to, jobId: filters.jobId || undefined }),
    enabled: complete(filters),
  });
  const rows = query.data && editing.keep(query.data.expenses.map((expense) => ({ id: expense.id, expense })));
  return (
    <Page title="Expenses" aside={query.data && <p className="muted">{`${moneyText(ctx(), query.data.total)} · ${count(query.data.expenses.length, 'expense')}`}</p>}>
      <FilterBar filters={filters} onChange={setFilters} />
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {rows === undefined ? (
        query.isPending && complete(filters) && <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No expenses in that range.</p>
      ) : (
        <ul className="rows">
          {rows.map((i) => (
            <ExpenseRow key={i.id} id={i.id} expense={i.expense} showDay open={editing.isOpen(i)} onOpen={() => editing.open(i)} onClose={editing.close} />
          ))}
        </ul>
      )}
    </Page>
  );
}
