/**
 * Decides whether the backend still needs to be told that this screen's playlist content is
 * downloaded, and identifies one particular set of content so the same news is not sent twice.
 *
 * Ported from signage/playlist/PlaylistReadiness.java. Deliberately free of platform types on
 * both sides: this is the rule that governs how often the screen talks to the server.
 */

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = (1n << 64n) - 1n;

/**
 * A stable identifier for one exact set of playlist content.
 *
 * Built from the local file names, which already fold in each item's URL, so it changes
 * precisely when the content does: adding, removing or replacing an item gives a different
 * value, while a reorder or a duration change -- neither of which alters what has to be on
 * disk -- gives the same one. Sorted first so the order items arrive in cannot make unchanged
 * content look new.
 *
 * FNV-1a rather than a string hash: the value is persisted and compared across app versions and
 * devices, and 64 bits make a collision -- which would silently suppress one report --
 * vanishingly unlikely.
 *
 * BigInt is used because the Java original runs on a 64-bit long and JavaScript numbers cannot
 * hold one. Characters are taken by UTF-16 code unit, as String.charAt does, so both platforms
 * produce the same fingerprint for the same files.
 */
export function fingerprint(localFileNames: readonly string[] | null | undefined): string {
  if (localFileNames === null || localFileNames === undefined) return '';
  const names = [...localFileNames].sort();
  if (names.length === 0) return '';

  let hash = FNV_OFFSET;
  for (const n of names) {
    for (let i = 0; i < n.length; i++) {
      hash = (hash ^ BigInt(n.charCodeAt(i))) & MASK64;
      hash = (hash * FNV_PRIME) & MASK64;
    }
    hash = (hash ^ 10n) & MASK64; // '\n'
    hash = (hash * FNV_PRIME) & MASK64;
  }
  return `${names.length}-${hash.toString(16)}`;
}

/**
 * What gets recorded once the server confirms: the content set, tied to the screen that
 * reported it.
 *
 * Signing out clears the screen's own stored state but not this mark, so without the session in
 * it a device re-activated as a DIFFERENT screen would find the previous screen's confirmation,
 * decide the news had already been sent, and stay silent for good -- while the backend waited
 * for a report from a session it had never heard from.
 */
export function mark(sessionId: string | null | undefined, fp: string): string {
  if (fp === '') return '';
  return `${(sessionId ?? '').trim()}|${fp}`;
}

/**
 * Whether to send a report now.
 *
 * Three things must hold. There has to be playlist content at all; all of it has to be on disk,
 * because the claim being made is that the screen could play it with the network unplugged; and
 * this exact content must not already have been confirmed. The last condition is what keeps a
 * routine sync -- which finds everything present and downloads nothing -- from posting on every
 * pass.
 *
 * `announced` is the server having said "content_updated" and waiting to be told the screen has
 * caught up. It clears that flag when the screen reports, so a re-check that finds nothing
 * actually changed must STILL answer -- the question was "have you caught up?", and the answer
 * is yes. Staying silent because the content matched would leave the flag raised for good, and
 * every later check would re-fetch every manifest to no purpose.
 */
export function shouldReport(
  fp: string,
  lastConfirmed: string | null | undefined,
  allPresent: boolean,
  announced = false,
): boolean {
  if (fp === '') return false;
  if (!allPresent) return false;
  return announced || fp !== (lastConfirmed ?? '');
}
