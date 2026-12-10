import type { z } from 'npm:zod@^4.3.6';
import type { Ctx, Level } from './context.ts';

// One tool: the lowest level that may see it, what it does, its input, and
// the work. A connection only ever sees the tools its level allows; the
// database refuses the rest anyway.
export interface Tool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  level: Level;
  title: string;
  description: string;
  input: S;
  // Reads change nothing; destructive tools delete or move money.
  kind: 'read' | 'write' | 'destructive';
  run: (args: z.infer<z.ZodObject<S>>, ctx: Ctx) => Promise<unknown>;
}

export function tool<S extends z.ZodRawShape>(t: Tool<S>): Tool<S> {
  return t;
}
