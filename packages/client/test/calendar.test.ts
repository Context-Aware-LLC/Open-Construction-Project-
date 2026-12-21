import { describe, expect, it } from 'vitest';
import { appointmentForm, appointmentOps, cancelOps, customerChoices, like, weekOf, type AppointmentEdit, type AppointmentView, type Company, type Ctx } from '../src/index.ts';

const LA = 'America/Los_Angeles';
const company: Company = { company_id: 'c', name: 'Test Co', currency: 'USD', time_zone: LA, level: 'money', connection_id: null };

const visit = (over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: 'a1',
  date: '2026-12-21',
  time: '08:30',
  endTime: '10:00',
  half: 'morning',
  kind: 'work',
  status: 'booked',
  customer: { id: 'c1', name: 'Henderson', phone: null, address: null },
  job: { id: 'j1', name: 'Kitchen' },
  notes: 'Bring the sample',
  tasks: ['Measure', 'Order tile'],
  source: 'app',
  ...over,
});
const edit = (over: Partial<AppointmentEdit> = {}): AppointmentEdit => ({ ...appointmentForm(null, '2026-12-21'), customerId: 'c1', ...over });

describe('booking an appointment', () => {
  it('inserts one booked row from the app, with its tasks', () => {
    const [op] = appointmentOps(null, edit({ jobId: 'j1', time: '08:30', endTime: '10:00', tasks: ['Measure', 'Order tile'], notes: ' Gate code 42 ' }));
    expect(op).toMatchObject({ op: 'insert', table: 'appointments' });
    const rows = (op as { rows: Record<string, unknown>[] }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      customer_id: 'c1',
      job_id: 'j1',
      date: '2026-12-21',
      time: '08:30',
      end_time: '10:00',
      half: 'morning',
      kind: 'work',
      notes: 'Gate code 42',
      status: 'booked',
      source: 'app',
    });
    expect(rows[0]!.id).toEqual(expect.any(String));
    expect(rows[0]!.tasks).toEqual([
      { id: expect.any(String), text: 'Measure', done: false },
      { id: expect.any(String), text: 'Order tile', done: false },
    ]);
  });

  it('takes the half from the time: 11:59 is morning, 12:00 afternoon', () => {
    const half = (time: string) => (appointmentOps(null, edit({ time, half: 'morning' }))[0] as unknown as { rows: { half: string }[] }).rows[0]!.half;
    expect(half('11:59')).toBe('morning');
    expect(half('12:00')).toBe('afternoon');
  });

  it('with no time, keeps the chosen half and writes no times', () => {
    const [op] = appointmentOps(null, edit({ half: 'afternoon' }));
    expect((op as { rows: Record<string, unknown>[] }).rows[0]).toMatchObject({ half: 'afternoon', time: null, end_time: null, job_id: null, notes: null, tasks: [] });
  });

  it('refuses an end without a start, or an end that is not after it', () => {
    expect(() => appointmentOps(null, edit({ endTime: '10:00' }))).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => appointmentOps(null, edit({ time: '10:00', endTime: '10:00' }))).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => appointmentOps(null, edit({ time: '10:00', endTime: '09:00' }))).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => appointmentOps(null, edit({ customerId: '' }))).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});

describe('changing an appointment', () => {
  it('saving it untouched changes nothing', () => {
    const a = visit();
    expect(appointmentOps(a, appointmentForm(a, a.date))).toEqual([]);
  });

  it('a new note is the only thing written', () => {
    const a = visit();
    expect(appointmentOps(a, { ...appointmentForm(a, a.date), notes: 'Call first' })).toEqual([{ op: 'update', table: 'appointments', id: 'a1', set: { notes: 'Call first' } }]);
    expect(appointmentOps(a, { ...appointmentForm(a, a.date), notes: '' })).toEqual([{ op: 'update', table: 'appointments', id: 'a1', set: { notes: null } }]);
  });

  it('moving the time moves the half with it', () => {
    const a = visit();
    expect(appointmentOps(a, { ...appointmentForm(a, a.date), time: '13:00', endTime: '14:00' })).toEqual([
      { op: 'update', table: 'appointments', id: 'a1', set: { time: '13:00', end_time: '14:00', half: 'afternoon' } },
    ]);
  });

  it('keeps the ids and done marks of tasks whose text is unchanged', () => {
    const a = visit({
      taskItems: [
        { id: 't1', text: 'Measure', done: true },
        { id: 't2', text: 'Order tile', done: false },
      ],
    });
    const [op] = appointmentOps(a, { ...appointmentForm(a, a.date), tasks: ['Measure', 'Call the supplier'] });
    const set = (op as unknown as { set: { tasks: unknown[] } }).set;
    expect(Object.keys((op as { set: object }).set)).toEqual(['tasks']);
    expect(set.tasks).toEqual([
      { id: 't1', text: 'Measure', done: true },
      { id: expect.any(String), text: 'Call the supplier', done: false },
    ]);
  });

  it('refuses a bad end time on an edit', () => {
    const a = visit({ time: null, endTime: null, half: 'afternoon' });
    expect(() => appointmentOps(a, { ...appointmentForm(a, a.date), endTime: '10:00' })).toThrow(expect.objectContaining({ code: 'invalid' }));
  });
});

describe('cancelling', () => {
  it('marks it cancelled and never deletes', () => {
    expect(cancelOps(visit())).toEqual([{ op: 'update', table: 'appointments', id: 'a1', set: { status: 'cancelled' } }]);
  });
});

// A query that answers whatever is chained onto it.
function fake(rows: unknown[]) {
  const calls: [string, unknown[]][] = [];
  const q: any = new Proxy(() => {}, {
    get: (_t, name: string) => {
      if (name === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
      return (...args: unknown[]) => {
        calls.push([name, args]);
        return q;
      };
    },
  });
  const ctx = { db: { from: () => q }, company, userId: 'u', now: new Date('2026-12-21T03:00:00Z') } as unknown as Ctx;
  return { ctx, calls };
}

describe('the week', () => {
  it('runs Monday to Sunday around any day', async () => {
    const { ctx } = fake([]);
    expect((await weekOf(ctx, '2026-12-20')).days).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
    expect((await weekOf(ctx, '2026-12-21')).days[0]).toBe('2026-12-21');
    expect((await weekOf(ctx, '2026-12-14')).days[0]).toBe('2026-12-14');
  });

  it('leaves out cancelled visits unless asked', async () => {
    const a = fake([]);
    await weekOf(a.ctx, '2026-12-20');
    expect(a.calls).toContainEqual(['eq', ['status', 'booked']]);
    const b = fake([]);
    await weekOf(b.ctx, '2026-12-20', { cancelled: true });
    expect(b.calls).not.toContainEqual(['eq', ['status', 'booked']]);
  });

  it('puts morning before afternoon and visits without a time last', async () => {
    const row = (id: string, half: string, time: string | null) => ({
      id, date: '2026-12-21', half, time: time && `${time}:00`, end_time: null, kind: 'work', status: 'booked', source: 'web', notes: null,
      tasks: [{ id: `t${id}`, text: 'Measure', done: true }], customer_id: 'c1', customer: { id: 'c1', name: 'H', phone: null, address: null }, job: null,
    });
    const { ctx } = fake([row('pm', 'afternoon', '13:00'), row('am-none', 'morning', null), row('am-late', 'morning', '10:00'), row('am-early', 'morning', '08:00')]);
    const week = await weekOf(ctx, '2026-12-21');
    expect(week.appointments.map((a) => a.id)).toEqual(['am-early', 'am-late', 'am-none', 'pm']);
    expect(week.appointments[0]).toMatchObject({ time: '08:00', endTime: null, source: 'web', tasks: ['Measure'], taskItems: [{ id: 'tam-early', text: 'Measure', done: true }] });
  });
});

describe('customer choices', () => {
  it('searches with the shared like and returns at most 20, best first', async () => {
    const { ctx, calls } = fake([
      { id: '2', name: 'Anne Hall' },
      { id: '1', name: 'Hall Brothers' },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, name: `The Hall ${i}` })),
    ]);
    const out = await customerChoices(ctx, '  hall,( ');
    expect(out).toHaveLength(20);
    expect(out[0]).toEqual({ id: '1', name: 'Hall Brothers' });
    const or = calls.find(([n]) => n === 'or')![1][0] as string;
    expect(or).toContain(`name.ilike.${like('hall,(')}`);
    expect(or).not.toContain('hall,');
  });

  it('ranks a punctuated name by what was typed', async () => {
    const { ctx } = fake([
      { id: '1', name: 'Jr Smith' },
      { id: '2', name: 'Smith, (Jr) 100%' },
    ]);
    expect((await customerChoices(ctx, 'Smith, (Jr)'))[0]).toEqual({ id: '2', name: 'Smith, (Jr) 100%' });
  });
});
