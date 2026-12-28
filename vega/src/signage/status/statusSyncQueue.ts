/**
 * Pushes queued sign-in/sign-out events to the server, oldest first.
 *
 * Ported from signage/status/StatusSyncQueue.java. No platform types on purpose -- the
 * ordering, retry and gating rules are tested against fakes.
 */
import {
  STATUS_LOGIN, STATUS_LOGOUT, type SessionStatusEvent,
} from './sessionStatusEvent.ts';
import type { StatusStore } from './statusStore.ts';
import type { StatusTransport } from './statusTransport.ts';

/** Grows the wait between attempts for a record that keeps failing. */
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;

/** Synced records are kept this long for diagnosis, then removed. */
export const KEEP_SYNCED_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long an undeliverable record is persevered with before it is abandoned.
 *
 * A screen is blocked from signing in while a sign-out is still queued, which is correct for a
 * sign-out that is merely late. It is not correct forever: without a limit, one message the
 * server will not accept leaves the screen permanently unusable, and the only way out is
 * someone clearing app data on site. A week is far longer than any outage this is meant to
 * survive, and a sign-out that old has no value left.
 */
export const GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** A second, independent stop so a fast-failing record cannot spin indefinitely. */
export const MAX_ATTEMPTS = 25;

export type Clock = () => number;

export class StatusSyncQueue {
  private readonly store: StatusStore;
  private readonly transport: StatusTransport;
  private readonly clock: Clock;

  /** Only one pass at a time: connectivity changes, resume and login can all fire together. */
  private running = false;

  constructor(store: StatusStore, transport: StatusTransport, clock: Clock = Date.now) {
    this.store = store;
    this.transport = transport;
    this.clock = clock;
  }

  async recordLogin(sessionId: string): Promise<void> {
    await this.record(sessionId, STATUS_LOGIN);
  }

  async recordLogout(sessionId: string): Promise<void> {
    await this.record(sessionId, STATUS_LOGOUT);
  }

  private async record(sessionId: string, status: number): Promise<void> {
    // Always queued BEFORE the network is touched, so nothing is lost if the call fails, the
    // connection is down, or the app is killed on the next line.
    await this.store.insertPending(sessionId, status, this.clock());
  }

  hasPendingLogout(): Promise<boolean> {
    return this.store.hasPendingLogout();
  }

  /**
   * Sends every pending event in order.
   *
   * Stops at the first failure rather than skipping past it: the server must see what happened
   * in the order it happened, so a stuck logout must not be overtaken by a later login.
   * Resolves true when the queue is empty at the end of the pass.
   */
  async syncPending(): Promise<boolean> {
    if (this.running) return false;        // a pass is already under way
    this.running = true;
    try {
      const pending = await this.store.pendingOldestFirst();
      for (const e of pending) {
        // Worn out before it was ever sent: drop it and carry on down the queue. It is gone,
        // so it cannot block anything behind it either.
        if (this.isExhausted(e)) {
          await this.store.markAbandoned(
            e.id, `gave up after ${e.retryCount} attempt(s): ${e.lastError}`, this.clock());
          continue;
        }
        if (!this.isDue(e)) return false;  // still backing off; keep the order intact

        const r = await this.transport.send(e.sessionId, e.status);
        if (r.permanent) {
          // The server has answered for good. Nothing to deliver and nothing to wait for, so
          // this must not keep a sign-in locked out.
          await this.store.markAbandoned(e.id, r.error, this.clock());
          continue;
        }
        if (!r.success) {
          await this.store.markAttemptFailed(e.id, r.error, this.clock());
          return false;                    // stop the pass, preserve ordering
        }
        await this.store.markSynced(e.id, this.clock());
      }
      await this.store.deleteSyncedBefore(this.clock() - KEEP_SYNCED_MS);
      return true;
    } finally {
      this.running = false;
    }
  }

  /** True when a record has been tried for long enough, or often enough, to give up on. */
  private isExhausted(e: SessionStatusEvent): boolean {
    if (e.retryCount >= MAX_ATTEMPTS) return true;
    return e.retryCount > 0 && this.clock() - e.createdAt >= GIVE_UP_AFTER_MS;
  }

  /**
   * True when enough time has passed since the last failed ATTEMPT on this record. Measuring
   * from creation instead would let an old record become permanently "due" however often it
   * had just failed.
   */
  private isDue(e: SessionStatusEvent): boolean {
    if (e.retryCount <= 0 || e.lastAttemptAt <= 0) return true;
    const shift = Math.min(e.retryCount - 1, 10);
    const wait = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, shift));
    return this.clock() - e.lastAttemptAt >= wait;
  }

  /**
   * Whether a login may proceed. A sign-out that has not reached the server must be delivered
   * first, or the server still believes the old session is live and rejects the new login with
   * "already logged in".
   */
  async canLoginNow(): Promise<boolean> {
    if (!(await this.store.hasPendingLogout())) return true;
    await this.syncPending();
    return !(await this.store.hasPendingLogout());
  }
}
