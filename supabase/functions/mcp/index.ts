// The MCP endpoint. An agent signs in through this server's own Supabase
// Auth (OAuth 2.1, discovered from the 401 below), and every call then runs
// as the owner with the agent's client id, so the database's policies decide
// what each connection may do.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createMcpHandler } from 'npm:@modelcontextprotocol/server@^2.5.0';
import { pipeline } from 'npm:@supabase/middleware@1';
import { withOAuthProtectedResource, withSupabase } from 'npm:@supabase/server@1';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Company } from './context.ts';
import { buildServer } from './server.ts';

interface Context {
  supabase: SupabaseClient;
}

Deno.serve(
  pipeline([withOAuthProtectedResource(), withSupabase({ auth: 'user' })], async (req: Request, { supabase }: Context) => {
    const { data, error } = await supabase.rpc('agent_context');
    if (error) {
      console.error('agent_context', error);
      return Response.json({ error: 'server_error', message: error.message }, { status: 500 });
    }
    const ctx = data as { user_id: string; companies: Company[] };
    const company = ctx.companies[0];
    if (!company) {
      // Signed in, but this agent has no connection, or it was revoked.
      return Response.json(
        {
          error: 'not_connected',
          message: 'This agent is not connected to the business, or the owner disconnected it. Ask the owner to connect it again.',
        },
        {
          status: 403,
          headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", error_description="No active connection for this agent"' },
        }
      );
    }
    const handler = createMcpHandler(() => buildServer({ db: supabase, company, userId: ctx.user_id, now: new Date() }));
    return handler.fetch(req);
  })
);
