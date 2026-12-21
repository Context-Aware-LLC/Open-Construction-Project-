// An expense's receipt image, downloaded with the owner's own session and
// shown from a blob URL: the page never loads a signed address.
import { receiptBlob, Refusal } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';

export function Receipt({ path }: { path: string }) {
  const ctx = useCtx();
  const query = useQuery({ queryKey: ['receipt', path], queryFn: () => receiptBlob(ctx(), path), staleTime: Infinity, retry: false });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!query.data) return;
    const made = URL.createObjectURL(query.data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [query.data]);
  const missing = query.error instanceof Refusal && query.error.code === 'not_found';
  return (
    <div className="receipt">
      {url ? (
        <img src={url} alt="Receipt" />
      ) : missing ? (
        <p className="muted">Receipt not found</p>
      ) : query.error ? (
        <Problem error={query.error} retry={() => void query.refetch()} />
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}
