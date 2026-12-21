import { Refusal, type ChangeRequest } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ changeRequests: vi.fn(), changeSources: vi.fn(), undo: vi.fn() }));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

// Sunday Dec 20, 7 PM in Los Angeles; already Monday in this browser's Tokyo.
const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { ActivityPage } = await import('../src/activity/ActivityPage.tsx');
const { SCREENS } = await import('../src/screens.ts');

const request = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  request: 7,
  undoId: 70,
  at: '2026-12-18T20:00:00Z', // Dec 18, 12:00 PM
  by: 'Night Desk',
  byId: 'k1',
  undone: false,
  changes: [{ eventId: 70, table: 'customers', recordId: 'x', action: 'update', label: 'Hendersen', fields: { name: { from: 'Henderson', to: 'Hendersen' } } }],
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.changeRequests.mockResolvedValue([]);
  db.changeSources.mockResolvedValue([
    { id: 'k1', name: 'Night Desk' },
    { id: 'k2', name: 'Day Desk' },
    { id: 'app', name: 'The app' },
  ]);
});

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ActivityPage />
    </QueryClientProvider>
  );
  return user;
}

it('is in the menu', () => {
  expect(SCREENS.map((s) => s.key)).toContain('activity');
});

it('starts on the last 7 company days, everyone', async () => {
  open();
  await waitFor(() => expect(db.changeRequests).toHaveBeenCalled());
  const [, opts] = db.changeRequests.mock.calls[0]!;
  // Dec 14 00:00 to Dec 21 00:00 in Los Angeles.
  expect(opts.from.toISOString()).toBe('2026-12-14T08:00:00.000Z');
  expect(opts.to.toISOString()).toBe('2026-12-21T08:00:00.000Z');
  expect(opts).toMatchObject({ agentsOnly: false, by: undefined });
  expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-12-14');
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-12-20');
  expect(await screen.findByText('No changes in that range.')).toBeTruthy();
});

it('reads again for the agent picked, and for the app', async () => {
  const user = open();
  await waitFor(() => expect(db.changeRequests).toHaveBeenCalledTimes(1));
  await user.selectOptions(await screen.findByLabelText('Made by'), await screen.findByRole('option', { name: 'Day Desk' }));
  await waitFor(() => expect(db.changeRequests).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ by: 'k2' })));
  await user.selectOptions(screen.getByLabelText('Made by'), screen.getByRole('option', { name: 'The app' }));
  await waitFor(() => expect(db.changeRequests).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ by: 'app' })));
});

it('shows who, when, and a before-and-after line, and asks twice before undoing', async () => {
  db.changeRequests.mockResolvedValue([request()]);
  const user = open();
  expect(await screen.findByText('Dec 18, 12:00 PM · Night Desk')).toBeTruthy();
  expect(screen.getByText('Changed customer Hendersen')).toBeTruthy();
  expect(screen.getByText('name: Henderson → Hendersen')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Undo/ }));
  expect(db.undo).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Press again to undo' }));
  await waitFor(() => expect(db.undo).toHaveBeenCalledWith(ctx, 70));
});

it('says an undone request is undone, with no Undo', async () => {
  db.changeRequests.mockResolvedValue([request({ undone: true })]);
  open();
  expect(await screen.findByText('Undone')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
});

it('shows why an undo was refused', async () => {
  db.changeRequests.mockResolvedValue([request()]);
  db.undo.mockRejectedValue(new Refusal('changed_since', 'The customers record x changed after change 70.', 'Undo the later changes first, or edit the record directly.'));
  const user = open();
  await user.click(await screen.findByRole('button', { name: /^Undo/ }));
  await user.click(screen.getByRole('button', { name: 'Press again to undo' }));
  expect((await screen.findByRole('alert')).textContent).toMatch('changed after change 70. Undo the later changes first');
});
