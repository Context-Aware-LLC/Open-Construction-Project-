import { describe, expect, it } from 'vitest';
import { customerForm, customerOps, like, matching, removeOps, Refusal, type Company, type CustomerEdit, type CustomerView } from '../src/index.ts';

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
