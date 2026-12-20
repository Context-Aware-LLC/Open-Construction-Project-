// The owner's evening, in a real browser against a real server: an agent
// recorded the day over MCP, and the owner checks it, fixes it, bills it and
// undoes a mistake.
import { expect, test as base, type Page } from '@playwright/test';
import { connect, owner, rest, type Agent, type Owner } from '../mcp/helpers.ts';

const MAIL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:54324';
const TZ = 'America/Los_Angeles';
const dayKey = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at);

const test = base.extend<{ quiet: void }>({
  // Nothing may reach the console: a policy violation shows up there first.
  quiet: [
    async ({ page }, use) => {
      const said: string[] = [];
      page.on('console', (m) => m.type() === 'error' && said.push(m.text()));
      page.on('pageerror', (e) => said.push(e.message));
      await use();
      expect(said).toEqual([]);
    },
    { auto: true },
  ],
});

interface Evening {
  o: Owner;
  agent: Agent;
  kitchen: string;
}

// Yesterday's long punch, and today's work up to now.
async function evening(): Promise<Evening> {
  const o = await owner('Henderson Builders');
  const agent = await connect(o, 'money', 'Night Desk');
  const { customers } = await agent.call('create_customers', { customers: [{ name: 'Henderson' }] });
  const { jobs } = await agent.call('create_jobs', {
    jobs: [
      { name: 'Kitchen', customer_id: customers[0].id, hourly_rate: 65 },
      { name: 'Fence', customer_id: customers[0].id, hourly_rate: 50 },
    ],
  });
  const [kitchen, fence] = jobs.map((j: { id: string }) => j.id);
  const today = dayKey(new Date());
  const yesterday = dayKey(new Date(Date.now() - 86_400_000));
  await agent.call('record_time', { entries: [{ job_id: fence, start: `${yesterday}T06:30`, end: `${yesterday}T18:00` }] });
  await agent.call('record_time', { entries: [{ job_id: kitchen, start: `${today}T08:00`, end: `${today}T15:30`, notes: 'Cabinets' }] });
  await agent.call('log_expenses', { expenses: [{ job_id: kitchen, amount: 84, merchant: 'Lumber yard', date: `${today}T10:00` }] });
  await agent.call('update_customer', { id: customers[0].id, name: 'Hendersen' });
  return { o, agent, kitchen };
}

async function codeFor(email: string): Promise<string> {
  let code: string | undefined;
  await expect(async () => {
    const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    const mail = await (await fetch(`${MAIL}/api/v1/message/${found.messages[0].ID}`)).json();
    code = /\b\d{6}\b/.exec(mail.Text)?.[0];
    expect(code).toBeTruthy();
  }).toPass();
  return code!;
}

async function signIn(page: Page, o: Owner) {
  await page.goto('/desk/');
  await page.getByLabel('Email').fill(o.email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('Code from the email').fill(await codeFor(o.email));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/^Needs you: \d/)).toBeVisible();
}

const block = (page: Page, name: string) => page.getByRole('region', { name });

test('the owner reviews the day an agent recorded', async ({ page }) => {
  const { o, agent, kitchen } = await evening();
  await signIn(page, o);

  // Confirm the long day.
  await expect(page.getByText('Needs you: 1')).toBeVisible();
  await expect(page.getByText('11.5 h, no break')).toBeVisible();
  await page.getByRole('button', { name: 'Right: Fence' }).click();
  await expect(page.getByText('Needs you: 0')).toBeVisible();
  await expect(page.getByText('Nothing needs you tonight.')).toBeVisible();

  // Today's punch ended an hour later than the agent wrote.
  const today = block(page, 'Today');
  await expect(today.getByText('7.5 h · 1 job · $84.00 expenses')).toBeVisible();
  await page.getByRole('button', { name: 'Edit Kitchen, 8:00 AM' }).click();
  await page.getByLabel('End', { exact: true }).fill(`${dayKey(new Date())}T16:30`);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(today.getByText('8.5 h · 1 job · $84.00 expenses')).toBeVisible();
  await expect(today.getByText('8:00 AM to 4:30 PM')).toBeVisible();

  // Bill it. The desk and the agent name the same total.
  const bill = block(page, 'Ready to bill');
  await bill.getByRole('button', { name: 'Draft invoice for Kitchen' }).click();
  const draft = bill.getByRole('listitem').filter({ hasText: 'Invoice draft, Kitchen' });
  await expect(draft).toBeVisible();
  const { items } = await agent.call('list_documents', { kind: 'invoice', job_id: kitchen });
  const doc = await agent.call('get_document', { kind: 'invoice', id: items[0].id });
  expect(doc.total).toBe(8.5 * 65 + 84);
  await expect(draft).toContainText(doc.total_text);
  await expect(today.getByText('On an invoice or report')).toHaveCount(2);

  // Undo the misspelling.
  const changes = block(page, 'Agent changes today');
  await expect(changes.getByText('6', { exact: true })).toBeVisible();
  await changes.getByRole('button', { name: 'See' }).click();
  const misspelled = changes.getByRole('listitem').filter({ hasText: 'name: Henderson → Hendersen' }).first();
  await misspelled.getByRole('button', { name: /^Undo/ }).click();
  await misspelled.getByRole('button', { name: 'Press again to undo' }).click();
  await expect(changes.getByText('5', { exact: true })).toBeVisible();
  await expect(misspelled.getByText('Undone')).toBeVisible();
  expect((await rest(o.token, `customers?company_id=eq.${o.companyId}`))[0].name).toBe('Henderson');

  // The sign-in holds, and a bare /desk/ comes back to it.
  await page.reload();
  await expect(page.getByText('Needs you: 0')).toBeVisible();
});

test('works from the keyboard alone', async ({ page }) => {
  const { o } = await evening();
  await signIn(page, o);
  const right = page.getByRole('button', { name: 'Right: Fence' });
  await expect(right).toBeVisible();
  for (let i = 0; i < 20 && !(await right.evaluate((b) => b === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(right).toBeFocused();

  // Into the editor and back out again.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Job')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Fix: Fence' })).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Needs you: 0')).toBeVisible();
  // The button went with its row; focus stays in the block.
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeFocused();
});

test('fits a phone without sideways scrolling', async ({ page }) => {
  const { o } = await evening();
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, o);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(await fits()).toBe(true);
  await page.getByRole('button', { name: 'Fix: Fence' }).click();
  await page.getByRole('button', { name: 'Add a break' }).click();
  await block(page, 'Agent changes today').getByRole('button', { name: 'See' }).click();
  await expect(page.getByLabel('Break 1 start')).toBeVisible();
  expect(await fits()).toBe(true);
});
