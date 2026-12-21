import { Refusal } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ createPairing: vi.fn() }));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z'), server: { url: 'https://abc.example.co', key: 'sb_publishable_k', token: async () => 't' } };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { PhoneSection } = await import('../src/settings/Phone.tsx');
const { PAIR_PREFIX, parsePairingCode } = await import('@open-construction/client');

const TOKEN = 'f'.repeat(64);
let logged: string[] = [];

beforeEach(() => {
  db.createPairing.mockReset().mockResolvedValue({ token: TOKEN, expiresAt: new Date('2026-12-21T04:00:00Z') });
  logged = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(JSON.stringify(a)));
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open() {
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PhoneSection />
    </QueryClientProvider>
  );
  return { user, view };
}

const codeText = () => screen.getByTestId('pairing-code').textContent!;

it('mints nothing until pressed', () => {
  open();
  expect(screen.getByRole('button', { name: 'Connect a phone' })).toBeTruthy();
  expect(db.createPairing).not.toHaveBeenCalled();
  expect(screen.queryByRole('img')).toBeNull();
});

it('shows the QR, the code with a Copy button, the link and how long it works', async () => {
  const { user } = open();
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  expect(db.createPairing).toHaveBeenCalledWith(ctx);
  const qr = await screen.findByRole('img', { name: /pairing code/i });
  expect(qr.tagName.toLowerCase()).toBe('svg');
  expect(qr.querySelectorAll('rect').length).toBeGreaterThan(50);
  expect(codeText().startsWith(PAIR_PREFIX)).toBe(true);
  expect(parsePairingCode(codeText())).toEqual({ url: 'https://abc.example.co', key: 'sb_publishable_k', token: TOKEN });
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
  expect(screen.getByTestId('pairing-link').textContent).toBe(`pocket-secretary://companion?code=${encodeURIComponent(codeText())}`);
  expect(screen.getByText('Works once, for the next hour')).toBeTruthy();
});

it('copies the code', async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  const { user } = open();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  await screen.findByRole('img', { name: /pairing code/i });
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  expect(write).toHaveBeenCalledWith(codeText());
});

it('never puts the token in the address, storage or the console', async () => {
  const { user } = open();
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  await screen.findByRole('img', { name: /pairing code/i });
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  const code = codeText();
  const secrets = [TOKEN, code, Buffer.from(code.slice(PAIR_PREFIX.length), 'base64url').toString()];
  const where = [location.href, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), logged.join('\n')];
  for (const w of where) for (const s of secrets) expect(w).not.toContain(s);
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

it('shows no code after leaving the page and coming back', async () => {
  const { user, view } = open();
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  await screen.findByRole('img', { name: /pairing code/i });
  view.unmount();
  open();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByTestId('pairing-code')).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect a phone' })).toBeTruthy();
});

it('shows the refusal’s reason and no code', async () => {
  db.createPairing.mockRejectedValue(new Refusal('not_allowed', 'Only the owner, signed in directly, can pair a phone. An agent never can.'));
  const { user } = open();
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  expect((await screen.findByRole('alert')).textContent).toMatch('Only the owner, signed in directly, can pair a phone.');
  expect(screen.queryByRole('img')).toBeNull();
});

it('a new code replaces the old one', async () => {
  const { user } = open();
  await user.click(screen.getByRole('button', { name: 'Connect a phone' }));
  await screen.findByRole('img', { name: /pairing code/i });
  db.createPairing.mockResolvedValue({ token: '1'.repeat(64), expiresAt: new Date() });
  await user.click(screen.getByRole('button', { name: 'Make a new code' }));
  await screen.findByRole('img', { name: /pairing code/i });
  expect(parsePairingCode(codeText()).token).toBe('1'.repeat(64));
});
