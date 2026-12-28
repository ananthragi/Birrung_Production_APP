/**
 * Measures this screen's internet speed, for the low-speed indicator and the quarter-hourly
 * report to the operator panel.
 *
 * Ported from signage/net/NetworkSpeedMonitor.java.
 *
 * VEGA DIVERGENCE -- how the measurement is taken. The Java times the transfer itself, first
 * byte to last, by reading the socket in 16 KB chunks and starting the clock only after 64 KB
 * of warm-up, so DNS, TCP, TLS and TCP slow-start are all excluded. Vega has no streaming body
 * reader: fetch resolves with the whole response, so there is no "first byte" to start a clock
 * on.
 *
 * Instead this fetches two sizes and subtracts. Both transfers pay the same fixed cost -- name
 * lookup, handshake, the server's own think time, the ramp at the start of the connection --
 * so the difference between them is the time the extra bytes took and nothing else:
 *
 *     t_small = fixed + small / B          B = (large - small) / (t_large - t_small)
 *     t_large = fixed + large / B
 *
 * That gives a steady-state figure without needing to see the stream, and it does not depend
 * on whether the platform happens to pool the connection. Timing a single request end to end
 * would have charged the handshake to the transfer and under-reported the link, which on this
 * screen means a false low-speed icon -- the one failure this measurement exists to avoid.
 */

/** The probe could not reach the reference server at all. */
export const FAILED = -1;
/** Connected, but the transfer finished too quickly to time -- i.e. comfortably fast. */
export const TOO_FAST_TO_MEASURE = 1000.0;
/** No upload probe on this cycle; upload is sampled less often than download. */
export const NOT_MEASURED = -2;

/**
 * At or below this, the screen shows the low-speed / offline icon. Set by the client: 5 Mbps
 * originally, lowered to 2 Mbps on 19 December 2026.
 *
 * Lives here rather than in either screen because the player and the login screen both draw
 * the same icon, and a threshold written out twice is a threshold that drifts.
 */
export const LOW_SPEED_MBPS = 2.0;

/** Which link the device is using. Mirrors the Java's short transport names. */
export type Transport = 'ETH' | 'WIFI' | 'CELL' | 'OTHER' | 'NONE';

/** One measurement: what the link is, and what it managed in each direction. */
export interface Reading {
  readonly transport: Transport;
  /** Mbps, or FAILED / TOO_FAST_TO_MEASURE. */
  readonly downMbps: number;
  /** Mbps, FAILED, or NOT_MEASURED between upload probes. */
  readonly upMbps: number;
}

/**
 * Whether a reading should light the low-speed icon.
 *
 * Note that FAILED (-1) counts as low: a probe that could not reach the reference server at
 * all is reported the same way a genuinely slow link is. That is a known limitation, and the
 * on-screen readout exists to tell the two apart.
 */
export function isLowSpeed(mbps: number): boolean {
  return mbps <= LOW_SPEED_MBPS;
}

/**
 * A reading as short display text.
 *
 * The failure case is spelled out rather than shown as a number, because "the reference server
 * was unreachable" and "the link is slow" are the two things this readout exists to tell
 * apart, and both currently drive the same low-speed icon.
 */
export function format(mbps: number): string {
  if (mbps === NOT_MEASURED) return '--';
  if (mbps === FAILED) return 'FAIL';
  if (mbps >= TOO_FAST_TO_MEASURE) return 'fast';
  if (mbps < 0) return '--';
  return mbps.toFixed(1);
}

/** One short line for the corner of the screen. */
export function oneLine(r: Reading): string {
  return `${r.transport}  dn ${format(r.downMbps)}  up ${format(r.upMbps)}`;
}

/**
 * A reading in the form the backend's networkUpdate endpoint takes: a number and a unit, e.g.
 * "47.3 Mbps" or "100 Kbps". Matches the samples the backend team supplied.
 *
 * A probe that could not complete is reported as "0 Mbps" rather than left out, so the
 * operator panel always holds a value for every screen. Note that 0 therefore means "this
 * screen could not transfer anything to the reference server", which on a venue network that
 * blocks the reference host is not the same as "this link is dead" -- the screen may be
 * playing perfectly. Nothing in the app decides anything on this figure.
 */
export function apiValue(mbps: number): string {
  if (mbps >= TOO_FAST_TO_MEASURE) return '1000 Mbps';   // faster than the probe can time
  if (mbps < 0) return '0 Mbps';                         // FAILED or NOT_MEASURED
  if (mbps < 1.0) return `${Math.round(mbps * 1000)} Kbps`;
  return `${mbps.toFixed(1)} Mbps`;
}

// Fast, reliable CDN endpoint for measuring the DEVICE'S internet speed (like a speed test).
// Measuring the content server instead would report that server's per-connection limit, not
// the real internet speed.
export const DEFAULT_SPEED_URL = 'https://speed.cloudflare.com/__down?bytes=1048576';
export const UPLOAD_URL = 'https://speed.cloudflare.com/__up';

// Probing costs real bandwidth AND CPU on a low-power TV box (TLS + decompress), which competes
// with the video decoder and adds heat. A signage screen only needs this for the low-speed
// indicator, so probe modestly. Full disconnection is still detected instantly by the network
// event callback, so the indicator stays responsive.
export const INTERVAL_STREAMING_MS = 5_000;   // react faster only while streaming video
export const INTERVAL_IDLE_MS = 15_000;       // normal local playback

/** The two sample sizes the measurement subtracts. */
export const SMALL_BYTES = 64 * 1024;
export const LARGE_BYTES = 320 * 1024;
/** Below this the difference is mostly jitter, so the link is simply reported as fast. */
const MIN_DELTA_MS = 2;

// Upload is measured for diagnostics only -- nothing in the app decides anything on it -- and
// every probe is real traffic off the venue's connection, so it is sampled once every few
// download cycles rather than on each one.
export const UPLOAD_EVERY_N_CYCLES = 4;
export const UPLOAD_BYTES = 256 * 1024;

/** The fetch this module uses. Narrow on purpose, so a test can supply one. */
export type ProbeFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok?: boolean; status?: number; text: () => Promise<string> }>;

/** Where the transport name comes from. Injected so the logic runs without a device. */
export type TransportSource = () => Promise<Transport>;

export interface MonitorDeps {
  readonly doFetch: ProbeFetch;
  readonly now: () => number;
  readonly transport: TransportSource;
  readonly speedUrl?: string;
  readonly uploadUrl?: string;
}

/** How long one request of `bytes` took, or null when it could not be completed. */
async function timeDownload(deps: MonitorDeps, bytes: number): Promise<number | null> {
  const base = deps.speedUrl ?? DEFAULT_SPEED_URL;
  // A cache-buster per request: a second read served from a cache measures the cache.
  const url = `${base}${base.includes('?') ? '&' : '?'}n=${bytes}&t=${deps.now()}`;
  const started = deps.now();
  try {
    const response = await deps.doFetch(url, {
      method: 'GET',
      headers: { Range: `bytes=0-${bytes - 1}`, 'Cache-Control': 'no-cache' },
    });
    const body = await response.text();
    if (response.ok === false) return null;
    if (body.length === 0) return null;
    return deps.now() - started;
  } catch {
    return null;
  }
}

/**
 * Measures download throughput by subtracting a small sample from a large one.
 *
 * Returns the measured Mbps, TOO_FAST_TO_MEASURE when the two samples finished too close
 * together to tell apart, or FAILED when the reference server could not be reached.
 */
export async function probeDownload(deps: MonitorDeps): Promise<number> {
  const small = await timeDownload(deps, SMALL_BYTES);
  if (small === null) return FAILED;
  const large = await timeDownload(deps, LARGE_BYTES);
  if (large === null) return FAILED;

  const deltaMs = large - small;
  // A large sample that came back no slower than the small one means the fixed cost swamped
  // both: the link is fast enough that this method cannot resolve it, which is not "slow".
  if (deltaMs < MIN_DELTA_MS) return TOO_FAST_TO_MEASURE;

  const extraBits = (LARGE_BYTES - SMALL_BYTES) * 8;
  const mbps = extraBits / (deltaMs / 1000) / 1_000_000;
  if (!Number.isFinite(mbps) || mbps <= 0) return TOO_FAST_TO_MEASURE;
  return Math.min(mbps, TOO_FAST_TO_MEASURE);
}

/**
 * Measures upload throughput by posting a fixed block and timing the call.
 *
 * VEGA DIVERGENCE: the Java times the write itself from inside the request body, so connect
 * and the server's reply are excluded. There is no hook into fetch's body here, so this is
 * timed end to end and therefore reads a little low on a high-latency link. It is diagnostics
 * only -- nothing in the app decides anything on the upload figure -- so the simpler method is
 * the right trade, and the download figure, which does drive the indicator, keeps the
 * two-sample correction above.
 */
export async function probeUpload(deps: MonitorDeps): Promise<number> {
  const block = 'x'.repeat(UPLOAD_BYTES);
  const started = deps.now();
  try {
    const response = await deps.doFetch(deps.uploadUrl ?? UPLOAD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: block,
    });
    await response.text();
    if (response.ok === false) return FAILED;
    const elapsedMs = deps.now() - started;
    if (elapsedMs < MIN_DELTA_MS) return TOO_FAST_TO_MEASURE;
    const mbps = (UPLOAD_BYTES * 8) / (elapsedMs / 1000) / 1_000_000;
    if (!Number.isFinite(mbps) || mbps <= 0) return FAILED;
    return Math.min(mbps, TOO_FAST_TO_MEASURE);
  } catch {
    return FAILED;
  }
}

/**
 * One complete, fresh reading: download then upload, for the periodic report to the backend.
 *
 * Always measured against the internet reference, never the stream server, even while a video
 * is playing: what is being reported is the venue's connection, not how one CDN is serving one
 * file.
 */
export async function measureNow(deps: MonitorDeps): Promise<Reading> {
  const down = await probeDownload(deps);
  // A link that could not fetch anything will not upload either; attempting it only burns the
  // timeout and delays the report.
  const up = down === FAILED ? FAILED : await probeUpload(deps);
  return { transport: await deps.transport(), downMbps: down, upMbps: up };
}

export interface MonitorCallbacks {
  /** Every cycle, for the low-speed indicator. */
  readonly onSpeed?: (mbps: number) => void;
  /** Every cycle, for the on-screen diagnostic readout. Optional: when unset, no upload
   *  traffic is generated at all. */
  readonly onReading?: (reading: Reading) => void;
}

/**
 * The repeating probe behind the on-screen indicator.
 *
 * Only one probe runs at a time: two sharing the link each under-report the other, so the
 * periodic report and this loop take turns rather than measuring over the top of one another.
 */
export class NetworkSpeedMonitor {
  private readonly deps: MonitorDeps;
  private readonly callbacks: MonitorCallbacks;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private running = false;
  private streaming = false;
  private cycle = 0;
  private busy = false;
  private handle: unknown = null;

  constructor(
    deps: MonitorDeps,
    callbacks: MonitorCallbacks = {},
    timers: {
      setTimer?: (fn: () => void, ms: number) => unknown;
      clearTimer?: (handle: unknown) => void;
    } = {},
  ) {
    this.deps = deps;
    this.callbacks = callbacks;
    this.setTimer = timers.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = timers.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Turn on faster probing, used while streaming a video rather than playing from disk. */
  setStreaming(streaming: boolean): void {
    this.streaming = streaming;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.handle !== null) this.clearTimer(this.handle);
    this.handle = null;
  }

  /** Re-measure immediately, e.g. the instant connectivity returns. */
  pokeNow(): void {
    if (!this.running) return;
    if (this.handle !== null) this.clearTimer(this.handle);
    this.handle = null;
    void this.tick();
  }

  /** One measurement and one reschedule. Public so a test can drive it without timers. */
  async tick(): Promise<void> {
    if (!this.running || this.busy) return;
    this.busy = true;
    try {
      const down = await probeDownload(this.deps);

      // Diagnostics, only while something is displaying them.
      if (this.callbacks.onReading !== undefined) {
        // No point uploading to a server we just failed to reach, and on a genuinely dead
        // link it would only burn the timeout on every cycle.
        const up = down !== FAILED && this.cycle % UPLOAD_EVERY_N_CYCLES === 0
          ? await probeUpload(this.deps)
          : NOT_MEASURED;
        this.callbacks.onReading({
          transport: await this.deps.transport(), downMbps: down, upMbps: up,
        });
      }
      this.callbacks.onSpeed?.(down);
      this.cycle++;
    } finally {
      this.busy = false;
    }
    if (!this.running) return;
    const wait = this.streaming ? INTERVAL_STREAMING_MS : INTERVAL_IDLE_MS;
    this.handle = this.setTimer(() => { void this.tick(); }, wait);
  }
}
