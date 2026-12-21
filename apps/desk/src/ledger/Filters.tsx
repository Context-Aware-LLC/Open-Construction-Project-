// What both ledgers share: the last seven company days by default, and the
// range and job that narrow them.
import { jobChoices, today } from '@open-construction/client';
import { addDays } from '@open-construction/domain';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useCtx } from '../session.tsx';
import { DateRange } from '../ui/DateRange.tsx';
import { Field } from '../ui/Field.tsx';

export interface Filters {
  from: string;
  to: string;
  jobId: string;
}

export function useFilters(): [Filters, (f: Filters) => void] {
  const ctx = useCtx();
  return useState<Filters>(() => {
    const to = today(ctx());
    return { from: addDays(to, -6), to, jobId: '' };
  });
}

export function FilterBar({ filters, onChange }: { filters: Filters; onChange: (f: Filters) => void }) {
  const ctx = useCtx();
  const { data: jobs = [] } = useQuery({ queryKey: ['jobs'], queryFn: () => jobChoices(ctx()) });
  return (
    <div className="range">
      <DateRange from={filters.from} to={filters.to} onChange={(r) => onChange({ ...filters, ...r })} />
      <Field label="Job">
        <select value={filters.jobId} onChange={(e) => onChange({ ...filters, jobId: e.target.value })}>
          <option value="">All jobs</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.customer ? `${j.name} (${j.customer})` : j.name}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

// A range someone is still typing has no first or last day yet.
export const complete = (f: Filters) => !!f.from && !!f.to && f.from <= f.to;
