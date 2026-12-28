/**
 * The one place @amazon-devices/expo-file-system is called.
 *
 * Grounded in the module actually installed here
 * (node_modules/@amazon-devices/expo-file-system/build/ExponentFileSystem.kepler.js) rather
 * than Expo's published docs, which describe calls Vega's native module does not implement.
 * Two differences matter and are handled below:
 *
 *  - getInfoAsync did not report a size during the offline-playback spike. It is asked for
 *    explicitly with { size: true }; when it still comes back absent, size is reported as -1
 *    ("the platform would not say") so callers can tell that apart from a genuinely empty file.
 *  - There is no setLastModified. LRU bookkeeping therefore lives in LocalStorageManager's
 *    side-car index, not in file timestamps.
 */
import * as FileSystem from '@amazon-devices/expo-file-system';

import { type DownloadOutcome, type FileStat, type FsPort, MISSING } from './fsPort.ts';

function sizeOf(info: { size?: number }): number {
  const s = info.size;
  return typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : -1;
}

export function keplerFs(): FsPort {
  const root = FileSystem.documentDirectory ?? '/data/';

  return {
    documentDirectory: root.endsWith('/') ? root : root + '/',

    async stat(path: string): Promise<FileStat> {
      try {
        const info = await FileSystem.getInfoAsync(path, { size: true });
        if (!info.exists) return MISSING;
        return {
          exists: true,
          size: sizeOf(info as { size?: number }),
          isDirectory: info.isDirectory === true,
          // expo reports seconds since epoch; the storage layer works in milliseconds.
          modifiedMs: Math.round((info.modificationTime ?? 0) * 1000),
        };
      } catch {
        return MISSING;
      }
    },

    async listDirectory(path: string): Promise<string[]> {
      try {
        return await FileSystem.readDirectoryAsync(path);
      } catch {
        return [];
      }
    },

    async makeDirectory(path: string): Promise<void> {
      await FileSystem.makeDirectoryAsync(path, { intermediates: true });
    },

    async remove(path: string): Promise<void> {
      await FileSystem.deleteAsync(path, { idempotent: true });
    },

    async move(from: string, to: string): Promise<void> {
      await FileSystem.moveAsync({ from, to });
    },

    async readUtf8(path: string): Promise<string> {
      return FileSystem.readAsStringAsync(path);
    },

    async writeUtf8(path: string, contents: string): Promise<void> {
      await FileSystem.writeAsStringAsync(path, contents);
    },

    async readHeadBase64(path: string, length: number): Promise<string> {
      // position AND length are both required for the native module to honour either.
      return FileSystem.readAsStringAsync(path, {
        encoding: 'base64' as FileSystem.EncodingType,
        position: 0,
        length,
      });
    },

    async freeDiskBytes(): Promise<number> {
      try {
        const n = await FileSystem.getFreeDiskStorageAsync();
        return Number.isFinite(n) && n > 0 ? n : 0;
      } catch {
        return 0;
      }
    },

    async download(
      url: string,
      destPath: string,
      headers?: Record<string, string>,
    ): Promise<DownloadOutcome> {
      const res = await FileSystem.downloadAsync(url, destPath, { headers: headers ?? {} });
      return { status: res.status, headers: res.headers ?? {} };
    },
  };
}
