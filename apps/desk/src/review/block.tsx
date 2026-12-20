// What the four blocks share: their frame, and how a write behaves.
import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { Problem } from '../problem.tsx';

export type Heading = RefObject<HTMLHeadingElement | null>;

// One section with its own query: while it loads or fails, the others carry on.
export function Block<T>({
  title,
  aside,
  query,
  heading,
  children,
}: {
  title: string;
  aside?: ReactNode;
  query: UseQueryResult<T>;
  heading: Heading;
  children: (data: T) => ReactNode;
}) {
  const id = useId();
  return (
    <section className="block" aria-labelledby={id}>
      <div className="block-head">
        <h2 id={id} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {query.data !== undefined && aside}
      </div>
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {query.data !== undefined ? children(query.data) : query.isPending && <p className="muted">Loading…</p>}
    </section>
  );
}

// A write, then every block read again: one save can change all four. It
// stays pending until they have, so a button can't be pressed for a row that
// is about to go. A refusal refreshes nothing, so nothing typed is lost.
export function useSave<V = void>(work: (variables: V) => Promise<unknown>, done?: () => void) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: async (variables: V) => {
      await work(variables);
      await queries.invalidateQueries();
    },
    onSuccess: done,
  });
}

// When a row goes, so does the button that was pressed. Keyboard focus moves
// to the block's heading instead of the top of the page.
export function useHeading(): { heading: Heading; settle: () => void } {
  const heading = useRef<HTMLHeadingElement>(null);
  const settle = () =>
    setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) heading.current?.focus();
    });
  return { heading, settle };
}
