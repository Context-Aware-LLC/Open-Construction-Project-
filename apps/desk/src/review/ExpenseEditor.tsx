import { apply, expenseForm, expenseOps, type ExpenseEdit, type ExpenseView } from '@open-construction/client';
import { useId, useState } from 'react';
import { Receipt } from '../ledger/Receipt.tsx';
import { useCtx } from '../session.tsx';
import { EditorForm, JobPicker } from './EditorForm.tsx';

export function ExpenseEditor({ expense, onClose }: { expense: ExpenseView; onClose: () => void }) {
  const ctx = useCtx();
  const id = useId();
  const { company } = ctx();
  const [edit, setEdit] = useState(() => expenseForm(expense, company));
  const set = (change: Partial<ExpenseEdit>) => setEdit((e) => ({ ...e, ...change }));

  const save = async () => {
    const ops = expenseOps(expense, edit, company);
    if (ops.length) await apply(ctx(), ops);
  };

  return (
    <EditorForm label={`Edit expense on ${expense.jobName}`} save={save} onClose={onClose}>
      <div className="with-receipt">
        <div className="fields">
          <div>
            <label htmlFor={`${id}amount`}>Amount</label>
            <input id={`${id}amount`} inputMode="decimal" autoComplete="off" value={edit.amount} onChange={(e) => set({ amount: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}merchant`}>Bought from</label>
            <input id={`${id}merchant`} maxLength={200} value={edit.merchant} onChange={(e) => set({ merchant: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}date`}>Date</label>
            <input id={`${id}date`} type="date" value={edit.date} onChange={(e) => set({ date: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}job`}>Job</label>
            <JobPicker id={`${id}job`} value={edit.jobId} current={{ id: expense.jobId, name: expense.jobName }} onChange={(jobId) => set({ jobId })} />
          </div>
        </div>
        {expense.receiptPath && <Receipt path={expense.receiptPath} />}
      </div>
      <div>
        <label htmlFor={`${id}description`}>What it was</label>
        <textarea id={`${id}description`} rows={2} maxLength={2000} value={edit.description} onChange={(e) => set({ description: e.target.value })} />
      </div>
    </EditorForm>
  );
}
