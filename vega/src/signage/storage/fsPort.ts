/**
 * The filesystem boundary the storage layer is written against.
 *
 * Android talks to java.io.File directly. Vega has no such thing, so every call the storage
 * layer needs is named here and implemented once, in keplerFs() below, on top of
 * @amazon-devices/expo-file-system. Keeping the boundary this narrow is what lets
 * LocalStorageManager, MediaValidator and ContentSyncManager be unit-tested under plain Node
 * -- the same way the scheduling engine is -- instead of only on a device.
 *
 * Paths handled here are ABSOLUTE DEVICE PATHS, not file:// URLs. documentDirectory on Vega is
 * a bare "/data/" rather than a URL (confirmed on the virtual device during the offline-playback
 * spike), and the native module accepts bare paths. Callers that hand a path to a WebView or a
 * <video> tag must add the file:// prefix themselves -- see fileUrl().
 */

/** What Android reads off a java.io.File, reduced to what the storage layer actually uses. */
export interface FileStat {
  readonly exists: boolean;
  /** Bytes. 0 when the file is absent, and -1 when the platform would not tell us. */
  readonly size: number;
  readonly isDirectory: boolean;
  /** Milliseconds since epoch, 0 when unknown. */
  readonly modifiedMs: number;
}

export const MISSING: FileStat = { exists: false, size: 0, isDirectory: false, modifiedMs: 0 };

/** The parts of an HTTP download result the downloader decides on. */
export interface DownloadOutcome {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

export interface FsPort {
  /** Root of the app's private storage, with a trailing slash. */
  readonly documentDirectory: string;

  stat(path: string): Promise<FileStat>;
  listDirectory(path: string): Promise<string[]>;
  makeDirectory(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;

  readUtf8(path: string): Promise<string>;
  writeUtf8(path: string, contents: string): Promise<void>;
  /** First `length` bytes, base64-encoded. Used only for the header sniff in MediaValidator. */
  readHeadBase64(path: string, length: number): Promise<string>;

  freeDiskBytes(): Promise<number>;

  /**
   * Fetch `url` into `destPath`, overwriting it. Resolves with the HTTP status so the caller can
   * reject an error page saved as a media file; rejects when the transfer itself fails.
   */
  download(
    url: string,
    destPath: string,
    headers?: Record<string, string>,
  ): Promise<DownloadOutcome>;
}

/** Join path segments with exactly one separator between them. */
export function joinPath(...parts: string[]): string {
  return parts
    .filter(p => p !== '')
    .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
    .join('/');
}

/** A path as a WebView/<video>-usable URL. Vega needs the explicit file:// scheme. */
export function fileUrl(path: string): string {
  return path.startsWith('file://') ? path : 'file://' + path;
}

export function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}
