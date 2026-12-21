// Shared by the desk's end-to-end specs: a signed-in owner whose agent
// recorded a day, and a console that must stay quiet.
import { expect, test as base, type Page } from '@playwright/test';
import { connect, owner, type Agent, type Owner } from '../mcp/helpers.ts';

const MAIL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:54324';
export const TZ = 'America/Los_Angeles';
export const dayKey = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at);

export const test = base.extend<{ quiet: void }>({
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

export interface Evening {
  o: Owner;
  agent: Agent;
  kitchen: string;
}

// Yesterday's long punch, and today's work up to now.
export async function evening(): Promise<Evening> {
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

export async function signIn(page: Page, o: Owner) {
  await page.goto('/desk/');
  await page.getByLabel('Email').fill(o.email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('Code from the email').fill(await codeFor(o.email));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/^Needs you: \d/)).toBeVisible();
}

export const block = (page: Page, name: string) => page.getByRole('region', { name });
