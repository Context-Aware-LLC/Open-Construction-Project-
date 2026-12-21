// A job's photos, downloaded with the owner's own session and shown from
// blob URLs: the page never loads a signed address.
import { moment } from '../format.ts';
import { photoBlob } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';

function Photo({ path, at }: { path: string; at: string }) {
  const ctx = useCtx();
  const query = useQuery({ queryKey: ['photo', path], queryFn: () => photoBlob(ctx(), path), staleTime: Infinity });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!query.data) return;
    const made = URL.createObjectURL(query.data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [query.data]);
  const when = moment(at, ctx().company.time_zone);
  return (
    <li className="photo">
      {url ? <img src={url} alt={`Job photo from ${when}`} loading="lazy" /> : query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <p className="muted">Loading…</p>}
      <p className="muted">{when}</p>
    </li>
  );
}

export function Photos({ photos }: { photos: { id: string; path: string; at: string }[] }) {
  if (photos.length === 0) return <p className="muted">No photos yet.</p>;
  return (
    <ul className="photos">
      {photos.map((p) => (
        <Photo key={p.id} path={p.path} at={p.at} />
      ))}
    </ul>
  );
}
