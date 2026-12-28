/**
 * The getMQTTscreens call: fetches this screen's schedule and reports the screen as online.
 *
 * Ported from Services/ApiDataSync.MQTTAPicall and its response listener.
 *
 * The reply has to be read in a particular ORDER, and that order is the whole point of this
 * module. Both the revoked and the no-content replies arrive as HTTP 200 WITHOUT a "status"
 * key. Android read "status" first, threw on those replies, and swallowed the exception -- which
 * is why a deleted screen carried on playing yesterday's content forever, and why a screen whose
 * content had been removed went on showing it. Those two checks therefore come first here, and
 * the ordering is pinned by tests.
 */
import { CURRENT, type EnvironmentConfig } from '../../config.ts';
import { type FetchLike, extractJson } from '../../loginApi.ts';
import {
  bundleSchedule,
  preservePptSlides,
  storedDataArray,
  storedFuturedSessions,
} from '../model/contentSchedule.ts';
import { announcedInSchedule } from '../playlist/contentUpdate.ts';
import { revoked, revokedReason } from './activationCheck.ts';
import { announcedIn as noContentAnnouncedIn, reason as noContentReason } from './emptySchedule.ts';

export type ScheduleRefresh =
  /** The screen was deleted in the portal: sign out locally. */
  | { readonly kind: 'revoked'; readonly reason: string }
  /** The screen is fine but has nothing scheduled: blank it, stay signed in. */
  | { readonly kind: 'no-content'; readonly reason: string; readonly scheduleJson: string }
  | {
      readonly kind: 'schedule';
      /** Ready to store: slides preserved and futured sessions merged. */
      readonly scheduleJson: string;
      readonly mqttUrl: string;
      /** The server says a playlist's ITEMS were edited, which leaves the schedule identical. */
      readonly contentUpdated: boolean;
    }
  /** Offline, a timeout, an error page: say nothing and keep playing. */
  | { readonly kind: 'failed'; readonly reason: string };

export interface RefreshParams {
  readonly sessionId: string;
  /** "HH:mm" in the screen's own local time, as Android sends it. */
  readonly time: string;
  readonly deviceName?: string;
  readonly availableMem?: number;
  readonly totalMem?: number;
  /** Whatever is in storage now, so slides and futured sessions survive this reply. */
  readonly storedScheduleJson: string;
}

function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

/** "HH:mm" in local time. */
export function clockTime(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Decide what a reply means. Separated from the request so it can be tested on its own. */
export function interpretScheduleResponse(
  body: string,
  storedScheduleJson: string,
): ScheduleRefresh {
  const json = extractJson(body);
  if (json === null) {
    // An error page or an unparseable reply says nothing about this screen. Keep playing.
    return { kind: 'failed', reason: 'unreadable response' };
  }

  // FIRST, before anything reaches for "status" -- see the note at the top of this file.
  if (revoked(json)) return { kind: 'revoked', reason: revokedReason(json) };

  if (noContentAnnouncedIn(json)) {
    // Clear the regular sessions but KEEP any date-pinned ones. This reply does not mention
    // futured_sessions at all, and the standing rule is that silence about them changes
    // nothing -- a screen holding a session for a future date must not have it cancelled by a
    // quiet week.
    return {
      kind: 'no-content',
      reason: noContentReason(json),
      scheduleJson: bundleSchedule('[]', storedFuturedSessions(storedScheduleJson)),
    };
  }

  if (String(json.status ?? '') !== '1') {
    return { kind: 'failed', reason: `status ${String(json.status ?? '')}` };
  }

  const data = Array.isArray(json.data) ? json.data : [];
  // This endpoint can return a PowerPoint deck without its slides (as type "unknown format"),
  // which would otherwise wipe out slides we already hold and leave the screen empty.
  const scheduleJson = preservePptSlides(data, storedDataArray(storedScheduleJson));

  // Only a response that actually CARRIES the key may change the futured sessions; otherwise a
  // routine refresh would cancel a session the screen is holding for a future date.
  const futured = Array.isArray(json.futured_sessions)
    ? json.futured_sessions
    : storedFuturedSessions(storedScheduleJson);

  return {
    kind: 'schedule',
    scheduleJson: bundleSchedule(scheduleJson, futured),
    mqttUrl: typeof json.MQTT_URL === 'string' ? json.MQTT_URL : '',
    // A playlist keeps the same URL when its items are edited, so no amount of comparing
    // schedules can reveal that one changed. This flag is the server saying so.
    contentUpdated: announcedInSchedule(json),
  };
}

/** Ask the server for this screen's schedule. Never throws. */
export async function fetchSchedule(
  params: RefreshParams,
  doFetch: FetchLike,
  env: EnvironmentConfig = CURRENT,
): Promise<ScheduleRefresh> {
  try {
    const response = await doFetch(env.baseUrl + 'getMQTTscreens', {
      method: 'POST',
      headers: FORM_HEADERS,
      body: formBody({
        userid: params.sessionId,
        time: params.time,
        deviceName: params.deviceName ?? '',
        availableMem: String(params.availableMem ?? 0),
        totalMem: String(params.totalMem ?? 0),
        // Reporting the screen as online is a side effect of this same call.
        mystatus: '1',
      }),
    });
    return interpretScheduleResponse(await response.text(), params.storedScheduleJson);
  } catch (e) {
    return { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
  }
}
