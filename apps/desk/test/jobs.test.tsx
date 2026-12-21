import { Refusal, type JobRow, type JobView } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  jobList: vi.fn(),
  jobView: vi.fn(),
  photoBlob: vi.fn(),
  customerChoices: vi.fn(),
  jobChoices: vi.fn(),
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

const { JobsPage } = await import('../src/jobs/JobsPage.tsx');
const { JobPage } = await import('../src/jobs/JobPage.tsx');
const { SCREENS } = await import('../src/screens.ts');

const row = (over: Partial<JobRow> = {}): JobRow => ({
  id: 'j1',
  name: 'Kitchen',
  address: '12 Oak St',
  status: 'active',
  customer: { id: 'c1', name: 'Henderson' },
  rate: null,
  unbilled: 0,
  system: false,
  ...over,
});
const full = (over: Partial<JobView> = {}): JobView => ({
  ...row({ rate: 60, unbilled: 240 }),
  autoClockIn: true,
  autoClockOut: true,
  documentLanguage: null,
  tasks: [
    { id: 't1', text: 'Demo', done: false, categoryId: null, position: 0, hours: 1.5 },
    { id: 't2', text: 'Paint', done: false, categoryId: null, position: 1, hours: 0 },
  ],
  totalHours: 4.5,
  punches: [
    {
      id: 'p1',
      jobId: 'j1',
      jobName: 'Kitchen',
      noJob: false,
      customer: 'Henderson',
      worker: null,
      startAt: '2026-12-10T16:00:00Z',
      endAt: '2026-12-10T20:30:00Z',
      hours: 4.5,
      breaks: [],
      notes: null,
      billing: 'unbilled',
    },
  ],
  expenses: [{ id: 'e1', jobId: 'j1', jobName: 'Kitchen', amount: 12.5, merchant: 'Hardware', description: null, spentAt: '2026-12-10T17:00:00Z', billing: 'unbilled', hasReceipt: false, receiptPath: null }],
  documents: [
    { kind: 'invoice', id: 'i1', number: '12', state: 'issued', title: 'Kitchen', customer: 'Henderson', total: 459, dueDate: '2026-12-30', createdAt: '2026-12-11T00:00:00Z', issuedAt: '2026-12-11T00:00:00Z', paidAt: null, unsent: false, overdue: false },
  ],
  photos: [{ id: 'ph1', path: 'c1/jobs/j1/one.png', at: '2026-12-10T18:00:00Z' }],
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.jobList.mockImplementation(async (_c: unknown, o: { status?: string }) => ({
    rows: o.status === 'archived' ? [row({ id: 'j9', name: 'Old deck', status: 'archived' })] : [row(), row({ id: 'j2', name: 'Bathroom', customer: null, unbilled: 80 })],
    more: false,
  }));
  db.jobView.mockResolvedValue(full());
  db.photoBlob.mockResolvedValue(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
  db.customerChoices.mockResolvedValue([]);
  db.jobChoices.mockResolvedValue([{ id: 'j1', name: 'Kitchen', customer: 'Henderson' }]);
  db.apply.mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  session.level = 'money';
  location.hash = '#/jobs';
});

function show(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('the job list', () => {
  it('lists active jobs, each a link to its page', async () => {
    show(<JobsPage />);
    const link = await screen.findByRole('link', { name: 'Kitchen' });
    expect(link.getAttribute('href')).toBe('#/job/j1');
    expect(screen.getByRole('link', { name: 'Bathroom' })).toBeTruthy();
    expect(screen.getByText(/\$80\.00 unbilled/)).toBeTruthy();
    expect(db.jobList).toHaveBeenCalledWith(ctx, { text: '', status: 'active', page: 0 });
  });

  it('switches between Active and Archived', async () => {
    const user = userEvent.setup();
    show(<JobsPage />);
    await screen.findByRole('link', { name: 'Kitchen' });
    await user.click(screen.getByRole('button', { name: 'Archived' }));
    expect(await screen.findByRole('link', { name: 'Old deck' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Kitchen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archived' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('searches as the owner types', async () => {
    const user = userEvent.setup();
    show(<JobsPage />);
    await screen.findByRole('link', { name: 'Kitchen' });
    await user.type(screen.getByRole('searchbox', { name: 'Find a job' }), 'Smith, (Jr)');
    await waitFor(() => expect(db.jobList).toHaveBeenLastCalledWith(ctx, { text: 'Smith, (Jr)', status: 'active', page: 0 }));
  });

  it('offers adding a job only to those who can change things', async () => {
    session.level = 'look';
    show(<JobsPage />);
    await screen.findByRole('link', { name: 'Kitchen' });
    expect(screen.queryByRole('button', { name: 'Add job' })).toBeNull();
  });

  it('adds a job with one save and opens it', async () => {
    const user = userEvent.setup();
    show(<JobsPage />);
    await user.click(await screen.findByRole('button', { name: 'Add job' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Deck');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    const [, ops] = db.apply.mock.calls[0]!;
    expect(ops).toEqual([{ op: 'insert', table: 'jobs', rows: [expect.objectContaining({ name: 'Deck', customer_id: null })] }]);
    await waitFor(() => expect(location.hash).toBe(`#/job/${ops[0].rows[0].id}`));
  });
});

describe('the job page', () => {
  it('shows tasks with hours, time, expenses, documents and photos', async () => {
    show(<JobPage id="j1" />);
    expect(await screen.findByRole('heading', { name: 'Kitchen' })).toBeTruthy();
    const tasks = screen.getByRole('form', { name: 'Tasks' });
    expect((within(tasks).getByRole('textbox', { name: 'Task 1' }) as HTMLInputElement).value).toBe('Demo');
    expect(within(tasks).getByText('1.5 h')).toBeTruthy();
    const time = screen.getByRole('region', { name: 'Time' });
    expect(within(time).getByText(/8:00 AM to 12:30 PM/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Expenses' })).getByText('$12.50')).toBeTruthy();
    const docs = screen.getByRole('region', { name: 'Documents' });
    expect(within(docs).getByRole('link', { name: 'Invoice 12' }).getAttribute('href')).toBe('#/invoice/i1');
    const img = (await within(screen.getByRole('region', { name: 'Photos' })).findByRole('img')) as HTMLImageElement;
    expect(img.src.startsWith('blob:')).toBe(true);
    expect(db.photoBlob).toHaveBeenCalledWith(ctx, 'c1/jobs/j1/one.png');
  });

  it('adds, ticks, renames and removes tasks in one save', async () => {
    const user = userEvent.setup();
    show(<JobPage id="j1" />);
    const tasks = await screen.findByRole('form', { name: 'Tasks' });
    await user.click(within(tasks).getByRole('checkbox', { name: 'Done: Demo' }));
    const paint = within(tasks).getByRole('textbox', { name: 'Task 2' });
    await user.clear(paint);
    await user.type(paint, 'Prime and paint');
    await user.type(within(tasks).getByRole('textbox', { name: 'New task' }), 'Sweep');
    await user.click(within(tasks).getByRole('button', { name: 'Add task' }));
    await user.click(within(tasks).getByRole('button', { name: 'Remove Prime and paint' }));
    await user.type(within(tasks).getByRole('textbox', { name: 'New task' }), 'Haul away');
    await user.click(within(tasks).getByRole('button', { name: 'Save tasks' }));

    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([
      { op: 'delete', table: 'job_tasks', ids: ['t2'] },
      { op: 'update', table: 'job_tasks', id: 't1', set: { done: true } },
      {
        op: 'insert',
        table: 'job_tasks',
        rows: [
          { id: expect.any(String), job_id: 'j1', text: 'Sweep', done: false, category_id: null, position: 1 },
          { id: expect.any(String), job_id: 'j1', text: 'Haul away', done: false, category_id: null, position: 2 },
        ],
      },
    ]);
  });

  it('keeps what was typed when the save is refused', async () => {
    const user = userEvent.setup();
    db.apply.mockRejectedValue(new Refusal('permission_level', 'Not allowed at this level.'));
    show(<JobPage id="j1" />);
    const tasks = await screen.findByRole('form', { name: 'Tasks' });
    await user.type(within(tasks).getByRole('textbox', { name: 'New task' }), 'Sweep');
    await user.click(within(tasks).getByRole('button', { name: 'Save tasks' }));
    expect(await within(tasks).findByRole('alert')).toBeTruthy();
    expect((within(tasks).getByRole('textbox', { name: 'New task' }) as HTMLInputElement).value).toBe('Sweep');
  });

  it('archives, and un-archives', async () => {
    const user = userEvent.setup();
    show(<JobPage id="j1" />);
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'jobs', id: 'j1', set: { status: 'archived', archived_at: '2026-12-21T03:00:00.000Z' } }]);
  });

  it('un-archives an archived job', async () => {
    const user = userEvent.setup();
    db.jobView.mockResolvedValue(full({ status: 'archived' }));
    show(<JobPage id="j1" />);
    await user.click(await screen.findByRole('button', { name: 'Unarchive' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(1));
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'update', table: 'jobs', id: 'j1', set: { status: 'active', archived_at: null } }]);
  });

  it('says why a job with records can’t be deleted, and offers Archive', async () => {
    const user = userEvent.setup();
    db.apply.mockRejectedValueOnce(new Refusal('in_use', 'Other records still point at this one (punches).', 'Remove or move those first.'));
    show(<JobPage id="j1" />);
    await user.click(await screen.findByRole('button', { name: 'Delete Kitchen' }));
    await user.click(screen.getByRole('button', { name: 'Sure? Press again to delete' }));
    expect((await screen.findAllByText(/Other records still point at this one/)).length).toBeGreaterThan(0);
    expect(db.apply.mock.calls[0]![1]).toEqual([{ op: 'delete', table: 'jobs', ids: ['j1'] }]);
    await user.click(screen.getByRole('button', { name: 'Archive job' }));
    await user.click(screen.getByRole('button', { name: 'Sure? Press again to archive' }));
    await waitFor(() => expect(db.apply).toHaveBeenCalledTimes(2));
    expect(db.apply.mock.calls[1]![1]).toEqual([expect.objectContaining({ op: 'update', table: 'jobs', id: 'j1', set: expect.objectContaining({ status: 'archived' }) })]);
  });

  it('opens a punch and an expense for editing in place', async () => {
    const user = userEvent.setup();
    show(<JobPage id="j1" />);
    await user.click(await screen.findByRole('button', { name: /^Edit Kitchen, 8:00 AM/ }));
    expect(screen.getByRole('form', { name: 'Edit time on Kitchen' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Edit Hardware' }));
    expect(screen.getByRole('form', { name: 'Edit expense on Kitchen' })).toBeTruthy();
  });

  it('hides changes from a look-only session, and from the "no job" bucket', async () => {
    session.level = 'look';
    show(<JobPage id="j1" />);
    await screen.findByRole('heading', { name: 'Kitchen' });
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save tasks' })).toBeNull();
  });

  it('hides edit, archive and delete for the "no job" bucket', async () => {
    db.jobView.mockResolvedValue(full({ name: 'No job', system: true }));
    show(<JobPage id="j1" />);
    await screen.findByRole('heading', { name: 'No job' });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });
});

describe('the menu', () => {
  it('opens the job page for #/job/<id> under Jobs', () => {
    const jobs = SCREENS.find((s) => s.key === 'jobs')!;
    expect(jobs.also).toContain('job');
    expect(SCREENS.find((s) => s.key === jobs.key || s.also?.includes('job'))).toBe(jobs);
  });
});
