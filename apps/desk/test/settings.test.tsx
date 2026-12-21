import { Refusal } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ loadSettings: vi.fn(), saveBusiness: vi.fn(), saveAppearance: vi.fn(), logoFromFile: vi.fn() }));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { SettingsPage } = await import('../src/settings/SettingsPage.tsx');
const { SCREENS } = await import('../src/screens.ts');
const real = await vi.importActual<typeof import('@open-construction/client')>('@open-construction/client');

const LOGO = 'data:image/png;base64,iVBORw0KGgo=';
const business = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Henderson Builders',
  currency: 'USD',
  time_zone: 'America/Los_Angeles',
  default_hourly_rate: 60,
  tax_label: 'Sales tax',
  tax_rate: 8.25,
  payment_terms_days: 30,
  invoice_notes: 'Thank you.',
  payment_methods: ['Check', 'Zelle'],
  phone: '555-0100',
  email: null,
  address: '12 Oak St',
  license_number: null,
  ...over,
});
const stored = (over: Record<string, unknown> = {}) => ({ business: business(), values: { branding: { accentColor: '#aa0000', phoneOnly: 1 }, company: { city: 'Portland' } }, ...over });

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.loadSettings.mockResolvedValue(stored());
  vi.unstubAllGlobals();
});

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SettingsPage />
    </QueryClientProvider>
  );
  return user;
}
const section = async (name: string) => within(await screen.findByRole('form', { name }));

it('is in the menu for the owner only', () => {
  expect(SCREENS.find((s) => s.key === 'settings')).toMatchObject({ label: 'Settings', show: 'money' });
});

it('has the four sections, each with a Save that is off while nothing changed', async () => {
  open();
  for (const name of ['Business', 'Rates and tax', 'Payment', 'Invoice appearance']) {
    const form = await section(name);
    expect((form.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  }
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Henderson Builders');
  expect((screen.getByLabelText('Tax rate (%)') as HTMLInputElement).value).toBe('8.25');
  expect((screen.getByLabelText('Ways to pay') as HTMLTextAreaElement).value).toBe('Check\nZelle');
});

it('says the currency and time zone are fixed, and why', async () => {
  open();
  expect(await screen.findByText(/Currency: USD · Time zone: America\/Los_Angeles\. Set when the server was installed; changing them would reprice past records\./)).toBeTruthy();
});

it('saves a section on its own button, with only that section’s change, and says saved', async () => {
  const user = open();
  const rates = await section('Rates and tax');
  await user.clear(rates.getByLabelText('Tax rate (%)'));
  await user.type(rates.getByLabelText('Tax rate (%)'), '9.5');
  // Another section's typing isn't saved with it.
  await user.type((await section('Business')).getByLabelText('Phone'), '9');
  await user.click(rates.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(db.saveBusiness).toHaveBeenCalledTimes(1));
  expect(db.saveBusiness).toHaveBeenCalledWith(ctx, { tax_rate: 9.5 });
});

it('shows saved after the page reads the new values back', async () => {
  const user = open();
  const pay = await section('Payment');
  await user.type(pay.getByLabelText('Invoice notes'), ' Net 30.');
  db.loadSettings.mockResolvedValue(stored({ business: business({ invoice_notes: 'Thank you. Net 30.' }) }));
  await user.click(pay.getByRole('button', { name: 'Save' }));
  expect(await pay.findByRole('status')).toHaveProperty('textContent', 'Saved');
  expect((pay.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
});

it('saves payment methods one to a line', async () => {
  const user = open();
  const pay = await section('Payment');
  await user.type(pay.getByLabelText('Ways to pay'), '{Enter}Cash');
  await user.click(pay.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(db.saveBusiness).toHaveBeenCalledWith(ctx, { payment_methods: ['Check', 'Zelle', 'Cash'] }));
});

it('shows the desk’s own reason for a value it won’t send, and keeps what was typed', async () => {
  const user = open();
  const rates = await section('Rates and tax');
  const rate = rates.getByLabelText('Tax rate (%)') as HTMLInputElement;
  await user.clear(rate);
  await user.type(rate, '101');
  await user.click(rates.getByRole('button', { name: 'Save' }));
  expect((await rates.findByRole('alert')).textContent).toMatch(/isn’t a tax rate/);
  expect(db.saveBusiness).not.toHaveBeenCalled();
  expect(rate.value).toBe('101');
});

it('shows the database’s reason when it refuses, and keeps what was typed', async () => {
  db.saveBusiness.mockRejectedValue(new Refusal('permission_level', 'This connection’s level doesn’t allow that change.', 'Raise it.'));
  const user = open();
  const biz = await section('Business');
  const phone = biz.getByLabelText('Phone') as HTMLInputElement;
  await user.clear(phone);
  await user.type(phone, '555-0199');
  await user.click(biz.getByRole('button', { name: 'Save' }));
  expect((await biz.findByRole('alert')).textContent).toMatch('This connection’s level doesn’t allow that change.');
  expect(phone.value).toBe('555-0199');
  expect(biz.queryByRole('status')).toBeNull();
  expect((biz.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
});

it('says issued invoices keep the look they were first printed with', async () => {
  open();
  expect(await screen.findByText(/Invoices already issued keep the look they were first printed with\./)).toBeTruthy();
});

it('saves the look over what was stored just now, so the phone’s other keys survive', async () => {
  const user = open();
  const look = await section('Invoice appearance');
  fireEvent.input(look.getByLabelText('Accent color'), { target: { value: '#00ff00' } });
  await user.clear(look.getByLabelText('Document title'));
  await user.type(look.getByLabelText('Document title'), 'Estimate');
  // The phone wrote another key after this page loaded.
  db.loadSettings.mockResolvedValue(stored({ values: { branding: { accentColor: '#aa0000', phoneOnly: 1, laterKey: true } } }));
  await user.click(look.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(db.saveAppearance).toHaveBeenCalledTimes(1));
  expect(db.saveAppearance.mock.calls[0]![1]).toMatchObject({ accentColor: '#00ff00', documentTitle: 'Estimate', phoneOnly: 1, laterKey: true });
});

it('shows a title past 24 characters as the reason, not a save', async () => {
  const user = open();
  const look = await section('Invoice appearance');
  // maxLength stops typing; a pasted value can still arrive.
  fireEvent.change(look.getByLabelText('Document title'), { target: { value: 'x'.repeat(30) } });
  await user.click(look.getByRole('button', { name: 'Save' }));
  expect((await look.findByRole('alert')).textContent).toMatch(/at most 24/);
  expect(db.saveAppearance).not.toHaveBeenCalled();
});

it('choosing a logo calls logoFromFile and previews it as a data: image', async () => {
  db.logoFromFile.mockResolvedValue(LOGO);
  const user = open();
  const look = await section('Invoice appearance');
  const file = new File(['x'], 'logo.png', { type: 'image/png' });
  await user.upload(look.getByLabelText('Logo'), file);
  await waitFor(() => expect(db.logoFromFile).toHaveBeenCalledWith(file));
  const img = (await look.findByAltText('Logo preview')) as HTMLImageElement;
  expect(img.src).toBe(LOGO);
  expect((look.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(look.getByRole('button', { name: 'Remove logo' }));
  expect(look.queryByAltText('Logo preview')).toBeNull();
});

it('scales a 3 MB picture until it fits', async () => {
  db.logoFromFile.mockImplementation(real.logoFromFile);
  const sizes: number[] = [];
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2000, height: 1500, close() {} }));
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
  HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, type?: string) {
    sizes.push(this.width * this.height);
    return `data:${type};base64,${'A'.repeat(this.width * this.height)}`;
  };
  const user = open();
  const look = await section('Invoice appearance');
  const big = new File([new Uint8Array(3 * 1024 * 1024)], 'big.png', { type: 'image/png' });
  await user.upload(look.getByLabelText('Logo'), big);
  const img = (await look.findByAltText('Logo preview')) as HTMLImageElement;
  expect(img.src.length).toBeLessThanOrEqual(400_000);
  expect(sizes.length).toBeGreaterThan(1);
});

it('says so when the file is not a picture it can use', async () => {
  db.logoFromFile.mockImplementation(real.logoFromFile);
  const user = open();
  const look = await section('Invoice appearance');
  // The picker's accept filter doesn't stop a dropped or renamed file.
  const input = look.getByLabelText('Logo') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } });
  expect((await look.findByRole('alert')).textContent).toMatch(/PNG or JPEG/);
  expect(look.queryByAltText('Logo preview')).toBeNull();
});
