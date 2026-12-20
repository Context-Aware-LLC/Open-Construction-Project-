import { Refusal } from '@open-construction/client';
import { describe, expect, it } from 'vitest';
import { explain } from '../src/errors.ts';

const OLD_SERVER = 'This server needs an update. Ask your agent to run the Open Construction installer again.';

describe('explain', () => {
  it.each(['42703', '42P01', '42883', 'PGRST202', 'PGRST204', 'PGRST205'])('a server missing something the desk needs (%s) wants the installer', (code) => {
    expect(explain({ code, message: 'column punches.time_ok_at does not exist' }).message).toBe(OLD_SERVER);
    expect(explain(new Refusal('database', 'nope', undefined, code)).message).toBe(OLD_SERVER);
  });

  it.each(['TypeError: Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'fetch failed'])('a failed fetch (%s) is the connection', (message) => {
    expect(explain(new Refusal('database', message))).toEqual({ message: 'Can’t reach your server. Check the connection and try again.' });
    expect(explain(new TypeError(message)).message).toMatch(/Can’t reach/);
  });

  it('says what to do about a missing rate here, not in the agent’s tools', () => {
    expect(explain(new Refusal('no_rate', 'No hourly rate for Fence.', 'Set one with update_job.'))).toEqual({ message: 'No hourly rate for Fence.', hint: 'Set a rate on the job first.' });
  });

  it('keeps the database’s own words for other refusals', () => {
    expect(explain(new Refusal('billing_locked', 'This punch is billed; its details are locked.', 'Void the invoice.'))).toEqual({
      message: 'This punch is billed; its details are locked.',
      hint: 'Void the invoice.',
    });
    expect(explain(new Refusal('invalid', 'A break has no end.', ''))).toEqual({ message: 'A break has no end.' });
  });
});
