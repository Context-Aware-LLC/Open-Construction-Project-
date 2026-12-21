import type { ReactNode } from 'react';

// The one <h1> of a screen, with room beside it for its main action.
export function Page({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="page">
      <div className="page-head">
        <h1>{title}</h1>
        {aside}
      </div>
      {children}
    </section>
  );
}
