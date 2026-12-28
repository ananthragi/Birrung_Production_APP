/**
 * Tells the backend that this screen now holds its playlist content locally.
 *
 * Ported from signage/status/ContentStatusApi.java.
 *
 * The admin panel can change what is inside a playlist without the playlist's own URL ever
 * changing, so the server has no way of knowing whether a given screen has caught up. It
 * announces an edit with "content_updated"; this is the other half of that exchange -- the
 * screen confirming, once every item is on disk and would survive a power cut, that it is
 * showing the new content.
 *
 * Reading the reply correctly is the subtle part: a failure also arrives as HTTP 200, so the
 * body is the only truth. The request is form-urlencoded rather than multipart for the reason
 * loginApi.ts records -- FormData does not survive Vega's fetch, and the backend reports a
 * missing field with the same message as a wrong one, which is a very expensive thing to debug.
 */
import { CURRENT, type EnvironmentConfig } from '../../config.ts';
import { type FetchLike, extractJson } from '../../loginApi.ts';

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * Whether a response body positively states success.
 *
 * Mirrors StatusApi.isSuccessBody: an "error" key, a missing "success" key, a status other than
 * 1, or anything unparseable are all failures. Never treat an unreadable reply as a success --
 * that would record a confirmation the server never gave.
 */
export function isSuccessBody(body: string | null | undefined): boolean {
  if (typeof body !== 'string') return false;
  const json = extractJson(body);
  if (json === null) return false;
  if ('error' in json) return false;
  if (!('success' in json)) return false;
  const status = json.status;
  const n = typeof status === 'number' ? status : Number(status);
  return n === 1;
}

/**
 * Reports that content is ready.
 *
 * Resolves true only when the server positively confirmed it. Anything else -- offline, a
 * timeout, an error body, an unparseable reply -- is false, which leaves the screen to report
 * again after the next sync rather than recording a confirmation that never happened.
 */
export async function reportContentReady(
  sessionId: string | null | undefined,
  doFetch: FetchLike,
  env: EnvironmentConfig = CURRENT,
): Promise<boolean> {
  const id = (sessionId ?? '').trim();
  if (id === '') return false;

  try {
    const response = await doFetch(env.baseUrl + 'update-status', {
      method: 'POST',
      headers: FORM_HEADERS,
      body: `sessionId=${encodeURIComponent(id)}`,
    });
    return isSuccessBody(await response.text());
  } catch {
    return false;
  }
}
