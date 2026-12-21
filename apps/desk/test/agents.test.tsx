import { Refusal, type AgentView } from '@open-construction/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ agentList: vi.fn(), setAgentLevel: vi.fn(), disconnectAgent: vi.fn() }));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z'), server: { url: 'https://abc.example.co', key: 'k', token: async () => 't' } };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { AgentsPage } = await import('../src/agents/AgentsPage.tsx');
const { SCREENS } = await import('../src/screens.ts');

const agent = (over: Partial<AgentView> = {}): AgentView => ({
  id: 'k1',
  clientId: 'cl1',
  name: 'Night Desk',
  level: 'paperwork',
  connectedAt: '2026-12-10T20:00:00Z', // Dec 10, noon in Los Angeles
  lastSeenAt: '2026-12-20T02:00:00Z', // Dec 19, 6 PM
  ...over,
});

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset().mockResolvedValue(undefined);
  db.agentList.mockResolvedValue([agent()]);
});

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentsPage />
    </QueryClientProvider>
  );
  return user;
}

it('is in the menu for the owner only', () => {
  expect(SCREENS.find((s) => s.key === 'agents')).toMatchObject({ label: 'Agents', show: 'money' });
});

it('shows each agent’s name, level, and when it connected and was last used', async () => {
  db.agentList.mockResolvedValue([agent(), agent({ id: 'k2', name: 'New Desk', level: 'look', lastSeenAt: null })]);
  open();
  expect(await screen.findByRole('heading', { level: 2, name: 'Night Desk' })).toBeTruthy();
  expect((screen.getByLabelText('What Night Desk may do') as HTMLSelectElement).value).toBe('paperwork');
  expect(screen.getByText('Connected Dec 10 · last used Dec 19')).toBeTruthy();
  expect(screen.getByText('Connected Dec 10 · never used')).toBeTruthy();
  expect((screen.getByLabelText('What New Desk may do') as HTMLSelectElement).value).toBe('look');
});

it('saves a changed level at once', async () => {
  const user = open();
  await user.selectOptions(await screen.findByLabelText('What Night Desk may do'), 'Look only');
  await waitFor(() => expect(db.setAgentLevel).toHaveBeenCalledWith(ctx, 'k1', 'look'));
});

it('shows the refusal and puts the old level back', async () => {
  db.setAgentLevel.mockRejectedValue(new Refusal('not_allowed', 'Only the owner, signed in directly, can change that.'));
  const user = open();
  const select = (await screen.findByLabelText('What Night Desk may do')) as HTMLSelectElement;
  await user.selectOptions(select, 'Run the money');
  expect((await screen.findByRole('alert')).textContent).toMatch('Only the owner, signed in directly, can change that.');
  expect(select.value).toBe('paperwork');
});

it('disconnects on the second press', async () => {
  const user = open();
  await user.click(await screen.findByRole('button', { name: 'Disconnect Night Desk' }));
  expect(db.disconnectAgent).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Press again to disconnect' }));
  await waitFor(() => expect(db.disconnectAgent).toHaveBeenCalledWith(ctx, agent()));
});

it('shows why a disconnect was refused', async () => {
  db.disconnectAgent.mockRejectedValue(new Refusal('not_found', 'No such connection, or no access to it.'));
  const user = open();
  await user.click(await screen.findByRole('button', { name: 'Disconnect Night Desk' }));
  await user.click(screen.getByRole('button', { name: 'Press again to disconnect' }));
  expect((await screen.findByRole('alert')).textContent).toMatch('No such connection, or no access to it.');
});

it('says how to connect one when there are none, with the address and the guide', async () => {
  db.agentList.mockResolvedValue([]);
  open();
  expect(await screen.findByText(/No agents are connected/)).toBeTruthy();
  expect(screen.getByText('https://abc.example.co/functions/v1/mcp')).toBeTruthy();
  const link = screen.getByRole('link', { name: /Connecting an agent/ }) as HTMLAnchorElement;
  expect(link.href).toMatch(/docs\/AGENT-CONNECT\.md$/);
});

it('renders an agent’s name as text', async () => {
  db.agentList.mockResolvedValue([agent({ name: '<img src=x onerror=alert(1)>' })]);
  open();
  const card = await screen.findByRole('heading', { level: 2 });
  expect(card.textContent).toBe('<img src=x onerror=alert(1)>');
  expect(within(card).queryByRole('img')).toBeNull();
});
