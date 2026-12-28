/**
 * Fetches the manifest behind every playlist URL in a schedule and caches it locally.
 *
 * Ported from signage/playlist/PlaylistResolver.java.
 *
 * Runs before a sync. The schedule says which playlists a screen should play, but not what is
 * inside them, so until the manifests are in hand there is nothing to download. Once they are
 * cached, the schedule parser expands each playlist into ordinary media items and the existing
 * download / validate / play path handles them with no special casing.
 *
 * Failure is not treated as an error. A screen that is offline simply keeps the manifests it
 * already had, which is what lets a playlist keep playing through an outage. The result reports
 * only whether anything CHANGED, so the caller can skip rebuilding the schedule when the fetch
 * merely confirmed what was already cached -- the common case on every reconnect.
 *
 * Android runs this on an executor and posts back to the main looper. Here it is simply an async
 * function: the JS runtime has one thread and awaiting does not block the UI.
 */
import { isPlaylistUrl, manifestUrl, parseManifest } from './playlistManifest.ts';
import { PlaylistManifestStore } from './playlistManifestStore.ts';

/** Just enough of fetch() to ask for a manifest, so tests need no network. */
export type GetText = (url: string) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * How long a playlist is trusted without re-asking, when the server has not said anything.
 *
 * The backend announces playlist edits with "content_updated", and that is what normally brings
 * a change down. This interval is only the backstop for a message that never arrives -- a
 * reconnect at the wrong moment, a dropped notification -- so a screen cannot sit on stale
 * content indefinitely. It also keeps a download-retry loop from refetching every manifest on
 * every pass while a connection is poor.
 */
export const RECHECK_INTERVAL_MS = 10 * 60_000;

export interface ResolveOptions {
  /** Act on a "content_updated" announcement: re-ask about every playlist regardless of age. */
  readonly force?: boolean;
  readonly now?: number;
  readonly log?: (msg: string) => void;
}

/**
 * Every distinct playlist URL mentioned in a schedule document.
 *
 * Reads the raw JSON rather than a parsed schedule on purpose: a playlist with no cached
 * manifest yet expands to no media items, so by the time the schedule is parsed the URL that
 * needs fetching has already been dropped. The raw document always still has it.
 */
export function playlistUrlsIn(scheduleJson: string | null | undefined): string[] {
  const urls = new Set<string>();
  const collect = (arr: unknown): void => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (typeof entry !== 'object' || entry === null) continue;
      const url = (entry as Record<string, unknown>).url;
      if (typeof url === 'string' && isPlaylistUrl(url)) urls.add(url);
    }
  };

  try {
    const trimmed = typeof scheduleJson === 'string' ? scheduleJson.trim() : '';
    if (trimmed.startsWith('[')) {
      collect(JSON.parse(trimmed));
    } else if (trimmed.startsWith('{')) {
      const root = JSON.parse(trimmed) as Record<string, unknown>;
      collect(root.data);
      collect(root.futured_sessions);
      collect(root.playlists);
    }
  } catch {
    // A schedule we cannot scan yields no playlists, which is the same as having none.
  }
  return [...urls];
}

/**
 * Resolves every playlist referenced by `scheduleJson`.
 *
 * Always resolves, including when there is nothing to do or the device is offline, so the caller
 * can rely on it to continue the sync. True means at least one manifest was new or different and
 * the schedule should be re-parsed.
 */
export async function resolvePlaylists(
  store: PlaylistManifestStore,
  scheduleJson: string | null | undefined,
  getText: GetText,
  options: ResolveOptions = {},
): Promise<boolean> {
  const log = options.log ?? ((m: string) => console.error('[PlaylistResolver]', m));
  const now = options.now ?? Date.now();
  let changed = false;

  try {
    const urls = playlistUrlsIn(scheduleJson);
    for (const url of urls) {
      // A playlist keeps its URL when its contents are edited, so the schedule alone can never
      // reveal that an item was added, removed, reordered or retimed. "content_updated" is the
      // server saying so, and it is always acted on. Without it, re-ask only occasionally --
      // and always when the playlist has never been fetched, or nothing could play at all.
      const mustAsk =
        options.force === true ||
        !(await store.has(url)) ||
        now - (await store.lastCheckedAt(url)) >= RECHECK_INTERVAL_MS;
      if (!mustAsk) continue;

      const updated = await fetchInto(store, url, getText, log);
      await store.markChecked(url, now);
      if (updated) changed = true;
    }
    // Whatever happened above, the parser needs every referenced body in memory -- including
    // the ones no request was made for.
    await store.prime(urls);
  } catch (e) {
    // A resolver failure must never stop a sync: the screen falls back to whatever manifests it
    // already holds, which is exactly the offline behaviour.
    log(`Playlist resolve failed safely: ${e instanceof Error ? e.message : String(e)}`);
  }
  return changed;
}

/** Downloads one manifest and stores it. True when the stored manifest changed as a result. */
async function fetchInto(
  store: PlaylistManifestStore,
  playUrl: string,
  getText: GetText,
  log: (msg: string) => void,
): Promise<boolean> {
  const url = manifestUrl(playUrl);
  try {
    const response = await getText(url);
    if (response.status < 200 || response.status >= 300) {
      log(`Manifest fetch failed (${response.status}): ${url}`);
      return false;
    }
    const body = await response.text();

    // Only store something that actually parses as a manifest. The endpoint answers 200 with an
    // HTML page when "json=1" is missing or the code is unknown, and caching that would replace
    // a good playlist with one that can never expand.
    const parsed = parseManifest(body);
    if (parsed === null) {
      log(`Manifest response was not a manifest: ${url}`);
      return false;
    }

    const changed = await store.put(playUrl, body);
    log(
      `Manifest ${changed ? 'updated' : 'unchanged'} ` +
        `(${parsed.items.length} item(s), version ${parsed.version}): ${playUrl}`,
    );
    return changed;
  } catch (e) {
    // Offline, DNS failure, timeout: keep what we have.
    log(`Manifest unreachable, keeping cached copy: ${url} (${e instanceof Error ? e.message : String(e)})`);
    return false;
  }
}
