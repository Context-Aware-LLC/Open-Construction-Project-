// One invoice or work report: its lines, where it stands, what you can do
// with it next, and the PDF the customer would get.
import { deleteDraft, documentPdf, documentView, moneyText, setDelivered, stepDocument, type DocView, type Kind, type Step } from '@open-construction/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, type ReactNode } from 'react';
import { dayName, moment } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useHeading, useSave } from '../review/block.tsx';
import { screenHash } from '../server.ts';
import { useCtx } from '../session.tsx';
import { ConfirmButton } from './ConfirmButton.tsx';
import { DraftDetails } from './DraftDetails.tsx';
import { DraftLines } from './DraftLines.tsx';
import { docName, STATE_WORDS } from './DocumentsPage.tsx';

export function DocumentPage({ kind, id }: { kind: Kind; id: string }) {
  const ctx = useCtx();
  const { heading, settle } = useHeading();
  const query = useQuery({ queryKey: ['document', kind, id], queryFn: () => documentView(ctx(), kind, id) });
  const view = query.data;
  return (
    <div className="review">
      <p>
        <a href={screenHash('documents')}>‹ Invoices and reports</a>
      </p>
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {!view ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="review-head">
            <h1 ref={heading} tabIndex={-1}>
              {docName(view)}
              {view.jobName && `, ${view.jobName}`}
            </h1>
            <p className="count">{moneyText(ctx(), view.total)}</p>
          </div>
          <Status view={view} />
          <Steps view={view} settle={settle} />
          {view.state === 'draft' ? (
            <>
              <DraftLines view={view} />
              <Totals view={view} />
              <DraftDetails view={view} />
            </>
          ) : (
            <>
              <Lines view={view} />
              <Totals view={view} />
              <Facts view={view} />
            </>
          )}
          <Preview kind={kind} id={id} />
        </>
      )}
    </div>
  );
}

function Status({ view }: { view: DocView }) {
  const tz = useCtx()().company.time_zone;
  const bits = [
    STATE_WORDS[view.state],
    view.customer?.name,
    view.state === 'issued' && view.dueDate && `due ${dayName(view.dueDate)}`,
    view.issuedAt && view.state !== 'draft' && `issued ${moment(view.issuedAt, tz)}`,
    view.paidAt && view.state === 'paid' && `paid ${moment(view.paidAt, tz)}`,
    view.voidedAt && view.state === 'void' && `voided ${moment(view.voidedAt, tz)}`,
  ].filter(Boolean);
  return (
    <div>
      <p>{bits.join(' · ')}</p>
      {view.customer && (view.customer.email || view.customer.phone) && <p className="muted">{[view.customer.email, view.customer.phone].filter(Boolean).join(' · ')}</p>}
    </div>
  );
}

// What can be done next, and the sent-to-customer record.
function Steps({ view, settle }: { view: DocView; settle: () => void }) {
  const ctx = useCtx();
  const tz = ctx().company.time_zone;
  const step = useSave((s: Step) => stepDocument(ctx(), view.kind, view.id, s), settle);
  const sent = useSave((delivered: boolean) => setDelivered(ctx(), view.kind, view.id, delivered), settle);
  // Gone is gone: leave the page and forget it, rather than asking the
  // server for a draft that no longer exists.
  const queries = useQueryClient();
  const remove = useMutation({
    mutationFn: () => deleteDraft(ctx(), view.kind, view.id),
    onSuccess: () => {
      location.hash = screenHash('documents');
      queries.removeQueries({ queryKey: ['document', view.kind, view.id] });
      queries.removeQueries({ queryKey: ['pdf', view.kind, view.id] });
      queries.removeQueries({ queryKey: ['addable', view.kind, view.id] });
      void queries.invalidateQueries();
    },
  });
  const noun = view.kind === 'invoice' ? 'invoice' : 'report';
  const busy = step.isPending || sent.isPending || remove.isPending;
  const error = step.error ?? sent.error ?? remove.error;
  let buttons: ReactNode = null;
  if (view.state === 'draft') {
    buttons = (
      <>
        <ConfirmButton primary label="Issue" confirmLabel="Press again to issue" aria={`Issue this ${noun}`} disabled={busy || !view.lines.length} onConfirm={() => step.mutate('issue')} />
        <ConfirmButton label="Delete draft" confirmLabel="Press again to delete" aria={`Delete this draft ${noun}`} disabled={busy} onConfirm={() => remove.mutate()} />
      </>
    );
  } else if (view.state === 'issued') {
    buttons = (
      <>
        {view.deliveredAt ? (
          <>
            <span>Sent to the customer {moment(view.deliveredAt, tz)}</span>
            <button type="button" disabled={busy} aria-label={`Mark this ${noun} not sent`} onClick={() => sent.mutate(false)}>
              Not sent
            </button>
          </>
        ) : (
          <button type="button" className="primary" disabled={busy} aria-label={`Mark this ${noun} sent to the customer`} onClick={() => sent.mutate(true)}>
            Mark sent
          </button>
        )}
        <ConfirmButton label="Paid" confirmLabel="Press again to mark paid" aria={`Mark this ${noun} paid`} disabled={busy} onConfirm={() => step.mutate('paid')} />
        <ConfirmButton label="Void" confirmLabel="Press again to void" aria={`Void this ${noun}`} disabled={busy} onConfirm={() => step.mutate('void')} />
      </>
    );
  } else if (view.state === 'paid') {
    buttons = (
      <>
        {view.deliveredAt && <span>Sent to the customer {moment(view.deliveredAt, tz)}</span>}
        <ConfirmButton label="Mark unpaid" confirmLabel="Press again to mark unpaid" aria={`Mark this ${noun} unpaid`} disabled={busy} onConfirm={() => step.mutate('unpaid')} />
      </>
    );
  }
  return (
    <div>
      {view.state === 'draft' && !view.lines.length && <p className="muted">Add a line before you issue it.</p>}
      {view.state === 'issued' && !view.deliveredAt && <p className="muted">This system doesn’t send anything. Send the PDF yourself, then mark it sent.</p>}
      <div className="actions">{buttons}</div>
      {error && <Problem error={error} />}
    </div>
  );
}

function Lines({ view }: { view: DocView }) {
  const ctx = useCtx();
  return (
    <section className="block" aria-label="Lines">
      <div className="block-head">
        <h2>Lines</h2>
      </div>
      <ul className="rows">
        {view.lines.map((l) => (
          <li key={l.id}>
            <div className="row">
              <div className="what">
                <strong>{l.description}</strong>
                {l.hours != null && <p className="muted">{l.hours} h</p>}
              </div>
              <span>{moneyText(ctx(), l.amount)}</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Totals({ view }: { view: DocView }) {
  const ctx = useCtx();
  return (
    <dl className="totals">
      {view.taxAmount !== 0 && (
        <>
          <dt>Subtotal</dt>
          <dd>{moneyText(ctx(), view.subtotal)}</dd>
          <dt>{view.taxLabel ?? 'Tax'}</dt>
          <dd>{moneyText(ctx(), view.taxAmount)}</dd>
        </>
      )}
      <dt>Total</dt>
      <dd>{moneyText(ctx(), view.total)}</dd>
    </dl>
  );
}

// An issued document is read-only; this is what it says besides its lines.
function Facts({ view }: { view: DocView }) {
  return (
    <>
      {view.notes && <p>{view.notes}</p>}
      {view.photoPaths.length > 0 && <p className="muted">{view.photoPaths.length} job photo{view.photoPaths.length === 1 ? '' : 's'} on the page.</p>}
    </>
  );
}

// The page as the customer gets it. It is drawn again after every change,
// since a save refreshes everything on the screen.
function Preview({ kind, id }: { kind: Kind; id: string }) {
  const ctx = useCtx();
  const pdf = useQuery({
    queryKey: ['pdf', kind, id],
    queryFn: () => documentPdf(ctx(), kind, id),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const url = useMemo(() => (pdf.data ? URL.createObjectURL(pdf.data.blob) : null), [pdf.data]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return (
    <section className="block" aria-label="PDF">
      <div className="block-head">
        <h2>PDF</h2>
        {pdf.data && url && (
          <div className="actions">
            <a className="button" href={url} download={pdf.data.fileName}>
              Download
            </a>
            <a className="button" href={url} target="_blank" rel="noopener">
              Open
            </a>
          </div>
        )}
      </div>
      {pdf.error && <Problem error={pdf.error} retry={() => void pdf.refetch()} />}
      {pdf.isPending && <p className="muted">Drawing the page…</p>}
      {pdf.data && pdf.data.photosLeftOut > 0 && (
        <p className="muted">
          {pdf.data.photosLeftOut} chosen photo{pdf.data.photosLeftOut === 1 ? ' was' : 's were'} left off: missing, too large, or not a format that prints.
        </p>
      )}
      {url && <iframe className="pdf" title="The PDF as it prints" src={url} />}
    </section>
  );
}
