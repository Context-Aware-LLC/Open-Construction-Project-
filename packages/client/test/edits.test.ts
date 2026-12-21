import { describe, expect, it, vi } from 'vitest';
import { expenseForm, expenseOps, newId, punchForm, punchOps, type Company, type ExpenseView, type PunchEdit, type PunchView } from '../src/index.ts';

const LA = 'America/Los_Angeles';
const company = (currency = 'USD'): Company => ({ company_id: 'c', name: 'Test Co', currency, time_zone: LA, level: 'money', connection_id: null });

// Dec 10, 8:00:17 AM to 4:30:42 PM in Los Angeles, with lunch at noon.
const punch = (over: Partial<PunchView> = {}): PunchView => ({
  id: 'p1',
  jobId: 'j1',
  jobName: 'Kitchen',
  noJob: false,
  customer: null,
  worker: null,
  startAt: '2026-12-10T16:00:17+00:00',
  endAt: '2026-12-11T00:30:42+00:00',
  hours: 8,
  breaks: [{ id: 'b1', startAt: '2026-12-10T20:00:05+00:00', endAt: '2026-12-10T20:30:09+00:00', note: null }],
  notes: 'Cabinets',
  billing: 'unbilled',
  ...over,
});
const save = (p: PunchView, change: Partial<PunchEdit>) => punchOps(p, { ...punchForm(p, LA), ...change }, LA);

describe('editing a punch', () => {
  it('shows company time, and saving it untouched changes nothing', () => {
    const p = punch();
    expect(punchForm(p, LA)).toEqual({
      jobId: 'j1',
      start: '2026-12-10T08:00',
      end: '2026-12-10T16:30',
      notes: 'Cabinets',
      breaks: [{ id: 'b1', start: '2026-12-10T12:00', end: '2026-12-10T12:30' }],
    });
    expect(save(p, {})).toEqual([]);
    expect(save(punch({ endAt: null, notes: null }), {})).toEqual([]);
  });

  it('a new end is the only thing written', () => {
    expect(save(punch(), { end: '2026-12-10T17:15' })).toEqual([
      { op: 'update', table: 'punches', id: 'p1', set: { end_at: '2026-12-11T01:15:00.000Z', status: 'clocked-out', end_source: 'manual' } },
    ]);
  });

  it('moving it to another job writes only the job', () => {
    expect(save(punch(), { jobId: 'j2' })).toEqual([{ op: 'update', table: 'punches', id: 'p1', set: { job_id: 'j2' } }]);
  });

  it('notes can be changed and cleared', () => {
    expect(save(punch(), { notes: ' Trim ' })).toEqual([{ op: 'update', table: 'punches', id: 'p1', set: { notes: 'Trim' } }]);
    expect(save(punch(), { notes: '' })).toEqual([{ op: 'update', table: 'punches', id: 'p1', set: { notes: null } }]);
  });

  it('adds, changes and removes breaks in one list', () => {
    const p = punch({
      breaks: [
        { id: 'b1', startAt: '2026-12-10T20:00:05Z', endAt: '2026-12-10T20:30:09Z', note: null },
        { id: 'b2', startAt: '2026-12-10T22:00:00Z', endAt: '2026-12-10T22:10:00Z', note: null },
      ],
    });
    const ops = save(p, {
      breaks: [
        { id: 'b1', start: '2026-12-10T12:00', end: '2026-12-10T12:45' },
        { start: '2026-12-10T10:00', end: '2026-12-10T10:15' },
      ],
    });
    expect(ops).toEqual([
      { op: 'delete', table: 'breaks', ids: ['b2'] },
      { op: 'update', table: 'breaks', id: 'b1', set: { end_at: '2026-12-10T20:45:00.000Z' } },
      {
        op: 'insert',
        table: 'breaks',
        if_absent: true,
        rows: [{ id: expect.any(String), punch_id: 'p1', start_at: '2026-12-10T18:00:00.000Z', end_at: '2026-12-10T18:15:00.000Z' }],
      },
    ]);
  });

  it.each<[string, Partial<PunchEdit>, string]>([
    ['an end before the start', { end: '2026-12-10T07:00' }, 'The end is before the start.'],
    ['a break that runs past the end', { breaks: [{ start: '2026-12-10T16:00', end: '2026-12-10T17:00' }] }, 'A break is outside the punch.'],
    ['a break before the start', { breaks: [{ start: '2026-12-10T07:00', end: '2026-12-10T08:30' }] }, 'A break is outside the punch.'],
    ['a break left outside by a new end', { end: '2026-12-10T12:10' }, 'A break is outside the punch.'],
    ['a break that ends before it starts', { breaks: [{ start: '2026-12-10T13:00', end: '2026-12-10T12:00' }] }, 'A break ends before it starts.'],
    ['an unfinished break', { breaks: [{ start: '2026-12-10T12:00', end: '' }] }, 'A break has no end.'],
    ['a break with no start', { breaks: [{ start: '', end: '2026-12-10T12:00' }] }, 'A break has no start.'],
    ['no end', { end: '' }, 'A finished punch needs an end.'],
    ['no start', { start: '' }, 'A punch needs a start.'],
  ])('refuses %s', (_what, change, message) => {
    expect(() => save(punch(), change)).toThrow(expect.objectContaining({ code: 'invalid', message }));
  });

  it('a break may start in the minute the punch did', () => {
    expect(save(punch(), { breaks: [{ start: '2026-12-10T08:00', end: '2026-12-10T08:10' }] })).toHaveLength(2);
  });

  it('saving twice, when the first reply was lost, adds a new break once', () => {
    const breaks = [{ id: 'new1', start: '2026-12-10T12:00', end: '2026-12-10T12:30' }];
    const p = punch({ breaks: [] });
    expect(save(p, { breaks })).toEqual([{ op: 'insert', table: 'breaks', if_absent: true, rows: [expect.objectContaining({ id: 'new1', punch_id: 'p1' })] }]);
    expect(save(p, { breaks })).toEqual(save(p, { breaks }));
  });

  it('makes ids on a page served over plain http, where randomUUID is missing', () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      const ids = [newId(), newId()];
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(ids[0]).not.toBe(ids[1]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a running punch may keep no end, and so may its break', () => {
    const running = punch({ endAt: null, breaks: [] });
    expect(save(running, { notes: 'Still at it' })).toHaveLength(1);
    expect(save(running, { breaks: [{ start: '2026-12-10T12:00', end: '' }] })).toEqual([
      { op: 'insert', table: 'breaks', if_absent: true, rows: [expect.objectContaining({ punch_id: 'p1', end_at: null })] },
    ]);
  });

  it('an old break outside the punch doesn’t block an edit that leaves the times alone', () => {
    const p = punch({ breaks: [{ id: 'b1', startAt: '2026-12-10T14:00:00Z', endAt: null, note: null }] });
    expect(save(p, { notes: 'x' })).toHaveLength(1);
  });
});

describe('editing an expense', () => {
  const expense = (over: Partial<ExpenseView> = {}): ExpenseView => ({
    id: 'e1',
    jobId: 'j1',
    jobName: 'Kitchen',
    amount: 84,
    merchant: 'Lumber yard',
    description: null,
    spentAt: '2026-12-11T01:20:33+00:00', // Dec 10, 5:20 PM
    billing: 'unbilled',
    hasReceipt: false,
    receiptPath: null,
    ...over,
  });

  it('starts from the record and changes nothing when untouched', () => {
    const form = expenseForm(expense(), company());
    expect(form).toEqual({ jobId: 'j1', amount: '84.00', merchant: 'Lumber yard', description: '', date: '2026-12-10' });
    expect(expenseOps(expense(), form, company())).toEqual([]);
    expect(expenseOps(expense(), { ...form, amount: '84' }, company())).toEqual([]);
  });

  it('reads the amount in the company’s format', () => {
    const form = expenseForm(expense(), company('EUR'));
    expect(form.amount).toBe('84,00');
    expect(expenseOps(expense(), { ...form, amount: '1.234,50' }, company('EUR'))).toEqual([{ op: 'update', table: 'expenses', id: 'e1', set: { amount: 1234.5 } }]);
  });

  it.each(['0', 'abc', ''])('refuses %j as an amount', (amount) => {
    const form = expenseForm(expense(), company());
    expect(() => expenseOps(expense(), { ...form, amount }, company())).toThrow(expect.objectContaining({ code: 'invalid', message: 'Enter an amount above zero.' }));
  });

  it('a new merchant leaves the date alone; a new date keeps the time of day', () => {
    const form = expenseForm(expense(), company());
    expect(expenseOps(expense(), { ...form, merchant: 'Tile shop' }, company())).toEqual([{ op: 'update', table: 'expenses', id: 'e1', set: { merchant: 'Tile shop' } }]);
    expect(expenseOps(expense(), { ...form, date: '2026-12-09' }, company())).toEqual([{ op: 'update', table: 'expenses', id: 'e1', set: { spent_at: '2026-12-10T01:20:00.000Z' } }]);
    expect(() => expenseOps(expense(), { ...form, date: '' }, company())).toThrow('Enter a date.');
  });
});
