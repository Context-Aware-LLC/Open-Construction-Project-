import { Refusal, type AppointmentView } from '@open-construction/client';
import { addDays } from '@open-construction/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  weekOf: vi.fn(),
  customerChoices: vi.fn(),
  jobsOf: vi.fn(),
  apply: vi.fn(),
}));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

// Sunday Dec 20, 7 PM in Los Angeles; already Monday in this browser's Tokyo.
const session = vi.hoisted(() => ({ level: 'money' as 'look' | 'paperwork' | 'money' }));
const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({
  useCtx: () => () => ctx,
  useSession: () => ({ company: { ...company, level: session.level } }),
}));

const { CalendarPage } = await import('../src/calendar/CalendarPage.tsx');

const visit = (over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: 'a1',
  date: '2026-12-16',
  time: '08:30',
  endTime: '10:00',
  half: 'morning',
  kind: 'work',
  status: 'booked',
  customer: { id: 'c1', name: 'Henderson', phone: '555-0100', address: '12 Oak St' },
  job: { id: 'j1', name: 'Kitchen' },
  notes: null,
  tasks: [],
  source: 'app',
  ...over,
});

let visits: AppointmentView[] = [];

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  visits = [visit()];
  db.weekOf.mockImplementation(async (_ctx: unknown, any: string) => {
    const monday = addDays(any, -((new Date(`${any}T12:00:00Z`).getUTCDay() + 6) % 7));
    return { days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)), appointments: visits };
  });
  db.customerChoices.mockResolvedValue([{ id: 'c1', name: 'Henderson' }]);
  db.jobsOf.mockResolvedValue([{ id: 'j1', name: 'Kitchen' }]);
  db.apply.mockResolvedValue([]);
  session.level = 'money';
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CalendarPage />
    </QueryClientProvider>
  );
}
const loaded = () => screen.findByRole('heading', { name: /Sun, Dec 20/ });

describe('the week', () => {
  it('shows seven days, Monday first, with today marked', async () => {
    show();
    await loaded();
    const days = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(days).toEqual(['Mon, Dec 14', 'Tue, Dec 15', 'Wed, Dec 16', 'Thu, Dec 17', 'Fri, Dec 18', 'Sat, Dec 19', 'Sun, Dec 20']);
    expect(db.weekOf).toHaveBeenCalledWith(ctx, '2026-12-20', { cancelled: false });
    expect(screen.getByRole('heading', { name: 'Sun, Dec 20' }).closest('li')!.getAttribute('aria-current')).toBe('date');
    expect(screen.getByRole('heading', { name: 'Sat, Dec 19' }).closest('li')!.getAttribute('aria-current')).toBeNull();
    expect(screen.getByText('Today')).toBeTruthy();
  });

  it('shows each visit with its time, customer and job', async () => {
    visits = [
      visit(),
      visit({ id: 'a2', date: '2026-12-16', time: null, endTime: null, half: 'morning', customer: { id: 'c2', name: 'Ruiz', phone: null, address: null }, job: null }),
      visit({ id: 'a3', date: '2026-12-17', time: null, endTime: null, half: 'afternoon', source: 'web', customer: { id: 'c3', name: 'Kim', phone: null, address: null }, job: null }),
    ];
    show();
    await loaded();
    const wed = within(screen.getByRole('heading', { name: 'Wed, Dec 16' }).closest('li')!);
    expect(wed.getByText('8:30 AM to 10:00 AM')).toBeTruthy();
    expect(wed.getByText('Henderson')).toBeTruthy();
    expect(wed.getByText('Kitchen')).toBeTruthy();
    expect(wed.getByText('Morning')).toBeTruthy();
    expect(wed.getByText('Ruiz')).toBeTruthy();
    expect(wed.queryByText('Booked online')).toBeFalsy();
    const thu = within(screen.getByRole('heading', { name: 'Thu, Dec 17' }).closest('li')!);
    expect(thu.getByText('Afternoon')).toBeTruthy();
    expect(thu.getByText('Booked online')).toBeTruthy();
  });

  it('moves a week at a time', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    await screen.findByRole('heading', { name: 'Mon, Dec 21' });
    expect(db.weekOf).toHaveBeenLastCalledWith(ctx, '2026-12-27', { cancelled: false });
    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    await screen.findByRole('heading', { name: 'Mon, Dec 7' });
    await user.click(screen.getByRole('button', { name: 'This week' }));
    await loaded();
  });
});

describe('booking', () => {
  it('opens the form on the day that was clicked and saves once', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Add on Tue, Dec 15' }));
    const form = screen.getByRole('form', { name: 'New appointment' });
    expect(within(form).getByLabelText<HTMLInputElement>('Date').value).toBe('2026-12-15');

    await user.selectOptions(await within(form).findByLabelText('Customer'), 'Henderson');
    await waitFor(() => expect(db.jobsOf).toHaveBeenCalledWith(ctx, 'c1'));
    await user.selectOptions(await within(form).findByLabelText('Job'), 'Kitchen');
    await user.type(within(form).getByLabelText('Starts'), '09:15');
    await user.type(within(form).getByLabelText('Tasks'), 'Measure{Enter}Order tile');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    const [, ops] = db.apply.mock.calls[0]!;
    expect(ops).toHaveLength(1);
    expect(ops[0].rows[0]).toMatchObject({ customer_id: 'c1', job_id: 'j1', date: '2026-12-15', time: '09:15', half: 'morning', source: 'app', status: 'booked' });
    expect(ops[0].rows[0].tasks.map((t: { text: string }) => t.text)).toEqual(['Measure', 'Order tile']);
    await waitFor(() => expect(screen.queryByRole('form')).toBeFalsy());
  });

  it('searches customers as the owner types', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Add on Tue, Dec 15' }));
    await user.type(screen.getByRole('searchbox', { name: 'Find a customer' }), 'hen');
    await waitFor(() => expect(db.customerChoices).toHaveBeenCalledWith(ctx, 'hen'));
  });

  it('shows the database’s reason and keeps what was typed', async () => {
    const user = userEvent.setup();
    db.apply.mockRejectedValue(new Refusal('invalid', 'The visit has to end after it starts.', 'Move the end later.'));
    show();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Edit Henderson on Wed, Dec 16' }));
    const form = screen.getByRole('form', { name: 'Edit appointment' });
    const notes = within(form).getByLabelText('Notes');
    await user.type(notes, 'Gate code 42');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await within(form).findByRole('alert')).textContent).toContain('The visit has to end after it starts.');
    expect(within(form).getByRole('alert').textContent).toContain('Move the end later.');
    expect(within(form).getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Gate code 42');
    expect(within(form).getByLabelText<HTMLInputElement>('Starts').value).toBe('08:30');
  });

  it('edits an appointment in place, writing only what changed', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Edit Henderson on Wed, Dec 16' }));
    const form = screen.getByRole('form', { name: 'Edit appointment' });
    await user.type(within(form).getByLabelText('Notes'), 'Call first');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'appointments', id: 'a1', set: { notes: 'Call first' } }]);
  });
});

describe('cancelling', () => {
  it('needs a second press, then marks it cancelled', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    const button = screen.getByRole('button', { name: 'Cancel Henderson on Wed, Dec 16' });
    await user.click(button);
    expect(db.apply).not.toHaveBeenCalled();
    expect(button.textContent).toMatch(/sure|again/i);
    await user.click(button);
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'appointments', id: 'a1', set: { status: 'cancelled' } }]);
  });

  it('can show cancelled visits, with no way to act on them', async () => {
    const user = userEvent.setup();
    visits = [visit({ status: 'cancelled' })];
    show();
    await loaded();
    await user.click(screen.getByRole('checkbox', { name: 'Show cancelled' }));
    await waitFor(() => expect(db.weekOf).toHaveBeenLastCalledWith(ctx, '2026-12-20', { cancelled: true }));
    expect(await screen.findByText('Cancelled')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Cancel Henderson/ })).toBeFalsy();
  });
});

describe('the look level', () => {
  it('reads the week but has no way to change it', async () => {
    session.level = 'look';
    show();
    await loaded();
    expect(screen.getByText('Henderson')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeFalsy();
    expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeFalsy();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeFalsy();
  });
});
