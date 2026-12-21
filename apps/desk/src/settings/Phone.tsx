// Connect a phone: mints a one-time pairing code on request and shows it as a
// QR, as text and as a link. The code lives in this component's state only,
// never in the address, storage, the query cache or the console.
import { createPairing, pairingCode, pairingLink, Refusal } from '@open-construction/client';
import { useState } from 'react';
import { Problem } from '../problem.tsx';
import { useCtx } from '../session.tsx';
import { Qr } from '../ui/Qr.tsx';

export function PhoneSection() {
  const ctx = useCtx();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);

  const make = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const c = ctx();
      if (!c.server) throw new Refusal('not_found', 'This desk doesn’t know its server’s address.');
      const { token } = await createPairing(c);
      setCode(pairingCode({ url: c.server.url, key: c.server.key, token }));
    } catch (e) {
      setCode(null);
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code!);
      setCopied(true);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <section className="settings" aria-labelledby="phone-title">
      <h2 id="phone-title">Phone</h2>
      <div className="phone">
        {code === null ? (
          <>
            <p className="muted">Pair the phone app with this server. The code works once, for the next hour.</p>
            <button type="button" className="primary" disabled={busy} onClick={() => void make()}>
              Connect a phone
            </button>
          </>
        ) : (
          <>
            <Qr text={code} size={256} label="Pairing code for the phone app" />
            <p>Works once, for the next hour</p>
            <p>
              Scan it with the phone app, or paste this code there:
            </p>
            <code className="code" data-testid="pairing-code">
              {code}
            </code>
            <div className="actions">
              <button type="button" onClick={() => void copy()}>
                Copy
              </button>
              {copied && <span role="status">Copied</span>}
              <button type="button" disabled={busy} onClick={() => void make()}>
                Make a new code
              </button>
            </div>
            <p className="muted">
              On the phone, open this link:{' '}
              <code className="code" data-testid="pairing-link">
                {pairingLink(code)}
              </code>
            </p>
          </>
        )}
        {error !== null && <Problem error={error} />}
      </div>
    </section>
  );
}
