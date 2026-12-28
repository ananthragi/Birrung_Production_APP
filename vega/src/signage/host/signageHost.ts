/**
 * Ties the schedule, the downloader and the player together.
 *
 * Ported from the orchestration half of Activites/SignagePlayerActivity -- everything that
 * activity does apart from drawing. The screen component draws; this decides when to sync, when
 * to ask the server, what to play and when to give up and sign out.
 *
 * The order of operations in runSync() is the part worth protecting: local state is applied
 * BEFORE any network work, so a screen that starts up with no internet begins playing its cached
 * content straight away instead of waiting out a request that cannot succeed.
 *
 * Android drives this with four Handlers and a ConnectivityManager callback. Here the timers are
 * injected, which is what lets the backoff, the polling cadence and the sign-out rules be tested
 * without waiting in real time.
 */
import { type EnvironmentConfig } from '../../config.ts';
import { type FetchLike } from '../../loginApi.ts';
import {
  type ContentSchedule,
  getActivePlaylist,
  parseSchedule,
} from '../model/contentSchedule.ts';
import { type MediaFile, localFileName } from '../model/mediaFile.ts';
import { type Playlist, hasDateRange, weekDaysLabel } from '../model/playlist.ts';
import {
  type Timers,
  type TimerHandle,
  PlaylistController,
  realTimers,
} from '../player/playlistController.ts';
import { type KeyValueStore } from '../playlist/keyValueStore.ts';
import { PlaylistManifestStore } from '../playlist/playlistManifestStore.ts';
import { reportIfReady } from '../playlist/playlistReadyReporter.ts';
import { type GetText, playlistUrlsIn, resolvePlaylists } from '../playlist/playlistResolver.ts';
import { fetchSchedule, clockTime, type ScheduleRefresh } from '../status/scheduleApi.ts';
import { reportStorageStatus } from '../status/storageStatusReporter.ts';
import { baseName } from '../storage/fsPort.ts';
import { LocalStorageManager } from '../storage/localStorageManager.ts';
import { ContentSyncManager } from '../sync/contentSyncManager.ts';
import { type SyncReport, summary } from '../sync/syncReport.ts';

/** Re-check the active session every second, so a session switches at the exact minute. */
export const SCHEDULE_TICK_MS = 1_000;
/**
 * How often to ask the server for the schedule.
 *
 * Android polls every 30 seconds and relies on MQTT for anything faster. Vega has no MQTT
 * available at all -- there is no broker client in the SDK and React Native has no raw TCP
 * sockets -- so polling is the only channel, and it runs twice as often to compensate.
 */
export const CONTENT_POLL_MS = 15_000;
/** Two refreshes closer together than this are collapsed, unless one is an announcement. */
export const MIN_REFRESH_GAP_MS = 3_000;
export const BASE_RETRY_MS = 15_000;
export const MAX_RETRY_MS = 60_000;
/** A playback error re-syncs at most this often, so a broken file cannot cause a loop. */
export const CONTENT_ERROR_GAP_MS = 30_000;

export const KEY_SCHEDULE = 'schedule_json';
export const KEY_COMPANY = 'companyName';
export const KEY_MQTT = 'mqttServer';

export interface HostDeps {
  readonly storage: LocalStorageManager;
  readonly sync: ContentSyncManager;
  readonly controller: PlaylistController;
  readonly manifests: PlaylistManifestStore;
  /** The screen's own settings, standing in for Android's default SharedPreferences. */
  readonly prefs: KeyValueStore;
  /** The readiness confirmation, which lives in its own file and outlives a sign-out. */
  readonly readyStore: KeyValueStore;
  readonly doFetch: FetchLike;
  readonly getText: GetText;
  /** Which backend to post to. Left out, the build's configured environment is used. */
  readonly env?: EnvironmentConfig;
  readonly timers?: Timers;
  isOnline(): boolean;
  now?(): number;
  log?(msg: string): void;
}

export interface HostCallbacks {
  /** Real download progress for the active session, 0..100. */
  onProgress(percent: number): void;
  /** The screen was deleted in the portal: everything local is cleared, show the login page. */
  onRevoked(reason: string): void;
}

export class SignageHost {
  private readonly d: HostDeps;
  private readonly cb: HostCallbacks;
  private readonly timers: Timers;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;

  private sessionId = '';
  private schedule: ContentSchedule | null = null;
  private lastScheduleJson = '[]';
  private companyName = '';

  private running = false;
  private isSyncing = false;
  private resolvingPlaylists = false;
  private activationRevoked = false;
  /** Files are still missing, so keep retrying quietly in the background. */
  private hasOutstanding = false;
  /** The server announced a playlist edit: force a manifest refresh on the next pass. */
  private forcePlaylistRefresh = false;
  /** The server is waiting to be told the screen has caught up. */
  private serverAnnouncedUpdate = false;

  private retryDelayMs = BASE_RETRY_MS;
  private retryTimer: TimerHandle | null = null;
  private tickTimer: TimerHandle | null = null;
  private pollTimer: TimerHandle | null = null;

  private lastRefreshAt = 0;
  private lastContentErrorAt = 0;

  constructor(deps: HostDeps, cb: HostCallbacks) {
    this.d = deps;
    this.cb = cb;
    this.timers = deps.timers ?? realTimers;
    this.log = deps.log ?? ((m: string) => console.error('[SignageHost]', m));
    this.now = deps.now ?? (() => Date.now());
  }

  // -------------------------------------------------------------- lifecycle

  async start(sessionId: string): Promise<void> {
    this.sessionId = sessionId;
    this.running = true;
    this.activationRevoked = false;
    await this.loadScheduleFromPrefs();
    await this.refreshLocalSnapshot();
    await this.runSync();
    this.startScheduleTicker();
    this.startContentPolling();
  }

  stop(): void {
    this.running = false;
    this.cancelRetry();
    if (this.tickTimer !== null) this.timers.clearTimeout(this.tickTimer);
    if (this.pollTimer !== null) this.timers.clearTimeout(this.pollTimer);
    this.tickTimer = null;
    this.pollTimer = null;
    this.d.sync.cancel();
    this.d.controller.stop();
  }

  /** The connection came back: refresh and retry at once rather than waiting out the backoff. */
  async onNetworkAvailable(): Promise<void> {
    if (!this.running || this.activationRevoked) return;
    this.retryDelayMs = BASE_RETRY_MS;
    await this.refreshFromServer(true);
    if (this.hasOutstanding) await this.runSync();
  }

  /** A local file failed to play -> re-download it, at most once every 30 seconds. */
  async onContentError(): Promise<void> {
    if (!this.running) return;
    const now = this.now();
    if (now - this.lastContentErrorAt < CONTENT_ERROR_GAP_MS) return;
    this.lastContentErrorAt = now;
    this.log('Playback error -> re-downloading content');
    await this.runSync();
  }

  /**
   * Scheduled content is not downloaded yet and nothing is playing.
   *
   * Ported from SignagePlayerActivity's onWaitingForContent callback. Online, the loader the
   * controller has already asked for is the right answer: the file is downloading. Offline it
   * is not -- the screen should keep showing whatever it already has, and only a screen with
   * nothing at all on disk should fall back to the offline image.
   *
   * This is the other half of playing offline: downloading everything is no use if a screen
   * that loses its connection then sits on a spinner instead of the content it holds.
   */
  async onWaitingForContent(): Promise<void> {
    if (!this.running || this.d.isOnline()) return;
    const path = await this.d.storage.mostRecentPlayableFile();
    if (!this.running) return;
    if (path === null) {
      // Nothing has ever been downloaded, so there is genuinely nothing to show.
      this.log('Offline with nothing downloaded -> showing the offline screen');
      this.d.controller.showOffline();
      return;
    }
    // mostRecentPlayableFile() hands back a full path; playLocalFallback() resolves the
    // directory itself, so it wants the bare name or the company folder lands in it twice.
    const name = baseName(path);
    this.log(`Offline and waiting on new content -> playing ${name} from disk`);
    this.d.controller.playLocalFallback(name);
  }

  // ----------------------------------------------------------------- schedule

  private async loadScheduleFromPrefs(): Promise<void> {
    const json = (await this.d.prefs.get(KEY_SCHEDULE)) ?? '[]';
    this.lastScheduleJson = json;
    this.companyName = (await this.d.prefs.get(KEY_COMPANY)) ?? this.companyName;
    const mqtt = (await this.d.prefs.get(KEY_MQTT)) ?? '';

    // Every playlist URL mentioned anywhere in the document has to be in memory before parsing:
    // the parser expands them from the cache and is synchronous. Scanned with the resolver's own
    // function so the two cannot disagree about what counts as a playlist, and read from the raw
    // document because an unexpanded playlist has already been dropped by parse time.
    await this.d.manifests.prime(playlistUrlsIn(json));
    this.schedule = parseSchedule(json, this.companyName, mqtt, this.d.manifests.source());
    if (this.schedule.companyName !== '') this.companyName = this.schedule.companyName;
  }

  /** What is on disk right now, so the controller can judge playability synchronously. */
  private async refreshLocalSnapshot(): Promise<void> {
    this.localNames = await this.d.storage.presentFileNames();
  }

  private localNames = new Set<string>();

  /** Handed to the controller as its ControllerEnv.isLocal. */
  isLocal = (name: string): boolean => this.localNames.has(name);

  /**
   * Show whichever session is active at this moment, or the appropriate empty screen. Pure local
   * state: no network, no downloads.
   */
  private applyActivePlaylist(): void {
    const schedule = this.schedule;
    if (schedule === null || schedule.playlists.length === 0) {
      this.d.controller.setPlaylist(null);
      return;
    }
    const activeNow: Playlist | null = getActivePlaylist(schedule);
    if (activeNow !== null) {
      this.log(`Active session ${activeNow.id} ${describeWhen(activeNow)}`);
      this.d.controller.setPlaylist(activeNow);
      return;
    }
    // Outside any configured session -> show the empty-session screen, but still sync in the
    // background so upcoming sessions are downloaded and ready. Logged with every session's own
    // window, because the commonest cause of a blank screen is a session that simply is not
    // meant to play on today's weekday.
    this.log('Nothing scheduled at this moment; configured sessions:');
    for (const p of schedule.playlists) this.log(`  session ${p.id} ${describeWhen(p)}`);
    this.d.controller.setPlaylist(null);
  }

  // --------------------------------------------------------------------- sync

  async runSync(): Promise<void> {
    // Nothing left to sync for a screen whose activation code has been revoked, and the
    // sessionId a sync would report against has already been cleared.
    if (this.activationRevoked || !this.running) return;

    // 1) Reflect what is playable RIGHT NOW, from local state only. Before any network work on
    //    purpose: a screen that starts up offline must begin playing its cached content straight
    //    away rather than waiting out a request that cannot succeed.
    this.applyActivePlaylist();

    // 2) A playlist slot names a set of items that live behind a second request, so the
    //    manifests decide what the schedule actually contains. Refresh them, rebuild if any
    //    changed, then sync. When nothing changed -- the usual case on a reconnect -- the
    //    schedule is left exactly as it is.
    if (this.resolvingPlaylists) return;
    this.resolvingPlaylists = true;
    // Consume the announcement: it forces this one pass, and a later routine sync must not be
    // made to repeat the work.
    const force = this.forcePlaylistRefresh;
    this.forcePlaylistRefresh = false;

    let changed = false;
    try {
      changed = await resolvePlaylists(this.d.manifests, this.lastScheduleJson, this.d.getText, {
        force,
        now: this.now(),
        log: this.log,
      });
    } finally {
      this.resolvingPlaylists = false;
    }
    if (!this.running) return;

    if (changed) {
      this.log('Playlist contents changed -> rebuilding schedule');
      await this.loadScheduleFromPrefs();
      this.applyActivePlaylist();
    }
    await this.startSync();
  }

  private async startSync(): Promise<void> {
    const schedule = this.schedule;
    if (schedule === null || schedule.playlists.length === 0) return;
    if (this.isSyncing) return; // never stack syncs on top of each other
    this.isSyncing = true;

    const online = this.d.isOnline();

    const onFileReady = (_file: MediaFile): void => {
      // Switch to the new content IMMEDIATELY, without waiting for the rest of the sync.
      //
      // The progress chip is deliberately NOT driven from here. onFileReady also fires for
      // background files belonging to OTHER sessions, which would make it jump to 100% while
      // the active download is still running.
      void this.afterFileReady();
    };

    let report: SyncReport;
    try {
      report = await this.d.sync.sync(
        schedule,
        { protectedFileName: this.d.controller.getCurrentFileName(), allowCleanup: online },
        {
          onFileReady,
          onProgress: (_f, percent) => this.cb.onProgress(percent),
          onComplete: () => {
            /* handled below, where the report is in scope */
          },
        },
      );
    } finally {
      this.isSyncing = false;
    }
    if (!this.running) return;

    this.log(summary(report));
    await this.refreshLocalSnapshot();

    // Storage and sync health, so the portal can warn about a screen that cannot fit its
    // content. Not awaited: SignagePlayerActivity.onComplete fires this off and moves on, and
    // nothing in the app depends on the reply. Skipped while offline -- the Java sends it
    // regardless and lets Volley fail, but this host's rule is that an offline screen makes no
    // requests at all, and a report nobody can receive is not worth breaking that for.
    if (this.d.isOnline()) {
      void reportStorageStatus(this.sessionId, report, this.d.doFetch, this.d.env);
    }

    // Playlist content is downloaded and would survive a power cut -> tell the backend, which
    // has no other way of knowing this screen has caught up with an edit made in the portal.
    // Does nothing unless the content set actually changed.
    const announced = this.serverAnnouncedUpdate;
    // Cleared here, not after the report: the report may fail, and if it does the server still
    // has its flag raised and the next check simply sets this again.
    this.serverAnnouncedUpdate = false;
    await reportIfReady(
      this.d.readyStore,
      this.sessionId,
      schedule,
      this.d.storage,
      this.d.doFetch,
      { serverAnnounced: announced, now: this.now(), log: this.log },
    );

    // Files that could not be stored locally (storage full) -> stream them from their URLs.
    const streamNames: string[] = [];
    const streamUrls: [string, string][] = [];
    for (const f of report.shortfall) {
      streamNames.push(localFileName(f));
      streamUrls.push([localFileName(f), f.url]);
    }
    this.d.controller.setStreamable(streamNames, streamUrls);

    // Why the screen did or did not start playing after a sync -- the single most useful line
    // when the loader appears stuck.
    const active = getActivePlaylist(schedule);
    if (active === null) {
      this.log('After sync: no active playlist for this time -> no-content screen');
    } else {
      const onDisk = active.files.filter(f => this.localNames.has(localFileName(f))).length;
      this.log(
        `After sync: active playlist '${active.id}' has ${active.files.length} file(s), ` +
          `${onDisk} present on disk`,
      );
    }
    this.applyActivePlaylist();

    // Some files failed (usually poor or no internet) -> keep retrying quietly.
    if (report.failed.length > 0) {
      this.hasOutstanding = true;
      this.scheduleRetry();
    } else {
      this.hasOutstanding = false;
      this.cancelRetry();
    }
  }

  private async afterFileReady(): Promise<void> {
    await this.refreshLocalSnapshot();
    if (!this.running || this.schedule === null) return;
    const active = getActivePlaylist(this.schedule);
    if (active !== null) {
      this.d.controller.setPlaylist(active);
      this.d.controller.refreshAvailability();
    }
  }

  /** Next retry with exponential backoff, capped. */
  private scheduleRetry(): void {
    this.cancelRetryTimerOnly();
    this.log(`Scheduling retry in ${Math.round(this.retryDelayMs / 1000)}s`);
    this.retryTimer = this.timers.setTimeout(() => {
      void this.runSync();
    }, this.retryDelayMs);
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_MS);
  }

  /** Stop retrying and reset the backoff: everything needed is downloaded. */
  private cancelRetry(): void {
    this.cancelRetryTimerOnly();
    this.retryDelayMs = BASE_RETRY_MS;
  }

  private cancelRetryTimerOnly(): void {
    if (this.retryTimer !== null) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  // ------------------------------------------------------------------ tickers

  private startScheduleTicker(): void {
    const tick = (): void => {
      if (!this.running) return;
      const schedule = this.schedule;
      if (schedule !== null && schedule.playlists.length > 0) {
        const active = getActivePlaylist(schedule);
        if (active !== null) {
          // A no-op when the content has not actually changed.
          this.d.controller.setPlaylist(active);
        } else if (this.d.controller.isPlaying()) {
          // A session just ended and no new one is active -> stop, rather than playing forever.
          this.d.controller.setPlaylist(null);
        }
      }
      this.tickTimer = this.timers.setTimeout(tick, SCHEDULE_TICK_MS);
    };
    this.tickTimer = this.timers.setTimeout(tick, SCHEDULE_TICK_MS);
  }

  private startContentPolling(): void {
    const poll = (): void => {
      if (!this.running) return;
      void this.refreshFromServer(false).finally(() => {
        if (this.running) this.pollTimer = this.timers.setTimeout(poll, CONTENT_POLL_MS);
      });
    };
    this.pollTimer = this.timers.setTimeout(poll, CONTENT_POLL_MS);
  }

  // ------------------------------------------------------------------ refresh

  /**
   * Fetch the latest schedule; if anything changed, re-sync.
   *
   * `immediate` skips the collapse window. It exists for an announcement, which is the one
   * signal carrying "content_updated" -- and a playlist edit leaves the schedule byte-identical,
   * so it must never be folded into a neighbouring poll.
   */
  async refreshFromServer(immediate: boolean): Promise<void> {
    if (this.activationRevoked || !this.running) return;
    if (!this.d.isOnline()) return;

    const now = this.now();
    if (!immediate && now - this.lastRefreshAt < MIN_REFRESH_GAP_MS) return;
    this.lastRefreshAt = now;

    const result: ScheduleRefresh = await fetchSchedule(
      {
        sessionId: this.sessionId,
        time: clockTime(new Date(now)),
        storedScheduleJson: this.lastScheduleJson,
      },
      this.d.doFetch,
    );
    if (!this.running) return;

    switch (result.kind) {
      case 'revoked':
        await this.handleActivationRevoked(result.reason);
        return;

      case 'no-content':
        // The screen is signed in and healthy, it just has nothing scheduled. Drop whatever was
        // playing. Polling carries on untouched, so the moment the operator adds content the
        // next refresh picks it up -- which is the whole point of not signing out here.
        this.log(`Server reports no content for this screen (${result.reason})`);
        await this.d.prefs.set(KEY_SCHEDULE, result.scheduleJson);
        await this.loadScheduleFromPrefs();
        this.applyActivePlaylist();
        return;

      case 'failed':
        // Says nothing about this screen. Keep playing.
        return;

      case 'schedule':
        break;
    }

    if (result.mqttUrl !== '') await this.d.prefs.set(KEY_MQTT, result.mqttUrl);
    if (result.contentUpdated) {
      this.log('Server reports updated playlist content');
      this.forcePlaylistRefresh = true;
      this.serverAnnouncedUpdate = true;
    }

    const previous = this.lastScheduleJson;
    await this.d.prefs.set(KEY_SCHEDULE, result.scheduleJson);
    await this.loadScheduleFromPrefs();

    // A check that finds nothing new has to stay cheap, because it runs on every screen every
    // fifteen seconds: a full sync would re-scan storage and re-report status each time. Sync
    // when the schedule actually moved, when the server announced a playlist edit (which leaves
    // the schedule unchanged), or when files are still missing. Otherwise the one-second ticker
    // already keeps the right session on screen.
    const scheduleMoved = this.lastScheduleJson !== previous;
    if (scheduleMoved) this.log('Schedule changed on the server -> re-syncing');
    if (scheduleMoved || this.forcePlaylistRefresh || this.hasOutstanding) await this.runSync();
  }

  /**
   * The screen was deleted in the portal, so its activation code is gone. Sign out locally and
   * go back to the login page, where whoever is on site can activate it again.
   *
   * Unlike the logout button this sends NOTHING to the server. There is no screen left to sign
   * out of, and a status event recorded against a code that no longer exists could never be
   * delivered -- it would sit in the queue and block the next sign-in.
   */
  private async handleActivationRevoked(reason: string): Promise<void> {
    if (this.activationRevoked) return; // one answer is enough; polls may overlap
    this.activationRevoked = true;
    this.log(`Activation code is no longer valid (${reason}) -> signing out`);

    this.stop();
    for (const key of [KEY_SCHEDULE, KEY_COMPANY, KEY_MQTT]) await this.d.prefs.remove(key);
    // The readiness confirmation lives in its own store and would otherwise outlive the session
    // it belongs to.
    await this.d.readyStore.remove('confirmed_fingerprint');
    await this.d.readyStore.remove('last_attempt_at');

    this.cb.onRevoked(reason);
  }
}

/** A session's window in one line: times, weekday selection and any date range. */
function describeWhen(p: Playlist): string {
  return (
    `${p.startTime}-${p.endTime}` +
    ` on ${weekDaysLabel(p)}` +
    (hasDateRange(p) ? ` between ${p.fromDate} and ${p.toDate}` : '') +
    ` (${p.files.length} item(s))`
  );
}

