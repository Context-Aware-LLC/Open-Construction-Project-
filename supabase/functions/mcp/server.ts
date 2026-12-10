// Builds the MCP server for one request: the tools this connection's level
// allows, each wrapped so refusals come back as readable tool errors.
import { McpServer } from 'npm:@modelcontextprotocol/server@^2.5.0';
import { z } from 'npm:zod@^4.3.6';
import { RANK, ToolError, type Ctx } from './context.ts';
import type { Tool } from './tool.ts';
import { businessTools } from './tools/business.ts';
import { customerTools } from './tools/customers.ts';
import { moneyTools } from './tools/money.ts';
import { scheduleTools } from './tools/schedule.ts';
import { timeTools } from './tools/time.ts';

export const VERSION = '0.2.0';

export const ALL_TOOLS: Tool[] = [...businessTools, ...scheduleTools, ...customerTools, ...timeTools, ...moneyTools] as Tool[];

const INSTRUCTIONS = `This server is a contractor's business records: customers, jobs, the calendar, time on jobs, expenses, invoices and work reports. You act for the owner.

- Times are the company's wall clock. Write them as 2026-12-10T08:30 (or a bare date); results come back with the offset. get_business gives today's date and time zone.
- Money is in the company's currency (get_business).
- Check get_agenda before saying the owner is free.
- Heartbeat: call check_attention with the revision from your last check. Urgent items go to the owner's phone within minutes unless you tell the owner and acknowledge them.
- Drafts are safe to make. Issuing, payments, voiding and deleting change the books: ask the owner first.
- Every change you make is recorded against this connection. list_changes shows them; undo_change reverses one.
- Writes accept your own UUIDs as ids, so a retried call never duplicates.
- A refusal names its reason and what to do next; don't work around the billing lock or the permission level.`;

export function buildServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: 'open-construction', version: VERSION }, { instructions: INSTRUCTIONS });
  for (const t of ALL_TOOLS) {
    if (RANK[t.level] > RANK[ctx.company.level]) continue;
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: z.object(t.input),
        annotations: {
          title: t.title,
          readOnlyHint: t.kind === 'read',
          destructiveHint: t.kind === 'destructive',
          idempotentHint: t.kind === 'read',
          openWorldHint: false,
        },
      },
      async (args: unknown) => {
        try {
          const result = await t.run(args as never, ctx);
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(result, null, 1) }],
            ...(result && typeof result === 'object' && !Array.isArray(result) ? { structuredContent: result as Record<string, unknown> } : {}),
          };
        } catch (err) {
          const e = err instanceof ToolError ? err : new ToolError('server_error', err instanceof Error ? err.message : String(err));
          if (!(err instanceof ToolError)) console.error(t.name, err);
          return {
            isError: true,
            content: [{ type: 'text' as const, text: JSON.stringify({ error: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) }) }],
          };
        }
      }
    );
  }
  return server;
}
