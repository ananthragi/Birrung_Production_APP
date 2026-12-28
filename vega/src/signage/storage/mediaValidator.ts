/**
 * Confirms a downloaded file is COMPLETE before we trust it.
 *
 * Ported from signage/storage/MediaValidator.java, with its content inspection replaced.
 *
 * Android proves a video is whole by handing it to MediaMetadataRetriever (a truncated MP4 has
 * no valid moov index, so it reports no duration) and an image to BitmapFactory's bounds decode.
 * Vega has neither class, and nothing in the SDK decodes media off the JS side, so that proof is
 * not available here. What replaces it is a magic-number check on the file's first bytes.
 *
 * Be clear about the difference, because it decides what the player can be handed:
 *   - The FAST PATH is unchanged and is the path that matters. When the backend states a size,
 *     a byte-for-byte match already proves completeness, and MediaDownloadManager only promotes
 *     ".part" to the final name once it matches. This is how most files are verified.
 *   - The FALLBACK is weaker than Android's. It reliably rejects the failure that actually
 *     happens -- the backend serving an HTML error page that gets saved as .mp4 -- and rejects
 *     garbage, but it CANNOT detect a cleanly truncated video. Such a file reaches the player.
 *     Ask the backend for a fileSize on every item and the fast path covers it.
 */
import { type MediaFile, isImage, isVideo } from '../model/mediaFile.ts';
import type { FsPort } from './fsPort.ts';

/** Enough to cover every signature below, and to see the start of an HTML error page. */
const SNIFF_BYTES = 64;

export type SniffResult = 'image' | 'video' | 'text' | 'unknown' | 'empty';

/** Decode base64 to bytes without relying on atob, which Hermes does not always provide. */
export function base64ToBytes(b64: string): number[] {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = A.indexOf(ch);
    if (v < 0) continue;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return out;
}

function startsWith(bytes: readonly number[], sig: readonly number[], at = 0): boolean {
  if (bytes.length < at + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[at + i] !== sig[i]) return false;
  return true;
}

const ascii = (s: string): number[] => [...s].map(c => c.charCodeAt(0));

/** What the first bytes of a file say it is. */
export function sniff(bytes: readonly number[]): SniffResult {
  if (bytes.length === 0) return 'empty';

  // Images
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image';                     // JPEG
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image'; // PNG
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image';
  if (startsWith(bytes, ascii('BM'))) return 'image';                            // BMP
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image';

  // Video containers
  if (startsWith(bytes, ascii('ftyp'), 4)) return 'video';                       // MP4 / MOV / 3GP
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video';               // WebM / Matroska
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0xba])) return 'video';               // MPEG-PS
  if (startsWith(bytes, ascii('FLV'))) return 'video';

  // An error page, a redirect, or JSON served in place of the media.
  const head = bytes
    .slice(0, 16)
    .map(b => String.fromCharCode(b))
    .join('')
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<!do') || head.startsWith('<htm') || head.startsWith('<?xm')) return 'text';
  if (head.startsWith('{') || head.startsWith('[')) return 'text';

  return 'unknown';
}

/**
 * Validate a downloaded file for its type. PDFs and anything else are accepted when present --
 * they are handled elsewhere, exactly as on Android.
 */
export async function isComplete(fs: FsPort, mf: MediaFile, path: string): Promise<boolean> {
  const st = await fs.stat(path);
  if (!st.exists) return false;
  if (st.size === 0) return false;

  // FAST PATH -- the backend gave us the exact size and the file matches it byte for byte.
  // Instant, device-independent, and the reason content switches promptly: Android's metadata
  // scan took minutes on a slow box and held the old video on screen long after the download
  // had finished.
  if (mf.fileSize > 0 && st.size > 0) return st.size === mf.fileSize;

  // Size unknown on one side or both -> inspect the first bytes.
  let bytes: number[];
  try {
    bytes = base64ToBytes(await fs.readHeadBase64(path, SNIFF_BYTES));
  } catch {
    // Unreadable here does not prove unplayable, and deleting the only copy while offline is
    // the one unrecoverable mistake. Trust the file; the player reports a real failure.
    return true;
  }

  const kind = sniff(bytes);
  if (kind === 'empty' || kind === 'text') return false;
  if (isVideo(mf)) return kind === 'video';
  if (isImage(mf)) return kind === 'image';
  return true;
}
