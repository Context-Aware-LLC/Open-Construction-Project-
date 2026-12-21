// The rest of the desk, in a real browser against a real server: every screen
// opens clean, the owner fixes a customer and a job, takes the books out as a
// zip that passes the command line's check, pairs a phone and disconnects an
// agent. And the same screens at phone width and from the keyboard.
import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parsePairingCode } from '../../packages/client/src/index.ts';
import { API, rest } from '../mcp/helpers.ts';
import { dayKey, evening, signIn, test } from './helpers.ts';

// The desk's own zip reader dependency; packages/* never import it.
const { unzipSync } = createRequire(join(process.cwd(), 'apps/desk/package.json'))('fflate') as { unzipSync(data: Uint8Array): Record<string, Uint8Array> };

const MENU = ['Review', 'Calendar', 'Customers', 'Jobs', 'Time', 'Expenses', 'Invoices and reports', 'Activity', 'Agents', 'Settings'];

// Open the menu if it is folded behind its button (a narrow window).
async function openMenu(page: Page) {
  const summary = page.getByText('Menu', { exact: true });
  if (await summary.isVisible()) {
    if (!(await page.getByRole('navigation', { name: 'Desk' }).isVisible())) await summary.click();
  }
}

async function visit(page: Page, label: string) {
  await openMenu(page);
  await page.getByRole('navigation', { name: 'Desk' }).getByRole('link', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test('every screen opens clean; the owner fixes records, exports, pairs a phone and disconnects an agent', async ({ page }) => {
  const { o, agent } = await evening();
  const tomorrow = dayKey(new Date(Date.now() + 86_400_000));
  const [customer] = await rest(o.token, `customers?company_id=eq.${o.companyId}&select=id`);
  await agent.call('book_appointments', { appointments: [{ customer_id: customer.id, date: tomorrow, time: '09:00', kind: 'walkthrough' }] });
  await signIn(page, o);

  // Each screen from the menu; the console fixture fails the test on any error.
  for (const label of MENU) {
    await visit(page, label);
    await expect(page.getByRole('navigation', { name: 'Desk' }).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
  }

  // A customer, then a job, corrected by the owner.
  await visit(page, 'Customers');
  await page.getByRole('link', { name: 'Hendersen' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Name').fill('Henderson & Sons');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Henderson & Sons' })).toBeVisible();
  expect((await rest(o.token, `customers?company_id=eq.${o.companyId}&select=name`))[0].name).toBe('Henderson & Sons');

  await visit(page, 'Jobs');
  await page.getByRole('link', { name: 'Fence' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Name').fill('Back fence');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Back fence' })).toBeVisible();

  // The export: a zip whose bundle the command line accepts.
  await visit(page, 'Settings');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const link = page.getByRole('link', { name: /^Download .*\.zip$/ });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const out = await mkdtemp(join(tmpdir(), 'desk-export-'));
  const files = unzipSync(new Uint8Array(await readFile((await download.path())!)));
  const root = download.suggestedFilename().replace(/\.zip$/, '');
  expect(Object.keys(files).length).toBeGreaterThan(1);
  for (const [path, bytes] of Object.entries(files)) {
    expect(path.startsWith(`${root}/`)).toBe(true);
    if (path.endsWith('/')) continue;
    const target = join(out, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes as Uint8Array);
  }
  const checked = execFileSync(process.execPath, ['packages/export/src/cli.ts', 'check', '--bundle', join(out, root)], { encoding: 'utf8' });
  expect(JSON.parse(checked)).toEqual({ ok: true, problems: [] });

  // A phone: the code is on the page, works once, and never reaches the address.
  await page.getByRole('button', { name: 'Connect a phone' }).click();
  const code = (await page.getByTestId('pairing-code').textContent())!.trim();
  expect(code.length).toBeGreaterThan(20);
  expect(page.url()).not.toContain(code);
  const { token } = parsePairingCode(code);
  const pair = () => fetch(`${API}/functions/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const first = await pair();
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ user_id: o.userId, company_id: o.companyId });
  expect((await pair()).status).toBe(400);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('pocket-secretary'))).toBe(false);

  // Disconnect the agent: its next call fails.
  await visit(page, 'Agents');
  await page.getByRole('button', { name: 'Disconnect Night Desk' }).click();
  await page.getByRole('button', { name: 'Press again to disconnect' }).click();
  await expect(page.getByText(/No agents are connected/)).toBeVisible();
  await expect(agent.call('get_business')).rejects.toThrow();
});

test('at phone width every screen fits and the menu opens from its button', async ({ page }) => {
  const { o } = await evening();
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, o);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await expect(page.getByRole('navigation', { name: 'Desk' })).toBeHidden();
  await page.getByText('Menu', { exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Desk' })).toBeVisible();
  for (const label of MENU) {
    await visit(page, label);
    await expect(page.getByRole('navigation', { name: 'Desk' }).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
    expect(await fits(), `${label} scrolls sideways`).toBe(true);
  }
  // An opened record and an open editor fit as well.
  await visit(page, 'Customers');
  await page.getByRole('link', { name: 'Hendersen' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Name')).toBeVisible();
  expect(await fits()).toBe(true);
});

test('Tab walks Customers in order with a visible focus ring', async ({ page }) => {
  const { o } = await evening();
  await signIn(page, o);
  await visit(page, 'Customers');
  await expect(page.getByRole('link', { name: /Hender/ })).toBeVisible();

  // Start from the top of the page and press Tab until each stop is reached.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: string[] = [];
  for (let i = 0; i < 30 && seen.length < 3; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '';
      const ring = parseFloat(getComputedStyle(el).outlineWidth);
      return { name, ring, visible: el.matches(':focus-visible') };
    });
    const wanted = ['Add customer', 'Find a customer', 'Hender'].find((w) => stop.name.startsWith(w) && !seen.includes(w));
    if (!wanted) continue;
    expect(stop.visible, `${wanted} has no focus-visible`).toBe(true);
    expect(stop.ring, `${wanted} has no focus ring`).toBeGreaterThan(0);
    seen.push(wanted);
  }
  // The page puts its main action first, then search, then the list.
  expect(seen).toEqual(['Add customer', 'Find a customer', 'Hender']);
});
