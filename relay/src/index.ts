import { initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import * as logger from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';
import { firestoreStore } from './firestore.js';
import { handle, type Deps, type PushMessage } from './relay.js';

initializeApp();

let deps: Deps | null = null;
function getDeps(): Deps {
  deps ??= {
    store: firestoreStore(),
    messaging: { send: (m: PushMessage, dryRun?: boolean) => getMessaging().send(m, dryRun) },
    now: () => Date.now(),
    log: (event, fields) => logger.info(event, fields),
  };
  return deps;
}

// Served at https://us-central1-<project>.cloudfunctions.net/relay, the
// relay_url a server's private.settings holds.
export const relay = onRequest({ region: 'us-central1', maxInstances: 5, memory: '256MiB', timeoutSeconds: 30 }, async (req, res) => {
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  try {
    const out = await handle({ method: req.method, path: req.path, body: req.body, ip: forwarded || req.ip || '' }, getDeps());
    if (out.body) res.status(out.status).json(out.body);
    else res.status(out.status).end();
  } catch (err) {
    logger.error('relay_error', { error: String((err as Error)?.stack ?? err) });
    res.status(500).json({ error: 'internal' });
  }
});
