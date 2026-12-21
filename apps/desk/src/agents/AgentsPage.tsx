// The agents connected to this business: what each may do, and a way to
// disconnect one. Connecting happens on the agent's own consent page.
import { agentList, disconnectAgent, LEVEL_TEXT, setAgentLevel, type AgentView, type Level } from '@open-construction/client';
import { useQuery } from '@tanstack/react-query';
import { ConfirmButton } from '../billing/ConfirmButton.tsx';
import { shortDay } from '../format.ts';
import { Problem } from '../problem.tsx';
import { useSave } from '../review/block.tsx';
import { useCtx } from '../session.tsx';
import { Page } from '../ui/Page.tsx';

const GUIDE = 'https://github.com/Context-Aware-LLC/Open-Construction-Project-/blob/main/docs/AGENT-CONNECT.md';

export function AgentsPage() {
  const ctx = useCtx();
  const query = useQuery({ queryKey: ['agents'], queryFn: () => agentList(ctx()) });
  return (
    <Page title="Agents">
      <p className="muted">A change takes effect on the agent’s next request.</p>
      {query.error && <Problem error={query.error} retry={() => void query.refetch()} />}
      {query.data === undefined ? (
        query.isPending && <p className="muted">Loading…</p>
      ) : query.data.length === 0 ? (
        <p className="muted">
          No agents are connected. To connect one, give the agent this server’s address, <code>{ctx().server?.url}/functions/v1/mcp</code>; it brings you to a page to approve it.{' '}
          <a href={GUIDE} target="_blank" rel="noopener noreferrer">
            Connecting an agent
          </a>
        </p>
      ) : (
        <ul className="rows">
          {query.data.map((a) => (
            <Agent key={a.id} agent={a} />
          ))}
        </ul>
      )}
    </Page>
  );
}

function Agent({ agent }: { agent: AgentView }) {
  const ctx = useCtx();
  const level = useSave((l: Level) => setAgentLevel(ctx(), agent.id, l));
  const off = useSave(() => disconnectAgent(ctx(), agent));
  const tz = ctx().company.time_zone;
  return (
    <li>
      <div className="row">
        <div className="what">
          <h2>{agent.name}</h2>
          <p className="muted">
            Connected {shortDay(agent.connectedAt, tz)} · {agent.lastSeenAt ? `last used ${shortDay(agent.lastSeenAt, tz)}` : 'never used'}
          </p>
        </div>
        <div className="actions">
          <select
            aria-label={`What ${agent.name} may do`}
            // The new choice shows while it saves; a refusal puts the old one back.
            value={level.isPending ? level.variables : agent.level}
            disabled={level.isPending}
            onChange={(e) => level.mutate(e.target.value as Level)}
          >
            {(Object.keys(LEVEL_TEXT) as Level[]).map((l) => (
              <option key={l} value={l}>
                {LEVEL_TEXT[l]}
              </option>
            ))}
          </select>
          <ConfirmButton label="Disconnect" confirmLabel="Press again to disconnect" aria={`Disconnect ${agent.name}`} disabled={off.isPending} onConfirm={() => off.mutate()} />
        </div>
      </div>
      {level.error && <Problem error={level.error} />}
      {off.error && <Problem error={off.error} />}
    </li>
  );
}
