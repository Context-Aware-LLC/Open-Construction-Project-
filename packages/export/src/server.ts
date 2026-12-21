// The smallest client that can read and write a Supabase server over its
// public HTTP API with the service role key. Plain fetch, no SDK, so the
// export and restore run anywhere Node runs, against a cloud project or a
// Docker install alike, with no database port open.

export interface ServerConfig {
  url: string; // https://<ref>.supabase.co or http://127.0.0.1:54321
  serviceKey: string; // sb_secret_... or a legacy service_role JWT
}

export class ServerError extends Error {
  readonly status: number;
  readonly body: unknown;
  // Written out, not as parameter properties: Node strips types and cannot run those.
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function headers(cfg: ServerConfig, extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { apikey: cfg.serviceKey, ...extra };
  // Legacy JWT keys also go in Authorization; new secret keys are apikey-only.
  if (cfg.serviceKey.startsWith('eyJ')) h.Authorization = `Bearer ${cfg.serviceKey}`;
  return h;
}

async function check(res: Response, what: string): Promise<Response> {
  if (res.ok) return res;
  let body: unknown = await res.text();
  try {
    body = JSON.parse(body as string);
  } catch {
    // keep text
  }
  const detail = (body as { message?: string; details?: string })?.message ?? String(body);
  throw new ServerError(`${what} failed (${res.status}): ${detail}`, res.status, body);
}

export async function selectAll(cfg: ServerConfig, table: string, filter: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  const page = 1000;
  for (let offset = 0; ; offset += page) {
    const res = await check(
      await fetch(`${cfg.url}/rest/v1/${table}?${filter}&order=id&limit=${page}&offset=${offset}`, { headers: headers(cfg) }),
      `Reading ${table}`
    );
    const rows = (await res.json()) as Record<string, unknown>[];
    out.push(...rows);
    if (rows.length < page) return out;
  }
}

export async function rpc<T>(cfg: ServerConfig, fn: string, args: Record<string, unknown>): Promise<T> {
  const res = await check(
    await fetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: headers(cfg, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(args),
    }),
    `Calling ${fn}`
  );
  return (await res.json()) as T;
}

const BUCKET = 'company-files';
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export async function downloadFile(cfg: ServerConfig, path: string): Promise<Uint8Array> {
  const res = await check(await fetch(`${cfg.url}/storage/v1/object/${BUCKET}/${encodePath(path)}`, { headers: headers(cfg) }), `Downloading ${path}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function uploadFile(cfg: ServerConfig, path: string, bytes: Uint8Array, contentType = 'application/octet-stream'): Promise<void> {
  await check(
    await fetch(`${cfg.url}/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
      method: 'POST',
      headers: headers(cfg, { 'Content-Type': contentType, 'x-upsert': 'true' }),
      body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }),
    }),
    `Uploading ${path}`
  );
}

export async function removeFiles(cfg: ServerConfig, paths: string[]): Promise<void> {
  if (!paths.length) return;
  await check(
    await fetch(`${cfg.url}/storage/v1/object/${BUCKET}`, {
      method: 'DELETE',
      headers: headers(cfg, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: paths }),
    }),
    'Removing files'
  );
}
