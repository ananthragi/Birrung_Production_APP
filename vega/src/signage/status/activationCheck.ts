/**
 * Reads the schedule endpoint's reply for one thing only: has this screen's activation code
 * been taken away?
 *
 * Ported from signage/status/ActivationCheck.java.
 *
 * When a screen is deleted in the admin portal its activation code stops existing, and
 * "getMQTTscreens" answers with HTTP 200 and {"error":"No Activation Code Found"} instead of a
 * schedule. Until this check existed the reply simply failed to parse -- the listener reached for
 * "status", threw, and was swallowed -- so a deleted screen carried on playing yesterday's
 * content forever and never returned to the login page.
 *
 * WHY THE RULE IS NARROW. Acting on this wipes the screen's session and sends it back to a login
 * page that, on a shop wall, nobody is standing in front of. Getting it wrong is expensive, so a
 * reply only counts as a revocation when it is a real answer from the application AND it names
 * the activation code. A timeout, a captive portal, a gateway error page or a generic server
 * fault says nothing about the activation code, so none of them can trip this; they leave the
 * screen playing, which is what a signage screen should do when the network misbehaves.
 */

/**
 * Deliberately not "0": that already means "no play found", an ordinary empty-schedule answer
 * that must leave the screen signed in.
 */
export const STATUS_REVOKED = 'revoked';

/**
 * Matches on "activation code" rather than on the exact sentence, so a reworded message
 * ("Activation Code Not Found", "Invalid activation code") still signs the screen out. Anything
 * that does not mention it -- "Internal Server Error" -- is left alone and retried next poll.
 */
function namesTheCode(text: unknown): boolean {
  if (typeof text !== 'string' || text === '') return false;
  const t = text.toLowerCase();
  if (t.length > 200) return false; // a page, not a short verdict
  return t.includes('activation code');
}

/** Whether this reply means the activation code no longer exists. */
export function revoked(response: Record<string, unknown> | null): boolean {
  if (response === null) return false;
  // A reply that carries a schedule is a working screen, whatever else is in it.
  if (String(response.status ?? '') === '1') return false;
  return namesTheCode(response.error) || namesTheCode(response.message);
}

/** The server's own wording, for the log line. */
export function revokedReason(response: Record<string, unknown> | null): string {
  if (response === null) return 'activation code not found';
  const error = typeof response.error === 'string' ? response.error : '';
  if (error !== '') return error;
  const message = typeof response.message === 'string' ? response.message : '';
  return message === '' ? 'activation code not found' : message;
}
