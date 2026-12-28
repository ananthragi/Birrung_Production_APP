/**
 * The one place that knows the sign-in status endpoint and how to read its reply.
 *
 * Ported from signage/status/StatusApi.java. The backend may replace this with a dedicated
 * sign-in status sync API later; swapping the URL and the request body here is the whole
 * change -- the queue never sees either.
 *
 * Form-urlencoded rather than multipart, for the reason loginApi.ts records: FormData does not
 * survive Vega's fetch, and the backend reports a missing field with the same message as a
 * wrong one, which is a very expensive thing to debug.
 */
import { CURRENT, type EnvironmentConfig } from '../../config.ts';
import type { FetchLike } from '../../loginApi.ts';
import { isSuccessBody } from './contentStatusApi.ts';
import {
  type StatusTransport, type TransportResult,
  transportFail, transportOk, transportRejected,
} from './statusTransport.ts';

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * Whether the reply means "this session does not exist here", as opposed to any other failure.
 *
 * The application server answers an unknown session with HTTP 200 and the plain text "Screen
 * not found.". A 2xx is required precisely so that a proxy or gateway error page -- which is a
 * transport failure and must be retried -- cannot be read as a rejection just because it
 * happens to contain the words "not found".
 */
export function isGone(httpCode: number, body: string | null | undefined): boolean {
  if (httpCode < 200 || httpCode >= 300) return false;
  if (typeof body !== 'string') return false;
  const b = body.toLowerCase().trim();
  if (b === '' || b.length > 200) return false;   // a real page, not a short verdict
  return b.includes('not found') || b.includes('no such screen');
}

export function shorten(s: string | null | undefined): string {
  if (typeof s !== 'string') return '';
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length <= 180 ? one : one.slice(0, 180) + '...';
}

/** Sends one sign-in or sign-out to `loginUpdates`. */
export function loginStatusApi(
  doFetch: FetchLike,
  env: EnvironmentConfig = CURRENT,
): StatusTransport {
  return {
    async send(sessionId: string, status: number): Promise<TransportResult> {
      const id = (sessionId ?? '').trim();
      if (id === '') return transportFail('no sessionId on the record');

      try {
        const response = await doFetch(env.baseUrl + 'loginUpdates', {
          method: 'POST',
          headers: FORM_HEADERS,
          body: `sessionId=${encodeURIComponent(id)}&status=${encodeURIComponent(String(status))}`,
        });
        const body = await response.text();
        // A fake with no status is treated as 200: this backend's failures arrive as 200
        // anyway, so the body still decides, and isGone's 2xx guard is not weakened.
        const code = response.status ?? 200;
        console.log(`[status] sessionId=${id} status=${status}`
          + ` -> HTTP ${code} body=${shorten(body)}`);

        // HTTP 200 alone proves nothing here: the failure case also returns 200, and it
        // arrives as text/html even though the body is JSON. The body is the only truth.
        if (!isSuccessBody(body)) {
          // A server that positively states the screen does not exist is not a server that
          // might succeed later: there is no session left to close. Retrying such a record
          // forever leaves the screen unable to sign in again.
          if (isGone(code, body)) {
            return transportRejected('screen no longer exists: ' + shorten(body));
          }
          return transportFail('server rejected it: ' + shorten(body));
        }
        return transportOk();
      } catch (e) {
        return transportFail(String(e));
      }
    },
  };
}
