import { createInvoiceDraft, moneyText, readyToBill, type Unbilled } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { Block, useHeading, useSave } from './block.tsx';
import { Who } from './Who.tsx';

export function ReadyToBill() {
  const ctx = useCtx();
  const { heading, settle } = useHeading();
  const query = useQuery({ queryKey: ['ready'], queryFn: () => readyToBill(ctx()) });
  return (
    <Block title="Ready to bill" query={query} heading={heading}>
      {({ jobs, drafts }) =>
        jobs.length + drafts.length === 0 ? (
          <p className="muted">Nothing to bill.</p>
        ) : (
          <ul className="rows">
            {jobs.map((j) => (
              <JobRow key={j.job_id} job={j} settle={settle} />
            ))}
            {drafts.map((d) => (
              <li key={d.id}>
                <div className="row">
                  <p className="what">
                    {d.kind === 'invoice' ? 'Invoice draft' : 'Report draft'}
                    {d.title && `, ${d.title}`}
                  </p>
                  <span>{moneyText(ctx(), d.total)}</span>
                </div>
              </li>
            ))}
          </ul>
        )
      }
    </Block>
  );
}

function JobRow({ job, settle }: { job: Unbilled; settle: () => void }) {
  const ctx = useCtx();
  const draft = useSave(() => createInvoiceDraft(ctx(), { jobId: job.job_id }), settle);
  const noRate = job.rate == null && job.hours > 0;
  const parts = [job.hours > 0 && `${job.hours} h`, job.expenses > 0 && moneyText(ctx(), job.expenses)].filter(Boolean).join(' + ');
  return (
    <li>
      <div className="row">
        <div className="what">
          <Who name={job.job} also={[job.customer]} />
          <p>{noRate || job.hours === 0 ? parts : `${parts} = ${moneyText(ctx(), job.amount)}`}</p>
          {job.open_punch && <p className="muted">The clock is still running here; that time isn’t counted yet.</p>}
        </div>
        {noRate ? (
          <span className="muted">Needs a rate</span>
        ) : (
          <button type="button" aria-label={`Draft invoice for ${job.job}`} disabled={draft.isPending} onClick={() => draft.mutate()}>
            Draft invoice
          </button>
        )}
      </div>
      {draft.error && <Problem error={draft.error} />}
    </li>
  );
}
