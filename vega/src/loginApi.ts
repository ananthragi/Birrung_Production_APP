/**
 * Signing a screen in, and reading the backend's answer correctly.
 *
 * Ported from the Android app's ApiDataSync + EmptySchedule. The subtle part is not the
 * request, it is the reply: the server answers a failure with HTTP 200, so the status
 * code proves nothing and the body is the only truth.
 */

import type { EnvironmentConfig } from './config.ts';

export interface LoginSuccess {
  readonly ok: true;
  readonly code: string;
  /**
   * The code is valid but the screen has nothing scheduled. It still signs in -- the
   * operator configures content afterwards and the page picks it up. Treating this as a
   * failure is the bug that was fixed on Android in December.
   */
  readonly noContent: boolean;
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

  if (succeeded(json)) return { ok: true, code, noContent: false };

  // Not a success flag, but "no play found" means the screen exists and simply has
  // nothing on it yet. Checked only on this endpoint: the refresh endpoint answers the
  // same way for a code that never existed, so trusting it there would sign in any
  // well-formed guess.
  if (saysNoPlay(json.error) || saysNoPlay(json.message)) {
    return { ok: true, code, noContent: true };
  }

  const message = firstMessage(json);
  return { ok: false, message: message === '' ? INVALID_CODE_MESSAGE : message };
}

/** Injected so the logic above can be exercised without a network. */
export type FetchLike = (url: string, init: { method: string; body: FormData }) => Promise<{
  text: () => Promise<string>;
}>;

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
  const form = new FormData();
  form.append('sessioId', code);
  try {
    const response = await doFetch(env.baseUrl + 'apklogin', { method: 'POST', body: form });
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
  const form = new FormData();
  form.append('sessionId', code);   // note: "sessionId" here, unlike apklogin above
  try {
    await doFetch(env.baseUrl + 'screen_logout', { method: 'POST', body: form });
  } catch {
    // Deliberately swallowed.
  }
}
