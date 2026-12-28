/**
 * Reports per-screen storage and sync health, so the operator dashboard can warn about a
 * screen that cannot fit its content.
 *
 * Ported from signage/StorageStatusReporter.java.
 *
 * NOTE, carried over from the Java: this posts to the existing screen-status endpoint with
 * extra fields. The exact endpoint and field names are still to be finalised with the backend
 * team; adjust here once agreed. Nothing in the app depends on the reply.
 */
import { CURRENT, type EnvironmentConfig } from '../../config.ts';
import type { FetchLike } from '../../loginApi.ts';
import { type SyncReport, summary } from '../sync/syncReport.ts';

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };
const MB = 1024 * 1024;

/**
 * The endpoint the Java reuses for this, via ServerURL.GetScreenStatus(). Named here rather
 * than inlined because it is the part the backend team may still change.
 */
export const ENDPOINT = 'getScreenStatus';

/** The form fields the report sends, exposed so a test can read them without a server. */
export function storageStatusFields(
  sessionId: string,
  r: SyncReport,
): Record<string, string> {
  return {
    userid: sessionId,
    status: '1',
    storageUsedMB: String(Math.floor(r.usageBytes / MB)),
    storageFreeMB: String(Math.floor(r.budgetBytes / MB)),
    filesDownloaded: String(r.downloaded),
    filesPresent: String(r.alreadyPresent),
    shortfall: String(r.shortfall.length),
  };
}

function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/**
 * Logs the summary and sends it on.
 *
 * The log line happens whether or not the call succeeds, because on a screen someone is
 * standing in front of with a cable, the log is the faster answer.
 */
export async function reportStorageStatus(
  sessionId: string | null | undefined,
  report: SyncReport,
  doFetch: FetchLike,
  env: EnvironmentConfig = CURRENT,
): Promise<boolean> {
  const id = (sessionId ?? '').trim();
  console.log(`[storage] screen=${id} ${summary(report)}`);
  if (id === '') return false;
  try {
    const response = await doFetch(env.baseUrl + ENDPOINT, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: formBody(storageStatusFields(id, report)),
    });
    await response.text();
    return true;
  } catch (e) {
    console.log('[storage] Could not report storage status: ' + String(e));
    return false;
  }
}
