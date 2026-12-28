/**
 * The contents of a backend playlist, as served by a "/play/<code>" URL.
 *
 * Ported from PlaylistManifest.java.
 *
 * A playlist URL is not a media file. Opened in a browser it serves a self-contained HTML
 * player page; opened with "?json=1" it serves the manifest parsed here.
 *
 * The app deliberately uses the JSON form rather than loading the HTML page in a WebView.
 * The HTML page streams from the server, which would mean a screen shows nothing after an
 * offline restart -- the opposite of how every other content type behaves. Taking the
 * manifest instead lets each item be downloaded, validated and played by the normal engine,
 * so a playlist survives a power cut exactly like a single image or video does.
 */

/** One entry in a playlist. */
export interface ManifestItem {
  readonly kind: string;        // "image" | "video"
  readonly url: string;         // direct, downloadable media url
  readonly name: string;        // backend label; diagnostics only
  readonly durationSec: number; // <= 0 means "use the playlist default"
}

export interface PlaylistManifest {
  readonly name: string;
  readonly version: string;
  readonly defaultSlideSec: number;
  readonly items: readonly ManifestItem[];
}

/**
 * Where expanded playlist contents are looked up.
 *
 * Kept as a function type so schedule parsing depends on "something that can hand me a
 * manifest" rather than on device storage. Tests supply their own.
 */
export type ManifestSource = (playUrl: string) => PlaylistManifest | null;

export function isManifestEmpty(m: PlaylistManifest | null): boolean {
  return m === null || m.items.length === 0;
}

/**
 * True when `url` points at a playlist rather than at a media file.
 *
 * Matching is on the URL path, NOT on the slot's "type" field, because the backend does not
 * describe these consistently: the same playlist arrives as "type":"image" in a regular
 * session and as "type":"url" in a special session. Trusting "type" would download the HTML
 * page and save it as a .jpg in the first case, and render it in a WebView in the second.
 * The "/play/" path segment is the one dependable signal.
 */
export function isPlaylistUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string' || url === '') return false;
  let u = url.toLowerCase();
  const q = u.indexOf('?');
  if (q >= 0) u = u.slice(0, q);
  return u.includes('/play/');
}

/** The JSON form of a playlist URL: the same address with json=1 added. */
export function manifestUrl(playUrl: string | null | undefined): string {
  if (typeof playUrl !== 'string' || playUrl === '') return '';
  if (playUrl.includes('json=1')) return playUrl;
  return playUrl + (playUrl.indexOf('?') >= 0 ? '&' : '?') + 'json=1';
}

/**
 * Parses a manifest document. Returns null when the body is not a usable manifest, so the
 * caller can tell "fetched nothing" apart from "fetched an empty playlist".
 *
 * The endpoint answers with Content-Type: text/html even for the JSON form, so the content
 * type is never consulted -- only the body's own shape.
 */
export function parseManifest(json: string | null | undefined): PlaylistManifest | null {
  try {
    const trimmed = typeof json === 'string' ? json.trim() : '';
    if (!trimmed.startsWith('{')) return null;

    const root: unknown = JSON.parse(trimmed);
    if (typeof root !== 'object' || root === null) return null;
    const r = root as Record<string, unknown>;

    const arr = r.items;
    if (!Array.isArray(arr)) return null;

    const items: ManifestItem[] = [];
    for (const raw of arr) {
      if (typeof raw !== 'object' || raw === null) continue;
      const o = raw as Record<string, unknown>;
      const url = typeof o.url === 'string' ? o.url : '';
      if (url === '') continue;
      items.push({
        kind: typeof o.kind === 'string' ? o.kind : '',
        url,
        name: typeof o.name === 'string' ? o.name : '',
        durationSec: typeof o.dur === 'number' ? o.dur : 0,
      });
    }

    return {
      name: typeof r.name === 'string' ? r.name : '',
      version: typeof r.version === 'string' ? r.version : '',
      defaultSlideSec: typeof r.slide === 'number' ? r.slide : 0,
      items,
    };
  } catch {
    return null;
  }
}
