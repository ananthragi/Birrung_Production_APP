/**
 * Plays a playlist, LOCAL-FIRST.
 *
 * Ported from signage/player/PlaylistController.java. Every rule below is the Android one:
 *
 *  - A downloaded file plays from local storage (the normal 99% case) -- images for
 *    imageDurationSec, videos full length, a single video looping seamlessly.
 *  - A file that could not be stored locally (storage full) is STREAMED from its URL instead.
 *  - While streaming a VIDEO, bandwidth at or below 5 Mbps switches to a holding frame and
 *    resumes streaming when it recovers.
 *  - New content NEVER interrupts what is playing. It is announced with a small corner hint and
 *    switched in only once it is downloaded and verified.
 *  - Offline, a file that fails to play is RETRIED, never deleted: it cannot be re-fetched, and
 *    a transient cold-start error must not destroy the only content on the device.
 *
 * Two things are structured differently because Vega is not Android, and both are deliberate:
 *
 *  1. It no longer commands views. The Android class calls methods on an ExoPlayer, an ImageView
 *     and a WebView; this one emits a PlayerState and the screen renders it. Same decisions,
 *     expressed as data, and testable without a device.
 *  2. It reads local availability from a SNAPSHOT rather than calling the filesystem. Android's
 *     storage.isDownloaded() is synchronous; every Vega filesystem call is a promise, and making
 *     the playback path async would let a schedule change interleave half-way through choosing
 *     what to play. The host refreshes the snapshot after each sync instead.
 */
import {
  type MediaFile,
  isPdf,
  isPpt,
  isVideo,
  isWeb,
  isYouTube,
  localFileName,
  youTubeId,
  youTubePlaylistId,
} from '../model/mediaFile.ts';
import { type Playlist } from '../model/playlist.ts';
import { IDLE_STATE, type Overlay, type PlayerState, type Surface } from './playerState.ts';

/** Minimum speed to stream video. */
export const THRESHOLD_MBPS = 5.0;
/** Below this, a YouTube/web stream cannot play -- show the offline screen instead. */
export const WEB_MIN_MBPS = 1.0;

/** Not measured yet, as distinct from -1 which means the probe failed. */
const UNMEASURED = Number.NaN;

const RETRY_LOCAL_MS = 2500;
const RETRY_STREAM_MS = 3000;
const SKIP_BROKEN_MS = 2000;

export interface TimerHandle {
  readonly id: unknown;
}

/** Injected so tests drive time directly, the way Android's Handler is driven by its looper. */
export interface Timers {
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(h: TimerHandle): void;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => ({ id: setTimeout(fn, ms) }),
  clearTimeout: h => clearTimeout(h.id as ReturnType<typeof setTimeout>),
};

export interface ControllerEnv {
  /** Whether this file is on disk right now, from the host's snapshot. */
  isLocal(localName: string): boolean;
  /** Absolute device path for a local file name. */
  localPath(localName: string): string;
  isOnline(): boolean;
  /**
   * This screen's own page on the Birrung site -- https://<host>/<the part after the "@">.
   *
   * A session holding a YouTube link, a PDF or a PowerPoint is handed to that page whole,
   * because none of the three can be drawn natively on this OS: the SDK has no PDF renderer
   * and no slide renderer, and a YouTube embed served from file:// is refused by YouTube
   * itself. That page already plays all of them -- it is what this app showed before the
   * native player existed.
   *
   * Returns '' when there is no usable code, which disables the switch rather than sending
   * the screen to a broken URL.
   */
  sessionPageUrl(): string;
}

export interface ControllerCallback {
  onState(state: PlayerState): void;
  /** A local file failed to play -> the host should re-sync (re-download) it. */
  onContentError(file: MediaFile): void;
  /** Streaming video and bandwidth is at or below the threshold: refresh the holding frame. */
  onLowBandwidth(): void;
  /** Tell the host whether a video is being streamed, so the speed monitor can probe it. */
  onStreamingModeChanged(streaming: boolean, probeUrl: string): void;
  /**
   * Scheduled content is not on disk yet and nothing is playing.
   *
   * The host decides what to show, exactly as SignagePlayerActivity.onWaitingForContent does:
   * online, the loader this has already asked for is right, because the file is on its way.
   * Offline, it is not -- the right thing is whatever is already on disk, and only a screen
   * with nothing at all on it should show the offline image.
   */
  onWaitingForContent(): void;
}

export class PlaylistController {
  private readonly env: ControllerEnv;
  private readonly cb: ControllerCallback;
  private readonly timers: Timers;

  private items: MediaFile[] = [];
  /** True while the screen is given over to the session page rather than to local files. */
  private sessionPageActive = false;
  private currentFile: MediaFile | null = null;
  private index = 0;
  private currentPlaylistId = '';
  private currentSignature = '';
  /** Content we are waiting to download while the old content stays on screen. */
  private waitingSignature = '';
  private holdingFramePath = '';
  /** Name of an on-disk file being shown as an offline fallback. */
  private fallbackFileName = '';

  private surface: Surface = { kind: 'none' };
  private overlay: Overlay = 'none';
  private showHolding = false;

  private running = false;
  private released = false;

  /** Files that must be STREAMED because they could not be stored locally (storage full). */
  private streamable = new Set<string>();
  private streamUrls = new Map<string, string>();

  private lastMbps = UNMEASURED;
  private streamingVideoActive = false;
  private showingFallback = false;
  private streamingVideoFile: MediaFile | null = null;

  private advanceTimer: TimerHandle | null = null;
  /** What the web surface currently holds, so it is never reloaded and restarted. */
  private loadedWebTarget = '';
  private webResumeSec = 0;
  private webResumeTarget = '';

  constructor(env: ControllerEnv, cb: ControllerCallback, timers: Timers = realTimers) {
    this.env = env;
    this.cb = cb;
    this.timers = timers;
  }

  // ------------------------------------------------------------------ input

  /** Files (by local name) that must be streamed because they cannot be stored locally. */
  setStreamable(fileNames: Iterable<string>, fileNameToUrl: Iterable<[string, string]>): void {
    this.streamable = new Set(fileNames);
    this.streamUrls = new Map(fileNameToUrl);
  }

  setPlaylist(p: Playlist | null): void {
    if (this.released) return;
    if (p === null || p.files.length === 0) {
      this.stop();
      this.emit('no-content');
      return;
    }

    const sig = signatureOf(p);

    // The whole session goes to this screen's own page when it holds anything this OS cannot
    // draw. Checked FIRST, ahead of every download and playability rule below, because those
    // rules are about files on disk and this content is never played from disk.
    if (this.needsSessionPage(p)) {
      this.showSessionPage(sig, p.id);
      return;
    }
    this.sessionPageActive = false;

    if (this.hasPlayableItemIn(p.files)) {
      // Content is fully downloaded and verified -> play or switch to it.
      if (sig === this.currentSignature && this.running) {
        if (this.waitingSignature !== '') {
          // A pending update finished -> clear the hint.
          this.waitingSignature = '';
          this.emit('none');
        }
        return;
      }
      this.currentSignature = sig;
      this.waitingSignature = '';
      this.fallbackFileName = ''; // leaving any offline fallback -> real scheduled content now
      this.currentPlaylistId = p.id;
      this.items = [...p.files];
      this.index = 0;
      this.running = true;
      this.playCurrent();
      return;
    }

    // New content has been detected but is NOT downloaded or verified yet.

    // SPECIAL CASE: a web/YouTube item can never be "downloaded" -- it simply needs internet. If
    // the connection is gone, or too slow to stream, stop, remember the position, and show the
    // offline screen. As soon as the connection is back this same method plays it again,
    // resuming from where it stopped.
    const needsInternet = p.files.some(f => isWeb(f));
    if (needsInternet && !this.canStreamWeb()) {
      this.running = false;
      this.currentSignature = '';
      this.waitingSignature = '';
      this.cancelAdvance();
      this.hideWeb();
      this.surface = { kind: 'none' };
      this.emit('offline');
      return;
    }

    if (this.isPlayingRealContent()) {
      // UPDATE: keep the CURRENT content playing WITHOUT interruption; only show the small
      // indicator. The switch happens later, once the new content is fully downloaded.
      if (sig !== this.waitingSignature) {
        this.waitingSignature = sig;
        this.emit('updating');
      }
      // Do NOT stop playback and do NOT change currentSignature.
      return;
    }

    // FIRST-TIME: nothing is playing yet, so show the full-screen loader and wait. Never play a
    // partial file.
    if (sig !== this.waitingSignature) {
      this.waitingSignature = sig;
      this.currentSignature = '';
      this.running = false;
      this.cancelAdvance();
      this.hideWeb();
      this.surface = { kind: 'none' };
      this.emit('loader');
      // The loader is only right while the file is actually on its way. Offline it is a lie,
      // and a screen that sits on it is a screen showing nothing all evening.
      this.cb.onWaitingForContent();
    }
  }

  /**
   * Whether this session has to be shown as the session page rather than played from disk.
   *
   * YouTube, PDF and PowerPoint only. A plain web URL still plays in its own surface, as it
   * always has, and a session of ordinary images and videos is untouched -- it keeps its
   * downloads and keeps playing with no internet, which handing it to a page would lose.
   */
  private needsSessionPage(p: Playlist): boolean {
    if (this.env.sessionPageUrl() === '') return false;
    return p.files.some(f => isYouTube(f) || isPdf(f) || isPpt(f));
  }

  /**
   * Give the whole screen to the session page.
   *
   * The page needs internet and has nothing cached, so with the connection gone this shows the
   * offline screen instead -- never a page that cannot load, and never a stuck loader.
   */
  private showSessionPage(sig: string, playlistId: string): void {
    if (!this.env.isOnline()) {
      this.sessionPageActive = false;
      this.showOffline();
      return;
    }

    const url = this.env.sessionPageUrl();
    const target = `session:${url}`;

    this.sessionPageActive = true;
    this.currentSignature = sig;
    this.waitingSignature = '';
    this.fallbackFileName = '';
    this.currentPlaylistId = playlistId;
    this.currentFile = null;
    this.items = [];
    this.index = 0;
    this.running = true;
    this.cancelAdvance();
    this.notifyStreaming(false, '');

    // Already on this page -> leave it alone. Reloading it would restart whatever it is
    // playing, and the host calls this once a second.
    if (target === this.loadedWebTarget && this.surface.kind === 'web' && this.overlay === 'none') {
      return;
    }

    this.loadedWebTarget = target;
    this.surface = {
      kind: 'web', target, url, youTubeId: '', youTubePlaylistId: '', startAtSec: 0,
    };
    this.showHolding = false;
    this.emit('none');
  }

  /**
   * Show the offline screen: no internet AND nothing on disk worth showing. Same state the
   * web/YouTube branch above falls into, exposed so the host can reach it from
   * onWaitingForContent when there is no local file to fall back to.
   *
   * Mirrors SignagePlayerActivity.showNoInternet().
   */
  showOffline(): void {
    if (this.released) return;
    this.sessionPageActive = false;
    this.running = false;
    this.currentSignature = '';
    this.waitingSignature = '';
    this.fallbackFileName = '';
    this.cancelAdvance();
    this.hideWeb();
    this.showHolding = false;
    this.surface = { kind: 'none' };
    this.emit('offline');
  }

  /**
   * OFFLINE FALLBACK: play a file already on disk, bypassing the schedule, so the screen keeps
   * showing real content instead of the offline image when newly-scheduled content has not
   * downloaded and there is no internet. Replaced the moment the scheduled content arrives.
   */
  playLocalFallback(fileName: string): void {
    if (this.released || fileName === '') return;
    this.hideWeb();
    const sig = 'fallback:' + fileName;
    if (sig === this.currentSignature && this.running) return; // already showing this fallback

    this.cancelAdvance();
    this.currentSignature = sig;
    this.waitingSignature = '';
    this.currentFile = null;
    this.fallbackFileName = fileName;
    this.running = true;

    const path = this.env.localPath(fileName);
    if (isVideoFileName(fileName.toLowerCase())) {
      this.surface = { kind: 'video', source: path, local: true, loop: true };
      this.showHolding = this.holdingFramePath !== '';
      this.emit('none');
    } else {
      this.surface = { kind: 'image', source: path, local: true };
      this.showHolding = false;
      this.emit('none');
    }
  }

  /** Called whenever a fresh network speed reading arrives. */
  onNetworkSpeed(mbps: number): void {
    this.lastMbps = mbps;
    if (!this.streamingVideoActive || this.released) return;

    if (mbps >= 0 && mbps <= THRESHOLD_MBPS) {
      // Too slow to stream video -> switch to the holding frame, once.
      if (!this.showingFallback) {
        this.showingFallback = true;
        this.showHoldingFrame();
        this.cb.onLowBandwidth(); // the host may refresh it from the API
      }
    } else if (mbps > THRESHOLD_MBPS) {
      // Recovered -> resume streaming automatically.
      if (this.showingFallback) {
        this.showingFallback = false;
        if (this.streamingVideoFile !== null) {
          this.startVideo(this.streamingVideoFile.url, false);
        }
      }
    }
  }

  /** The locally-downloaded "safe frame" used as the holding image. */
  setHoldingFrame(localPath: string): void {
    this.holdingFramePath = localPath;
  }

  /** Refresh the holding image if real content is not playing. */
  showHoldingFrameIfIdle(): void {
    if (!this.running) this.showHoldingFrame();
  }

  refreshAvailability(): void {
    if (this.running && this.surface.kind === 'none') this.playCurrent();
  }

  // --------------------------------------------------- reports from the host

  /** The video surface painted its first frame: reveal it and drop the holding image. */
  onVideoFirstFrame(): void {
    if (this.released) return;
    this.showHolding = false;
    this.emit('none');
  }

  /** The video surface reached the end of the clip. */
  onVideoEnded(): void {
    if (this.released || !this.running) return;
    this.next();
  }

  /** The web surface reported its playback position, so a drop can resume from the same point. */
  onWebTime(seconds: number): void {
    if (Number.isFinite(seconds)) this.webResumeSec = seconds;
  }

  /** The surface could not play what it was given. */
  onPlaybackError(): void {
    if (this.released || !this.running) return;
    this.cancelAdvance(); // never tight-loop on a broken file

    if (this.sessionPageActive) {
      // There is no next item to move on to: the page IS the session. Drop the loaded target
      // so the next schedule tick reloads it, which is a second away.
      this.loadedWebTarget = '';
      return;
    }

    const online = this.env.isOnline();
    const current = this.currentFile;

    if (current !== null && this.env.isLocal(localFileName(current))) {
      if (online) {
        // ONLINE: the local file may really be corrupt -> tell the host to re-download it.
        this.currentSignature = '';
        this.cb.onContentError(current);
      } else {
        // OFFLINE: NEVER discard a downloaded file we cannot re-fetch. Retry the same file.
        this.scheduleRetryCurrent();
      }
    } else if (this.fallbackFileName !== '') {
      // The offline-fallback file hiccuped -> retry it, never delete it.
      this.scheduleRetryCurrent();
    } else {
      // A stream URL failed -> back off, then try the next item.
      this.advanceTimer = this.timers.setTimeout(() => this.next(), RETRY_STREAM_MS);
    }
  }

  /** The surface cannot render this kind of content at all (a PDF on Vega). */
  onSurfaceUnsupported(): void {
    if (this.released || !this.running) return;
    this.cancelAdvance();
    this.advanceTimer = this.timers.setTimeout(() => this.next(), SKIP_BROKEN_MS);
  }

  // ----------------------------------------------------------------- queries

  getCurrentPlaylistId(): string {
    return this.currentPlaylistId;
  }

  /** Local filename of the content on screen, so a sync never deletes it. "" when none. */
  getCurrentFileName(): string {
    if (this.running && this.currentFile !== null) return localFileName(this.currentFile);
    if (this.running && this.fallbackFileName !== '') return this.fallbackFileName;
    return '';
  }

  isPlaying(): boolean {
    return this.running;
  }

  /**
   * True while NEW content has been detected but is not switched in yet. The host uses this to
   * keep the "new content downloading" hint up -- the old content re-rendering must not hide it.
   */
  isWaitingForNewContent(): boolean {
    return this.waitingSignature !== '';
  }

  stop(): void {
    this.hideWeb();
    this.running = false;
    this.fallbackFileName = '';
    this.cancelAdvance();
    this.surface = { kind: 'none' };
    this.showHolding = false;
  }

  release(): void {
    this.released = true;
    this.stop();
  }

  // --------------------------------------------------------------- internals

  private emit(overlay: Overlay): void {
    this.overlay = overlay;
    if (this.released) return;
    this.cb.onState({
      surface: this.surface,
      overlay: this.overlay,
      holdingFrame: this.holdingFramePath,
      showHolding: this.showHolding,
    });
  }

  private cancelAdvance(): void {
    if (this.advanceTimer !== null) {
      this.timers.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
  }

  private scheduleAdvance(seconds: number): void {
    this.cancelAdvance();
    this.advanceTimer = this.timers.setTimeout(() => this.next(), Math.max(1, seconds) * 1000);
  }

  /** Replay the active content after a transient error, WITHOUT deleting the file. */
  private scheduleRetryCurrent(): void {
    this.cancelAdvance();
    this.advanceTimer = this.timers.setTimeout(() => {
      if (this.released || !this.running) return;
      if (this.currentFile !== null) {
        this.playCurrent();
      } else if (this.fallbackFileName !== '') {
        const name = this.fallbackFileName;
        this.currentSignature = ''; // force playLocalFallback to re-prepare
        this.playLocalFallback(name);
      }
    }, RETRY_LOCAL_MS);
  }

  private next(): void {
    if (this.released || !this.running) return;
    this.index = (this.index + 1) % Math.max(1, this.items.length);
    this.playCurrent();
  }

  /** True when real content -- scheduled or a fallback -- is on screen and must not be cut off. */
  private isPlayingRealContent(): boolean {
    // A visible web player counts as real content. Otherwise a momentary connectivity blip would
    // make isPlayable() false for a YouTube item, tear the surface down and restart the video.
    if (this.running && this.surface.kind === 'web') return true;
    return (
      this.running &&
      ((this.currentFile !== null && this.isPlayable(this.currentFile)) ||
        this.fallbackFileName !== '')
    );
  }

  private isPlayable(f: MediaFile): boolean {
    // Web content is streamed, never stored -- playable only with usable internet.
    if (isWeb(f)) return this.canStreamWeb();
    // A raw .ppt/.pptx can never be rendered, only the slide images the backend derives from it.
    // Without this it falls through to the image branch and fails to decode.
    if (isPpt(f)) return false;
    const name = localFileName(f);
    return this.env.isLocal(name) || this.streamable.has(name);
  }

  private hasPlayableItemIn(files: readonly MediaFile[]): boolean {
    return files.some(f => this.isPlayable(f));
  }

  private playCurrent(): void {
    if (this.released) return;
    this.cancelAdvance();

    if (!this.running || this.items.length === 0 || !this.hasPlayableItemIn(this.items)) {
      this.surface = { kind: 'none' };
      this.emit('no-content');
      return;
    }

    // Reset streaming-video state; the branch chosen below turns it back on if needed.
    this.streamingVideoActive = false;
    this.showingFallback = false;

    let tries = 0;
    while (tries < this.items.length && !this.isPlayable(this.items[this.index % this.items.length]!)) {
      this.index = (this.index + 1) % this.items.length;
      tries++;
    }

    const f = this.items[this.index % this.items.length]!;
    this.currentFile = f;
    const name = localFileName(f);
    const local = this.env.isLocal(name);

    if (isWeb(f)) {
      // Streamed in a web surface (YouTube embed or plain web URL) -- never stored locally.
      this.notifyStreaming(false, '');
      this.playWeb(f);
    } else if (isVideo(f)) {
      if (local) {
        this.notifyStreaming(false, '');
        this.startVideo(this.env.localPath(name), true);
      } else {
        this.streamVideoWithBandwidthCheck(f);
      }
    } else if (isPdf(f)) {
      this.notifyStreaming(false, '');
      this.hideWeb();
      this.surface = {
        kind: 'pdf',
        source: local ? this.env.localPath(name) : this.streamUrlFor(f),
        local,
      };
      this.showHolding = false;
      this.emit('none');
    } else {
      // Image (the default).
      this.notifyStreaming(false, '');
      this.hideWeb();
      this.surface = {
        kind: 'image',
        source: local ? this.env.localPath(name) : this.streamUrlFor(f),
        local,
      };
      this.showHolding = false;
      this.emit('none');
      this.scheduleAdvance(f.imageDurationSec);
    }
  }

  private streamUrlFor(f: MediaFile): string {
    return this.streamUrls.get(localFileName(f)) ?? f.url;
  }

  private notifyStreaming(streaming: boolean, probeUrl: string): void {
    this.streamingVideoActive = streaming;
    this.cb.onStreamingModeChanged(streaming, probeUrl);
  }

  private streamVideoWithBandwidthCheck(f: MediaFile): void {
    this.streamingVideoFile = f;
    this.notifyStreaming(true, this.streamUrlFor(f)); // start probing this URL

    if (this.lastMbps >= 0 && this.lastMbps <= THRESHOLD_MBPS) {
      this.showingFallback = true;
      this.showHoldingFrame();
      this.cb.onLowBandwidth();
    } else {
      this.showingFallback = false;
      this.startVideo(this.streamUrlFor(f), false);
    }
  }

  private startVideo(source: string, local: boolean): void {
    this.hideWeb();
    // The holding image stays ON TOP until the first frame is painted, so a buffering video
    // never shows a black flash. onVideoFirstFrame() drops it.
    const loopSingle = this.items.length === 1;
    this.surface = { kind: 'video', source, local, loop: loopSingle };
    this.showHolding = this.holdingFramePath !== '';
    this.emit('none');
  }

  /**
   * Show the holding frame: the new content's first frame. Used while content is downloading, on
   * an update, and during low-bandwidth streaming. With no frame available, ask for the loader --
   * never blank, never stale.
   */
  private showHoldingFrame(): void {
    if (this.released) return;
    if (this.holdingFramePath !== '') {
      this.surface = { kind: 'image', source: this.holdingFramePath, local: true };
      this.showHolding = false;
      this.emit('none');
    } else {
      this.surface = { kind: 'none' };
      this.showHolding = false;
      this.emit('loader');
    }
  }

  private playWeb(f: MediaFile): void {
    const yt = isYouTube(f);
    const id = yt ? youTubeId(f) : '';
    const listId = yt ? youTubePlaylistId(f) : '';
    if (yt && id === '' && listId === '') {
      this.advanceTimer = this.timers.setTimeout(() => this.next(), RETRY_STREAM_MS);
      return;
    }

    const target = yt ? `yt:${id}:${listId}` : `web:${f.url}`;
    // Already showing exactly this content -> do NOT reload; a reload restarts the video.
    if (target === this.loadedWebTarget && this.surface.kind === 'web') {
      this.emit('none');
      return;
    }
    this.loadedWebTarget = target;

    const startAtSec =
      target === this.webResumeTarget && this.webResumeSec > 1 ? Math.floor(this.webResumeSec) : 0;

    this.surface = {
      kind: 'web',
      target,
      url: f.url,
      youTubeId: id,
      youTubePlaylistId: listId,
      startAtSec,
    };
    this.showHolding = false;
    this.emit('none');
    // No auto-advance: the embed loops continuously.
  }

  /** Hide and silence the web surface when switching to anything else. */
  private hideWeb(): void {
    if (this.surface.kind !== 'web') {
      this.loadedWebTarget = '';
      return;
    }
    // Remember where the video was, so it can resume from the same point later.
    this.webResumeTarget = this.loadedWebTarget;
    this.loadedWebTarget = '';
  }

  /**
   * Can a web/YouTube stream actually play right now? Needs a connection AND enough bandwidth.
   * A negative reading means the probe failed; NaN means it has not been measured yet.
   */
  private canStreamWeb(): boolean {
    if (!this.env.isOnline()) return false; // no connection at all
    if (Number.isNaN(this.lastMbps)) return true; // not measured yet -> let it try
    if (this.lastMbps < 0) return false; // probe failed -> connected but no usable internet
    return this.lastMbps >= WEB_MIN_MBPS;
  }
}

function signatureOf(p: Playlist): string {
  return p.id + '|' + p.files.map(f => localFileName(f) + ',').join('');
}

/** Recognise a local video file by extension. */
function isVideoFileName(lower: string): boolean {
  return (
    lower.endsWith('.mp4') ||
    lower.endsWith('.mov') ||
    lower.endsWith('.mkv') ||
    lower.endsWith('.webm') ||
    lower.endsWith('.3gp') ||
    lower.endsWith('.m4v')
  );
}
