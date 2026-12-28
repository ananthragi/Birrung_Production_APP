/**
 * An in-memory FsPort, so the storage and sync layers can be tested under plain Node.
 *
 * It can be told to withhold file sizes, which is what Vega's getInfoAsync did on the virtual
 * device, so the "size unknown" paths are exercised rather than assumed.
 */
import type { DownloadOutcome, FileStat, FsPort } from '../signage/storage/fsPort.ts';
import { MISSING, joinPath } from '../signage/storage/fsPort.ts';

export interface FakeResponse {
  readonly status: number;
  /** Body bytes. Defaults to `size` zero bytes when only a size is given. */
  readonly bytes?: number[];
  readonly size?: number;
  /** When set, download() rejects with this message instead of responding. */
  readonly error?: string;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: readonly number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64[b0 >> 2];
    out += BASE64[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : BASE64[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : BASE64[b2 & 63];
  }
  return out;
}

/** Valid-looking first bytes for each kind, so MediaValidator's sniff is satisfied. */
export const MP4_HEADER = [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32];
export const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0];
export const HTML_HEADER = [...'<!DOCTYPE html>'].map(c => c.charCodeAt(0));

export function body(header: readonly number[], totalSize: number): number[] {
  const out = [...header];
  while (out.length < totalSize) out.push(0);
  return out.slice(0, Math.max(header.length, totalSize));
}

export class MemoryFs implements FsPort {
  readonly documentDirectory = '/data/';

  private files = new Map<string, { bytes: number[]; modifiedMs: number }>();
  private dirs = new Set<string>(['/data']);
  private clock = 1_000_000;

  /** url -> response. Anything unlisted is a 404. */
  responses = new Map<string, FakeResponse>();
  /** Every url download() was asked for, in order. */
  readonly downloads: string[] = [];
  /** Set false to imitate Vega withholding file sizes from getInfoAsync. */
  reportSizes = true;
  freeDisk = 20 * 1024 * 1024 * 1024;

  // --- helpers for tests -------------------------------------------------

  seed(path: string, bytes: readonly number[], modifiedMs?: number): void {
    this.files.set(path, { bytes: [...bytes], modifiedMs: modifiedMs ?? this.tick() });
    this.dirs.add(path.slice(0, path.lastIndexOf('/')));
  }

  exists(path: string): boolean {
    return this.files.has(path);
  }

  names(dir: string): string[] {
    return [...this.files.keys()]
      .filter(p => p.slice(0, p.lastIndexOf('/')) === dir.replace(/\/+$/, ''))
      .map(p => p.slice(p.lastIndexOf('/') + 1))
      .sort();
  }

  private tick(): number {
    this.clock += 1000;
    return this.clock;
  }

  // --- FsPort ------------------------------------------------------------

  async stat(path: string): Promise<FileStat> {
    const f = this.files.get(path);
    if (f !== undefined) {
      return {
        exists: true,
        size: this.reportSizes ? f.bytes.length : -1,
        isDirectory: false,
        modifiedMs: f.modifiedMs,
      };
    }
    if (this.dirs.has(path.replace(/\/+$/, ''))) {
      return { exists: true, size: 0, isDirectory: true, modifiedMs: 0 };
    }
    return MISSING;
  }

  async listDirectory(path: string): Promise<string[]> {
    return this.names(path);
  }

  async makeDirectory(path: string): Promise<void> {
    this.dirs.add(path.replace(/\/+$/, ''));
  }

  async remove(path: string): Promise<void> {
    this.files.delete(path);
  }

  async move(from: string, to: string): Promise<void> {
    const f = this.files.get(from);
    if (f === undefined) throw new Error(`no such file: ${from}`);
    this.files.set(to, { bytes: f.bytes, modifiedMs: this.tick() });
    this.files.delete(from);
  }

  async readUtf8(path: string): Promise<string> {
    const f = this.files.get(path);
    if (f === undefined) throw new Error(`no such file: ${path}`);
    return f.bytes.map(b => String.fromCharCode(b)).join('');
  }

  async writeUtf8(path: string, contents: string): Promise<void> {
    this.seed(path, [...contents].map(c => c.charCodeAt(0)));
  }

  async readHeadBase64(path: string, length: number): Promise<string> {
    const f = this.files.get(path);
    if (f === undefined) throw new Error(`no such file: ${path}`);
    return bytesToBase64(f.bytes.slice(0, length));
  }

  async freeDiskBytes(): Promise<number> {
    return this.freeDisk;
  }

  async download(url: string, destPath: string): Promise<DownloadOutcome> {
    this.downloads.push(url);
    const r = this.responses.get(url) ?? { status: 404, bytes: [] };
    if (r.error !== undefined) throw new Error(r.error);
    const bytes = r.bytes ?? body([], r.size ?? 0);
    this.seed(destPath, bytes);
    return { status: r.status, headers: {} };
  }
}

export { joinPath };
