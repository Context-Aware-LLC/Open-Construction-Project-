// Signing in and picking the business. Everything inside SessionProvider has
// an owner, a company and a database client that acts as them.
import { must, type Company, type Ctx } from '@open-construction/client';
import { createClient } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { explain, isUnreachable } from './errors.ts';
import { rememberServer, type ServerRef } from './server.ts';
import { Problem } from './problem.tsx';

const storageKey = (server: ServerRef) => `open-construction.desk.${server.host}`;

function connect(server: ServerRef) {
  return createClient(server.url, server.key, {
    // The part after # is the desk's own address, never a sign-in reply.
    auth: { detectSessionInUrl: false, storageKey: storageKey(server) },
  });
}
type Client = ReturnType<typeof connect>;

interface Session {
  ctx: () => Ctx;
  companies: Company[];
  company: Company;
  choose: (companyId: string) => void;
  signOut: () => void;
}
const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs a SessionProvider around it.');
  return s;
}

// A fresh `now` on each call: the page may sit open all night.
export function useCtx(): () => Ctx {
  return useSession().ctx;
}

export function SessionProvider({ server, children }: { server: ServerRef; children: ReactNode }): ReactNode {
  const [client] = useState(() => connect(server));
  // undefined while the stored session is being read.
  const [userId, setUserId] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    const { data } = client.auth.onAuthStateChange((_event, session) => setUserId(session?.user.id ?? null));
    return () => data.subscription.unsubscribe();
  }, [client]);

  if (userId === undefined) return <p className="loading">Loading…</p>;
  if (userId === null) return <SignIn client={client} server={server} />;
  return (
    <Business key={userId} client={client} server={server} userId={userId}>
      {children}
    </Business>
  );
}

function Business({ client, server, userId, children }: { client: Client; server: ServerRef; userId: string; children: ReactNode }) {
  const remembered = `${storageKey(server)}.company`;
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [chosen, setChosen] = useState(() => localStorage.getItem(remembered));
  const [error, setError] = useState<unknown>(null);
  const signOut = useCallback(() => void client.auth.signOut({ scope: 'local' }), [client]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const ctx = await must<{ companies: Company[] }>(client.rpc('agent_context'));
      setCompanies(ctx.companies.filter((c) => c.level === 'money'));
      rememberServer(server);
    } catch (err) {
      setError(err);
    }
  }, [client, server]);
  useEffect(() => void load(), [load]);

  const company = companies?.find((c) => c.company_id === chosen) ?? companies?.[0];
  // One cache per business, so nothing read for one can show under another.
  const queries = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          // 'always': offline should say so, not wait quietly.
          queries: { networkMode: 'always', retry: (n, err) => n < 1 && isUnreachable(err), retryDelay: 500 },
          mutations: { networkMode: 'always' },
        },
      }),
    [company?.company_id]
  );
  const session = useMemo<Session | null>(
    () =>
      company && companies
        ? {
            ctx: () => ({ db: client, company, userId, now: new Date(), server: { url: server.url, key: server.key, token: async () => (await client.auth.getSession()).data.session?.access_token ?? null } }),
            companies,
            company,
            choose: (id) => {
              localStorage.setItem(remembered, id);
              setChosen(id);
            },
            signOut,
          }
        : null,
    [client, companies, company, remembered, server.key, server.url, signOut, userId]
  );

  if (session) {
    return (
      <SessionContext.Provider value={session}>
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      </SessionContext.Provider>
    );
  }
  if (!error && !companies) return <p className="loading">Loading…</p>;
  return (
    <main className="door">
      <Problem error={error ?? new Error('This account doesn’t own a business on this server.')} retry={error ? load : undefined} />
      <button type="button" onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}

function SignIn({ client, server }: { client: Client; server: ServerRef }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function attempt(ev: FormEvent, work: () => Promise<{ error: { message: string } | null }>, words: (message: string) => string | null, done?: () => void) {
    ev.preventDefault();
    setBusy(true);
    setProblem(null);
    const { error } = await work().catch((error: Error) => ({ error }));
    setBusy(false);
    if (error) setProblem(words(error.message) ?? explain(error).message);
    else done?.();
  }

  return (
    <main className="door">
      <h1>Open Construction</h1>
      {/* The server comes from the address, so say which one is asking. */}
      <p>
        Sign in to your business on <strong>{server.host}</strong>. We’ll email you a code.
      </p>
      {!sent ? (
        <form
          onSubmit={(ev) =>
            attempt(
              ev,
              // Owners only: never create an account here.
              () => client.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } }),
              (m) => (/signups not allowed/i.test(m) ? 'No business on this server uses that email. Enter the owner’s email.' : null),
              () => setSent(true)
            )
          }
        >
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="primary" disabled={busy}>
            Email me a code
          </button>
        </form>
      ) : (
        <form
          onSubmit={(ev) =>
            attempt(
              ev,
              () => client.auth.verifyOtp({ type: 'email', email: email.trim(), token: code.trim() }),
              (m) => (/expired|invalid/i.test(m) ? 'That code is wrong or has expired. Check the newest email, or ask for another code.' : null)
            )
          }
        >
          <label htmlFor="code">Code from the email</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{6,10}\s*" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="actions">
            <button className="primary" disabled={busy}>
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setCode('');
                setProblem(null);
              }}
            >
              Use another email
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </main>
  );
}
