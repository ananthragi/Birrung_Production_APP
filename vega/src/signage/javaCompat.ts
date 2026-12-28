/**
 * Small pieces of Java semantics the port depends on.
 *
 * These are not conveniences. Local filenames are built from a hash of the content URL, so
 * if this hash disagrees with Android's the two platforms would name the same file
 * differently -- harmless on its own, but it would make the two impossible to compare when
 * diagnosing a screen, and it would silently invalidate every filename-based test ported
 * across. Reproducing Java exactly keeps the two builds describable in the same terms.
 */

/**
 * java.lang.String.hashCode: s[0]*31^(n-1) + ... + s[n-1], wrapping at 32 bits signed.
 *
 * Math.imul is what makes this exact -- a plain `31 * h` loses the low bits once the value
 * exceeds 2^53, which happens within a few characters.
 */
export function javaHashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return h;
}

/** Integer.toHexString: unsigned 32-bit, lower case, no padding. */
export function javaToHexString(n: number): string {
  return (n >>> 0).toString(16);
}

/**
 * android.net.Uri.getLastPathSegment, for the http(s) URLs this app deals in.
 *
 * Returns "" rather than null when there is no segment, so callers can treat the result as
 * a string throughout.
 */
export function lastPathSegment(url: string): string {
  if (typeof url !== 'string' || url === '') return '';
  let u = url;
  const hash = u.indexOf('#');
  if (hash >= 0) u = u.slice(0, hash);
  const q = u.indexOf('?');
  if (q >= 0) u = u.slice(0, q);
  // Drop the scheme and authority so a bare host ("https://x.com") has no segments at all.
  const scheme = u.indexOf('://');
  if (scheme >= 0) {
    const slash = u.indexOf('/', scheme + 3);
    u = slash < 0 ? '' : u.slice(slash);
  }
  while (u.endsWith('/')) u = u.slice(0, -1);
  const last = u.lastIndexOf('/');
  return last < 0 ? u : u.slice(last + 1);
}
