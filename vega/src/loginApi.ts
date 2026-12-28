/**
 * Signing a screen in, and reading the backend's answer correctly.
 *
 * Ported from the Android app's ApiDataSync + EmptySchedule. The subtle part is not the
 * request, it is the reply: the server answers a failure with HTTP 200, so the status
 * code proves nothing and the body is the only truth.
 */

import type { EnvironmentConfig } from './config.ts';
import { bundleSchedule } from './signage/model/contentSchedule.ts';

export interface LoginSuccess {
  readonly ok: true;
  readonly code: string;
  /**
   * The code is valid but the screen has nothing scheduled. It still signs in -- the
   * operator configures content afterwards and the page picks it up. Treating this as a
   * failure is the bug that was fixed on Android in December.
   */
  readonly noContent: boolean;
  /**
   * The schedule the reply carried, already in the stored shape (data + futured_sessions).
   *
   * Android writes this to schedule_json before leaving the login screen. Keeping it matters
   * for exactly one case, and it is a case that happens: a screen activated on a flaky link
   * that loses the connection immediately afterwards. With the schedule stored it starts
   * playing from disk; without it the player opens with nothing and has to wait for a refresh
   * that may not come for hours.
   */
  readonly scheduleJson: string;
  /** The reply's MQTT_URL. Nothing on Vega subscribes to it; stored for parity and support. */
  readonly mqttUrl: string;
}

export interface LoginFailure {
  readonly ok: false;
  readonly message: string;
}

export type LoginResult = LoginSuccess | LoginFailure;

/** What the server says for a code it does not recognise; also our fallback wording. */
export const INVALID_CODE_MESSAGE =
  'Incorrect activation code. Please check your code or enter a different one';

export const OFFLINE_MESSAGE =
  'Could not reach the server. Check this screen’s internet connection and try again.';

/**
 * Whether a message means "this screen has no content configured" as opposed to any
 * other failure.
 *
 * The length guard is there because an error page is not a verdict: a gateway's HTML
 * could contain these words by coincidence and must not be read as a successful sign-in.
 */
export function saysNoPlay(text: unknown): boolean {
  if (typeof text !== 'string' || text === '') return false;
  const t = text.toLowerCase();
  if (t.length > 200) return false;
  return t.includes('no play') || t.includes('play not found');
}

/** Pulls the JSON object out of a body that may be wrapped in an HTML error page. */
export function extractJson(body: string): Record<string, unknown> | null {
  if (typeof body !== 'string') return null;
  const trimmed = body.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1));
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;   // unparseable -> a failure, never a success
  }
}

/** True when the reply carries the server's success flag. Accepts 1 and "1" alike. */
function succeeded(body: Record<string, unknown>): boolean {
  return String(body.status ?? '') === '1';
}

function firstMessage(body: Record<string, unknown>): string {
  for (const key of ['error', 'message']) {
    const v = body[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return '';
}

/**
 * Reads a login reply.
 *
 * @param body the raw response text -- not a parsed object, because what arrives is not
 *             always clean JSON and deciding that is part of this function's job
 */
export function interpretLoginResponse(body: string, code: string): LoginResult {
  const json = extractJson(body);
  if (json === null) return { ok: false, message: INVALID_CODE_MESSAGE };

  if (succeeded(json)) {
    // Special one-off sessions ride alongside the regular schedule and are stored together,
    // so a screen that restarts offline still knows about a date-pinned session ahead of it.
    const data = Array.isArray(json.data) ? JSON.stringify(json.data) : '';
    const futured = Array.isArray(json.futured_sessions) ? json.futured_sessions : null;
    return {
      ok: true,
      code,
      noContent: false,
      scheduleJson: data === '' ? '' : bundleSchedule(data, futured),
      mqttUrl: typeof json.MQTT_URL === 'string' ? json.MQTT_URL : '',
    };
  }

  // Not a success flag, but "no play found" means the screen exists and simply has
  // nothing on it yet. Checked only on this endpoint: the refresh endpoint answers the
  // same way for a code that never existed, so trusting it there would sign in any
  // well-formed guess.
  if (saysNoPlay(json.error) || saysNoPlay(json.message)) {
    // An empty schedule in the ordinary shape, as the Java stores it: a restart before any
    // content exists then shows the same "no content" screen rather than replaying whatever
    // this screen happened to be holding last time.
    return { ok: true, code, noContent: true, scheduleJson: bundleSchedule('[]', null), mqttUrl: '' };
  }

  const message = firstMessage(json);
  return { ok: false, message: message === '' ? INVALID_CODE_MESSAGE : message };
}

/**
 * Injected so the logic above can be exercised without a network.
 *
 * `status` is optional because almost nothing here reads it -- this backend answers a failure
 * with HTTP 200 and puts the verdict in the body, so the code is rarely the truth. The one
 * caller that does need it is loginStatusApi.isGone, which requires a 2xx precisely so that a
 * gateway error page cannot be mistaken for the server's own "screen not found".
 */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ text: () => Promise<string>; status?: number }>;

/**
 * Builds a form-urlencoded request body.
 *
 * Why not FormData, which is what the Android app effectively sends? Because on Vega,
 * fetch() hands multipart bodies to the native networking layer to serialise, and that
 * did not happen: the request reached the backend with no sessioId field at all, and the
 * backend answers a missing field with the very same "Incorrect activation code" text it
 * uses for a wrong one -- so a transport fault read on screen as a rejected code.
 *
 * The backend accepts urlencoded and multipart alike (verified against the sandbox for
 * both), and urlencoded is a plain string this code builds itself, with no native
 * serialisation step to go wrong.
 */
function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * The screen's own time zone as an IANA identifier, e.g. "Australia/Sydney".
 *
 * Sessions are scheduled against the screen's LOCAL clock, so the backend has to know which
 * zone that clock is in -- a clock reading alone cannot tell this screen apart from one in
 * another state showing the same digits. The identifier carries daylight saving with it,
 * which a fixed offset like "+11:00" would not: the same screen is "+10:00" in winter.
 *
 * Returns '' if the runtime has no Intl data, in which case the field is simply left off and
 * the backend falls back to whatever it did before -- never a wrong zone.
 */
export function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' ? zone : '';
  } catch {
    return '';
  }
}

/**
 * Signs a screen in.
 *
 * Note the parameter is spelled "sessioId" -- that is the backend's spelling on this
 * endpoint, and it differs from "sessionId" used by screen_logout. Correcting it here
 * would simply fail to sign anyone in.
 */
export async function signIn(
  code: string,
  env: EnvironmentConfig,
  doFetch: FetchLike,
): Promise<LoginResult> {
  try {
    const zone = deviceTimeZone();
    const fields: Record<string, string> = { sessioId: code };
    if (zone !== '') fields.time_zone = zone;
    const response = await doFetch(env.baseUrl + 'apklogin', {
      method: 'POST',
      headers: FORM_HEADERS,
      body: formBody(fields),
    });
    return interpretLoginResponse(await response.text(), code);
  } catch {
    // Unreachable server, DNS failure, timeout. Distinct from a rejected code, because
    // the screen should be told to check its connection rather than its code.
    return { ok: false, message: OFFLINE_MESSAGE };
  }
}

/**
 * Tells the backend the screen is signing out, so the activation code is released.
 *
 * Never awaited by the caller and never allowed to throw: Android signs out locally even
 * when the server is unreachable, and this keeps that behaviour. A screen that cannot
 * reach the server must still be able to leave.
 */
export async function signOut(
  code: string,
  env: EnvironmentConfig,
  doFetch: FetchLike,
): Promise<void> {
  if (code === '') return;
  try {
    await doFetch(env.baseUrl + 'screen_logout', {
      method: 'POST',
      headers: FORM_HEADERS,
      // note: "sessionId" here, unlike apklogin above
      body: formBody({ sessionId: code }),
    });
  } catch {
    // Deliberately swallowed.
  }
}
