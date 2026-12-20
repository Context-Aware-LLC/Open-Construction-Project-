// Makes the PDF of an invoice or work report. POST {kind, id} with the
// caller's own sign-in: the document is read as them, so anyone who may not
// see it gets a 404. The service role is used for one thing, keeping the files
// under <company>/documents/, where no signed-in client can write.
//
// A draft is drawn fresh every time. An issued document is drawn once and kept:
//   documents/<id>/look.json      how it looked the first time it was printed
//   documents/<id>/<state>.pdf    reused until something printed on it changes
// With {link: true} the answer is a link good for an hour instead of the file.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { withSupabase } from 'npm:@supabase/server@1';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { DOC_TABLES, loadDocument, loadLook, printable, printState, Refusal, type Company, type Ctx, type Kind, type Look } from '../../../packages/client/src/index.ts';
import { renderPdf } from './pdf.ts';

const BUCKET = 'company-files';
const LINK_SECONDS = 3600;
const MAX_PHOTOS = 12;
// Photos go in as they are. Together they have to fit the function's memory
// and an email.
const MAX_PHOTO_BYTES = 20_000_000;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'content-disposition, x-photos-left-out',
};

const refuse = (status: number, error: string, message: string, hint?: string) => Response.json({ error, message, hint }, { status });

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Missing is null; anything else that goes wrong stops the print, so a moment's
// trouble can't be kept as the finished document.
async function read(db: SupabaseClient, path: string): Promise<Uint8Array | null> {
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (data) return new Uint8Array(await data.arrayBuffer());
  // deno-lint-ignore no-explicit-any
  const status = Number((error as any)?.originalError?.status ?? (error as any)?.status);
  // Storage answers 400 for a file that isn't there or may not be seen.
  if (status === 400 || status === 404) return null;
  throw new Refusal('file_unreadable', `A file couldn’t be read (${error?.message || status || 'unknown'}).`, 'Try again in a moment.');
}

// False when the file was already there and may not be replaced.
async function write(admin: SupabaseClient, path: string, body: Uint8Array | string, contentType: string, replace: boolean): Promise<boolean> {
  const { error } = await admin.storage.from(BUCKET).upload(path, body, { contentType, upsert: replace, cacheControl: '0' });
  if (!error) return true;
  if (!replace && /exists|duplicate/i.test(error.message)) return false;
  throw new Refusal('file_unwritable', `The PDF couldn’t be kept (${error.message}).`, 'Try again in a moment.');
}

// How an issued document looked the first time it was printed. Two first
// prints at once agree on whichever was kept.
async function frozenLook(admin: SupabaseClient, folder: string, fresh: () => Promise<Look>): Promise<Look> {
  const path = `${folder}/look.json`;
  const parse = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b)) as Look;
  const kept = await read(admin, path);
  if (kept) return parse(kept);
  const look = await fresh();
  if (await write(admin, path, JSON.stringify(look), 'application/json', false)) return look;
  return parse((await read(admin, path))!);
}

// One at a time, so the size limit is checked before the next is fetched.
// Read as the caller, so a path can't reach another company's files.
async function photosFor(db: SupabaseClient, paths: string[]): Promise<Uint8Array[]> {
  const photos: Uint8Array[] = [];
  let room = MAX_PHOTO_BYTES;
  for (const path of paths.slice(0, MAX_PHOTOS)) {
    const photo = await read(db, path);
    if (!photo || photo.length > room) continue;
    room -= photo.length;
    photos.push(photo);
  }
  return photos;
}

async function handle(req: Request, db: SupabaseClient, admin: SupabaseClient): Promise<Response> {
  if (req.method !== 'POST') return refuse(405, 'method_not_allowed', 'POST {"kind", "id"}.');
  const body = await req.json().catch(() => null);
  const kind: Kind = body?.kind;
  const id = body?.id;
  if ((kind !== 'invoice' && kind !== 'report') || typeof id !== 'string' || !UUID.test(id)) {
    return refuse(400, 'invalid', 'Name a kind (invoice or report) and an id.');
  }
  const { data: who, error } = await db.rpc('agent_context');
  if (error) throw error;
  const [row] = (await db.from(DOC_TABLES[kind].table).select('company_id').eq('id', id)).data ?? [];
  const company = (who.companies as Company[]).find((c) => c.company_id === row?.company_id);
  if (!company) return refuse(404, 'not_found', `No such ${kind}.`);
  const ctx: Ctx = { db, company, userId: who.user_id, now: new Date() };
  const { doc, lines } = await loadDocument(ctx, kind, id);

  // Ids as the database spells them, whatever the caller typed.
  const folder = `${doc.company_id}/documents/${doc.id}`;
  const draft = doc.status === 'draft';
  const fresh = () => loadLook(ctx, kind, doc, lines);
  const look = draft ? await fresh() : await frozenLook(admin, folder, fresh);
  const page = printable(kind, doc, lines, look);
  const path = draft ? `${folder}/draft.pdf` : `${folder}/${await sha256(printState(doc))}.pdf`;

  let pdf = draft ? null : await read(admin, path);
  let leftOut = 0;
  if (!pdf) {
    const chosen: string[] = doc.photo_paths ?? [];
    const photos = await photosFor(db, chosen);
    const made = await renderPdf(page, photos);
    pdf = made.pdf;
    leftOut = chosen.length - photos.length + made.photosLeftOut;
    if (!draft || body.link) await write(admin, path, pdf, 'application/pdf', true);
  }

  if (!body.link) {
    const name = encodeURIComponent(page.fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    return new Response(pdf as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename*=UTF-8''${name}`,
        'Cache-Control': 'no-store',
        'X-Photos-Left-Out': String(leftOut),
      },
    });
  }
  const { data: signed, error: unsigned } = await admin.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS, { download: page.fileName });
  if (unsigned) throw unsigned;
  // This function knows the server by its inside address; the caller puts the
  // public one in front.
  const { pathname, search } = new URL(signed.signedUrl);
  return Response.json({
    path: pathname + search,
    file_name: page.fileName,
    expires_at: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
    photos_left_out: leftOut,
  });
}

Deno.serve(
  withSupabase({ auth: 'user', cors: { headers: cors } }, async (req, { supabase, supabaseAdmin }) => {
    try {
      return await handle(req, supabase as unknown as SupabaseClient, supabaseAdmin as unknown as SupabaseClient);
    } catch (err) {
      if (err instanceof Refusal) return refuse(err.code === 'not_found' ? 404 : 502, err.code, err.message, err.hint);
      console.error('document', err);
      return refuse(500, 'server_error', 'The PDF couldn’t be made.', 'Try again in a moment.');
    }
  })
);
