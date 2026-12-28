/**
 * Remembers the manifest behind each playlist URL.
 *
 * Ported from signage/playlist/PlaylistManifestStore.java.
 *
 * This is what makes a playlist survive a restart with no internet. The schedule stored at login
 * only says "play the playlist at /play/fybjvut924v3"; the list of items inside it lives behind
 * a second request. Without a cache, a screen that reboots offline would know it is meant to be
 * playing a playlist but not what is in it -- and would show the offline screen even though
 * every item was already downloaded and sitting on disk.
 *
 * So the manifest is written here as soon as it is fetched, and the schedule parser expands
 * playlists from this cache rather than from the network, which means playback never waits on a
 * request that may not succeed.
 *
 * Keys are derived with the Java string hash so a cache written by either platform is read the
 * same way; entries are a few hundred bytes of JSON each.
 */
import { javaHashCode, javaToHexString } from '../javaCompat.ts';
import {
  type ManifestSource,
  type PlaylistManifest,
  parseManifest,
} from './playlistManifest.ts';
import { type KeyValueStore, getNumber, setNumber } from './keyValueStore.ts';

export const MANIFEST_NAMESPACE = 'playlist_manifests';

function key(playUrl: string): string {
  return 'm_' + javaToHexString(javaHashCode(playUrl));
}

export class PlaylistManifestStore {
  private readonly store: KeyValueStore;
  /**
   * Manifests already read this run. ContentSchedule's parser is synchronous -- it takes a
   * ManifestSource that returns a value, not a promise -- so the bodies have to be in hand
   * before parsing. prime() fills this; source() then serves it without touching storage.
   */
  private cache = new Map<string, string>();

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  /** The raw manifest body last stored for this playlist URL, or "" when none is held. */
  async rawJson(playUrl: string | null | undefined): Promise<string> {
    if (playUrl === null || playUrl === undefined || playUrl === '') return '';
    const cached = this.cache.get(playUrl);
    if (cached !== undefined) return cached;
    const raw = (await this.store.get(key(playUrl))) ?? '';
    this.cache.set(playUrl, raw);
    return raw;
  }

  /** The parsed manifest for this playlist URL, or null when nothing usable is cached. */
  async get(playUrl: string): Promise<PlaylistManifest | null> {
    const raw = await this.rawJson(playUrl);
    return raw === '' ? null : parseManifest(raw);
  }

  async has(playUrl: string): Promise<boolean> {
    return (await this.rawJson(playUrl)) !== '';
  }

  /** When this playlist was last asked about, as epoch ms; 0 when never. */
  async lastCheckedAt(playUrl: string | null | undefined): Promise<number> {
    if (playUrl === null || playUrl === undefined || playUrl === '') return 0;
    return getNumber(this.store, key(playUrl) + '_at');
  }

  /**
   * Records that the server was asked about this playlist, whatever the answer was.
   *
   * Kept separate from the manifest body: a check that found no change still counts as a check,
   * and should postpone the next routine one just as much as a check that found one.
   */
  async markChecked(playUrl: string | null | undefined, whenMs: number): Promise<void> {
    if (playUrl === null || playUrl === undefined || playUrl === '') return;
    await setNumber(this.store, key(playUrl) + '_at', whenMs);
  }

  /**
   * Stores a manifest body.
   *
   * Returns true when this actually changed what was held, so the caller can tell whether the
   * schedule needs rebuilding or whether the fetch merely confirmed what it already had.
   */
  async put(playUrl: string | null | undefined, rawJson: string | null | undefined): Promise<boolean> {
    if (playUrl === null || playUrl === undefined || playUrl === '') return false;
    if (rawJson === null || rawJson === undefined || rawJson.trim() === '') return false;

    const existing = await this.rawJson(playUrl);
    if (existing === rawJson) return false;

    await this.store.set(key(playUrl), rawJson);
    this.cache.set(playUrl, rawJson);
    return true;
  }

  /** Read the given playlists' bodies into memory so source() can serve them synchronously. */
  async prime(playUrls: Iterable<string>): Promise<void> {
    for (const url of playUrls) await this.rawJson(url);
  }

  /**
   * A synchronous view for the schedule parser. Only returns what prime() (or an earlier read)
   * has already loaded -- a URL never primed resolves to null, exactly as an uncached playlist
   * does on Android.
   */
  source(): ManifestSource {
    return (playUrl: string) => {
      const raw = this.cache.get(playUrl);
      return raw === undefined || raw === '' ? null : parseManifest(raw);
    };
  }
}
