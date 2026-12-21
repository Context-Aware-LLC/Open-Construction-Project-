// The export bundle as a zip, built as the files arrive: each file is handed to
// the writer when it is read, and only the compressed chunks are kept, so the
// bundle is never held twice. Nothing is returned until finish().
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { ExportSink } from '@open-construction/client';

// Already compressed: deflating them again costs time and saves nothing.
const STORED = /\.(jpe?g|png|pdf)$/i;

// "<business>-export-<YYYY-MM-DD>": the name reduced to letters, digits, spaces,
// underscores and hyphens. A name with nothing left falls back to "business".
export function bundleFolder(businessName: string, day: string): string {
  const name = businessName.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'business';
  return `${name}-export-${day}`;
}

export function zipSink(folder?: string): { sink: ExportSink; finish(): Promise<Blob> } {
  const chunks: Uint8Array[] = [];
  let failure: Error | null = null;
  let done: (() => void) | null = null;
  const zip = new Zip((err, chunk, final) => {
    if (err) failure = err;
    else chunks.push(chunk);
    if (final || err) done?.();
  });
  const root = folder ? `${folder}/` : '';
  return {
    sink: {
      add(path, bytes) {
        const entry = STORED.test(path) ? new ZipPassThrough(root + path) : new ZipDeflate(root + path, { level: 6 });
        zip.add(entry);
        entry.push(bytes, true);
        if (failure) throw failure;
      },
    },
    finish() {
      return new Promise<Blob>((resolve, reject) => {
        done = () => (failure ? reject(failure) : resolve(new Blob(chunks as BlobPart[], { type: 'application/zip' })));
        zip.end();
      });
    },
  };
}
