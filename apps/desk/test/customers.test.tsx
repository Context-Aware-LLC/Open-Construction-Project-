import { Refusal, type CustomerRow, type CustomerView } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  customerList: vi.fn(),
  customerView: vi.fn(),
  apply: vi.fn(),
}));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const session = vi.hoisted(() => ({ level: 'money' as 'look' | 'paperwork' | 'money' }));
const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({
  useCtx: () => () => ctx,
  useSession: () => ({ company: { ...company, level: session.level } }),
}));

const { CustomersPage } = await import('../src/customers/CustomersPage.tsx');
const { CustomerPage } = await import('../src/customers/CustomerPage.tsx');

const row = (over: Partial<CustomerRow> = {}): CustomerRow => ({ id: 'c1', name: 'Henderson', phone: '555-0100', email: null, address: '12 Oak St', owed: 0, unbilled: 0, ...over });
const full = (over: Partial<CustomerView> = {}): CustomerView => ({
  ...row({ owed: 459, unbilled: 120.25 }),
  notes: 'Gate code 42',
  hourlyRate: 60,
  language: null,
  jobs: [
    { id: 'j1', name: 'Kitchen', status: 'active', rate: null },
    { id: 'j2', name: 'Old deck', status: 'archived', rate: 55 },
  ],
  upcoming: [
    {
      id: 'a1',
      date: '2026-12-22',
      time: '08:30',
      endTime: null,
      half: 'morning',
      kind: 'work',
      status: 'booked',
      customer: { id: 'c1', name: 'Henderson', phone: null, address: null },
      job: { id: 'j1', name: 'Kitchen' },
      notes: null,
      tasks: [],
      source: 'app',
    },
  ],
  unpaid: [{ id: 'i1', number: 12, total: 459, dueDate: '2026-12-30' }],
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.customerList.mockResolvedValue({ rows: [row(), row({ id: 'c2', name: 'Ruiz', phone: null, address: null })], more: false });
  db.customerView.mockResolvedValue(full());
  db.apply.mockResolvedValue([]);
  session.level = 'money';
  location.hash = '#/customers';
});

function show(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('the customer list', () => {
  it('lists customers, each a link to their page, with what they owe', async () => {
    db.customerList.mockResolvedValue({ rows: [row({ owed: 459 }), row({ id: 'c2', name: 'Ruiz' })], more: false });
    show(<CustomersPage />);
    const link = await screen.findByRole('link', { name: 'Henderson' });
    expect(link.getAttribute('href')).toBe('#/customer/c1');
    expect(screen.getByRole('link', { name: 'Ruiz' })).toBeTruthy();
    expect(screen.getByText(/owes \$459\.00/)).toBeTruthy();
    expect(db.customerList).toHaveBeenCalledWith(ctx, { text: '', page: 0 });
  });

  it('searches as the owner types', async () => {
    const user = userEvent.setup();
    show(<CustomersPage />);
    await screen.findByRole('link', { name: 'Henderson' });
    await user.type(screen.getByRole('searchbox', { name: 'Find a customer' }), 'Smith, (Jr)');
    await waitFor(() => expect(db.customerList).toHaveBeenLastCalledWith(ctx, { text: 'Smith, (Jr)', page: 0 }));
  });

  it('shows more on request, and only when there is more', async () => {
    const user = userEvent.setup();
    db.customerList.mockImplementation(async (_c: unknown, o: { page: number }) =>
      o.page === 0 ? { rows: [row()], more: true } : { rows: [row({ id: 'c9', name: 'Zhang' })], more: false }
    );
    show(<CustomersPage />);
    await screen.findByRole('link', { name: 'Henderson' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByRole('link', { name: 'Zhang' });
    expect(screen.getByRole('link', { name: 'Henderson' })).toBeTruthy();
    expect(db.customerList).toHaveBeenLastCalledWith(ctx, { text: '', page: 1 });
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeFalsy();
  });

  it('renders a name as text, never as markup', async () => {
    db.customerList.mockResolvedValue({ rows: [row({ name: '<img src=x onerror=alert(1)>' })], more: false });
    const { container } = show(<CustomersPage />);
    await screen.findByText('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
  });

  it('adds a customer, then opens their page', async () => {
    const user = userEvent.setup();
    show(<CustomersPage />);
    await user.click(await screen.findByRole('button', { name: 'Add customer' }));
    const form = screen.getByRole('form', { name: 'New customer' });
    await user.type(within(form).getByLabelText('Name'), 'Kim');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    const [, ops] = db.apply.mock.calls[0]!;
    expect(ops[0]).toMatchObject({ op: 'insert', table: 'customers', rows: [{ name: 'Kim', phone: null }] });
    await waitFor(() => expect(location.hash).toBe(`#/customer/${ops[0].rows[0].id}`));
  });

  it('hides Add from someone who can only look', async () => {
    session.level = 'look';
    show(<CustomersPage />);
    await screen.findByRole('link', { name: 'Henderson' });
    expect(screen.queryByRole('button', { name: 'Add customer' })).toBeFalsy();
  });
});

describe('a customer’s page', () => {
  beforeEach(() => {
    location.hash = '#/customer/c1';
  });

  it('lists jobs, upcoming visits and what they owe, each linked', async () => {
    show(<CustomerPage id="c1" />);
    await screen.findByRole('heading', { name: 'Henderson' });
    expect(screen.getByRole('link', { name: 'Kitchen' }).getAttribute('href')).toBe('#/job/j1');
    expect(screen.getByRole('link', { name: 'Old deck' }).getAttribute('href')).toBe('#/job/j2');
    expect(screen.getByText(/^Archived/)).toBeTruthy();
    expect(screen.getByText(/8:30 AM/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Invoice 12/ }).getAttribute('href')).toBe('#/invoice/i1');
    expect(screen.getByText(/Owes \$459\.00/)).toBeTruthy();
    expect(screen.getByText(/Unbilled \$120\.25/)).toBeTruthy();
    expect(screen.getByText('12 Oak St')).toBeTruthy();
    expect(db.customerView).toHaveBeenCalledWith(ctx, 'c1');
  });

  it('saves only the changed fields', async () => {
    const user = userEvent.setup();
    show(<CustomerPage id="c1" />);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit customer' });
    const phone = within(form).getByLabelText('Phone');
    await user.clear(phone);
    await user.type(phone, '555-0199');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'customers', id: 'c1', set: { phone: '555-0199' } }]);
  });

  it('keeps what was typed when the database refuses', async () => {
    const user = userEvent.setup();
    show(<CustomerPage id="c1" />);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit customer' });
    const rate = within(form).getByLabelText('Hourly rate');
    await user.clear(rate);
    await user.type(rate, 'abc');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await within(form).findByRole('alert')).textContent).toMatch(/isn’t an hourly rate/);
    expect(within(form).getByLabelText<HTMLInputElement>('Hourly rate').value).toBe('abc');
    expect(db.apply).not.toHaveBeenCalled();
  });

  it('deletes on the second press, then goes back to the list', async () => {
    const user = userEvent.setup();
    db.customerView.mockResolvedValue(full({ jobs: [], upcoming: [], unpaid: [] }));
    show(<CustomerPage id="c1" />);
    const button = await screen.findByRole('button', { name: 'Delete Henderson' });
    await user.click(button);
    expect(db.apply).not.toHaveBeenCalled();
    await user.click(button);
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'delete', table: 'customers', ids: ['c1'] }]);
    await waitFor(() => expect(location.hash).toBe('#/customers'));
  });

  it('says why a delete is refused and offers Archive jobs, without retrying', async () => {
    const user = userEvent.setup();
    db.apply.mockRejectedValueOnce(new Refusal('in_use', 'Other records still point at this one (jobs).', 'Remove or move those first.'));
    show(<CustomerPage id="c1" />);
    const button = await screen.findByRole('button', { name: 'Delete Henderson' });
    await user.click(button);
    await user.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Other records still point at this one');
    expect(db.apply).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe('#/customer/c1');

    // Archive jobs asks twice too, then archives the active ones only.
    const archive = screen.getByRole('button', { name: 'Archive jobs' });
    await user.click(archive);
    expect(db.apply).toHaveBeenCalledTimes(1);
    await user.click(archive);
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(2));
    const ops = db.apply.mock.calls[1]![1];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'update', table: 'jobs', id: 'j1', set: { status: 'archived' } });
  });

  it('shows no Edit or Delete to someone who can only look', async () => {
    session.level = 'look';
    show(<CustomerPage id="c1" />);
    await screen.findByRole('heading', { name: 'Henderson' });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeFalsy();
    expect(screen.queryByRole('button', { name: 'Delete Henderson' })).toBeFalsy();
  });

  it('renders a name as text, never as markup', async () => {
    db.customerView.mockResolvedValue(full({ name: '<img src=x onerror=alert(1)>', notes: '<b>hi</b>' }));
    const { container } = show(<CustomerPage id="c1" />);
    await screen.findByRole('heading', { name: '<img src=x onerror=alert(1)>' });
    expect(container.querySelector('img, b')).toBeNull();
  });
});
