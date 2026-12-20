// Tonight's review: what needs the owner, the day's work, what is ready to
// bill, and what agents changed.
import { needsYou, today } from '@open-construction/client';
import { addDays } from '@open-construction/domain';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { dayName } from '../format.ts';
import { useCtx } from '../session.tsx';
import { AgentChanges } from './AgentChanges.tsx';
import { DayWork } from './DayWork.tsx';
import { NeedsYou } from './NeedsYou.tsx';
import { ReadyToBill } from './ReadyToBill.tsx';

// The company's today, kept current on a page left open past midnight.
function useToday(): string {
  const ctx = useCtx();
  const [day, setDay] = useState(() => today(ctx()));
  useEffect(() => {
    const check = () => setDay(today(ctx()));
    const timer = setInterval(check, 60_000);
    addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      removeEventListener('focus', check);
    };
  }, [ctx]);
  return day;
}

export function ReviewPage() {
  const ctx = useCtx();
  const now = useToday();
  // null follows today.
  const [picked, setPicked] = useState<string | null>(null);
  const day = picked ?? now;
  const isToday = day === now;
  const go = (days: number) => {
    const next = addDays(day, days);
    setPicked(next >= now ? null : next);
  };
  const needs = useQuery({ queryKey: ['needs'], queryFn: () => needsYou(ctx()) });

  return (
    <div className="review">
      <div className="review-head">
        <h1>{dayName(day)}</h1>
        <div className="actions">
          <button type="button" aria-label="Previous day" onClick={() => go(-1)}>
            ‹
          </button>
          <button type="button" aria-label="Next day" disabled={isToday} onClick={() => go(1)}>
            ›
          </button>
          {!isToday && (
            <button type="button" className="quiet" onClick={() => setPicked(null)}>
              Back to today
            </button>
          )}
        </div>
        {needs.data && <p className="count">Needs you: {needs.data.length}</p>}
      </div>
      <NeedsYou query={needs} />
      <DayWork key={`work ${day}`} day={day} title={isToday ? 'Today' : dayName(day)} />
      <ReadyToBill />
      <AgentChanges key={`changes ${day}`} day={day} title={isToday ? 'Agent changes today' : `Agent changes, ${dayName(day)}`} />
    </div>
  );
}
