import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { decidePing, type DeviceDoc, type Store } from './relay.js';

// Top-level collections no app rule opens, so only this function reads them.
const DEVICES = 'relayDevices';
const LIMITS = 'relayLimits';
const HOUR = 3_600_000;

export function firestoreStore(db: Firestore = getFirestore()): Store {
  const devices = db.collection(DEVICES);
  return {
    async get(id) {
      const snap = await devices.doc(id).get();
      return snap.exists ? (snap.data() as DeviceDoc) : null;
    },
    async create(id, doc) {
      await devices.doc(id).create(doc);
    },
    async update(id, patch) {
      await devices
        .doc(id)
        .update(patch)
        .catch((err) => {
          // Revoked between the read and this write: nothing to update.
          if (err?.code !== 5) throw err;
        });
    },
    async remove(id) {
      await devices.doc(id).delete();
    },
    claimPing(id, now) {
      return db.runTransaction(async (tx) => {
        const ref = devices.doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const { verdict, patch } = decidePing(snap.data() as DeviceDoc, now);
        if (patch) tx.update(ref, patch);
        return verdict;
      });
    },
    countAttempt(key, now, max) {
      const bucket = Math.floor(now / HOUR);
      const ref = db.collection(LIMITS).doc(`${key.replace(/[^A-Za-z0-9_-]/g, '_')}_${bucket}`);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const n = (snap.get('n') as number | undefined) ?? 0;
        if (n >= max) return false;
        // expireAt is the field the collection's TTL policy deletes by.
        tx.set(ref, { n: n + 1, expireAt: Timestamp.fromMillis((bucket + 2) * HOUR) });
        return true;
      });
    },
  };
}
