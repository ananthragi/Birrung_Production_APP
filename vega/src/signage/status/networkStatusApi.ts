/**
 * Tells the backend what this screen's internet connection is actually managing.
 *
 * Ported from signage/status/NetworkStatusApi.java.
 *
 * The operator panel has no other way of knowing: a screen that is online enough to fetch its
 * playlist may still be on a link too slow to stream, and the only place that can measure that
 * is the screen itself. The backend asked to be told every fifteen minutes; the timing lives
 * in net/networkReporter.ts, and this module is only the one call.
 *
 * Lives beside loginStatusApi.ts because the backend answers it in the same shape, and reading
 * that reply correctly is the subtle part: a failure also arrives as HTTP 200.
 */
import { CURRENT, type EnvironmentConfig } from '../../config.ts';
import type { FetchLike } from '../../loginApi.ts';
import { isSuccessBody } from './contentStatusApi.ts';
import { shorten } from './loginStatusApi.ts';

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * Reports one measurement.
 *
 * Nothing in the app depends on the outcome -- this is telemetry for the operator panel. A
 * failed report is logged and dropped rather than queued, because a stale speed reading is
 * worth nothing: the next one is fifteen minutes away and will be the current truth.
 *
 * @param downloadSpeed already formatted, e.g. "47.3 Mbps" -- see networkSpeedMonitor.apiValue
 * @returns true only when the server positively confirmed it
 */
export async function reportNetworkSpeed(
  sessionId: string | null | undefined,
  downloadSpeed: string,
  uploadSpeed: string,
  doFetch: FetchLike,
  env: EnvironmentConfig = CURRENT,
): Promise<boolean> {
  const id = (sessionId ?? '').trim();
  if (id === '') {
    console.log('[net] No sessionId; nothing to report against');
    return false;
  }
  try {
    const response = await doFetch(env.baseUrl + 'networkUpdate', {
      method: 'POST',
      headers: FORM_HEADERS,
      body: `sessionId=${encodeURIComponent(id)}`
        + `&download_speed=${encodeURIComponent(downloadSpeed ?? '')}`
        + `&upload_speed=${encodeURIComponent(uploadSpeed ?? '')}`,
    });
    const body = await response.text();
    const ok = isSuccessBody(body);
    console.log(`[net] sessionId=${id} down=${downloadSpeed} up=${uploadSpeed}`
      + ` -> ok=${ok} body=${shorten(body)}`);
    return ok;
  } catch (e) {
    console.log('[net] Could not report network speed: ' + String(e));
    return false;
  }
}
