/**
 * Reports to the backend, once a sync settles, that every item behind this screen's playlist
 * URLs is now on local storage.
 *
 * Ported from signage/playlist/PlaylistReadyReporter.java.
 *
 * Called after each sync completes. Nearly every call does nothing: it returns before touching
 * the network unless the content set has actually changed since the server last confirmed one,
 * so a screen sitting on settled content is silent no matter how often it syncs.
 *
 * A failed report is simply not recorded, so the next completed sync tries again. That is what
 * makes a screen which finished downloading while offline report as soon as it is back, with no
 * retry timer of its own.
 */
import { type FetchLike } from '../../loginApi.ts';
import { type ContentSchedule, playlistBackedFiles } from '../model/contentSchedule.ts';
import { isPlaylist, isPpt, isWeb, localFileName } from '../model/mediaFile.ts';
import { reportContentReady } from '../status/contentStatusApi.ts';
import { type LocalStorageManager } from '../storage/localStorageManager.ts';
import { type KeyValueStore, getNumber, setNumber } from './keyValueStore.ts';
import { fingerprint, mark, shouldReport } from './playlistReadiness.ts';

export const READY_NAMESPACE = 'playlist_ready';
const KEY_CONFIRMED = 'confirmed_fingerprint';
const KEY_LAST_TRY = 'last_attempt_at';

/**
 * Shortest gap between two attempts at the same content set. Only a failing report can repeat at
 * all -- a confirmed one is recorded and never sent again -- so this exists to keep the
 * download-retry loop, which syncs on a backoff while items are missing, from turning into a
 * request every few seconds the moment the last item lands.
 */
export const MIN_RETRY_GAP_MS = 60_000;

export interface ReportOptions {
  /**
   * The schedule carried "content_updated", so the server is waiting for confirmation and will
   * not lower the flag until it arrives.
   */
  readonly serverAnnounced?: boolean;
  readonly now?: number;
  readonly log?: (msg: string) => void;
}

/** What the reporter decided, so a caller (or a test) can see why nothing was sent. */
export type ReportOutcome =
  | 'no-playlists'
  | 'incomplete'
  | 'already-confirmed'
  | 'rate-limited'
  | 'reported'
  | 'failed';

export async function reportIfReady(
  store: KeyValueStore,
  sessionId: string | null | undefined,
  schedule: ContentSchedule | null | undefined,
  storage: LocalStorageManager,
  doFetch: FetchLike,
  options: ReportOptions = {},
): Promise<ReportOutcome> {
  if (schedule === null || schedule === undefined) return 'no-playlists';
  const log = options.log ?? ((m: string) => console.error('[PlaylistReady]', m));
  const now = options.now ?? Date.now();

  const items = playlistBackedFiles(schedule);
  if (items.length === 0) return 'no-playlists'; // no playlists on this screen

  // "Ready" means ready offline, so every item has to be a real file on disk. An item being
  // streamed because storage ran short is not ready, and neither is one still downloading.
  const names: string[] = [];
  let missing = 0;
  for (const f of items) {
    if (f.url === '') continue;
    // Every item identifies the content set, including ones that are streamed.
    names.push(localFileName(f));
    // A YouTube link, a raw deck or a nested playlist URL is never written to disk -- the sync
    // loop skips all three. Waiting for one to appear locally would leave the screen unable to
    // report for as long as the item is in the playlist, so judge readiness only on the items
    // that are actually downloaded.
    if (isWeb(f) || isPpt(f) || isPlaylist(f)) continue;
    if (!(await storage.isDownloaded(f))) missing++;
  }
  if (names.length === 0) return 'no-playlists';

  // Tied to the screen, not just the content: this record outlives a sign-out, so a device
  // re-activated as another screen must not inherit the previous one's confirmation.
  const current = mark(sessionId, fingerprint(names));
  const confirmed = (await store.get(KEY_CONFIRMED)) ?? '';

  if (!shouldReport(current, confirmed, missing === 0, options.serverAnnounced === true)) {
    if (missing > 0) {
      log(`Not reporting yet: ${missing} of ${names.length} playlist item(s) still missing`);
      return 'incomplete';
    }
    return 'already-confirmed';
  }

  const lastTry = await getNumber(store, KEY_LAST_TRY);
  if (now - lastTry < MIN_RETRY_GAP_MS) return 'rate-limited';
  await setNumber(store, KEY_LAST_TRY, now);

  log(
    `All ${names.length} playlist item(s) local -> telling the backend` +
      (options.serverAnnounced === true ? ' (server asked)' : ''),
  );

  if (!(await reportContentReady(sessionId, doFetch))) {
    // Left unrecorded on purpose: the next completed sync reports again.
    log('Report failed; will try again after the next sync');
    return 'failed';
  }
  await store.set(KEY_CONFIRMED, current);
  log(`Backend confirmed content status for ${current}`);
  return 'reported';
}
