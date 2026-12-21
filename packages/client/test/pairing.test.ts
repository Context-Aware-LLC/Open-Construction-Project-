import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module without types
import { pairingCode as installerCode } from '../../../installer/pairing.mjs';
import { PAIR_PREFIX, pairingCode, pairingLink, parsePairingCode } from '../src/pairing.ts';

const server = { url: 'https://abc.supabase.co', key: 'sb_publishable_x', token: 'a'.repeat(64) };

describe('pairing code', () => {
  it('is the installer’s code for the same server', () => {
    expect(pairingCode(server)).toBe(installerCode({ url: server.url, publishableKey: server.key, token: server.token }));
    expect(pairingCode(server).startsWith(PAIR_PREFIX)).toBe(true);
    expect(pairingCode(server)).not.toMatch(/[+/=]/);
  });

  it('round-trips, non-ASCII included', () => {
    expect(parsePairingCode(pairingCode(server))).toEqual(server);
    const odd = { url: 'https://bücher.example/ñ?x=1&y=é€😀', key: 'k', token: 't' };
    expect(parsePairingCode(pairingCode(odd))).toEqual(odd);
    expect(pairingCode(odd)).toBe(installerCode({ url: odd.url, publishableKey: odd.key, token: odd.token }));
    expect(parsePairingCode(`  ${pairingCode(server)}\n`)).toEqual(server);
  });

  it('refuses another prefix, junk and missing fields', () => {
    expect(() => parsePairingCode('ocpair2.e30')).toThrow('unsupported pairing code');
    expect(() => parsePairingCode(PAIR_PREFIX + '!!!')).toThrow('unsupported pairing code');
    expect(() => parsePairingCode(PAIR_PREFIX + Buffer.from('{}').toString('base64url'))).toThrow('unsupported pairing code');
    expect(() => parsePairingCode(PAIR_PREFIX + Buffer.from('{"url":"u","key":"k"}').toString('base64url'))).toThrow('unsupported pairing code');
  });

  it('puts the code in a link, percent-encoded', () => {
    expect(pairingLink('ocpair1.ab-_')).toBe('pocket-secretary://companion?code=ocpair1.ab-_');
    expect(pairingLink('a b&c=d/e')).toBe('pocket-secretary://companion?code=a%20b%26c%3Dd%2Fe');
  });
});
