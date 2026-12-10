import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module without types
import { pairingCode, parsePairingCode } from '../../installer/pairing.mjs';

describe('pairing code', () => {
  const server = { url: 'https://abc.supabase.co', publishableKey: 'sb_publishable_x', token: 'a'.repeat(64) };

  it('round-trips and is safe to put in a QR or a URL', () => {
    const code: string = pairingCode(server);
    expect(code.startsWith('ocpair1.')).toBe(true);
    expect(code).not.toMatch(/[+/=]/);
    expect(parsePairingCode(code)).toEqual({ url: server.url, key: server.publishableKey, token: server.token });
  });

  it('refuses another version or junk', () => {
    expect(() => parsePairingCode('ocpair2.e30')).toThrow('unsupported pairing code');
    expect(() => parsePairingCode('ocpair1.' + Buffer.from('{}').toString('base64url'))).toThrow('unsupported pairing code');
  });
});
