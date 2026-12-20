import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for the sign-in service: sessions come and go when a test says.
const fake = vi.hoisted(() => {
  const state = {
    session: null as null | { user: { id: string; email: string } },
    listeners: new Set<(event: string, session: unknown) => void>(),
    companies: [] as object[],
    otpError: null as null | { message: string; code?: string },
    otp: [] as unknown[],
    options: null as any,
  };
  const emit = (event: string, session: typeof state.session) => {
    state.session = session;
    for (const l of state.listeners) l(event, session);
  };
  return { state, emit };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: unknown) => {
    fake.state.options = options;
    return {
      auth: {
        onAuthStateChange(listener: (event: string, session: unknown) => void) {
          fake.state.listeners.add(listener);
          queueMicrotask(() => listener('INITIAL_SESSION', fake.state.session));
          return { data: { subscription: { unsubscribe: () => fake.state.listeners.delete(listener) } } };
        },
        async signInWithOtp(args: unknown) {
          fake.state.otp.push(args);
          return { error: fake.state.otpError };
        },
        async verifyOtp({ email }: { email: string }) {
          fake.emit('SIGNED_IN', { user: { id: 'u1', email } });
          return { error: null };
        },
        async signOut() {
          fake.emit('SIGNED_OUT', null);
          return { error: null };
        },
      },
      rpc: async () => ({ data: { user_id: 'u1', companies: fake.state.companies }, error: null }),
    };
  },
}));

const { SessionProvider, useCtx } = await import('../src/session.tsx');
const { Shell } = await import('../src/shell.tsx');

const server = { url: 'https://abc.supabase.co', key: 'k', host: 'abc.supabase.co' };
const company = (id: string, name: string, level = 'money') => ({ company_id: id, name, currency: 'USD', time_zone: 'UTC', level, connection_id: null });

function Open() {
  const ctx = useCtx();
  return <p>Working in {ctx().company.name}</p>;
}
const open = () =>
  render(
    <SessionProvider server={server}>
      <Shell server={server} screen="review">
        <Open />
      </Shell>
    </SessionProvider>
  );

beforeEach(() => {
  Object.assign(fake.state, { session: null, companies: [company('c1', 'Henderson Builders')], otpError: null, otp: [] });
  fake.state.listeners.clear();
});

async function signIn() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'sam@example.test');
  await user.click(screen.getByRole('button', { name: 'Email me a code' }));
  await user.type(await screen.findByLabelText('Code from the email'), '123456');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('signing in', () => {
  it('emails a code, never makes an account, and names the server', async () => {
    open();
    expect(await screen.findByText(/abc\.supabase\.co/)).toBeTruthy();
    await signIn();
    expect(await screen.findByText('Working in Henderson Builders')).toBeTruthy();
    expect(fake.state.otp).toEqual([{ email: 'sam@example.test', options: { shouldCreateUser: false } }]);
    expect(fake.state.options.auth).toMatchObject({ detectSessionInUrl: false, storageKey: 'open-construction.desk.abc.supabase.co' });
  });

  it('an unknown email says whose to enter', async () => {
    fake.state.otpError = { message: 'Signups not allowed for otp', code: 'otp_disabled' };
    open();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'nobody@example.test');
    await user.click(screen.getByRole('button', { name: 'Email me a code' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No business on this server uses that email. Enter the owner’s email.');
  });

  it('when the session ends, asks again and comes back to the same page', async () => {
    history.replaceState(null, '', '/desk/#/s/abc.supabase.co/k/review');
    fake.state.session = { user: { id: 'u1', email: 'sam@example.test' } };
    open();
    await screen.findByText('Working in Henderson Builders');
    act(() => fake.emit('SIGNED_OUT', null));
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(screen.queryByText(/Working in/)).toBeNull();
    await signIn();
    await screen.findByText('Working in Henderson Builders');
    expect(location.hash).toBe('#/s/abc.supabase.co/k/review');
  });
});

describe('which business', () => {
  beforeEach(() => {
    fake.state.session = { user: { id: 'u1', email: 'sam@example.test' } };
  });

  it('one company shows no picker', async () => {
    open();
    await screen.findByText('Working in Henderson Builders');
    expect(screen.queryByLabelText('Business')).toBeNull();
  });

  it('two show one, and the choice is remembered', async () => {
    fake.state.companies.push(company('c2', 'Second Co'));
    const first = open();
    await userEvent.selectOptions(await screen.findByLabelText('Business'), 'Second Co');
    expect(await screen.findByText('Working in Second Co')).toBeTruthy();
    first.unmount();
    open();
    await waitFor(() => expect(screen.getByText('Working in Second Co')).toBeTruthy());
  });

  it('an account that owns nothing here is told so', async () => {
    fake.state.companies = [company('c1', 'Henderson Builders', 'paperwork')];
    open();
    expect((await screen.findByRole('alert')).textContent).toMatch('This account doesn’t own a business on this server.');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});
