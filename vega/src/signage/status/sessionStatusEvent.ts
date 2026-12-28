/**
 * One sign-in or sign-out that the server still needs to be told about.
 *
 * Ported from signage/status/SessionStatusEvent.java.
 */

export const STATUS_LOGIN = 1;
export const STATUS_LOGOUT = 2;

export const STATE_PENDING = 'pending';
export const STATE_SYNCED = 'synced';
export const STATE_FAILED = 'failed';
/**
 * Given up on. Either the server answered that the session does not exist, or the record
 * outlived every reasonable attempt. An abandoned record no longer blocks a sign-in -- a
 * screen must never be left permanently unusable by a message it cannot deliver.
 */
export const STATE_ABANDONED = 'abandoned';

export type SyncState =
  | typeof STATE_PENDING
  | typeof STATE_SYNCED
  | typeof STATE_FAILED
  | typeof STATE_ABANDONED;

export interface SessionStatusEvent {
  readonly id: number;
  /** Kept per record: a pending logout must still know which session to close after the
   *  stored code is cleared. */
  readonly sessionId: string;
  readonly status: number;
  /** Epoch ms, when it happened on the device. */
  readonly createdAt: number;
  readonly syncState: SyncState;
  readonly retryCount: number;
  readonly lastError: string;
  readonly syncedAt: number | null;
  /** 0 = never attempted. */
  readonly lastAttemptAt: number;
}

export function makeEvent(fields: {
  id: number;
  sessionId?: string | null;
  status: number;
  createdAt: number;
  syncState?: SyncState | null;
  retryCount?: number;
  lastError?: string | null;
  syncedAt?: number | null;
  lastAttemptAt?: number;
}): SessionStatusEvent {
  return {
    id: fields.id,
    sessionId: fields.sessionId ?? '',
    status: fields.status,
    createdAt: fields.createdAt,
    syncState: fields.syncState ?? STATE_PENDING,
    retryCount: fields.retryCount ?? 0,
    lastError: fields.lastError ?? '',
    syncedAt: fields.syncedAt ?? null,
    lastAttemptAt: fields.lastAttemptAt ?? 0,
  };
}

export function isLogout(e: SessionStatusEvent): boolean {
  return e.status === STATUS_LOGOUT;
}

export function describe(e: SessionStatusEvent): string {
  return `#${e.id} ${isLogout(e) ? 'logout' : 'login'} session=${e.sessionId}`
    + ` state=${e.syncState} retries=${e.retryCount}`;
}
