/**
 * What the rest of the app talks to about sign-in and sign-out.
 *
 * Ported from signage/status/SessionStatusManager.java.
 *
 * Signing in or out is recorded locally first and pushed to the server afterwards, so a
 * sign-out performed with no internet is never lost: it is delivered the moment the connection
 * returns, and always before the next sign-in is allowed.
 *
 * VEGA DIVERGENCE: Android runs this on a single-threaded executor. There are no threads here,
 * so the same guarantee comes from a promise chain -- every unit of work is appended to `tail`,
 * which is what makes the key/value store's read-modify-write safe.
 */
import { StatusSyncQueue } from './statusSyncQueue.ts';
import type { StatusStore } from './statusStore.ts';
import type { StatusTransport } from './statusTransport.ts';

export class SessionStatusManager {
  private readonly queue: StatusSyncQueue;
  /** The promise every queued unit of work is chained onto, so none of them overlap. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(store: StatusStore, transport: StatusTransport, clock: () => number = Date.now) {
    this.queue = new StatusSyncQueue(store, transport, clock);
  }

  /** Runs `job` after everything already queued, and never rejects. */
  private run<T>(job: () => Promise<T>): Promise<T | undefined> {
    const next = this.tail.then(job, job).catch(e => {
      console.log('[status] ' + String(e));
      return undefined;
    });
    this.tail = next;
    return next;
  }

  /** Queues a sign-in and tries to deliver it. Never blocks the caller. */
  recordLogin(sessionId: string): Promise<unknown> {
    return this.run(async () => {
      await this.queue.recordLogin(sessionId);
      await this.queue.syncPending();
    });
  }

  /**
   * Queues a sign-out and tries to deliver it. Never blocks the caller: the device must log
   * out instantly whether or not the server can be reached.
   */
  recordLogout(sessionId: string): Promise<unknown> {
    return this.run(async () => {
      await this.queue.recordLogout(sessionId);
      await this.queue.syncPending();
    });
  }

  /** Delivers anything outstanding. Safe to call often -- overlapping passes are ignored. */
  syncNow(): Promise<unknown> {
    return this.run(() => this.queue.syncPending());
  }

  /**
   * Whether a sign-in may go ahead, delivering any outstanding sign-out first.
   *
   * Resolves false only when a sign-out could not be delivered; the login request must not be
   * sent then, or the server will reject it as "already logged in". A local fault resolves
   * true: never let one lock the installer out of the app.
   */
  async safeToLogin(): Promise<boolean> {
    const ok = await this.run(() => this.queue.canLoginNow());
    if (ok === false) {
      console.log('[status] Login held back: a previous sign out has not reached the server');
      return false;
    }
    return true;
  }
}
