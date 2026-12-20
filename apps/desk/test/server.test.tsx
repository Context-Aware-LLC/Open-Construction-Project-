import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findServer, parseHash, rememberServer } from '../src/server.ts';
import { App } from '../src/shell.tsx';

afterEach(() => vi.unstubAllGlobals());
const configJson = (body: unknown, ok = true) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => body })));

describe('parseHash', () => {
  it('reads the server and the screen from the address', () => {
    expect(parseHash('#/s/abc.supabase.co/sb_publishable_x/review')).toEqual({
      server: { url: 'https://abc.supabase.co', key: 'sb_publishable_x', host: 'abc.supabase.co' },
      screen: 'review',
    });
    expect(parseHash('#/s/127.0.0.1:54321/k/review').server?.url).toBe('http://127.0.0.1:54321');
    expect(parseHash('#/s/127.0.0.1%3A54321/k').server?.url).toBe('http://127.0.0.1:54321');
  });

  it('without a server, gives the screen alone', () => {
    expect(parseHash('')).toEqual({ server: null, screen: 'review' });
    expect(parseHash('#/review')).toEqual({ server: null, screen: 'review' });
    expect(parseHash('#/s/abc.supabase.co/k').screen).toBe('review');
  });

  it('an own copy served over http may reach a server on the same network', () => {
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(readFileSync('index.html', 'utf8'))![1]!;
    expect(/connect-src ([^;]*)/.exec(csp)![1]!.split(' ')).toContain('http:');
  });

  it('takes nothing but a host name as the host', () => {
    expect(parseHash('#/s/evil.example%2Fpath/k/review').server).toBeNull();
    expect(parseHash('#/s/user%40evil.example/k/review').server).toBeNull();
    expect(parseHash('#/s/%E0%A4%A/k/review').server).toBeNull();
  });
});

describe('findServer', () => {
  const other = { url: 'https://old.example', key: 'k2', host: 'old.example' };

  it('prefers the address, then config.json, then the last one used', async () => {
    configJson({ url: 'http://127.0.0.1:54321/', publishable_key: 'local' });
    rememberServer(other);
    history.replaceState(null, '', '/desk/#/s/abc.supabase.co/k/review');
    expect((await findServer())?.host).toBe('abc.supabase.co');
    history.replaceState(null, '', '/desk/');
    expect(await findServer()).toEqual({ url: 'http://127.0.0.1:54321', key: 'local', host: '127.0.0.1:54321' });
    configJson(null, false);
    expect(await findServer()).toEqual(other);
  });

  it('with no server found, says where the link is', async () => {
    configJson(null, false);
    render(<App />);
    expect(await screen.findByText('Open the desk from the link your installer printed.')).toBeTruthy();
  });
});
