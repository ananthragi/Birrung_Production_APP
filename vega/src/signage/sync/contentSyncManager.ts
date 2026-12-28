/**
 * Orchestrates the download-then-play flow:
 *   1. De-duplicate all files, ACTIVE playlist first (so the current screen is ready fastest).
 *   2. Download what is missing, evicting least-recently-used content only when space is tight.
 *   3. Only then delete stale / removed files.
 *
 * Ported from signage/sync/ContentSyncManager.java. The ordering above is the whole point of
 * the class and is preserved exactly: old content is never deleted before its replacement is
 * downloaded, validated and switched to, so playback swaps with no "no content" gap.
 *
 * Android runs this on a single-thread executor and posts callbacks to the main looper. Vega's
 * JS runtime is already single-threaded, so sync() is a plain async method and callbacks fire
 * directly -- there is no thread to hop off, and no executor to shut down.
 *
 * The one behavioural difference is the loader percentage. Android streams real byte progress
 * from OkHttp; Vega's native downloader reports none (see MediaDownloadManager), so progress
 * advances a file at a time. It is still monotonic and still capped below 100 until every file
 * is in, which is what stopped the bar resetting and stalling in the first place.
 */
import { type ContentSchedule, getActivePlaylist } from '../model/contentSchedule.ts';
import { type MediaFile, isPlaylist, isPpt, isWeb, localFileName } from '../model/mediaFile.ts';
import type { Playlist } from '../model/playlist.ts';
import type { FsPort } from '../storage/fsPort.ts';
import { LocalStorageManager } from '../storage/localStorageManager.ts';
import { MediaDownloadManager } from '../storage/mediaDownloadManager.ts';
import { isComplete } from '../storage/mediaValidator.ts';
import { type SyncReport, emptyReport, summary } from './syncReport.ts';

export interface SyncCallback {
  /** A file just became available locally. */
  onFileReady(file: MediaFile): void;
  onComplete(report: SyncReport): void;
  /** Overall progress (0..100) for the ACTIVE content. */
  onProgress(file: MediaFile | null, percent: number): void;
}

export interface SyncOptions {
  /**
   * The file currently on screen. NEVER deleted or evicted -- even when the schedule changed --
   * until its replacement is fully downloaded, validated and switched to.
   */
  readonly protectedFileName?: string;
  /** Set from the host's connectivity check. False offline: nothing is validated or deleted. */
  readonly allowCleanup: boolean;
}

export class ContentSyncManager {
  private readonly downloader: MediaDownloadManager;
  private cancelled = false;

  private readonly fs: FsPort;
  private readonly storage: LocalStorageManager;
  private readonly log: (msg: string) => void;

  constructor(
    fs: FsPort,
    storage: LocalStorageManager,
    log: (msg: string) => void = m => console.error('[ContentSync]', m),
  ) {
    this.fs = fs;
    this.storage = storage;
    this.log = log;
    this.downloader = new MediaDownloadManager({ fs, log });
  }

  cancel(): void {
    this.cancelled = true;
  }

  async sync(
    schedule: ContentSchedule,
    options: SyncOptions,
    cb: SyncCallback,
  ): Promise<SyncReport> {
    this.cancelled = false;
    const report = emptyReport();
    const { allowCleanup } = options;

    try {
      // 1) Ordered, de-duplicated file list (active playlist first).
      const ordered = new Map<string, MediaFile>();
      const active: Playlist | null = getActivePlaylist(schedule);
      if (active !== null) {
        for (const f of active.files) ordered.set(localFileName(f), f);
      }
      for (const p of schedule.playlists) {
        for (const f of p.files) {
          const key = localFileName(f);
          if (!ordered.has(key)) ordered.set(key, f);
        }
      }

      // The files the user is actually waiting to see.
      const activeNames = new Set<string>();
      if (active !== null) for (const f of active.files) activeNames.add(localFileName(f));

      // ---- Progress is measured across the WHOLE active session, not per file ----
      // Per-file percentages made the bar restart for every file (it looked like the loader ran
      // twice), and a file of unknown size froze it at the previous file's 100%.
      const pending: MediaFile[] = [];
      if (active !== null) {
        for (const f of active.files) {
          if (f.url === '') continue;
          if (isWeb(f) || isPpt(f) || isPlaylist(f)) continue; // never downloaded
          if (await this.storage.isDownloaded(f)) continue;
          pending.push(f);
        }
      }

      let bytes = 0;
      let known = pending.length > 0;
      for (const f of pending) {
        if (f.fileSize > 0) bytes += f.fileSize;
        else known = false;
      }
      const totalBytes = bytes;
      const sizesKnown = known && bytes > 0;
      const totalCount = pending.length;

      let doneBytes = 0;
      let doneCount = 0;
      let lastPctSent = -1;

      // Emits the overall percentage. Never decreases, and never reports "unknown", so the bar
      // can neither reset nor stall.
      const emit = (file: MediaFile | null): void => {
        if (totalCount === 0) return;
        const pct = sizesKnown
          ? Math.min(99, Math.floor((doneBytes * 100) / totalBytes))
          : Math.min(99, Math.floor((doneCount * 100) / totalCount));
        if (pct > lastPctSent) {
          lastPctSent = pct;
          cb.onProgress(file, pct);
        }
      };

      const referenced = new Set<string>(ordered.keys());
      // Anything downloaded during THIS run is protected from the cleanup below whatever else
      // happens. Deleting a file we just fetched can only ever be wrong, and it would leave the
      // player with nothing to show and the loader stuck at 100%.
      const freshlyDownloaded = new Set<string>();
      if (options.protectedFileName !== undefined && options.protectedFileName !== '') {
        referenced.add(options.protectedFileName);
      }

      // 2) Download each needed file within the storage budget. Old content is NOT deleted yet.
      for (const f of ordered.values()) {
        if (this.cancelled) break;
        if (f.url === '') continue;

        // A playlist URL stands for a set of items, not a file of its own. One only reaches here
        // when its manifest was not cached at parse time, so there is nothing to fetch yet --
        // the resolver pulls it in before the next sync. Handing it to the downloader would save
        // the HTML player page as a .jpg.
        //
        // YouTube links are streamed by the player, never stored. A raw PowerPoint deck is never
        // rendered -- the backend sends its slides as separate images.
        if (isPlaylist(f) || isWeb(f) || isPpt(f)) {
          cb.onFileReady(f);
          continue;
        }

        const path = this.storage.localPath(f);
        const name = localFileName(f);

        // Already on disk?
        //  - ONLINE: verify it is complete; if broken, delete it and re-download.
        //  - OFFLINE: NEVER validate or delete it. We cannot re-fetch it, and losing the only
        //    copy shows the "I'M OFFLINE" screen instead of content.
        if (await this.storage.isDownloaded(f)) {
          if (!allowCleanup || (await isComplete(this.fs, f, path))) {
            await this.storage.touch(f);
            report.alreadyPresent++;
            cb.onFileReady(f);
            continue;
          }
          this.log(`Stored file is broken/incomplete -> re-downloading: ${name}`);
          try {
            await this.fs.remove(path);
          } catch {
            /* the download overwrites it anyway */
          }
        }

        // Only if space is tight, evict old (unreferenced) files to make room.
        if (f.fileSize > 0 && !(await this.storage.canFit(f.fileSize))) {
          await this.storage.evictLruExcept(referenced, f.fileSize);
        }

        if (!(await this.storage.canFit(f.fileSize))) {
          this.log(`Shortfall -- cannot fit ${f.id} (${f.fileSize} bytes)`);
          report.shortfall.push(f);
          continue; // keep going; smaller files may still fit
        }

        let ok = await this.downloader.download(f, path);

        // Guard: a "successful" download can still be incomplete when the backend truncates it
        // or serves an error page. Never hand a broken file to the player -- that is what caused
        // the endless buffering and the decoder crash.
        if (ok && !(await isComplete(this.fs, f, path))) {
          this.log(`Downloaded file failed validation (incomplete?): ${name}`);
          try {
            await this.fs.remove(path);
          } catch {
            /* nothing further to do */
          }
          ok = false;
        }

        if (ok) {
          await this.storage.touch(f);
          report.downloaded++;
          freshlyDownloaded.add(name);
          this.log(`Downloaded: ${name}`);
          if (activeNames.has(name)) {
            const st = await this.fs.stat(path);
            doneBytes += f.fileSize > 0 ? f.fileSize : Math.max(0, st.size);
            doneCount++;
            emit(f);
          }
          cb.onFileReady(f);
        } else {
          report.failed.push(f);
        }
      }

      // Every file the active session was waiting for is present -> show a real 100%. The
      // emitter caps at 99 while downloading so the bar cannot sit at 100 with work outstanding,
      // which is what made it look stuck.
      if (totalCount > 0 && doneCount >= totalCount && lastPctSent < 100) {
        lastPctSent = 100;
        cb.onProgress(null, 100);
      }

      // 3) Now that the new files are in place, remove old / removed content and orphaned temp
      //    files. Skipped when cancelled (the screen is closing) so shutdown never wipes good
      //    content, and skipped when OFFLINE so everything stays as a fallback.
      if (allowCleanup && !this.cancelled) {
        for (const n of freshlyDownloaded) referenced.add(n);
        this.log(
          `Cleanup: keeping ${referenced.size} referenced file(s), ` +
            `${freshlyDownloaded.size} of them downloaded just now`,
        );
        await this.storage.cleanupUnreferenced(referenced);
      }

      report.usageBytes = await this.storage.currentUsageBytes();
      report.budgetBytes = await this.storage.availableBudgetBytes();
      this.log(`Sync complete: ${summary(report)}`);
    } catch (e) {
      // Never let a background error kill the app -- recover and report.
      const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
      this.log(`Sync failed safely: ${msg}`);
    }

    cb.onComplete(report);
    return report;
  }
}
