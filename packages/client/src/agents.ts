// The agents connected to a business: change what one may do, or disconnect it.
import { must, type Ctx, type Level, type Row } from './context.ts';

export interface AgentView {
  id: string;
  clientId: string;
  name: string;
  level: Level;
  connectedAt: string;
  lastSeenAt: string | null;
}

// The consent page's wording for each level.
export const LEVEL_TEXT: Record<Level, string> = { look: 'Look only', paperwork: 'Do the paperwork', money: 'Run the money' };

// Agents that are still connected, newest first.
export async function agentList(ctx: Ctx): Promise<AgentView[]> {
  const rows = await must<Row[]>(
    ctx.db
      .from('agent_connections')
      .select('id, client_id, client_name, level, created_at, last_seen_at')
      .eq('company_id', ctx.company.company_id)
      .is('revoked_at', null)
      .order('created_at', { ascending: false })
  );
  return rows.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    name: r.client_name || 'An agent',
    level: r.level,
    connectedAt: r.created_at,
    lastSeenAt: r.last_seen_at,
  }));
}

// Takes effect on the agent's next request.
export async function setAgentLevel(ctx: Ctx, id: string, level: Level): Promise<void> {
  await must(ctx.db.from('agent_connections').update({ level }).eq('id', id).select('id'));
}

// Cuts the agent off at once, then ends its sign-in so it can't refresh its
// token, unless it still works for another of the owner's businesses.
export async function disconnectAgent(ctx: Ctx, a: AgentView): Promise<void> {
  await must(ctx.db.rpc('revoke_agent', { p_connection: a.id }));
  // The agent is already cut off; failing to end its sign-in changes nothing the owner sees.
  try {
    const still = await must<Row[]>(ctx.db.from('agent_connections').select('id').eq('client_id', a.clientId).is('revoked_at', null));
    const token = await ctx.server?.token();
    if (still.length || !token || !ctx.server) return;
    await fetch(`${ctx.server.url}/auth/v1/user/oauth/grants?client_id=${encodeURIComponent(a.clientId)}`, {
      method: 'DELETE',
      headers: { apikey: ctx.server.key, Authorization: `Bearer ${token}` },
    });
  } catch {
    // Ignored, as above.
  }
}
