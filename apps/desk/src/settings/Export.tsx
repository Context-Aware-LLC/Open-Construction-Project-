// Export the books: the same bundle the command line writes, as one zip built
// in this tab. The zip is only handed over when the export finished whole; a
// failed or cancelled export leaves nothing to download.
import { exportBooks, today, type ExportProgress } from '@open-construction/client';
import { useEffect, useRef, useState } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { bundleFolder, zipSink } from './zip.ts';

const STAGE: Record<ExportProgress['stage'], string> = {
  reading: 'Reading the books',
  files: 'Downloading receipts and photos',
  finishing: 'Finishing the bundle',
  restarting: 'The books changed while reading; starting over',
};

interface Ready {
  url: string;
  name: string;
}

export function ExportSection() {
  const ctx = useCtx();
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState<unknown>(null);
  const running = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);
  const link = useRef<HTMLAnchorElement>(null);

  const drop = () => {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    setReady(null);
  };
  useEffect(
    () => () => {
      running.current?.abort();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    []
  );

  // The button that was pressed is gone by now; keep keyboard focus on the result.
  useEffect(() => {
    if (ready) link.current?.focus();
  }, [ready]);

  const start = async () => {
    if (running.current) return;
    const abort = new AbortController();
    running.current = abort;
    drop();
    setError(null);
    setProgress({ stage: 'reading', done: 0, total: 0 });
    const mine = () => running.current === abort;
    try {
      const c = ctx();
      const folder = bundleFolder(c.company.name, today(c));
      const { sink, finish } = zipSink(folder);
      await exportBooks(c, sink, (p) => mine() && setProgress(p), abort.signal);
      if (abort.signal.aborted || !mine()) return;
      const blob = await finish();
      if (abort.signal.aborted || !mine()) return;
      url.current = URL.createObjectURL(blob);
      setReady({ url: url.current, name: `${folder}.zip` });
    } catch (e) {
      if (!abort.signal.aborted && mine()) setError(e);
    } finally {
      if (mine()) {
        running.current = null;
        setProgress(null);
      }
    }
  };

  const cancel = () => {
    running.current?.abort();
    running.current = null;
    setProgress(null);
  };

  return (
    <section className="settings" aria-labelledby="export-title">
      <h2 id="export-title">Export</h2>
      <div className="export">
        <p className="muted">
          The bundle holds this business’s records and files, as one zip. It isn’t encrypted: keep it somewhere private. Issued PDFs aren’t included; they’re drawn again from their records after a restore.
        </p>
        {progress === null ? (
          error === null && (
            <button type="button" className="primary" onClick={() => void start()}>
              Export
            </button>
          )
        ) : (
          <div className="actions">
            <p role="status">
              {STAGE[progress.stage]}
              {progress.total > 0 && progress.stage !== 'restarting' ? ` (${progress.done} of ${progress.total})` : '…'}
            </p>
            <button type="button" onClick={cancel}>
              Cancel
            </button>
          </div>
        )}
        {ready && (
          <p>
            <a ref={link} className="button primary" href={ready.url} download={ready.name}>
              Download {ready.name}
            </a>
          </p>
        )}
        {error !== null && <Problem error={error} retry={() => void start()} />}
      </div>
    </section>
  );
}
