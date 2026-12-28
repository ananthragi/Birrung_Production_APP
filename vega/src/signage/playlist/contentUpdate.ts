/**
 * Reads the backend's "content_updated" announcement. Ported from ContentUpdate.java.
 *
 * A playlist keeps the same "/play/<code>" URL for its whole life. Adding an item, removing
 * one, reordering them or changing how long one is shown all leave the schedule byte-for-byte
 * identical, so no amount of comparing schedules can reveal that anything happened. This flag
 * is the server saying so, and it is the only dependable signal that a playlist's contents
 * have moved on.
 */

/**
 * Whether a value of the flag means yes.
 *
 * Lenient about the form, strict about the meaning. The field has been seen as the number 1
 * and as the string "1", and the two mistakes are not equally priced: reading a "no" as "yes"
 * costs one wasted request, while reading a "yes" as "no" leaves a screen showing content the
 * client has already changed. So every recognised affirmative counts, and everything else --
 * including null, empty and unexpected values -- means no.
 */
export function updateMeans(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return false;
  const v = value.trim();
  return v === '1' || v.toLowerCase() === 'true';
}

function anyItemAnnounces(arr: unknown): boolean {
  if (!Array.isArray(arr)) return false;
  for (const o of arr) {
    if (typeof o === 'object' && o !== null && updateMeans((o as Record<string, unknown>).content_updated)) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a schedule response announces updated content, wherever the flag is carried.
 *
 * The backend puts "content_updated" on each session inside "data", not on the response
 * itself. Reading only the root therefore found nothing and silently answered "no" to every
 * announcement the server made -- which is the whole mechanism for noticing a playlist edit,
 * since editing a playlist leaves its URL, and so the schedule, byte-for-byte identical.
 *
 * Checks the root as well, so that a backend which later moves the flag up a level, or an
 * MQTT payload that carries it bare, both keep working without another change here.
 */
export function announcedInSchedule(root: Record<string, unknown> | null | undefined): boolean {
  if (root === null || root === undefined) return false;
  if (updateMeans(root.content_updated)) return true;
  return anyItemAnnounces(root.data) || anyItemAnnounces(root.futured_sessions);
}

/**
 * Whether a JSON document announces updated playlist content.
 *
 * Used for the MQTT payload, which has historically been a bare trigger whose body was
 * ignored ("CALL_API") and is not guaranteed to be JSON at all. Anything that cannot be read
 * means nothing was said -- never that content changed.
 */
export function announcedIn(json: string | null | undefined): boolean {
  try {
    const t = typeof json === 'string' ? json.trim() : '';
    if (!t.startsWith('{')) return false;
    const parsed: unknown = JSON.parse(t);
    if (typeof parsed !== 'object' || parsed === null) return false;
    return announcedInSchedule(parsed as Record<string, unknown>);
  } catch {
    return false;
  }
}
