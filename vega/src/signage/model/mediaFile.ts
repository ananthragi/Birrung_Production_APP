/**
 * A single media item (image or video) as described by the backend Playlist API.
 * Ported from MediaFile.java.
 *
 * Type is detected from the backend "type" field AND, as a fallback, from the file's URL
 * extension. This makes playback robust when the backend sends a blank or wrong "type" --
 * which it does: a code in the sandbox returns "type":"image" for a file ending .mp4.
 */

import { javaHashCode, javaToHexString, lastPathSegment } from '../javaCompat.ts';
import { isPlaylistUrl } from '../playlist/playlistManifest.ts';

const DEFAULT_IMAGE_SECONDS = 8;

export interface MediaFile {
  readonly id: string;
  readonly type: string;            // "image" | "video" | ...
  readonly url: string;             // direct download url
  readonly fileSize: number;        // bytes; <= 0 when unknown
  readonly version: string;         // checksum/version; "" when unknown
  readonly order: number;           // play sequence within a playlist
  readonly imageDurationSec: number;
}

export function makeMediaFile(
  id: string, type: string, url: string, fileSize: number,
  version: string, order: number, imageDurationSec: number,
): MediaFile {
  return {
    id: id ?? '',
    type: type ?? '',
    url: url ?? '',
    fileSize,
    version: version ?? '',
    order,
    imageDurationSec: imageDurationSec <= 0 ? DEFAULT_IMAGE_SECONDS : imageDurationSec,
  };
}

/** Lower-cased file extension (including the dot) parsed from the URL, or "" if none. */
function urlExt(f: MediaFile): string {
  const last = lastPathSegment(f.url);
  if (last !== '' && last.includes('.')) {
    const e = last.slice(last.lastIndexOf('.')).toLowerCase();
    if (e.length <= 5) return e;
  }
  return '';
}

/**
 * A backend playlist ("/play/<code>") rather than a single media file.
 *
 * Checked ahead of every other type test because the backend labels playlists
 * inconsistently: the same playlist arrives as "type":"image" in a regular session and
 * "type":"url" in a special session. Left unguarded, the first would be downloaded and saved
 * as a .jpg (it is an HTML page) and the second would be opened in a WebView, losing offline
 * playback. Neither is right -- a playlist is expanded into its items by the schedule parser
 * and never handled as a file in its own right.
 */
export function isPlaylist(f: MediaFile): boolean {
  return isPlaylistUrl(f.url);
}

/**
 * A YouTube link. YouTube cannot be downloaded or cached -- it is streamed through the
 * YouTube player, so it is handled separately from normal media files (no local storage, no
 * download, requires internet).
 */
export function isYouTube(f: MediaFile): boolean {
  const u = f.url.toLowerCase();
  return u.includes('youtube.com/') || u.includes('youtu.be/');
}

/** The YouTube playlist id (...list=PLxxx) when the link is a playlist, else "". */
export function youTubePlaylistId(f: MediaFile): string {
  const m = /[?&]list=([A-Za-z0-9_-]+)/.exec(f.url);
  return m ? m[1] : '';
}

/** The YouTube video id parsed from the URL, or "" when it can't be determined. */
export function youTubeId(f: MediaFile): string {
  const m = /(?:youtu\.be\/|youtube\.com\/(?:embed\/|shorts\/|v\/|live\/|watch\?(?:.*&)?v=))([A-Za-z0-9_-]{6,})/
    .exec(f.url);
  return m ? m[1] : '';
}

/**
 * Web content shown in a WebView rather than downloaded: a YouTube link, or anything the
 * backend marks as "type":"url". These are streamed and need internet.
 */
export function isWeb(f: MediaFile): boolean {
  if (isPlaylist(f)) return false;
  return isYouTube(f) || f.type.toLowerCase() === 'url' || f.type.toLowerCase() === 'web';
}

/**
 * A PowerPoint deck. The app never renders these itself: the backend converts each deck into
 * PNG slides and sends them in "pptData", which the schedule parser expands into ordinary
 * image items. This exists so a raw .ppt URL can be recognised and skipped rather than being
 * mistaken for an image and handed to the image loader.
 */
export function isPpt(f: MediaFile): boolean {
  if (isPlaylist(f) || isWeb(f)) return false;
  const t = f.type.toLowerCase();
  const e = urlExt(f);
  return t === 'ppt' || t === 'pptx' || e === '.ppt' || e === '.pptx';
}

export function isPdf(f: MediaFile): boolean {
  if (isPlaylist(f) || isWeb(f)) return false;
  return f.type.toLowerCase() === 'pdf' || urlExt(f) === '.pdf';
}

export function isVideo(f: MediaFile): boolean {
  if (isPlaylist(f) || isWeb(f) || isPdf(f) || isPpt(f)) return false;
  if (f.type.toLowerCase() === 'video') return true;
  switch (urlExt(f)) {
    case '.mp4': case '.mkv': case '.webm': case '.3gp': case '.mov': case '.m4v':
      return true;
    default:
      return false;
  }
}

export function isImage(f: MediaFile): boolean {
  if (isPlaylist(f)) return false;
  if (isWeb(f) || isPdf(f) || isPpt(f) || isVideo(f)) return false;  // never misclassify these
  if (f.type.toLowerCase() === 'image') return true;
  switch (urlExt(f)) {
    case '.jpg': case '.jpeg': case '.png': case '.webp': case '.gif': case '.bmp':
      return true;
    default:
      // Unknown/blank type with no known extension -> default to image (legacy behaviour).
      return f.type === '' && urlExt(f) === '';
  }
}

export function extension(f: MediaFile): string {
  const last = lastPathSegment(f.url);
  if (last !== '' && last.includes('.')) {
    const ext = last.slice(last.lastIndexOf('.'));
    if (ext.length <= 5) return ext.toLowerCase();
  }
  if (isVideo(f)) return '.mp4';
  if (isPdf(f)) return '.pdf';
  return '.jpg';
}

const sanitize = (s: string): string => s.replace(/[^a-zA-Z0-9._-]/g, '_');

/**
 * Short, stable fingerprint of the content URL. This replaces the backend's "version" in the
 * local filename, and it is what makes caching reliable.
 *
 * The login and refresh endpoints do not agree about "version" -- one sends "1.0", the other
 * sends nothing -- so building the name from it meant the SAME file mapped to two different
 * names. The app downloaded under one name, looked for the other, found nothing and showed a
 * stuck loader; worse, each sync evicted the other's files as unreferenced, so the two
 * payloads kept deleting each other's downloads forever.
 *
 * The URL identifies the content and this backend already changes it whenever content is
 * replaced, so it versions correctly on its own.
 */
function urlFingerprint(f: MediaFile): string {
  return javaToHexString(javaHashCode(f.url));
}

/**
 * Stable local filename that encodes the version. When the backend replaces the content the
 * URL changes, the filename changes, the old file becomes unreferenced and is evicted, and
 * the new one is downloaded. Presence of this exact file == "up to date".
 */
export function localFileName(f: MediaFile): string {
  const safeId = sanitize(f.id === '' ? 'f' : f.id);
  return safeId + '_' + urlFingerprint(f) + extension(f);
}

const str = (o: Record<string, unknown>, k: string, dflt = ''): string => {
  const v = o[k];
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return dflt;
};

const num = (o: Record<string, unknown>, k: string, dflt = 0): number => {
  const v = o[k];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') { const n = Number(v); if (Number.isFinite(n)) return n; }
  return dflt;
};

export function mediaFileFromJson(o: Record<string, unknown>): MediaFile {
  return makeMediaFile(
    str(o, 'id'),
    str(o, 'type'),
    str(o, 'url'),
    num(o, 'fileSize', 0),
    o.version !== undefined ? str(o, 'version') : str(o, 'checksum'),
    num(o, 'order', 0),
    num(o, 'imageDuration', DEFAULT_IMAGE_SECONDS),
  );
}

export { str as jsonString, num as jsonNumber };
