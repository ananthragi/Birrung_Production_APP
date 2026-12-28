/**
 * Reads a schedule reply for one thing only: does this screen exist but have nothing scheduled?
 *
 * Ported from signage/status/EmptySchedule.java.
 *
 * A screen with no sessions configured answers with HTTP 200 and {"error":"No Play Found"}
 * instead of a schedule, from both "apklogin" and "getMQTTscreens". That is not a failure: the
 * activation code is good and the screen is a real screen, the operator simply has not given it
 * any content yet.
 *
 * Both endpoints used to treat it as one. At login the message was shown as an activation error
 * and the screen was stranded on the login page, so a newly created screen could not be
 * commissioned until someone had added content to it first. On refresh the reply reached for
 * "status", threw, and was swallowed -- so a screen whose content had just been removed went on
 * playing it indefinitely.
 *
 * WHY THE RULE IS NARROW. Acting on this blanks the screen, so a reply only counts when it is a
 * real answer from the application AND says in so many words that there is no play. In
 * particular a bare {"status":0,"data":[]} is deliberately NOT matched: it is indistinguishable
 * from a backend fault that happens to answer that way, and the cost of being wrong is a blank
 * wall in a shop.
 *
 * See activationCheck.ts for the neighbouring case -- the code itself having been deleted, which
 * signs the screen out instead of blanking it.
 */
import { saysNoPlay } from '../../loginApi.ts';

/**
 * Deliberately not "0". That is the generic failure the player ignores; this one has to be acted
 * on, by clearing the schedule and showing the "no content configured" screen.
 */
export const STATUS_NO_CONTENT = 'no_content';

/** Whether this reply means the screen is fine but has nothing scheduled. */
export function announcedIn(response: Record<string, unknown> | null): boolean {
  if (response === null) return false;
  // A reply that carries a schedule is a screen with content, whatever else is in it.
  if (String(response.status ?? '') === '1') return false;
  return saysNoPlay(response.error) || saysNoPlay(response.message);
}

/** The server's own wording, for the log line. */
export function reason(response: Record<string, unknown> | null): string {
  if (response === null) return 'no play found';
  const error = typeof response.error === 'string' ? response.error : '';
  if (error !== '') return error;
  const message = typeof response.message === 'string' ? response.message : '';
  return message === '' ? 'no play found' : message;
}
