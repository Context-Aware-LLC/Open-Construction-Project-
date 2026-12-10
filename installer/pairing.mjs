// The pairing code a phone scans (as a QR) or pastes to join this server:
// "ocpair1." + base64url of {"url", "key", "token"}, where key is the
// server's publishable key and token a one-time pairing token.

const PREFIX = 'ocpair1.';

export function pairingCode({ url, publishableKey, token }) {
  const json = JSON.stringify({ url, key: publishableKey, token });
  return PREFIX + Buffer.from(json, 'utf8').toString('base64url');
}

export function parsePairingCode(code) {
  const text = String(code).trim();
  if (!text.startsWith(PREFIX)) throw new Error('unsupported pairing code');
  const { url, key, token } = JSON.parse(Buffer.from(text.slice(PREFIX.length), 'base64url').toString('utf8'));
  if (typeof url !== 'string' || typeof key !== 'string' || typeof token !== 'string') throw new Error('unsupported pairing code');
  return { url, key, token };
}
