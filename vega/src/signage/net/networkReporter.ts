/**
 * Sends this screen's measured internet speed to the backend every fifteen minutes.
 *
 * Ported from signage/net/NetworkReporter.java.
 *
 * The operator panel shows a connection figure per screen, and the screen is the only thing
 * that can measure it. The cadence was set by the backend team.
 *
 * Failures are not retried. A speed reading describes the moment it was taken, so a report
 * that could not be delivered is worth less than the one due fifteen minutes later; queueing
 * them would only fill the panel with stale figures after an outage.
 */
import type { FetchLike } from '../../loginApi.ts';
import type { EnvironmentConfig } from '../../config.ts';
import { reportNetworkSpeed } from '../status/networkStatusApi.ts';
import {
  FAILED, type MonitorDeps, apiValue, measureNow,
} from './networkSpeedMonitor.ts';

/** The interval the backend team asked for. */
export const INTERVAL_MS = 15 * 60 * 1000;

/**
 * The first report goes out shortly after launch rather than a quarter hour later, so a screen
 * that was just set up -- or has just been power-cycled by someone chasing this very problem
 * -- shows a figure in the panel while they are still looking at it. Delayed a little so it
 * does not compete with the content sync that starts at the same moment.
 */
export const FIRST_DELAY_MS = 60 * 1000;

export interface ReporterDeps {
  readonly monitor: MonitorDeps;
  readonly doFetch: FetchLike;
  readonly env?: EnvironmentConfig;
  /** The session to report against, read each time: it changes on sign-out. */
  readonly sessionId: () => string;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export class NetworkReporter {
  private readonly deps: ReporterDeps;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private running = false;
  private handle: unknown = null;

  constructor(deps: ReporterDeps) {
    this.deps = deps;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(FIRST_DELAY_MS);
  }

  stop(): void {
    this.running = false;
    if (this.handle !== null) this.clearTimer(this.handle);
    this.handle = null;
  }

  private schedule(ms: number): void {
    this.handle = this.setTimer(() => {
      if (!this.running) return;
      // Rescheduled before the work rather than after it, so a slow probe cannot make the
      // interval drift longer every time.
      this.schedule(INTERVAL_MS);
      void this.reportOnce();
    }, ms);
  }

  /** Measure, then tell the backend. Public so a test can drive it without timers. */
  async reportOnce(): Promise<boolean> {
    const sessionId = this.deps.sessionId().trim();
    if (sessionId === '') {
      // Signed out, or not signed in yet. Nothing to key a reading against.
      console.log('[net] No sessionId; skipping this report');
      return false;
    }

    const r = await measureNow(this.deps.monitor);
    if (r.downMbps === FAILED) {
      // Reported anyway, as zero: the panel showing a figure for every screen is the point.
      // Logged plainly because this is also what a blocked reference host looks like on a
      // perfectly healthy venue link.
      console.log(`[net] Reference server unreachable on ${r.transport};`
        + ' reporting zero (this is not proof the link is down)');
    }
    return reportNetworkSpeed(
      sessionId, apiValue(r.downMbps), apiValue(r.upMbps), this.deps.doFetch, this.deps.env);
  }
}
