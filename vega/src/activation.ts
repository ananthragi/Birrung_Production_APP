/**
 * Turns an activation code into the page this screen displays.
 *
 * A code looks like "77@ghi7". Everything after the "@" is this screen's own path on the
 * Birrung site, so "77@ghi7" shows https://sandbox.birrung.com.au/ghi7 on sandbox and
 * https://birrung.com.au/ghi7 on production.
 */

import type { EnvironmentConfig } from './config.ts';

const SEPARATOR = '@';

/**
 * A path can only be these characters.
 *
 * This is a guard, not a formality: the path is concatenated straight onto the base URL,
 * so a code of "77@../../admin" would otherwise aim the WebView somewhere it was never
 * meant to go. Anything outside this set means the code is not one we understand.
 */
const SAFE_PATH = /^[A-Za-z0-9_-]+$/;

/**
 * Trims a typed code.
 *
 * Case is left alone: the server treats the path case-insensitively (verified against
 * /ghi7, /GHI7 and /Ghi7, all of which answer), so there is nothing to gain by changing
 * what the user typed, and changing it would only mislead them if a code ever did care.
 */
export function normalise(code: string | null | undefined): string {
  // A TV remote's on-screen keyboard readily leaves a trailing space, and the server
  // rejects a code with one still attached.
  return code == null ? '' : code.trim();
}

/** The part after the "@", or "" when the code is not one we can use. */
export function screenPath(code: string | null | undefined): string {
  const c = normalise(code);
  const at = c.indexOf(SEPARATOR);
  if (at < 0) return '';
  const path = c.slice(at + 1).trim();
  // A second "@" means this is not the shape of code we know.
  if (path.includes(SEPARATOR)) return '';
  return SAFE_PATH.test(path) ? path : '';
}

/**
 * Whether this is worth sending to the server at all.
 *
 * Deliberately permissive about what goes BEFORE the "@" -- the screen number is the
 * backend's business, and guessing its format here would reject valid codes the day it
 * changes. It only has to be non-empty.
 */
export function isWellFormed(code: string | null | undefined): boolean {
  const c = normalise(code);
  return c.indexOf(SEPARATOR) > 0 && screenPath(c) !== '';
}

/**
 * The full page URL for a code, or "" when the code is unusable.
 *
 * Gated on the same check the login screen uses, so the two can never disagree: without
 * it a code of "@ghi7" -- no screen number at all -- still produced a perfectly good URL.
 */
export function contentUrl(code: string | null | undefined, env: EnvironmentConfig): string {
  if (!isWellFormed(code)) return '';
  return env.baseUrl + screenPath(code);
}
