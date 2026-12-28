/**
 * The blink cycle behind the low-speed icon.
 *
 * Ported from the dotShowStep / dotHideStep pair in SignagePlayerActivity.java. Split out of
 * the component so the timing can be tested: JSX does not run under the logic test runner, and
 * the cadence here was set by the client and is the part worth pinning.
 *
 * The icon is visible for ten seconds and hidden for twenty, so it appears about twice a
 * minute while the connection stays low or offline -- noticeable to someone looking at the
 * screen, but not a permanent mark over a customer's content.
 */

export const DOT_VISIBLE_MS = 10_000;
export const DOT_HIDDEN_MS = 20_000;

/**
 * The next step of the cycle: whether the icon shows, and how long until the step after it.
 *
 * The cycle always starts shown, so a connection that has just dropped is reported at once
 * rather than up to twenty seconds later.
 */
export function nextBlinkStep(showing: boolean): { showing: boolean; holdMs: number } {
  return showing
    ? { showing: false, holdMs: DOT_HIDDEN_MS }
    : { showing: true, holdMs: DOT_VISIBLE_MS };
}
