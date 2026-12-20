// The frame around every screen: which server, the menu, the business.
import { useEffect, useState, type ReactNode } from 'react';
import { DocumentPage } from './billing/DocumentPage.tsx';
import { DocumentsPage } from './billing/DocumentsPage.tsx';
import { ReviewPage } from './review/ReviewPage.tsx';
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
        {screen === 'documents' ? (
          <DocumentsPage />
        ) : (screen === 'invoice' || screen === 'report') && id ? (
          // A record's page starts over when another is opened.
          <DocumentPage key={`${screen} ${id}`} kind={screen} id={id} />
        ) : (
          <ReviewPage />
        )}
      </Shell>
    </SessionProvider>
  );
}

export function Shell({ server, screen, children }: { server: ServerRef; screen: string; children: ReactNode }) {
  const { companies, company, choose, signOut } = useSession();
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
        <nav aria-label="Desk">
          <a href={screenHash('review')} aria-current={screen === 'review' ? 'page' : undefined}>
            Review
          </a>
          <a href={screenHash('documents')} aria-current={screen === 'documents' || screen === 'invoice' || screen === 'report' ? 'page' : undefined}>
            Invoices and reports
          </a>
          <a href={agentsPage(server)}>Agents</a>
        </nav>
        <button type="button" className="quiet" onClick={signOut}>
          Sign out
        </button>
      </header>
      {/* A business's page starts over when another is picked. */}
      <main key={company.company_id}>{children}</main>
    </div>
  );
}
