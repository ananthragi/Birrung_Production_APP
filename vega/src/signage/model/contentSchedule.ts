/**
 * The full content assigned to a screen. Ported from ContentSchedule.java.
 *
 * Parses the new backend contract and also adapts the current legacy "data" slot array, so
 * this works before and after any backend upgrade.
 */

import { type MediaFile, mediaFileFromJson, jsonNumber, jsonString } from './mediaFile.ts';
import {
  type Playlist, makePlaylist, playlistFromJson, appliesNow, isFullDay, isFutured,
  isRestricted, isPlaylistBacked, nowSeconds, today as todayStr, yesterday as yesterdayStr,
  dayBefore,
} from './playlist.ts';
import { parseWeekDays } from './weekDays.ts';
import {
  type ManifestSource, isPlaylistUrl, isManifestEmpty,
} from '../playlist/playlistManifest.ts';
import { javaHashCode, javaToHexString } from '../javaCompat.ts';

export interface ContentSchedule {
  readonly companyName: string;
  readonly timezone: string;
  readonly mqttUrl: string;
  readonly playlists: readonly Playlist[];
}

/**
 * The playlist that should be on screen at a stated moment, with the previous day supplied so
 * a session running past midnight is judged against the date it started on.
 *
 * Order, most specific first:
 *   1. a futured session -- it replaces the day's normal programme while it is on;
 *   2. a timed session confined to dates or weekdays;
 *   3. an undated timed session;
 *   4. a full-day session confined to dates or weekdays;
 *   5. an undated full-day ("forever") session;
 *   6. an explicit default, if the backend marks one.
 *
 * The timed-beats-full-day rule is what makes sessions actually switch instead of the forever
 * slot always winning. Dates and weekdays add a second axis underneath it: between two
 * sessions that are otherwise equally specific, the one confined to particular dates, or to
 * the weekdays the operator ticked, was configured for today deliberately, so it wins.
 *
 * Returns null outside every configured session, with no full-day slot and no default: the
 * caller then shows the "No content configured at this time" screen.
 */
export function getActivePlaylistAt(
  schedule: ContentSchedule, now: number, today: string, yesterday?: string,
): Playlist | null {
  const prev = yesterday ?? dayBefore(today);

  let futured: Playlist | null = null;
  let datedTimed: Playlist | null = null;
  let undatedTimed: Playlist | null = null;
  let datedFullDay: Playlist | null = null;
  let undatedFullDay: Playlist | null = null;
  let def: Playlist | null = null;

  for (const p of schedule.playlists) {
    if (p.isDefault) { if (def === null) def = p; continue; }
    // A session confined to dates or to particular weekdays only exists on those days; on
    // every other day it is invisible and the rest of the schedule runs untouched.
    if (!appliesNow(p, today, prev, now)) continue;

    if (isFutured(p)) {
      if (futured === null) futured = p;
    } else if (isFullDay(p)) {
      if (isRestricted(p)) { if (datedFullDay === null) datedFullDay = p; }
      else if (undatedFullDay === null) undatedFullDay = p;
    } else {
      if (isRestricted(p)) { if (datedTimed === null) datedTimed = p; }
      else if (undatedTimed === null) undatedTimed = p;
    }
  }

  // Outside a futured session's own hours nothing is held back, so once its window ends the
  // regular sessions resume by themselves with no switch-back step.
  return futured ?? datedTimed ?? undatedTimed ?? datedFullDay ?? undatedFullDay ?? def ?? null;
}

/** Active playlist for the current time on the device clock. */
export function getActivePlaylist(schedule: ContentSchedule): Playlist | null {
  return getActivePlaylistAt(schedule, nowSeconds(), todayStr(), yesterdayStr());
}

/** True when the schedule has content but NONE is scheduled for the current time. */
export function isOutsideSession(schedule: ContentSchedule): boolean {
  return schedule.playlists.length > 0 && getActivePlaylist(schedule) === null;
}

/**
 * Every media item that came from a backend playlist URL. The screen tells the backend when
 * playlist content is fully downloaded, so this is the set that question is about. Items
 * written directly into the schedule are covered by the ordinary storage report instead.
 */
export function playlistBackedFiles(schedule: ContentSchedule): MediaFile[] {
  const out: MediaFile[] = [];
  for (const p of schedule.playlists) if (isPlaylistBacked(p)) out.push(...p.files);
  return out;
}

export function allFiles(schedule: ContentSchedule): MediaFile[] {
  const all: MediaFile[] = [];
  for (const p of schedule.playlists) all.push(...p.files);
  return all;
}

/** A remote URL from the active playlist, used to measure real internet throughput. */
export function getActiveContentUrl(schedule: ContentSchedule): string | null {
  const p = getActivePlaylist(schedule);
  if (p !== null && p.files.length > 0) return p.files[0].url;
  return null;
}

// ---------------------------------------------------------------------------------------

/**
 * A PowerPoint slot, by any of the ways the backend can express it: the pre-rendered slide
 * array, a ppt/pptx type, or a deck URL. Matching only type=="ppt" missed real .pptx decks,
 * which then fell through to the normal file path and were handed to the image loader.
 */
function isPptSlot(s: Record<string, unknown>): boolean {
  if (Array.isArray(s.pptData)) return true;
  const t = jsonString(s, 'type').toLowerCase();
  if (t === 'ppt' || t === 'pptx') return true;
  let u = jsonString(s, 'url').toLowerCase();
  const q = u.indexOf('?');
  if (q >= 0) u = u.slice(0, q);
  return u.endsWith('.ppt') || u.endsWith('.pptx');
}

/**
 * Turns the backend's "pptData" array into one image item per slide, ordered by slide number
 * and each showing for its own "duration" seconds.
 */
function expandPptSlides(slot: Record<string, unknown>, idBase: string): MediaFile[] {
  const arr = slot.pptData;
  if (!Array.isArray(arr)) return [];
  const slides: MediaFile[] = [];

  for (let j = 0; j < arr.length; j++) {
    const raw = arr[j];
    if (typeof raw !== 'object' || raw === null) continue;
    const sl = raw as Record<string, unknown>;
    const url = jsonString(sl, 'url');
    if (url === '') continue;

    const slideNo = jsonNumber(sl, 'slide', j + 1);
    slides.push(mediaFileFromJson({
      // Slide URLs live under a per-deck hash directory, so replacing the deck produces new
      // URLs -> new ids -> new local filenames -> automatic re-download, with the old slides
      // evicted as unreferenced.
      id: idBase + '_s' + slideNo,
      type: 'image',                       // every slide is a pre-rendered PNG
      url,
      fileSize: jsonNumber(sl, 'fileSize', 0),
      order: slideNo,
      imageDuration: jsonNumber(sl, 'duration', 0),   // 0 -> MediaFile's default
      // Deliberately NO "version": the local filename is built from id + URL fingerprint, and
      // the two endpoints do not agree on the slot's version field. That made the SAME slide
      // map to two different filenames, so content downloaded under one name was invisible
      // under the other and each sync evicted what the previous one fetched.
    }));
  }

  // Play in slide order regardless of the order the array arrives in.
  slides.sort((a, b) => a.order - b.order);
  return slides;
}

/**
 * Turns a playlist slot into one media item per entry in its cached manifest.
 *
 * Item ids are built from the PLAYLIST URL and the ITEM URL -- never from either one's
 * position. Two separate things depend on this.
 *
 * The backend routinely points several sessions at the same playlist. Deriving ids from the
 * slot index would give the same file several different local names, so it would be
 * downloaded several times and occupy several times the storage budget.
 *
 * Within a playlist, an id taken from the item's position would change for every item after
 * one that was inserted or removed. Adding a single item near the front of a long playlist
 * would then rename -- and so re-download -- everything following it, on every screen, for
 * content already sitting on disk. Keying on the item URL means an edit costs exactly the
 * items that actually changed. Playback order still follows the manifest, carried in "order".
 */
function expandPlaylist(slot: Record<string, unknown>, store: ManifestSource | null): MediaFile[] {
  if (store === null) return [];
  const playUrl = jsonString(slot, 'url');
  const manifest = store(playUrl);
  if (isManifestEmpty(manifest)) return [];

  const base = 'pl' + javaToHexString(javaHashCode(playUrl));
  const items: MediaFile[] = [];
  let order = 0;
  for (const it of manifest!.items) {
    if (it.url === '') continue;
    order++;
    // Per-item duration, falling back to the playlist's own default and then to MediaFile's.
    // Only images honour it; a video always plays to its natural end.
    const dur = it.durationSec > 0 ? it.durationSec : manifest!.defaultSlideSec;
    items.push(mediaFileFromJson({
      id: base + '_' + javaToHexString(javaHashCode(it.url)),
      type: it.kind,
      url: it.url,
      order,
      // The manifest states no byte size, so downloads are verified by decoding the file
      // rather than by comparing lengths.
      fileSize: 0,
      imageDuration: dur,
    }));
  }
  return items;
}

/** Turn each legacy time slot into a playlist so it still plays locally. */
function adaptLegacySlots(
  data: readonly unknown[], store: ManifestSource | null, idPrefix: string, futured: boolean,
): Playlist[] {
  const out: Playlist[] = [];
  for (let i = 0; i < data.length; i++) {
    const raw = data[i];
    if (typeof raw !== 'object' || raw === null) continue;
    const s = raw as Record<string, unknown>;

    const slotId = idPrefix + i;
    const fromDate = jsonString(s, 'fromDate');
    const toDate = jsonString(s, 'toDate');
    // "Plays on" -- the weekdays the operator ticked. Absent on sessions configured before
    // that feature existed, which parse to "every day".
    const weekDayMask = parseWeekDays(s);
    const startTime = jsonString(s, 'startTime', '00:00') || '00:00';
    const endTime = jsonString(s, 'endTime', '24:00') || '24:00';

    // A backend playlist: one URL standing for an ordered set of items. Expanded here into
    // ordinary media items so everything downstream -- downloading, validating, storage
    // accounting, offline fallback, playback -- needs no knowledge of playlists.
    if (isPlaylistUrl(jsonString(s, 'url'))) {
      const items = expandPlaylist(s, store);
      // No manifest cached yet. Drop the session rather than inventing a file: the resolver
      // fetches the manifest before the next sync and the session reappears fully formed.
      // Keeping a placeholder would hand the downloader an HTML page to save as a .jpg.
      if (items.length === 0) continue;
      out.push(makePlaylist({
        id: slotId, name: slotId, startTime, endTime, files: items,
        fromDate, toDate, futured, playlistUrl: jsonString(s, 'url'), weekDayMask,
      }));
      continue;
    }

    // A PowerPoint slot carries no renderable file of its own: the backend has already
    // converted the deck into one PNG per slide under "pptData".
    if (isPptSlot(s)) {
      // Ordinary slots keep the historic "ppt<i>_s<n>" ids so slides already on disk stay
      // addressable and are not fetched a second time.
      const pptBase = idPrefix === 'slot' ? `ppt${i}` : `ppt${idPrefix}${i}`;
      const slides = expandPptSlides(s, pptBase);
      // No slides means nothing we can show. Skip the slot rather than downloading the .ppt
      // itself, which the player cannot render.
      if (slides.length === 0) continue;
      out.push(makePlaylist({
        id: slotId, name: slotId, startTime, endTime, files: slides,
        fromDate, toDate, futured, weekDayMask,
      }));
      continue;
    }

    const file = mediaFileFromJson({
      id: slotId,
      type: jsonString(s, 'type'),
      url: jsonString(s, 'url'),
      order: 1,
      // Carry the backend's fileSize through so a download can be verified complete
      // (reject/resume truncated files) and storage pre-checked before downloading.
      fileSize: jsonNumber(s, 'fileSize', 0),
      // Version/checksum if provided (changes the local filename -> re-download).
      version: s.version !== undefined ? jsonString(s, 'version') : jsonString(s, 'checksum'),
    });

    out.push(makePlaylist({
      id: slotId, name: slotId, startTime, endTime, files: [file],
      fromDate, toDate, futured, weekDayMask,
    }));
  }
  return out;
}

/**
 * Parses a schedule, expanding any backend playlist ("/play/...") into its items using
 * manifests already held in `store`.
 *
 * Expansion reads only the local cache and never the network, so this stays synchronous and
 * works with no connection -- a screen that reboots offline rebuilds exactly the playlist it
 * was playing before.
 */
export function parseSchedule(
  json: string | null | undefined,
  fallbackCompany: string,
  fallbackMqtt: string,
  store: ManifestSource | null = null,
): ContentSchedule {
  const playlists: Playlist[] = [];
  let company = fallbackCompany;
  let tz = '';
  let mqtt = fallbackMqtt;

  try {
    const trimmed = typeof json === 'string' ? json.trim() : '';

    if (trimmed.startsWith('{')) {
      // New contract: { companyName, timezone, mqttUrl, playlists:[...] }
      const root = JSON.parse(trimmed) as Record<string, unknown>;
      company = jsonString(root, 'companyName', fallbackCompany) || fallbackCompany;
      tz = jsonString(root, 'timezone');
      mqtt = jsonString(root, 'mqttUrl') || jsonString(root, 'MQTT_URL') || fallbackMqtt;

      const pls = root.playlists;
      if (Array.isArray(pls)) {
        for (const p of pls) {
          if (typeof p === 'object' && p !== null) playlists.push(playlistFromJson(p as Record<string, unknown>));
        }
      } else if (Array.isArray(root.data)) {
        playlists.push(...adaptLegacySlots(root.data, store, 'slot', false));
      }

      // Special one-off sessions pinned to calendar dates. They are ordinary playlists
      // carrying a date range, so everything downstream treats them like any other session.
      if (Array.isArray(root.futured_sessions)) {
        playlists.push(...adaptLegacySlots(root.futured_sessions, store, 'special', true));
      }
    } else if (trimmed.startsWith('[')) {
      // Legacy contract: [ { type, url, startTime, endTime }, ... ]
      const arr = JSON.parse(trimmed) as unknown[];
      playlists.push(...adaptLegacySlots(arr, store, 'slot', false));
    }
  } catch {
    // A malformed schedule yields an empty one rather than throwing: the player then shows
    // its offline/no-content screen instead of the app dying on a wall-mounted display.
  }

  return { companyName: company, timezone: tz, mqttUrl: mqtt, playlists };
}

// --------------------------- stored-schedule helpers ----------------------------------

/**
 * Builds the document stored under "schedule_json".
 *
 * Schedules used to be saved as the bare "data" array. Special sessions arrive in a second
 * array, so the stored form is now an object holding both. parseSchedule reads either, which
 * means a screen upgrading from an older build keeps playing from the array it already has
 * until its next refresh replaces it.
 */
export function bundleSchedule(
  dataArrayJson: string | null | undefined, futuredSessions: readonly unknown[] | null,
): string {
  try {
    const data = typeof dataArrayJson === 'string' ? dataArrayJson.trim() : '';
    const root: Record<string, unknown> = {
      data: JSON.parse(data.startsWith('[') ? data : '[]') as unknown[],
    };
    if (futuredSessions !== null) root.futured_sessions = futuredSessions;
    return JSON.stringify(root);
  } catch {
    return dataArrayJson == null ? '[]' : dataArrayJson;
  }
}

/**
 * The "data" array of a stored schedule, whichever form it was saved in.
 *
 * preservePptSlides compares against the previously stored schedule and ignores anything that
 * is not an array. Once schedules are stored as objects it would therefore silently stop
 * preserving slides and blank decks on every refresh, so callers unwrap the array with this.
 */
export function storedDataArray(storedJson: string | null | undefined): string {
  try {
    const t = typeof storedJson === 'string' ? storedJson.trim() : '';
    if (t.startsWith('[')) return t;
    if (t.startsWith('{')) {
      const data = (JSON.parse(t) as Record<string, unknown>).data;
      if (Array.isArray(data)) return JSON.stringify(data);
    }
  } catch { /* fall through */ }
  return '[]';
}

/**
 * The special sessions held in a stored schedule, or null when it has none.
 *
 * Used to carry special sessions across a refresh whose response does not mention them. A
 * missing key means the endpoint did not speak about special sessions, not that the screen
 * should forget the ones it was given at login -- taking it literally would quietly cancel a
 * Christmas message days before it was due. An explicitly empty array still clears them, so
 * the backend can genuinely remove one.
 */
export function storedFuturedSessions(storedJson: string | null | undefined): unknown[] | null {
  try {
    const t = typeof storedJson === 'string' ? storedJson.trim() : '';
    if (t.startsWith('{')) {
      const v = (JSON.parse(t) as Record<string, unknown>).futured_sessions;
      if (Array.isArray(v)) return v;
    }
  } catch { /* fall through */ }
  return null;
}

/**
 * Carries pre-rendered PPT slides across a schedule refresh.
 *
 * The login endpoint returns a deck as type "ppt" WITH its "pptData" slides, but the refresh
 * endpoint returns the same deck as type "unknown format" with no slides at all. Taking that
 * at face value would replace a working deck with nothing and blank the screen. So when a
 * refreshed slot points at a deck we already hold slides for, those slides are kept.
 *
 * Matching is on the exact deck URL, so a genuinely new or replaced deck (the filename
 * carries a timestamp) never inherits the old slides.
 */
export function preservePptSlides(
  incoming: readonly unknown[] | null, previousJson: string | null | undefined,
): string {
  try {
    if (incoming === null) return '[]';
    const prev = typeof previousJson === 'string' ? previousJson.trim() : '';
    if (!prev.startsWith('[')) return JSON.stringify(incoming);

    const old = JSON.parse(prev) as unknown[];
    const known = new Map<string, unknown[]>();
    for (const raw of old) {
      if (typeof raw !== 'object' || raw === null) continue;
      const o = raw as Record<string, unknown>;
      const slides = o.pptData;
      const url = jsonString(o, 'url');
      if (Array.isArray(slides) && slides.length > 0 && url !== '') known.set(url, slides);
    }
    if (known.size === 0) return JSON.stringify(incoming);

    for (const raw of incoming) {
      if (typeof raw !== 'object' || raw === null) continue;
      const n = raw as Record<string, unknown>;
      if (Array.isArray(n.pptData)) continue;              // already has slides
      const slides = known.get(jsonString(n, 'url'));
      if (slides === undefined) continue;                   // different deck
      if (!isPptSlot(n)) continue;                          // not a deck at all
      n.pptData = slides;
    }
    return JSON.stringify(incoming);
  } catch {
    return incoming === null ? '[]' : JSON.stringify(incoming);
  }
}
