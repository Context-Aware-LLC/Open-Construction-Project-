// Pairs a phone. The owner (or the installer) mints a one-time token; the
// phone sends it here and gets back an ordinary owner session, so every rule
// holds for the phone exactly as for the web desk. No email is sent: the
// sign-in link is generated and verified on the server in one step.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const options = { auth: { persistSession: false, autoRefreshToken: false } };

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function reply(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: cors });
}

const invalid = () =>
  reply(400, { error: 'pairing_invalid', message: 'This pairing code is unknown, already used or expired.', hint: 'Make a new one.' });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed', message: 'POST a {"token"}.' });

  let token: unknown;
  try {
    token = (await req.json())?.token;
  } catch {
    return invalid();
  }
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return invalid();

  const admin = createClient(url, serviceKey, options);
  const { data: redeemed, error } = await admin.rpc('redeem_pairing_token', { p_token: token });
  if (error) {
    if (error.message === 'pairing_invalid') return invalid();
    console.error('redeem_pairing_token', error);
    return reply(500, { error: 'server_error', message: error.message });
  }
  const { company_id, user_id } = (redeemed as { company_id: string; user_id: string }[])[0]!;

  const { data: user, error: userError } = await admin.auth.admin.getUserById(user_id);
  if (userError || !user.user?.email) {
    console.error('getUserById', userError);
    return reply(500, { error: 'server_error', message: 'The owner account has no email to sign in with.' });
  }
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email: user.user.email });
  if (linkError) {
    console.error('generateLink', linkError);
    return reply(500, { error: 'server_error', message: linkError.message });
  }
  const anon = createClient(url, anonKey, options);
  const { data: signedIn, error: verifyError } = await anon.auth.verifyOtp({ type: 'magiclink', token_hash: link.properties.hashed_token });
  if (verifyError || !signedIn.session) {
    console.error('verifyOtp', verifyError);
    return reply(500, { error: 'server_error', message: verifyError?.message ?? 'No session.' });
  }
  const s = signedIn.session;
  return reply(200, {
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: s.expires_at,
    user_id,
    company_id,
  });
});
