import { Refusal, type DocLineView, type DocListItem, type DocView, type NeedsItem } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSigned, signedText } from '../src/billing/amount.ts';
import { parseHash } from '../src/server.ts';

const db = vi.hoisted(() => ({
  documentView: vi.fn(),
  documentPdf: vi.fn(),
  listDocuments: vi.fn(),
  editDraft: vi.fn(),
  stepDocument: vi.fn(),
  setDelivered: vi.fn(),
  deleteDraft: vi.fn(),
  addableWork: vi.fn(),
  jobPhotos: vi.fn(),
  jobChoices: vi.fn(),
  needsYou: vi.fn(),
  dayWork: vi.fn(),
  readyToBill: vi.fn(),
  changeRequests: vi.fn(),
}));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx }));

const { DocumentPage } = await import('../src/billing/DocumentPage.tsx');
const { DocumentsPage } = await import('../src/billing/DocumentsPage.tsx');
const { ReviewPage } = await import('../src/review/ReviewPage.tsx');

const line = (over: Partial<DocLineView> = {}): DocLineView => ({
  id: 'l1',
  type: 'punch',
  description: 'Labor',
  serviceDate: '2026-12-10T16:00:00Z',
  hours: 10.5,
  amount: 525,
  punchId: 'p1',
  expenseId: null,
  jobId: null,
  flags: [],
  ...over,
});
const view = (over: Partial<DocView> = {}): DocView => ({
  kind: 'invoice',
  id: 'i1',
  state: 'draft',
  number: null,
  jobId: 'j1',
  jobName: 'Kitchen',
  jobIds: ['j1'],
  customer: { name: 'Henderson', email: 'h@example.test', phone: '555-0100' },
  periodStart: null,
  periodEnd: null,
  lines: [line()],
  subtotal: 525,
  taxLabel: null,
  taxRate: null,
  taxAmount: 0,
  total: 525,
  totalHours: null,
  dueDate: null,
  notes: null,
  showPaymentMethods: false,
  photoPaths: [],
  paymentMethods: ['Venmo @henderson'],
  issuedAt: null,
  paidAt: null,
  voidedAt: null,
  deliveredAt: null,
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.documentView.mockResolvedValue(view());
  db.documentPdf.mockResolvedValue({ blob: new Blob(['%PDF-'], { type: 'application/pdf' }), fileName: 'Invoice.pdf', photosLeftOut: 0 });
  db.addableWork.mockResolvedValue([]);
  db.jobPhotos.mockResolvedValue([]);
  db.jobChoices.mockResolvedValue([{ id: 'j1', name: 'Kitchen', customer: 'Henderson' }]);
  db.needsYou.mockResolvedValue([]);
  db.dayWork.mockResolvedValue({ punches: [], expenses: [], hours: 0, jobs: 0, spent: 0 });
  db.readyToBill.mockResolvedValue({ jobs: [], drafts: [] });
  db.changeRequests.mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => 'blob:pdf');
  URL.revokeObjectURL = vi.fn();
  location.hash = '';
});

function show(ui: React.ReactElement) {
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
  return user;
}

describe('amounts a person types', () => {
  it('reads a minus, a dash or brackets as a discount', () => {
    expect(parseSigned('25', 'USD')).toBe(25);
    expect(parseSigned('-25.50', 'USD')).toBe(-25.5);
    expect(parseSigned('−10', 'USD')).toBe(-10);
    expect(parseSigned('(40)', 'USD')).toBe(-40);
    expect(parseSigned('0', 'USD')).toBeNull();
    expect(parseSigned('abc', 'USD')).toBeNull();
    expect(parseSigned('-', 'USD')).toBeNull();
    expect(signedText(-25.5, 'USD')).toBe('-25.50');
    expect(signedText(25, 'USD')).toBe('25.00');
  });

  it('screens have addresses', () => {
    expect(parseHash('#/invoice/abc')).toMatchObject({ screen: 'invoice', id: 'abc' });
    expect(parseHash('#/s/h.supabase.co/k/report/xyz')).toMatchObject({ screen: 'report', id: 'xyz' });
    expect(parseHash('#/documents').id).toBeUndefined();
  });
});

describe('a draft', () => {
  it('shows its lines, total and the PDF', async () => {
    show(<DocumentPage kind="invoice" id="i1" />);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Invoice, Kitchen');
    expect(screen.getByText('Labor')).toBeTruthy();
    expect(screen.getByText('$525.00', { selector: 'dd' })).toBeTruthy();
    expect(await screen.findByTitle('The PDF as it prints')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('Invoice.pdf');
    expect(db.documentPdf).toHaveBeenCalledWith(ctx, 'invoice', 'i1');
  });

  it('says what the review would have stopped on, and takes the line off to fix it', async () => {
    db.documentView.mockResolvedValue(view({ lines: [line({ flags: ['no_break'] })] }));
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    expect(await screen.findByText('a long day with no break')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Take off to fix: Labor' }));
    await waitFor(() => expect(db.editDraft).toHaveBeenCalledWith(ctx, 'invoice', 'i1', { removeLineIds: ['l1'] }));
  });

  it('adds a discount with a minus, and refuses a missing amount before asking the server', async () => {
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.click(await screen.findByRole('button', { name: 'Add your own line' }));
    await user.type(screen.getByLabelText('What it’s for'), 'Loyalty discount');
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter an amount/);
    expect(db.editDraft).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Amount'), '-25');
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    await waitFor(() => expect(db.editDraft).toHaveBeenCalledWith(ctx, 'invoice', 'i1', { addLines: [{ description: 'Loyalty discount', amount: -25, jobId: undefined }] }));
  });

  it('shows the server’s refusal of a discount that goes below nothing', async () => {
    db.editDraft.mockRejectedValue(new Refusal('invalid', 'This would make the total less than nothing.'));
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.click(await screen.findByRole('button', { name: 'Add your own line' }));
    await user.type(screen.getByLabelText('What it’s for'), 'Big discount');
    await user.type(screen.getByLabelText('Amount'), '-9000');
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/less than nothing/);
  });

  it('adds unbilled work from the job', async () => {
    db.addableWork.mockResolvedValue([{ timeId: 'p9', expenseId: null, description: 'Labor', date: '2026-12-12T16:00:00Z', amount: 140, hours: 2, jobId: 'j1' }]);
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.click(await screen.findByRole('button', { name: 'Add unbilled work' }));
    await user.click(await screen.findByRole('button', { name: 'Add: Labor, Dec 12' }));
    await waitFor(() => expect(db.editDraft).toHaveBeenCalledWith(ctx, 'invoice', 'i1', { addTimeIds: ['p9'] }));
  });

  it('issues only on the second press, and a delete asks too', async () => {
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    const issue = await screen.findByRole('button', { name: 'Issue this invoice' });
    await user.click(issue);
    expect(db.stepDocument).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Press again to issue' }));
    await waitFor(() => expect(db.stepDocument).toHaveBeenCalledWith(ctx, 'invoice', 'i1', 'issue'));

    await user.click(screen.getByRole('button', { name: 'Delete this draft invoice' }));
    expect(db.deleteDraft).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Press again to delete' }));
    await waitFor(() => expect(db.deleteDraft).toHaveBeenCalledWith(ctx, 'invoice', 'i1'));
    expect(location.hash).toBe('#/documents');
  });

  it('can’t be issued with nothing on it', async () => {
    db.documentView.mockResolvedValue(view({ lines: [], subtotal: 0, total: 0 }));
    show(<DocumentPage kind="invoice" id="i1" />);
    expect(((await screen.findByRole('button', { name: 'Issue this invoice' })) as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves its notes, due date and photos together', async () => {
    db.jobPhotos.mockResolvedValue([{ path: 'c1/photos/a.jpg', at: '2026-12-12T16:00:00Z', jobId: 'j1' }]);
    db.documentView.mockResolvedValue(view({ photoPaths: ['c1/photos/gone.jpg'] }));
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.type(await screen.findByLabelText('Note to the customer'), 'Thanks!');
    await user.click(screen.getByLabelText('Show how to pay'));
    await user.click(await screen.findByLabelText('Photo from Dec 12, 8:00 AM'));
    expect(screen.getByText('1 chosen photo is no longer on the job and will be left out.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() =>
      expect(db.editDraft).toHaveBeenCalledWith(ctx, 'invoice', 'i1', { notes: 'Thanks!', dueDate: null, showPaymentMethods: true, photoPaths: ['c1/photos/a.jpg'] })
    );
  });

  it('a report asks which job a line is for', async () => {
    db.documentView.mockResolvedValue(view({ kind: 'report', id: 'r1', jobId: null, jobName: null, lines: [line({ jobId: 'j1' })] }));
    const user = show(<DocumentPage kind="report" id="r1" />);
    await user.click(await screen.findByRole('button', { name: 'Add your own line' }));
    await user.type(screen.getByLabelText('What it’s for'), 'Haul-away');
    await user.type(screen.getByLabelText('Amount'), '40');
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    await waitFor(() => expect(db.editDraft).toHaveBeenCalledWith(ctx, 'report', 'r1', { addLines: [{ description: 'Haul-away', amount: 40, jobId: 'j1' }] }));
  });
});

describe('an issued document', () => {
  const issued = (over: Partial<DocView> = {}) => view({ state: 'issued', number: '#0012', issuedAt: '2026-12-20T18:00:00Z', dueDate: '2026-12-30', ...over });

  it('is read-only, marks sent, and clears it again', async () => {
    db.documentView.mockResolvedValue(issued());
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Invoice #0012, Kitchen');
    expect(screen.queryByRole('button', { name: /Take off|Add your own line/ })).toBeNull();
    expect(screen.getByText(/Send the PDF yourself/)).toBeTruthy();
    // Once it is saved, the page reads it back as sent.
    db.documentView.mockResolvedValue(issued({ deliveredAt: '2026-12-20T19:00:00Z' }));
    await user.click(screen.getByRole('button', { name: 'Mark this invoice sent to the customer' }));
    await waitFor(() => expect(db.setDelivered).toHaveBeenCalledWith(ctx, 'invoice', 'i1', true));
    expect(await screen.findByText('Sent to the customer Dec 20, 11:00 AM')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Mark this invoice not sent' }));
    await waitFor(() => expect(db.setDelivered).toHaveBeenCalledWith(ctx, 'invoice', 'i1', false));
  });

  it('is marked paid or void only on the second press', async () => {
    db.documentView.mockResolvedValue(issued({ deliveredAt: '2026-12-20T19:00:00Z' }));
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.click(await screen.findByRole('button', { name: 'Mark this invoice paid' }));
    expect(db.stepDocument).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Press again to mark paid' }));
    await waitFor(() => expect(db.stepDocument).toHaveBeenCalledWith(ctx, 'invoice', 'i1', 'paid'));
    await user.click(screen.getByRole('button', { name: 'Void this invoice' }));
    await user.click(screen.getByRole('button', { name: 'Press again to void' }));
    await waitFor(() => expect(db.stepDocument).toHaveBeenCalledWith(ctx, 'invoice', 'i1', 'void'));
  });

  it('a paid one goes back to unpaid, a void one has nothing left to do', async () => {
    db.documentView.mockResolvedValue(issued({ state: 'paid', paidAt: '2026-12-21T00:00:00Z' }));
    const user = show(<DocumentPage kind="invoice" id="i1" />);
    await user.click(await screen.findByRole('button', { name: 'Mark this invoice unpaid' }));
    await user.click(screen.getByRole('button', { name: 'Press again to mark unpaid' }));
    await waitFor(() => expect(db.stepDocument).toHaveBeenCalledWith(ctx, 'invoice', 'i1', 'unpaid'));
  });

  it('a void one is only a record', async () => {
    db.documentView.mockResolvedValue(issued({ state: 'void', voidedAt: '2026-12-21T00:00:00Z' }));
    show(<DocumentPage kind="invoice" id="i1" />);
    await screen.findByText(/voided/);
    expect(screen.queryAllByRole('button').filter((b) => b.closest('main, div.review') && /Issue|Paid|Void|Mark|Delete/.test(b.textContent ?? ''))).toEqual([]);
  });

  it('says when chosen photos could not be printed', async () => {
    db.documentView.mockResolvedValue(issued());
    db.documentPdf.mockResolvedValue({ blob: new Blob(['x']), fileName: 'Invoice.pdf', photosLeftOut: 2 });
    show(<DocumentPage kind="invoice" id="i1" />);
    expect(await screen.findByText(/2 chosen photos were left off/)).toBeTruthy();
  });

  it('says so when the server can’t make PDFs yet', async () => {
    db.documentView.mockResolvedValue(issued());
    db.documentPdf.mockRejectedValue(new Refusal('needs_update', 'This server can’t make PDFs yet.', 'Ask your agent to run the Open Construction installer again.'));
    show(<DocumentPage kind="invoice" id="i1" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/can’t make PDFs yet.*installer/);
  });
});

describe('the list', () => {
  const item = (over: Partial<DocListItem> = {}): DocListItem => ({
    kind: 'invoice',
    id: 'i1',
    number: '#0012',
    state: 'issued',
    title: 'Kitchen',
    customer: 'Henderson',
    total: 525,
    dueDate: '2026-12-10',
    createdAt: '2026-12-01T00:00:00Z',
    issuedAt: '2026-12-01T18:00:00Z',
    paidAt: null,
    unsent: true,
    overdue: true,
    ...over,
  });

  it('lists by where each stands and links to each', async () => {
    db.listDocuments.mockResolvedValue([item(), item({ id: 'r1', kind: 'report', number: null, title: 'Dec 1 to Dec 8', state: 'draft', unsent: false, overdue: false })]);
    const user = show(<DocumentsPage />);
    const row = (await screen.findByText('Invoice #0012')).closest('li')!;
    expect(within(row).getByText('not sent to the customer')).toBeTruthy();
    expect(within(row).getByText('overdue')).toBeTruthy();
    expect(within(row).getByRole('link').getAttribute('href')).toBe('#/invoice/i1');
    expect(screen.getByRole('link', { name: /Work report/ }).getAttribute('href')).toBe('#/report/r1');
    await user.click(screen.getByRole('button', { name: 'Drafts' }));
    await waitFor(() => expect(db.listDocuments).toHaveBeenLastCalledWith(ctx, { state: 'draft' }));
  });
});

describe('the review page', () => {
  it('lists issued documents not marked sent, and marks one', async () => {
    const unsent: NeedsItem = { kind: 'unsent', docKind: 'invoice', id: 'i1', title: '#0012 · Kitchen', total: 525, issuedAt: '2026-12-20T18:00:00Z' };
    db.needsYou.mockResolvedValue([unsent]);
    const user = show(<ReviewPage />);
    const needs = await screen.findByRole('region', { name: 'Needs you' });
    expect(await within(needs).findByText('issued, not sent to the customer')).toBeTruthy();
    expect(within(needs).getByRole('link', { name: '#0012 · Kitchen' }).getAttribute('href')).toBe('#/invoice/i1');
    db.needsYou.mockResolvedValue([]);
    await user.click(within(needs).getByRole('button', { name: 'Mark sent: #0012 · Kitchen' }));
    await waitFor(() => expect(db.setDelivered).toHaveBeenCalledWith(ctx, 'invoice', 'i1', true));
  });
});
