// The code a phone scans or pastes to join this server: the same string the
// installer prints (see installer/pairing.mjs). Written without btoa or
// Buffer so Deno, Node and a browser all run it.
import { must, type Ctx } from './context.ts';

export const PAIR_PREFIX = 'ocpair1.';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export interface Pairing {
  url: string;
  key: string;
  token: string;
}

function encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(4, bytes.length - i + 1);
    for (let c = 0; c < chars; c++) out += ALPHABET[(n >> (18 - 6 * c)) & 63];
  }
  return out;
}

function decode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('unsupported pairing code');
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    const chunk = text.slice(i, i + 4);
    let n = 0;
    for (let c = 0; c < 4; c++) n = (n << 6) | (c < chunk.length ? ALPHABET.indexOf(chunk[c]!) : 0);
    for (let b = 0; b < chunk.length - 1; b++) bytes.push((n >> (16 - 8 * b)) & 255);
  }
  return new Uint8Array(bytes);
}

export function pairingCode(p: Pairing): string {
  return PAIR_PREFIX + encode(new TextEncoder().encode(JSON.stringify({ url: p.url, key: p.key, token: p.token })));
}

export function parsePairingCode(code: string): Pairing {
  const text = String(code).trim();
  if (!text.startsWith(PAIR_PREFIX)) throw new Error('unsupported pairing code');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(text.slice(PAIR_PREFIX.length))));
  } catch {
    throw new Error('unsupported pairing code');
  }
  const { url, key, token } = parsed ?? {};
  if (typeof url !== 'string' || typeof key !== 'string' || typeof token !== 'string') throw new Error('unsupported pairing code');
  return { url, key, token };
}

// What the phone's app opens from a link instead of a scan.
export function pairingLink(code: string): string {
  return `pocket-secretary://companion?code=${encodeURIComponent(code)}`;
}

// A one-time token for a phone: works once, then never. Owners only; the
// database refuses an agent.
export async function createPairing(ctx: Ctx, minutes = 60): Promise<{ token: string; expiresAt: Date }> {
  const token = await must<string>(ctx.db.rpc('create_pairing_token', { p_company: ctx.company.company_id, p_ttl_minutes: minutes }));
  return { token, expiresAt: new Date(Date.now() + minutes * 60_000) };
}
