/**
 * Sends one status change to the server. Swappable, and faked in unit tests.
 *
 * Ported from signage/status/StatusTransport.java.
 */

export interface TransportResult {
  readonly success: boolean;
  /** Why it failed; empty on success. */
  readonly error: string;
  /**
   * The server answered and the answer will never change -- typically because the session no
   * longer exists. Retrying cannot help, so the caller stops rather than queueing it forever.
   * Distinct from a plain failure, which means "could not deliver, try later".
   */
  readonly permanent: boolean;
}

export function transportOk(): TransportResult {
  return { success: true, error: '', permanent: false };
}

/** Could not be delivered. Stays queued and is retried. */
export function transportFail(why?: string | null): TransportResult {
  return { success: false, error: why == null || why === '' ? 'unknown' : why, permanent: false };
}

/** Delivered, and definitively rejected. Dropped rather than retried. */
export function transportRejected(why?: string | null): TransportResult {
  return { success: false, error: why == null || why === '' ? 'rejected' : why, permanent: true };
}

export interface StatusTransport {
  send(sessionId: string, status: number): Promise<TransportResult>;
}
