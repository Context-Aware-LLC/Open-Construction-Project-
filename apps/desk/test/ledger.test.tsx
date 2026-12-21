import { Refusal, type ExpenseView, type PunchFlag, type PunchView } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  punchesIn: vi.fn(),
  expensesIn: vi.fn(),
  receiptBlob: vi.fn(),
  jobChoices: vi.fn(),
  apply: vi.fn(),
}));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

// Sunday Dec 20, 7 PM in Los Angeles; already Monday in this browser's Tokyo.
const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { TimePage } = await import('../src/ledger/TimePage.tsx');
const { ExpensesPage } = await import('../src/ledger/ExpensesPage.tsx');
const { SCREENS } = await import('../src/screens.ts');

const punch = (over: Partial<PunchView & { flags: PunchFlag[] }> = {}): PunchView & { flags: PunchFlag[] } => ({
  id: 'p1',
  jobId: 'j1',
  jobName: 'Kitchen',
  noJob: false,
  customer: 'Henderson',
  worker: null,
  startAt: '2026-12-18T16:00:00Z', // Dec 18, 8 AM
  endAt: '2026-12-19T01:42:00Z',
  hours: 9.7,
  breaks: [],
  notes: null,
  billing: 'unbilled',
  flags: [],
  ...over,
});
const expense = (over: Partial<ExpenseView> = {}): ExpenseView => ({
  id: 'e1',
  jobId: 'j1',
  jobName: 'Kitchen',
  amount: 84,
  merchant: 'Lumber yard',
  description: null,
  spentAt: '2026-12-18T18:00:00Z',
  billing: 'unbilled',
  hasReceipt: false,
  receiptPath: null,
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.punchesIn.mockResolvedValue({ punches: [], hours: 0 });
  db.expensesIn.mockResolvedValue({ expenses: [], total: 0 });
  db.jobChoices.mockResolvedValue([
    { id: 'j1', name: 'Kitchen', customer: 'Henderson' },
    { id: 'j2', name: 'Fence', customer: null },
  ]);
  URL.createObjectURL = vi.fn(() => 'blob:receipt');
  URL.revokeObjectURL = vi.fn();
});

function open(page: ReactNode) {
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>);
  return user;
}

it('runs in a browser far from the business', () => {
  expect(new Date().getTimezoneOffset()).toBe(-540);
});

it('both pages are in the menu', () => {
  expect(SCREENS.map((s) => s.key)).toEqual(expect.arrayContaining(['time', 'expenses']));
});

describe('time', () => {
  it('starts on the last 7 company days ending today', async () => {
    open(<TimePage />);
    await waitFor(() => expect(db.punchesIn).toHaveBeenCalled());
    expect(db.punchesIn).toHaveBeenCalledWith(expect.anything(), { from: '2026-12-14', to: '2026-12-20', jobId: undefined });
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-12-14');
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-12-20');
  });

  it('reads again when the range or the job changes', async () => {
    const user = open(<TimePage />);
    await waitFor(() => expect(db.punchesIn).toHaveBeenCalledTimes(1));
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2026-12-01');
    await waitFor(() => expect(db.punchesIn).toHaveBeenLastCalledWith(expect.anything(), { from: '2026-12-01', to: '2026-12-20', jobId: undefined }));
    await user.selectOptions(await screen.findByLabelText('Job'), await screen.findByRole('option', { name: 'Fence' }));
    await waitFor(() => expect(db.punchesIn).toHaveBeenLastCalledWith(expect.anything(), { from: '2026-12-01', to: '2026-12-20', jobId: 'j2' }));
  });

  it('shows each punch with its day, hours and odd-punch flags, and totals them', async () => {
    db.punchesIn.mockResolvedValue({ punches: [punch({ flags: ['overlap'] }), punch({ id: 'p2', hours: 4, flags: [] })], hours: 13.7 });
    open(<TimePage />);
    expect(await screen.findByText('13.7 h · 2 entries')).toBeTruthy();
    expect(screen.getByText('overlaps another punch')).toBeTruthy();
    expect(screen.getAllByText(/Dec 18, 8:00 AM to 5:42 PM/).length).toBeGreaterThan(0);
  });

  it('opens a punch in place to edit it', async () => {
    db.punchesIn.mockResolvedValue({ punches: [punch()], hours: 9.7 });
    const user = open(<TimePage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Kitchen, Dec 18, 8:00 AM' }));
    const form = await screen.findByRole('form', { name: 'Edit time on Kitchen' });
    expect(within(form).getByLabelText('Start')).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Add a break' }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalled());
    expect(db.apply.mock.calls[0]![1][0]).toMatchObject({ table: 'breaks' });
  });

  it('shows the lock reason, not an editor, on a billed punch', async () => {
    db.punchesIn.mockResolvedValue({ punches: [punch({ billing: 'billed' })], hours: 9.7 });
    open(<TimePage />);
    expect(await screen.findByText('On an invoice or report')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });

  it('names the worker only when there is one', async () => {
    db.punchesIn.mockResolvedValue({ punches: [punch({ worker: 'Pat' })], hours: 9.7 });
    open(<TimePage />);
    expect(await screen.findByText('Pat')).toBeTruthy();
  });

  it('says so when the range is empty', async () => {
    open(<TimePage />);
    expect(await screen.findByText('No time in that range.')).toBeTruthy();
  });

  it('shows the database’s own reason when a read is refused', async () => {
    db.punchesIn.mockRejectedValue(new Refusal('permission_level', 'Not allowed here.'));
    open(<TimePage />);
    expect(await screen.findByText(/Not allowed here\./)).toBeTruthy();
  });
});

describe('expenses', () => {
  it('starts on the last 7 company days and refetches on a change', async () => {
    const user = open(<ExpensesPage />);
    await waitFor(() => expect(db.expensesIn).toHaveBeenCalledWith(expect.anything(), { from: '2026-12-14', to: '2026-12-20', jobId: undefined }));
    const to = screen.getByLabelText('To');
    await user.clear(to);
    await user.type(to, '2026-12-19');
    await waitFor(() => expect(db.expensesIn).toHaveBeenLastCalledWith(expect.anything(), { from: '2026-12-14', to: '2026-12-19', jobId: undefined }));
    await user.selectOptions(await screen.findByLabelText('Job'), await screen.findByRole('option', { name: 'Fence' }));
    await waitFor(() => expect(db.expensesIn).toHaveBeenLastCalledWith(expect.anything(), { from: '2026-12-14', to: '2026-12-19', jobId: 'j2' }));
  });

  it('lists them with the total', async () => {
    db.expensesIn.mockResolvedValue({ expenses: [expense(), expense({ id: 'e2', merchant: 'Paint', amount: 16 })], total: 100 });
    open(<ExpensesPage />);
    expect(await screen.findByText('$100.00 · 2 expenses')).toBeTruthy();
    expect(screen.getByText('Paint')).toBeTruthy();
  });

  it('shows the receipt beside the fields as a blob image', async () => {
    db.expensesIn.mockResolvedValue({ expenses: [expense({ hasReceipt: true, receiptPath: 'c1/receipts/r1.png' })], total: 84 });
    db.receiptBlob.mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
    const user = open(<ExpensesPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Lumber yard' }));
    const img = (await screen.findByRole('img', { name: 'Receipt' })) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('blob:receipt');
    expect(db.receiptBlob).toHaveBeenCalledWith(expect.anything(), 'c1/receipts/r1.png');
    expect(screen.getByLabelText('Amount')).toBeTruthy();
  });

  it('a missing receipt says so and the editor still works', async () => {
    db.expensesIn.mockResolvedValue({ expenses: [expense({ hasReceipt: true, receiptPath: 'c1/receipts/gone.png' })], total: 84 });
    db.receiptBlob.mockRejectedValue(new Refusal('not_found', 'That receipt is missing from storage.'));
    const user = open(<ExpensesPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Lumber yard' }));
    expect(await screen.findByText('Receipt not found')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    await user.clear(screen.getByLabelText('Bought from'));
    await user.type(screen.getByLabelText('Bought from'), 'Depot');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalled());
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'expenses', id: 'e1', set: { merchant: 'Depot' } }]);
  });

  it('a billed expense shows the lock reason, not an editor', async () => {
    db.expensesIn.mockResolvedValue({ expenses: [expense({ billing: 'paid' })], total: 84 });
    open(<ExpensesPage />);
    expect(await screen.findByText('Paid')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });
});
