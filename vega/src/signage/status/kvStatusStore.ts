/**
 * The StatusStore kept in the key/value store.
 *
 * Ported from signage/status/SqliteStatusStore.java.
 *
 * VEGA DIVERGENCE: Android keeps these records in SQLite, one row each. Vega has no SQLite, so
 * the whole queue lives under a single key as JSON. That is sound here only because of what the
 * queue holds: one record per sign-in or sign-out, on a screen that is signed in once and left
 * running for months. A table that grew without bound would need something better.
 *
 * Every operation is read-modify-write. The queue runs one pass at a time and the manager
 * serialises everything through a single promise chain, so no two writers overlap; a write
 * that did overlap would lose the other's change, which is why that serialisation is not
 * optional.
 */
import {
  STATE_ABANDONED, STATE_PENDING, STATE_SYNCED, STATUS_LOGOUT,
  type SessionStatusEvent, type SyncState, makeEvent,
} from './sessionStatusEvent.ts';
import type { StatusStore } from './statusStore.ts';
import type { KeyValueStore } from '../playlist/keyValueStore.ts';

const KEY_QUEUE = 'queue';

interface QueueFile {
  nextId: number;
  events: SessionStatusEvent[];
}

const EMPTY: QueueFile = { nextId: 1, events: [] };

function parse(raw: string | null): QueueFile {
  if (raw === null || raw.trim() === '') return { nextId: 1, events: [] };
  try {
    const o = JSON.parse(raw) as Partial<QueueFile>;
    const events = Array.isArray(o.events) ? o.events : [];
    const nextId = typeof o.nextId === 'number' && o.nextId > 0 ? o.nextId : 1;
    return { nextId, events: events.filter(e => e != null && typeof e.id === 'number') };
  } catch {
    // Unreadable rather than absent. Starting over loses at most a sign-out that could not be
    // delivered anyway; refusing to work would leave the screen unable to sign in at all.
    return { nextId: 1, events: [] };
  }
}

export function kvStatusStore(kv: KeyValueStore): StatusStore {
  async function read(): Promise<QueueFile> {
    try {
      return parse(await kv.get(KEY_QUEUE));
    } catch {
      return { ...EMPTY, events: [] };
    }
  }

  async function write(file: QueueFile): Promise<void> {
    try {
      await kv.set(KEY_QUEUE, JSON.stringify(file));
    } catch {
      // Nothing useful to do: the caller has already acted on the sign-in or sign-out, and
      // failing here would only stop the screen working.
    }
  }

  async function mutate(
    id: number,
    change: (e: SessionStatusEvent) => SessionStatusEvent,
  ): Promise<void> {
    const file = await read();
    const i = file.events.findIndex(e => e.id === id);
    if (i < 0) return;
    const next = file.events.slice();
    next[i] = change(next[i] as SessionStatusEvent);
    await write({ nextId: file.nextId, events: next });
  }

  return {
    async insertPending(sessionId, status, createdAt) {
      const file = await read();
      const id = file.nextId;
      const event = makeEvent({ id, sessionId, status, createdAt });
      await write({ nextId: id + 1, events: [...file.events, event] });
      return id;
    },

    async pendingOldestFirst() {
      const file = await read();
      // createdAt then id, as the SQLite ORDER BY does: two events recorded in the same
      // millisecond must still go out in the order they happened.
      return file.events
        .filter(e => e.syncState === STATE_PENDING)
        .sort((a, b) => (a.createdAt - b.createdAt) || (a.id - b.id));
    },

    async hasPendingLogout() {
      const file = await read();
      return file.events.some(
        e => e.syncState === STATE_PENDING && e.status === STATUS_LOGOUT);
    },

    async markSynced(id, syncedAt) {
      await mutate(id, e => ({
        ...e, syncState: STATE_SYNCED as SyncState, syncedAt, lastError: '',
      }));
    },

    async markAttemptFailed(id, error, whenMs) {
      // Stays pending on purpose: a failure is a retry, not a dead end.
      await mutate(id, e => ({
        ...e,
        retryCount: e.retryCount + 1,
        lastError: error ?? '',
        lastAttemptAt: whenMs,
      }));
    },

    async markAbandoned(id, reason, whenMs) {
      await mutate(id, e => ({
        ...e,
        syncState: STATE_ABANDONED as SyncState,
        // Reuse the synced timestamp so an abandoned record is tidied away on the same
        // schedule as a delivered one, exactly as the SQLite store does.
        syncedAt: whenMs,
        lastError: reason ?? '',
      }));
    },

    async deleteSyncedBefore(cutoffMs) {
      const file = await read();
      const keep = file.events.filter(e => {
        const finished = e.syncState === STATE_SYNCED || e.syncState === STATE_ABANDONED;
        if (!finished) return true;
        if (e.syncedAt === null) return true;
        return e.syncedAt >= cutoffMs;
      });
      const removed = file.events.length - keep.length;
      if (removed > 0) await write({ nextId: file.nextId, events: keep });
      return removed;
    },
  };
}
