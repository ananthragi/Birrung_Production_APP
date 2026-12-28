/**
 * Downloads one media file to local storage.
 *
 * Ported from signage/storage/MediaDownloadManager.java. The ".part"-then-rename strategy is
 * kept intact, because it is what stops a half-written file from ever being handed to the
 * player. Two capabilities of the Android version are NOT reproducible on Vega, and pretending
 * otherwise would be worse than saying so:
 *
 *  1. NO RESUME. Android reopens a partial ".part" with RandomAccessFile and asks for the rest
 *     with an HTTP Range header. Vega's filesystem module exposes no append or seek -- its
 *     downloadAsync always truncates the destination (see ExponentFileSystem.kepler.js), and
 *     stitching two halves together through base64 strings would hold the whole file in memory.
 *     So an interrupted download restarts from zero next sync. For the ~1 Mbps the virtual
 *     device measured this is a real regression on large videos; it costs bandwidth and time,
 *     never correctness.
 *     As a direct consequence the ".part" is DELETED on failure rather than kept. Android keeps
 *     it precisely so the next attempt can resume; here it never can, so leaving it behind only
 *     consumes the storage budget that the retry needs.
 *  2. NO BYTE-LEVEL PROGRESS. There is no progress callback in the native module, so onProgress
 *     fires once on success rather than continuously. ContentSyncManager sizes its loader by
 *     completed files for that reason.
 *
 * createDownloadResumable() is exported by the package but is not usable: the Vega native module
 * implements none of the calls it needs. Do not reach for it.
 */
import type { MediaFile } from '../model/mediaFile.ts';
import type { FsPort } from './fsPort.ts';

export type ProgressListener = (downloaded: number, total: number) => void;

const PART_SUFFIX = '.part';

export interface DownloadDeps {
  readonly fs: FsPort;
  /** Injected so tests can run without a clock. */
  readonly log?: (msg: string) => void;
}

export class MediaDownloadManager {
  private readonly deps: DownloadDeps;

  constructor(deps: DownloadDeps) {
    this.deps = deps;
  }

  private log(msg: string): void {
    (this.deps.log ?? ((m: string) => console.error('[MediaDownload]', m)))(msg);
  }

  /**
   * Fetch `mf` to `destPath`. Resolves true only when the file is fully in place under its
   * final name.
   */
  async download(
    mf: MediaFile,
    destPath: string,
    listener?: ProgressListener | null,
  ): Promise<boolean> {
    if (mf.url === '') return false;

    const part = destPath + PART_SUFFIX;
    const fs = this.deps.fs;

    try {
      const res = await fs.download(mf.url, part);

      // downloadAsync resolves for 404s and 500s too, writing the error body into the file.
      // Without this check an HTML "not found" page becomes a .mp4 that the player stalls on.
      if (res.status !== 200 && res.status !== 206) {
        this.log(`HTTP ${res.status} for ${mf.url}`);
        await this.discard(part);
        return false;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`Download failed, will retry later: ${mf.url} (${msg})`);
      await this.discard(part);
      return false;
    }

    const st = await fs.stat(part);
    if (!st.exists || st.size === 0) {
      this.log(`Nothing written for ${mf.url}`);
      await this.discard(part);
      return false;
    }

    // Verify the size when the backend told us what to expect, and when Vega will tell us what
    // we got. An unknown size (-1) is not a mismatch; MediaValidator sniffs the file instead.
    if (mf.fileSize > 0 && st.size > 0 && st.size !== mf.fileSize) {
      this.log(`Size mismatch ${st.size} != ${mf.fileSize} for ${mf.url}`);
      await this.discard(part);
      return false;
    }

    try {
      await this.discard(destPath); // move onto an existing name is not defined to overwrite
      await fs.move(part, destPath);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`Rename failed for ${destPath} (${msg})`);
      await this.discard(part);
      return false;
    }

    const done = st.size > 0 ? st.size : mf.fileSize;
    if (listener) listener(done, done);
    return true;
  }

  private async discard(path: string): Promise<void> {
    try {
      await this.deps.fs.remove(path);
    } catch {
      // Already gone, or the platform refused. Neither changes what the caller does next.
    }
  }
}
