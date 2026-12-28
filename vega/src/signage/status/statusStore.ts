/**
 * Storage for sign-in/sign-out events awaiting the server.
 *
 * Ported from signage/status/StatusStore.java. An interface, not the storage class itself, so
 * the sync logic can be exercised by plain unit tests against a fake.
 *
 * VEGA DIVERGENCE: every method is asynchronous here. Android backs this with SQLite, which
 * answers synchronously; Vega's only durable store is AsyncStorage, which does not. The queue
 * logic awaits each call, and the ordering guarantees it exists for are unaffected -- only one
 * pass runs at a time, which is what the Java enforces too.
 */
import type { SessionStatusEvent } from './sessionStatusEvent.ts';

export interface StatusStore {
  /** Records an event as pending. Returns its id. */
  insertPending(sessionId: string, status: number, createdAt: number): Promise<number>;

  /** Pending events, oldest first. The server must be told in the order things happened. */
  pendingOldestFirst(): Promise<SessionStatusEvent[]>;

  /** True when a sign-out is still waiting to reach the server. */
  hasPendingLogout(): Promise<boolean>;

  markSynced(id: number, syncedAt: number): Promise<void>;

  /** Keeps the record pending, raises its retry count and stores why it failed. */
  markAttemptFailed(id: number, error: string, whenMs: number): Promise<void>;

  /**
   * Gives up on a record for good. It stops being pending, so it can no longer hold back a
   * sign-in, and it is cleaned up on the same schedule as a synced one.
   */
  markAbandoned(id: number, reason: string, whenMs: number): Promise<void>;

  /** Drops synced records older than the cut-off. Returns how many went. */
  deleteSyncedBefore(cutoffMs: number): Promise<number>;
}
