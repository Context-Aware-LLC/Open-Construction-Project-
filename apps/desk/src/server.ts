// Which server this desk talks to. The shared copy of the page serves many
// owners, so the server is in the address after the #, which never reaches
// the site that hosts the page.
export interface ServerRef {
  url: string;
  key: string;
  host: string;
}

const LAST = 'open-construction.desk.last';
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const HOST = /^[a-z0-9.-]+(:\d+)?$|^\[::1\](:\d+)?$/i;

// '#/s/<host>/<publishable key>/<screen>', or '#/<screen>' on an owner's own
// copy of the page. A screen about one record has its id after it:
// 'invoice/<id>'.
export function parseHash(hash: string): { server: ServerRef | null; screen: string; id?: string } {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts[0] !== 's') return { server: null, screen: parts[0] || 'review', id: parts[1] || undefined };
  let host = '';
  let key = '';
  try {
    host = decodeURIComponent(parts[1] ?? '');
    key = decodeURIComponent(parts[2] ?? '');
  } catch {
    // A mangled address is no server.
  }
  const server = HOST.test(host) && key ? { url: `${LOCAL.test(host) ? 'http' : 'https'}://${host}`, key, host } : null;
  return { server, screen: parts[3] || 'review', id: parts[4] || undefined };
}

// The address of another screen, on the same server.
export function screenHash(screen: string): string {
  const { server } = parseHash(location.hash);
  return server ? `#/s/${encodeURIComponent(server.host)}/${encodeURIComponent(server.key)}/${screen}` : `#/${screen}`;
}

// The connected-agents page, part of the site this desk sits in.
export function agentsPage(server: ServerRef): string {
  return new URL(`../s/${encodeURIComponent(server.host)}/${encodeURIComponent(server.key)}/connections`, location.href.split('#')[0]).href;
}

export function rememberServer(server: ServerRef): void {
  localStorage.setItem(LAST, JSON.stringify(server));
}

// The address, then config.json beside the desk (an owner's own copy), then
// the last server signed in to from this browser.
export async function findServer(): Promise<ServerRef | null> {
  const { server } = parseHash(location.hash);
  if (server) return server;
  try {
    const res = await fetch('../config.json', { cache: 'no-store' });
    if (res.ok) {
      const c = await res.json();
      const url = String(c.url).replace(/\/$/, '');
      return { url, key: String(c.publishable_key), host: new URL(url).host };
    }
  } catch {
    // No config.json: this is a shared copy.
  }
  try {
    return JSON.parse(localStorage.getItem(LAST) ?? 'null');
  } catch {
    return null;
  }
}
