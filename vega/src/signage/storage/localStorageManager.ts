/**
 * Owns the company-named folder in private storage and manages the download budget.
 *
 * Ported from signage/storage/LocalStorageManager.java. The budget arithmetic, the eviction
 * rules and the ".part" handling are carried over unchanged; three things could not be and are
 * called out where they occur:
 *
 *  1. LRU. Android calls File.setLastModified() in touch(). Vega's filesystem module exposes no
 *     such call, so last-USED time is kept in a side-car index (.lru.json) beside the media.
 *     Files missing from the index fall back to their modification time, which is when they were
 *     downloaded -- the same thing Android would have recorded had the file never been played.
 *  2. .nomedia is not created. It exists on Android purely to hide the folder from the gallery's
 *     media scanner. Vega has neither, and app storage is already private, so the file would do
 *     nothing.
 *  3. getUsableSpace() is per-filesystem on Android; Vega offers only a whole-device free-space
 *     figure, which is what usableSpaceBytes() returns.
 */
import { type MediaFile, localFileName } from '../model/mediaFile.ts';
import { type FileStat, type FsPort, joinPath } from './fsPort.ts';

const PART_SUFFIX = '.part';
const LRU_INDEX = '.lru.json';
const NOMEDIA = '.nomedia';

/** Files that are bookkeeping, not content, and must never be played, counted or evicted. */
function isBookkeeping(name: string): boolean {
  return name === LRU_INDEX || name === NOMEDIA;
}

/** Never let free disk drop below this. */
export const SAFETY_MARGIN = 1024 * 1024 * 1024; // 1 GB
/** Hard cap for this app's media, leaving room for the OS. */
export const DEFAULT_MAX_APP_STORAGE = 8 * 1024 * 1024 * 1024; // 8 GB

/** Android: companyName.trim().replaceAll("[^a-zA-Z0-9._-]", "_"), blank -> "Signage". */
export function companyFolderName(companyName: string | null | undefined): string {
  const trimmed = (companyName ?? '').trim();
  if (trimmed === '') return 'Signage';
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export class LocalStorageManager {
  readonly companyDir: string;

  private maxAppStorageBytes = DEFAULT_MAX_APP_STORAGE;
  /** localFileName -> last-used epoch ms. Mirrors Android's file mtime-as-LRU. */
  private lru: Record<string, number> = {};
  private lruLoaded = false;

  private readonly fs: FsPort;

  constructor(fs: FsPort, companyName: string | null | undefined) {
    this.fs = fs;
    this.companyDir = joinPath(fs.documentDirectory, companyFolderName(companyName));
  }

  /** Must be awaited once before the manager is used; creates the folder and reads the index. */
  async init(): Promise<void> {
    const dir = await this.fs.stat(this.companyDir);
    if (!dir.exists) await this.fs.makeDirectory(this.companyDir);
    await this.loadLru();
  }

  setMaxAppStorageBytes(bytes: number): void {
    this.maxAppStorageBytes = bytes;
  }

  localPath(f: MediaFile): string {
    return joinPath(this.companyDir, localFileName(f));
  }

  partPath(f: MediaFile): string {
    return this.localPath(f) + PART_SUFFIX;
  }

  /**
   * A file counts as downloaded only if it exists and, when both sizes are known, matches the
   * expected size.
   *
   * Android can always read a file's length, so a size mismatch is decisive there. On Vega
   * getInfoAsync may decline to report a size (seen on the virtual device), which arrives here
   * as -1. An unknown size is NOT treated as a mismatch -- rejecting the file would re-download
   * working content on every sync, and offline it would delete the only copy. MediaValidator
   * carries the matching caveat.
   */
  async isDownloaded(f: MediaFile): Promise<boolean> {
    const st = await this.fs.stat(this.localPath(f));
    if (!st.exists) return false;
    if (st.size === 0) return false;
    if (f.fileSize > 0 && st.size > 0 && st.size !== f.fileSize) return false;
    return true;
  }

  /** Update last-used time so the LRU evictor keeps recently played files. */
  async touch(f: MediaFile): Promise<void> {
    const name = localFileName(f);
    const st = await this.fs.stat(joinPath(this.companyDir, name));
    if (!st.exists) return;
    this.lru[name] = Date.now();
    await this.saveLru();
  }

  /**
   * The most-recently-downloaded media file still on disk -- the OFFLINE FALLBACK that keeps the
   * screen showing real content when newly-scheduled content has not downloaded and there is no
   * internet. Null when there is no usable content at all.
   */
  async mostRecentPlayableFile(): Promise<string | null> {
    const entries = await this.statAll();
    let best: { name: string; at: number } | null = null;
    for (const [name, st] of entries) {
      if (isBookkeeping(name) || name.endsWith(PART_SUFFIX)) continue;
      if (st.isDirectory || st.size === 0) continue;
      const at = this.lastUsed(name, st);
      if (best === null || at > best.at) best = { name, at };
    }
    return best === null ? null : joinPath(this.companyDir, best.name);
  }

  /**
   * Bytes currently held. Files whose size Vega would not report count as 0, so this can read
   * low; the free-disk arm of availableBudgetBytes() is what actually keeps us off a full disk.
   */
  async currentUsageBytes(): Promise<number> {
    const entries = await this.statAll();
    let total = 0;
    for (const [name, st] of entries) {
      if (isBookkeeping(name) || st.isDirectory) continue;
      if (st.size > 0) total += st.size;
    }
    return total;
  }

  /**
   * Every finished media file currently on disk, by local name.
   *
   * The player needs to know what is available without awaiting anything -- see the note in
   * playlistController.ts -- so the host takes this snapshot after each sync and the controller
   * reads it synchronously. Partial downloads are excluded: a .part file is not playable.
   */
  async presentFileNames(): Promise<Set<string>> {
    const entries = await this.statAll();
    const names = new Set<string>();
    for (const [name, st] of entries) {
      if (isBookkeeping(name) || name.endsWith(PART_SUFFIX)) continue;
      if (st.isDirectory || st.size === 0) continue;
      names.add(name);
    }
    return names;
  }

  async usableSpaceBytes(): Promise<number> {
    return this.fs.freeDiskBytes();
  }

  /** How many bytes we can safely download right now. */
  async availableBudgetBytes(): Promise<number> {
    const quotaLeft = this.maxAppStorageBytes - (await this.currentUsageBytes());
    const diskLeft = (await this.usableSpaceBytes()) - SAFETY_MARGIN;
    return Math.max(0, Math.min(quotaLeft, diskLeft));
  }

  async canFit(sizeBytes: number): Promise<boolean> {
    const budget = await this.availableBudgetBytes();
    if (sizeBytes <= 0) {
      // Unknown size (legacy files): allow only with comfortable headroom.
      return budget > SAFETY_MARGIN;
    }
    return budget >= sizeBytes;
  }

  /**
   * Delete files no longer referenced by the current schedule (removed content and stale
   * versions), plus orphaned .part temp files. Returns the count removed.
   */
  async cleanupUnreferenced(referencedFileNames: ReadonlySet<string>): Promise<number> {
    const names = await this.fs.listDirectory(this.companyDir);
    let removed = 0;

    for (const name of names) {
      if (isBookkeeping(name)) continue;

      if (name.endsWith(PART_SUFFIX)) {
        const base = name.slice(0, name.length - PART_SUFFIX.length);
        if (!referencedFileNames.has(base) && (await this.tryDelete(name))) removed++;
        continue;
      }
      if (!referencedFileNames.has(name) && (await this.tryDelete(name))) removed++;
    }
    if (removed > 0) await this.saveLru();
    return removed;
  }

  /**
   * Free at least `bytesNeeded` by deleting least-recently-used files that are NOT in the
   * protected set. Returns the bytes actually freed.
   */
  async evictLruExcept(
    protectedFileNames: ReadonlySet<string>,
    bytesNeeded: number,
  ): Promise<number> {
    const entries = await this.statAll();
    const candidates: { name: string; size: number; at: number }[] = [];

    for (const [name, st] of entries) {
      if (isBookkeeping(name) || st.isDirectory) continue;
      if (protectedFileNames.has(name)) continue;
      candidates.push({ name, size: Math.max(0, st.size), at: this.lastUsed(name, st) });
    }
    candidates.sort((a, b) => a.at - b.at);

    let freed = 0;
    for (const c of candidates) {
      if (freed >= bytesNeeded) break;
      if (await this.tryDelete(c.name)) freed += c.size;
    }
    if (freed > 0) await this.saveLru();
    return freed;
  }

  // ---------------------------------------------------------------- internals

  private async statAll(): Promise<[string, FileStat][]> {
    const names = await this.fs.listDirectory(this.companyDir);
    const out: [string, FileStat][] = [];
    for (const name of names) {
      out.push([name, await this.fs.stat(joinPath(this.companyDir, name))]);
    }
    return out;
  }

  /** Last-used time: the index when we have it, else when the file landed on disk. */
  private lastUsed(name: string, st: FileStat): number {
    const recorded = this.lru[name];
    return typeof recorded === 'number' ? recorded : st.modifiedMs;
  }

  private async tryDelete(name: string): Promise<boolean> {
    try {
      await this.fs.remove(joinPath(this.companyDir, name));
      delete this.lru[name];
      return true;
    } catch {
      return false;
    }
  }

  private async loadLru(): Promise<void> {
    if (this.lruLoaded) return;
    this.lruLoaded = true;
    try {
      const raw = await this.fs.readUtf8(joinPath(this.companyDir, LRU_INDEX));
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isFinite(v)) this.lru[k] = v;
        }
      }
    } catch {
      // No index yet, or it is unreadable. Modification times carry the LRU until it is rebuilt.
      this.lru = {};
    }
  }

  private async saveLru(): Promise<void> {
    try {
      await this.fs.writeUtf8(joinPath(this.companyDir, LRU_INDEX), JSON.stringify(this.lru));
    } catch {
      // A lost index costs eviction accuracy, never content. Not worth failing a sync over.
    }
  }
}
