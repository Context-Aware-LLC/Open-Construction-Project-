import { describe, expect, it } from 'vitest';
import { archiveOps, customerForm, customerOps, jobForm, jobOps, like, matching, removeOps, Refusal, taskOps, type Company, type CustomerEdit, type CustomerView, type JobEdit, type JobView } from '../src/index.ts';

const company = (currency: string): Company => ({ company_id: 'c', name: 'Test Co', currency, time_zone: 'America/Los_Angeles', level: 'money', connection_id: null });
const USD = company('USD');
const EUR = company('EUR');

const view = (over: Partial<CustomerView> = {}): CustomerView => ({
  id: 'c1',
  name: 'Henderson',
  phone: '555-0100',
  email: null,
  address: '12 Oak St',
  owed: 0,
  unbilled: 0,
  notes: null,
  hourlyRate: 60,
  language: null,
  jobs: [],
  upcoming: [],
  unpaid: [],
  ...over,
});
const blank = (): CustomerEdit => customerForm(null);

describe('adding a customer', () => {
  it('refuses an empty name', () => {
    expect(() => customerOps(null, { ...blank(), name: '  ' }, USD)).toThrow(Refusal);
    try {
      customerOps(null, blank(), USD);
    } catch (e) {
      expect((e as Refusal).code).toBe('invalid');
    }
  });

  it('inserts one row, a blank optional field as null', () => {
    const [op] = customerOps(null, { ...blank(), name: ' Ruiz ', phone: '555-0101' }, USD);
    expect(op).toMatchObject({ op: 'insert', table: 'customers' });
    const row = (op as { rows: Record<string, unknown>[] }).rows[0]!;
    expect(row).toMatchObject({ name: 'Ruiz', phone: '555-0101', email: null, address: null, notes: null, hourly_rate: null, language: null });
    expect(row.id).toEqual(expect.any(String));
  });
});

describe('changing a customer', () => {
  it('writes only the phone when only the phone changed', () => {
    const c = view();
    expect(customerOps(c, { ...customerForm(c), phone: '555-0199' }, USD)).toEqual([{ op: 'update', table: 'customers', id: 'c1', set: { phone: '555-0199' } }]);
  });

  it('writes nothing when nothing changed', () => {
    const c = view();
    expect(customerOps(c, customerForm(c), USD)).toEqual([]);
  });

  it('clears a field to null', () => {
    const c = view();
    expect(customerOps(c, { ...customerForm(c), address: ' ', hourlyRate: '' }, USD)).toEqual([
      { op: 'update', table: 'customers', id: 'c1', set: { address: null, hourly_rate: null } },
    ]);
  });

  it('reads the rate in the company’s number format', () => {
    const rate = (c: Company, hourlyRate: string) => (customerOps(view(), { ...customerForm(view(), c), hourlyRate }, c)[0] as { set: Record<string, unknown> }).set.hourly_rate;
    expect(rate(EUR, '45,50')).toBe(45.5);
    expect(rate(USD, '45.50')).toBe(45.5);
  });

  it('shows a stored rate the way it is typed', () => {
    expect(customerForm(view({ hourlyRate: 45.5 }), EUR).hourlyRate).toBe('45,50');
  });

  it('refuses a negative or non-numeric rate', () => {
    for (const hourlyRate of ['-3', 'abc']) {
      expect(() => customerOps(view(), { ...customerForm(view()), hourlyRate }, USD)).toThrow(Refusal);
    }
  });
});

describe('removing', () => {
  it('deletes the one record', () => {
    expect(removeOps('customers', 'c1')).toEqual([{ op: 'delete', table: 'customers', ids: ['c1'] }]);
  });
});

describe('matching', () => {
  const recorder = () => {
    const filters: string[] = [];
    const q = { or: (f: string) => (filters.push(f), q) };
    return { q, filters };
  };

  it('leaves nothing in a filter that could change its meaning', () => {
    const { q, filters } = recorder();
    matching(q, 'a,b)(%_*', ['name', 'phone']);
    expect(filters).toEqual(['name.ilike.%a%,phone.ilike.%a%', 'name.ilike.%b%,phone.ilike.%b%']);
  });

  it('adds no filter for punctuation alone', () => {
    const { q, filters } = recorder();
    matching(q, ',()%_*', ['name']);
    matching(q, undefined, ['name']);
    expect(filters).toEqual([]);
  });

  it('keeps each part of "Smith, (Jr)" as its own filter', () => {
    const { q, filters } = recorder();
    matching(q, 'Smith, (Jr)', ['name']);
    expect(filters).toEqual(['name.ilike.%Smith%', 'name.ilike.%Jr%']);
  });
});

describe('search text', () => {
  it('leaves nothing that changes a filter', () => {
    const t = like('a,b)(%_*');
    expect(t.slice(1, -1)).not.toMatch(/[,()%_*]/);
    expect(t.startsWith('%') && t.endsWith('%')).toBe(true);
  });
});

describe('jobs', () => {
  const job = (over: Partial<JobView> = {}): JobView => ({
    id: 'j1',
    name: 'Kitchen',
    address: '12 Oak St',
    status: 'active',
    customer: { id: 'c1', name: 'Henderson' },
    rate: 60,
    unbilled: 0,
    system: false,
    autoClockIn: true,
    autoClockOut: true,
    documentLanguage: null,
    tasks: [
      { id: 't1', text: 'Demo', done: false, categoryId: null, position: 0, hours: 1 },
      { id: 't2', text: 'Paint', done: false, categoryId: null, position: 1, hours: 0 },
      { id: 't3', text: 'Trim', done: true, categoryId: 'k1', position: 2, hours: 2 },
    ],
    totalHours: 3,
    punches: [],
    expenses: [],
    documents: [],
    photos: [],
    ...over,
  });
  const blankJob = (): JobEdit => jobForm(null);

  it('needs a name', () => {
    expect(() => jobOps(null, { ...blankJob(), name: ' ' }, USD)).toThrow(Refusal);
    const [op] = jobOps(null, { ...blankJob(), name: ' Deck ', customerId: 'c1', address: ' 9 Elm ' }, USD);
    expect(op).toMatchObject({ op: 'insert', table: 'jobs' });
    expect((op as { rows: Record<string, unknown>[] }).rows[0]).toMatchObject({ name: 'Deck', customer_id: 'c1', address: '9 Elm', hourly_rate: null, auto_clock_in: true, document_language: null });
  });

  it('allows a rate of zero and refuses a negative one', () => {
    const rate = (hourlyRate: string) => (jobOps(null, { ...blankJob(), name: 'Free', hourlyRate }, USD)[0] as { rows: Record<string, unknown>[] }).rows[0]!.hourly_rate;
    expect(rate('0')).toBe(0);
    expect(rate('45.50')).toBe(45.5);
    expect(() => rate('-1')).toThrow(Refusal);
    const j = job();
    expect(() => jobOps(j, { ...jobForm(j, USD), hourlyRate: '-5' }, USD)).toThrow(Refusal);
  });

  it('writes only what changed, and nothing when nothing did', () => {
    const j = job();
    expect(jobOps(j, jobForm(j, USD), USD)).toEqual([]);
    expect(jobOps(j, { ...jobForm(j, USD), address: '14 Oak St', autoClockOut: false, customerId: '' }, USD)).toEqual([
      { op: 'update', table: 'jobs', id: 'j1', set: { address: '14 Oak St', auto_clock_out: false, customer_id: null } },
    ]);
  });

  it('keeps the "no job" bucket’s name, and never removes it', () => {
    const bucket = job({ id: 'j0', name: 'No job', system: true });
    expect(() => jobOps(bucket, { ...jobForm(bucket, USD), name: 'Other' }, USD)).toThrow(Refusal);
    expect(() => removeOps('jobs', bucket)).toThrow(Refusal);
    expect(removeOps('jobs', job())).toEqual([{ op: 'delete', table: 'jobs', ids: ['j1'] }]);
  });

  it('archives and un-archives with the time together', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    expect(archiveOps(job(), true, now)).toEqual([{ op: 'update', table: 'jobs', id: 'j1', set: { status: 'archived', archived_at: '2026-12-20T10:00:00.000Z' } }]);
    expect(archiveOps(job({ status: 'archived' }), false, now)).toEqual([{ op: 'update', table: 'jobs', id: 'j1', set: { status: 'active', archived_at: null } }]);
  });

  describe('task lists', () => {
    const same = (j: JobView) => j.tasks.map((t) => ({ id: t.id, text: t.text, done: t.done, categoryId: t.categoryId }));

    it('writes nothing for an unchanged list', () => {
      const j = job();
      expect(taskOps(j, same(j))).toEqual([]);
    });

    it('keeps the ids of unchanged tasks, deletes removed ones and renumbers without gaps', () => {
      const j = job();
      const [t1, , t3] = same(j);
      const ops = taskOps(j, [t1!, t3!, { text: ' Sweep ', done: false, categoryId: null }]);
      expect(ops[0]).toEqual({ op: 'delete', table: 'job_tasks', ids: ['t2'] });
      expect(ops[1]).toEqual({ op: 'update', table: 'job_tasks', id: 't3', set: { position: 1 } });
      expect(ops[2]).toMatchObject({ op: 'insert', table: 'job_tasks' });
      expect((ops[2] as { rows: Record<string, unknown>[] }).rows).toEqual([{ id: expect.any(String), job_id: 'j1', text: 'Sweep', done: false, category_id: null, position: 2 }]);
      expect(ops).toHaveLength(3);
    });

    it('updates a renamed or ticked task only', () => {
      const j = job();
      const [t1, t2, t3] = same(j);
      expect(taskOps(j, [{ ...t1!, text: 'Demolition' }, { ...t2!, done: true }, t3!])).toEqual([
        { op: 'update', table: 'job_tasks', id: 't1', set: { text: 'Demolition' } },
        { op: 'update', table: 'job_tasks', id: 't2', set: { done: true } },
      ]);
    });

    it('renumbers a gapped list to 0..n so a new task is last', () => {
      const j = job({
        tasks: [
          { id: 't1', text: 'A', done: false, categoryId: null, position: 0, hours: 0 },
          { id: 't2', text: 'B', done: false, categoryId: null, position: 2, hours: 0 },
          { id: 't3', text: 'C', done: false, categoryId: null, position: 5, hours: 0 },
        ],
      });
      const ops = taskOps(j, [...same(j), { text: 'D', done: false, categoryId: null }]);
      expect(ops.slice(0, 2)).toEqual([
        { op: 'update', table: 'job_tasks', id: 't2', set: { position: 1 } },
        { op: 'update', table: 'job_tasks', id: 't3', set: { position: 2 } },
      ]);
      expect((ops[2] as { rows: Record<string, unknown>[] }).rows[0]!.position).toBe(3);
    });

    it('refuses a task with no text', () => {
      expect(() => taskOps(job(), [{ text: ' ', done: false, categoryId: null }])).toThrow(Refusal);
    });
  });
});
