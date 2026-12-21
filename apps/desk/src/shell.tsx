// The frame around every screen: which server, the menu, the business.
import { useEffect, useState, type ReactNode } from 'react';
import type { Level } from '@open-construction/client';
import { DocumentPage } from './billing/DocumentPage.tsx';
import { SCREENS } from './screens.ts';
import { agentsPage, findServer, parseHash, screenHash, type ServerRef } from './server.ts';
import { SessionProvider, useSession } from './session.tsx';

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener('hashchange', changed);
    return () => removeEventListener('hashchange', changed);
  }, []);
  return hash;
}

export function App() {
  const { server: inAddress, screen, id } = parseHash(useHash());
  const [server, setServer] = useState<ServerRef | null | undefined>(undefined);
  const address = inAddress && `${inAddress.host}/${inAddress.key}`;
  useEffect(() => {
    let current = true;
    void findServer().then((s) => current && setServer(s));
    return () => {
      current = false;
    };
  }, [address]);

  if (server === undefined) return <p className="loading">Loading…</p>;
  if (!server) {
    return (
      <main className="door">
        <h1>Open Construction</h1>
        <p>Open the desk from the link your installer printed.</p>
      </main>
    );
  }
  return (
    <SessionProvider key={`${server.url} ${server.key}`} server={server}>
      <Shell server={server} screen={screen}>
        <Body screen={screen} id={id} />
      </Shell>
    </SessionProvider>
  );
}

const RANK: Record<Level, number> = { look: 0, paperwork: 1, money: 2 };

function Body({ screen, id }: { screen: string; id?: string }) {
  if ((screen === 'invoice' || screen === 'report') && id) {
    // A record's page starts over when another is opened.
    return <DocumentPage key={`${screen} ${id}`} kind={screen} id={id} />;
  }
  const entry = SCREENS.find((s) => s.key === screen) ?? SCREENS[0]!;
  return <>{entry.component({ id })}</>;
}

// Open on a wide window; a closed menu behind a summary on a narrow one.
const WIDE = '(min-width: 801px)';
function useWide(): boolean {
  const query = () => (typeof matchMedia === 'function' ? matchMedia(WIDE) : null);
  const [wide, setWide] = useState(() => query()?.matches ?? true);
  useEffect(() => {
    const q = query();
    if (!q) return;
    const changed = () => setWide(q.matches);
    q.addEventListener('change', changed);
    return () => q.removeEventListener('change', changed);
  }, []);
  return wide;
}

export function Shell({ server, screen, children }: { server: ServerRef; screen: string; children: ReactNode }) {
  const { companies, company, choose, signOut } = useSession();
  const wide = useWide();
  return (
    <div className="shell">
      <header className="side">
        {companies.length > 1 ? (
          <select aria-label="Business" value={company.company_id} onChange={(e) => choose(e.target.value)}>
            {companies.map((c) => (
              <option key={c.company_id} value={c.company_id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="business">{company.name}</p>
        )}
        <details className="menu" open={wide || undefined}>
          <summary>Menu</summary>
          <nav aria-label="Desk">
            {SCREENS.filter((s) => RANK[company.level] >= RANK[s.show ?? 'look']).map((s) => (
              <a
                key={s.key}
                href={screenHash(s.key)}
                aria-current={screen === s.key || s.also?.includes(screen) ? 'page' : undefined}
              >
                {s.label}
              </a>
            ))}
            <a href={agentsPage(server)}>Agents</a>
          </nav>
        </details>
        <button type="button" className="quiet" onClick={signOut}>
          Sign out
        </button>
      </header>
      {/* A business's page starts over when another is picked. */}
      <main key={company.company_id}>{children}</main>
    </div>
  );
}
