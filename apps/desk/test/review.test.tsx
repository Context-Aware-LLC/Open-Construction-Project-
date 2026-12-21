import { Refusal, type ChangeRequest, type DraftView, type ExpenseView, type NeedsItem, type PunchView, type Unbilled } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The database stays out of it: what each block reads, and what each button
// writes, is given here. The sums and the edits themselves are the real code.
const db = vi.hoisted(() => ({
  needsYou: vi.fn(),
  dayWork: vi.fn(),
  readyToBill: vi.fn(),
  changeRequests: vi.fn(),
  jobChoices: vi.fn(),
  apply: vi.fn(),
  confirmPunch: vi.fn(),
  finishAttention: vi.fn(),
  setJobRate: vi.fn(),
  createInvoiceDraft: vi.fn(),
  undo: vi.fn(),
}));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

// Sunday Dec 20, 7 PM in Los Angeles; already Monday in this browser's Tokyo.
const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx }));

const { ReviewPage } = await import('../src/review/ReviewPage.tsx');

const punch = (over: Partial<PunchView> = {}): PunchView => ({
  id: 'p1',
  jobId: 'j1',
  jobName: 'Kitchen',
  noJob: false,
  customer: 'Henderson',
  worker: null,
  startAt: '2026-12-20T16:00:00Z', // 8 AM
  endAt: '2026-12-21T01:42:00Z', // 5:42 PM
  hours: 9.7,
  breaks: [],
  notes: null,
  billing: 'unbilled',
  ...over,
});
const odd = (reasons: Extract<NeedsItem, { kind: 'punch' }>['reasons'], over: Partial<PunchView> = {}, canConfirm = true): NeedsItem => ({
  kind: 'punch',
  punch: punch(over),
  reasons,
  attentionId: reasons.includes('auto_clock_out') ? 'a1' : null,
  canConfirm,
});
const expense: ExpenseView = { id: 'e1', jobId: 'j1', jobName: 'Kitchen', amount: 84, merchant: 'Lumber yard', description: null, spentAt: '2026-12-20T18:00:00Z', billing: 'unbilled', hasReceipt: false, receiptPath: null };
const billable = (over: Partial<Unbilled> = {}): Unbilled => ({ job_id: 'j1', job: 'Kitchen', customer: 'Henderson', hours: 14, labor: 910, expenses: 210, amount: 1120, rate: 65, open_punch: false, ...over });
const request = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  request: 7,
  undoId: 70,
  at: '2026-12-20T20:00:00Z',
  by: 'Night Desk',
  byId: 'k1',
  undone: false,
  changes: [{ eventId: 70, table: 'customers', recordId: 'x', action: 'update', label: 'Hendersen', fields: { name: { from: 'Henderson', to: 'Hendersen' } } }],
  ...over,
});

const day = (punches: PunchView[] = [], expenses: ExpenseView[] = []) => ({ punches, expenses, hours: punches.reduce((s, p) => s + p.hours, 0), jobs: punches.length, spent: expenses.reduce((s, e) => s + e.amount, 0) });
const ready = (jobs: Unbilled[] = [], drafts: DraftView[] = []) => ({ jobs, drafts });

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.needsYou.mockResolvedValue([]);
  db.dayWork.mockResolvedValue(day());
  db.readyToBill.mockResolvedValue(ready());
  db.changeRequests.mockResolvedValue([]);
  db.jobChoices.mockResolvedValue([
    { id: 'j1', name: 'Kitchen', customer: 'Henderson' },
    { id: 'j2', name: 'Fence', customer: null },
  ]);
});

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReviewPage />
    </QueryClientProvider>
  );
  return user;
}
const block = (name: string | RegExp) => screen.getByRole('region', { name });
// A promise a test settles when it likes.
function later() {
  let done!: () => void;
  return { promise: new Promise<void>((r) => (done = r)), done: () => done() };
}

it('runs in a browser far from the business', () => {
  expect(new Date('2026-12-21T03:00:00Z').getDate()).toBe(21);
  expect(new Date().getTimezoneOffset()).toBe(-540);
});

describe('the page', () => {
  it('puts problems first, and counts them at the top', async () => {
    db.needsYou.mockResolvedValue([odd(['overlap']), { kind: 'attention', id: 'a9', title: 'New booking: Ortiz', body: null, urgent: true }]);
    open();
    expect(await screen.findByText('Needs you: 2')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Needs you', 'Today', 'Ready to bill', 'Agent changes today']);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sun, Dec 20');
    expect(db.dayWork).toHaveBeenCalledWith(expect.anything(), '2026-12-20');
  });

  it('an expense with no job can be given one', async () => {
    db.needsYou.mockResolvedValue([{ kind: 'expense', expense: { ...expense, jobId: 'none', jobName: 'No job' } }]);
    const user = open();
    const needs = block('Needs you');
    expect(await within(needs).findByText('$84.00, no job')).toBeTruthy();
    await user.click(within(needs).getByRole('button', { name: 'Fix: Lumber yard, Dec 20' }));
    await user.selectOptions(await within(needs).findByLabelText('Job'), await within(needs).findByRole('option', { name: 'Fence' }));
    await user.click(within(needs).getByRole('button', { name: 'Save' }));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'expenses', id: 'e1', set: { job_id: 'j2' } }]);
  });

  it('a break saved again after a lost reply is the same break', async () => {
    db.needsYou.mockResolvedValue([odd(['no_break'])]);
    db.apply.mockRejectedValueOnce(new Error('Failed to fetch'));
    const user = open();
    await user.click(await screen.findByRole('button', { name: /^Fix/ }));
    await user.click(screen.getByRole('button', { name: 'Add a break' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(2));
    expect(db.apply.mock.calls[1]![1]).toEqual(db.apply.mock.calls[0]![1]);
  });

  it('says so when nothing is waiting', async () => {
    open();
    expect(await screen.findByText('Nothing needs you tonight.')).toBeTruthy();
  });

  it('one block failing leaves the others up, and can be tried again', async () => {
    db.readyToBill.mockRejectedValueOnce(new Refusal('database', 'TypeError: Failed to fetch'));
    const user = open();
    await screen.findByText('Nothing needs you tonight.');
    const bill = block('Ready to bill');
    expect((await within(bill).findByRole('alert')).textContent).toMatch('Can’t reach your server.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await user.click(within(bill).getByRole('button', { name: 'Try again' }));
    expect(await within(bill).findByText('Nothing to bill.')).toBeTruthy();
  });

  it('the arrows move Today and Agent changes, and nothing else', async () => {
    const user = open();
    await screen.findByText('Nothing needs you tonight.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next day' }).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sat, Dec 19');
    await waitFor(() => expect(db.dayWork).toHaveBeenLastCalledWith(expect.anything(), '2026-12-19'));
    expect(db.changeRequests).toHaveBeenLastCalledWith(expect.anything(), {
      from: new Date('2026-12-19T08:00:00Z'),
      to: new Date('2026-12-20T08:00:00Z'),
      agentsOnly: true,
    });
    expect(db.needsYou).toHaveBeenCalledTimes(1);
    expect(db.readyToBill).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Next day' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sun, Dec 20');
  });
});

describe('needs you', () => {
  it('says why, in company time', async () => {
    db.needsYou.mockResolvedValue([
      odd(['auto_clock_out'], { id: 'p1' }),
      odd(['no_break'], { id: 'p2', hours: 11.5 }),
      odd(['running'], { id: 'p3', startAt: '2026-12-20T01:00:00Z', endAt: null }, false),
      odd(['overlap'], { id: 'p4' }),
      odd(['no_job'], { id: 'p5', noJob: true, jobName: 'No job' }, false),
      odd(['long'], { id: 'p6', hours: 15 }),
    ]);
    open();
    for (const text of ['clocked out by phone 5:42 PM', '11.5 h, no break', 'still running since Dec 19', 'overlaps another punch', 'no job', '15 h']) {
      expect(await screen.findByText(text)).toBeTruthy();
    }
    // Right only where a time can simply be confirmed; Fix everywhere.
    expect(within(block('Needs you')).getAllByRole('button', { name: /^Right/ })).toHaveLength(4);
    expect(within(block('Needs you')).getAllByRole('button', { name: /^Fix/ })).toHaveLength(6);
  });

  it('Right saves once however often it is pressed', async () => {
    const item = odd(['no_break'], { hours: 11.5 });
    db.needsYou.mockResolvedValueOnce([item]);
    const saving = later();
    db.confirmPunch.mockReturnValue(saving.promise);
    const user = open();
    const right = await screen.findByRole<HTMLButtonElement>('button', { name: /^Right/ });
    await user.dblClick(right);
    expect(right.disabled).toBe(true);
    saving.done();
    expect(await screen.findByText('Nothing needs you tonight.')).toBeTruthy();
    expect(db.confirmPunch).toHaveBeenCalledTimes(1);
    expect(db.confirmPunch).toHaveBeenCalledWith(ctx, item);
  });

  it('Done closes a notice, and a rate can be set on the spot', async () => {
    db.needsYou.mockResolvedValue([
      { kind: 'attention', id: 'a9', title: 'New booking: Ortiz', body: null, urgent: true },
      { kind: 'rate', jobId: 'j3', jobName: 'Fence', hours: 4 },
    ]);
    const user = open();
    await user.click(await screen.findByRole('button', { name: /^Done/ }));
    await waitFor(() => expect(db.finishAttention).toHaveBeenCalledWith(ctx, 'a9'));
    const rate = screen.getByLabelText(/Hourly rate/);
    await user.type(rate, 'x');
    await user.click(screen.getByRole('button', { name: 'Set rate' }));
    expect((await screen.findByRole('alert')).textContent).toMatch('Enter a rate above zero.');
    await user.clear(rate);
    await user.type(rate, '62.50');
    await user.click(screen.getByRole('button', { name: 'Set rate' }));
    await waitFor(() => expect(db.setJobRate).toHaveBeenCalledWith(ctx, 'j3', 62.5));
  });

  it('Fix opens the editor in place; Escape puts everything back', async () => {
    db.needsYou.mockResolvedValue([odd(['no_break'], { hours: 11.5 })]);
    const user = open();
    const fix = await screen.findByRole('button', { name: /^Fix/ });
    await user.click(fix);
    const job = await screen.findByLabelText('Job');
    expect(document.activeElement).toBe(job);
    expect(fix.closest('li')!.contains(job)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('Job')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Fix/ }));
  });
});

describe('editing', () => {
  async function editPunch() {
    db.dayWork.mockResolvedValue(day([punch()]));
    const user = open();
    await user.click(await screen.findByRole('button', { name: /^Edit Kitchen/ }));
    return user;
  }
  const type = async (user: ReturnType<typeof userEvent.setup>, label: string, value: string) => {
    const input = screen.getByLabelText<HTMLInputElement>(label);
    await user.clear(input);
    await user.type(input, value);
  };

  it('shows and saves company time, once, then refreshes every block', async () => {
    const user = await editPunch();
    expect(screen.getByLabelText<HTMLInputElement>('End').value).toBe('2026-12-20T17:42');
    await type(user, 'End', '2026-12-20T16:30');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('End')).toBeNull());
    expect(db.apply).toHaveBeenCalledTimes(1);
    expect(db.apply).toHaveBeenCalledWith(ctx, [
      { op: 'update', table: 'punches', id: 'p1', set: { end_at: '2026-12-21T00:30:00.000Z', status: 'clocked-out', end_source: 'manual' } },
    ]);
    for (const read of [db.needsYou, db.dayWork, db.readyToBill, db.changeRequests]) expect(read).toHaveBeenCalledTimes(2);
  });

  it('saving with nothing changed writes nothing', async () => {
    const user = await editPunch();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('End')).toBeNull());
    expect(db.apply).not.toHaveBeenCalled();
  });

  it('a punch an agent has billed since: the reason shows and the typing stays', async () => {
    const user = await editPunch();
    await type(user, 'Notes', 'Cabinets and trim');
    db.apply.mockRejectedValue(new Refusal('billing_locked', 'This punch is billed; its details are locked.', 'Void the invoice or report it is on (or mark it unpaid) to edit it.'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toMatch('This punch is billed; its details are locked. Void the invoice');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Cabinets and trim');
  });

  it('an open editor outlives its row leaving the list', async () => {
    db.needsYou.mockResolvedValueOnce([odd(['no_break'], { hours: 11.5 })]);
    const user = open();
    await user.click(await screen.findByRole('button', { name: /^Fix/ }));
    await type(user, 'Notes', 'Half typed');
    window.dispatchEvent(new Event('visibilitychange')); // back to the tab: every block reads again
    await waitFor(() => expect(db.needsYou).toHaveBeenCalledTimes(2));
    await screen.findByText('Needs you: 0');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Half typed');
  });

  it('adds and removes breaks', async () => {
    const user = await editPunch();
    await user.click(screen.getByRole('button', { name: 'Add a break' }));
    expect(screen.getByLabelText<HTMLInputElement>('Break 1 start').value).toBe('2026-12-20T12:00');
    await type(user, 'Break 1 end', '2026-12-20T12:45');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([
      { op: 'insert', table: 'breaks', if_absent: true, rows: [expect.objectContaining({ punch_id: 'p1', start_at: '2026-12-20T20:00:00.000Z', end_at: '2026-12-20T20:45:00.000Z' })] },
    ]);
  });

  it('an expense’s amount is checked before it is sent', async () => {
    db.dayWork.mockResolvedValue(day([], [expense]));
    const user = open();
    await user.click(await screen.findByRole('button', { name: /^Edit Lumber yard/ }));
    await type(user, 'Amount', '0');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter an amount above zero.');
    await type(user, 'Amount', '90.50');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledWith(ctx, [{ op: 'update', table: 'expenses', id: 'e1', set: { amount: 90.5 } }]));
  });

  it('billed and paid work says so and can’t be edited', async () => {
    db.dayWork.mockResolvedValue(day([punch({ billing: 'billed' }), punch({ id: 'p2', billing: 'paid' })]));
    open();
    expect(await screen.findByText('On an invoice or report')).toBeTruthy();
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });

  it('sums the day, and names the worker when there is one to name', async () => {
    db.dayWork.mockResolvedValue({ ...day([punch({ worker: 'Ana', hours: 7.5 })], [expense]), jobs: 2 });
    open();
    expect(await screen.findByText('7.5 h · 2 jobs · $84.00 expenses')).toBeTruthy();
    expect(screen.getByText('Ana')).toBeTruthy();
  });
});

describe('ready to bill', () => {
  it('drafts an invoice, opens it, and it joins the list with a way back in', async () => {
    location.hash = '';
    db.createInvoiceDraft.mockResolvedValue({ id: 'i1', skippedOpen: 0 });
    db.readyToBill.mockResolvedValueOnce(ready([billable()]));
    db.readyToBill.mockResolvedValue(ready([], [{ kind: 'invoice', id: 'i1', title: 'Kitchen', total: 1120 }]));
    const user = open();
    expect(await screen.findByText('14 h + $210.00 = $1,120.00')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Draft invoice/ }));
    expect(await screen.findByText('Invoice draft, Kitchen')).toBeTruthy();
    expect(db.createInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(db.createInvoiceDraft).toHaveBeenCalledWith(ctx, { jobId: 'j1' });
    expect(location.hash).toBe('#/invoice/i1');
    expect(screen.getByRole('link', { name: 'Review and issue: invoice draft, Kitchen' }).getAttribute('href')).toBe('#/invoice/i1');
  });

  it('a job with hours and no rate says so instead', async () => {
    db.readyToBill.mockResolvedValue(ready([billable({ rate: null, labor: 0, amount: 210 })]));
    open();
    expect(await screen.findByText('Needs a rate')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Draft invoice/ })).toBeNull();
  });
});

describe('agent changes', () => {
  it('a new record lists only what was filled in', async () => {
    const fields = { address: { from: null, to: '' }, phone: { from: null, to: '555-0100' } };
    db.changeRequests.mockResolvedValue([request({ changes: [{ eventId: 1, table: 'customers', recordId: 'x', action: 'insert', label: 'Ruiz', fields }] })]);
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'See' }));
    expect(screen.getByText('phone: 555-0100')).toBeTruthy();
    expect(screen.queryByText(/^address/)).toBeNull();
  });

  it('counts what stands, shows what changed, and asks twice before undoing', async () => {
    db.changeRequests.mockResolvedValue([request(), request({ request: 6, undoId: 60, undone: true })]);
    const user = open();
    const changes = block('Agent changes today');
    expect(await within(changes).findByText('1')).toBeTruthy();
    expect(within(changes).queryByText(/Night Desk/)).toBeNull();
    await user.click(within(changes).getByRole('button', { name: 'See' }));
    expect(within(changes).getAllByText(/Night Desk/)).toHaveLength(2);
    expect(within(changes).getAllByText('Changed customer Hendersen')).toHaveLength(2);
    expect(within(changes).getAllByText('name: Henderson → Hendersen')).toHaveLength(2);
    expect(within(changes).getByText('Undone')).toBeTruthy();

    await user.click(within(changes).getByRole('button', { name: /^Undo/ }));
    expect(db.undo).not.toHaveBeenCalled();
    db.changeRequests.mockResolvedValue([request({ undone: true })]);
    await user.click(within(changes).getByRole('button', { name: 'Press again to undo' }));
    await waitFor(() => expect(db.undo).toHaveBeenCalledWith(ctx, 70));
    expect(await within(changes).findByText('0')).toBeTruthy();
  });

  it('shows why an undo was refused', async () => {
    db.changeRequests.mockResolvedValue([request()]);
    db.undo.mockRejectedValue(new Refusal('changed_since', 'The customers record x changed after change 70.', 'Undo the later changes first, or edit the record directly.'));
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'See' }));
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    await user.click(screen.getByRole('button', { name: 'Press again to undo' }));
    expect((await screen.findByRole('alert')).textContent).toMatch('changed after change 70. Undo the later changes first');
  });

  it('what an agent wrote is shown as text', async () => {
    db.changeRequests.mockResolvedValue([request({ changes: [{ eventId: 1, table: 'customers', recordId: 'x', action: 'insert', label: '<img src=x onerror=alert(1)>', fields: {} }] })]);
    const user = open();
    await user.click(await screen.findByRole('button', { name: 'See' }));
    expect(screen.getByText('Added customer <img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });
});
