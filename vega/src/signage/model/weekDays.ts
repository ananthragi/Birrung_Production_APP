/**
 * The days of the week a session is allowed to play on. Ported from WeekDays.java.
 *
 * The admin portal lets a session be pinned to particular weekdays ("Plays on: Mon, Tue,
 * Sat"), and the backend sends that on every schedule item two ways:
 *
 *   "days":     "mon|tue|sat"
 *   "weekDays": [1, 2, 6]
 *
 * The numbers are ISO-8601 weekdays: 1 = Monday ... 7 = Sunday. That is NOT what JavaScript's
 * Date.getDay() uses (0 = Sunday ... 6 = Saturday), so every comparison goes through
 * isoWeekday. Using the Date value directly would shift the whole week and play Sunday's
 * content on Monday.
 *
 * Held as a bitmask -- bit d-1 is set when day d is selected -- which is cheap to test on the
 * once-a-second schedule tick.
 *
 * AN EMPTY SELECTION MEANS EVERY DAY. Sessions created before this feature existed carry
 * neither field, and an empty array is indistinguishable from "the backend did not say".
 * Reading either as "no days at all" would silently blank every screen still running an older
 * session, so absence always means unrestricted.
 */

/** No restriction: the session plays on every day of the week. */
export const EVERY_DAY = 0;

const NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

const bit = (isoDay: number): number => 1 << (isoDay - 1);

/** A "weekDays" array of ISO day numbers. Values outside 1..7 are ignored. */
export function weekDaysFromArray(arr: unknown): number {
  if (!Array.isArray(arr)) return EVERY_DAY;
  let mask = EVERY_DAY;
  for (const v of arr) {
    // Coerces "2" as well as 2, matching optInt on the Android side.
    const d = typeof v === 'number' ? v : typeof v === 'string' ? parseInt(v, 10) : NaN;
    if (Number.isInteger(d) && d >= 1 && d <= 7) mask |= bit(d);
  }
  return mask;
}

/** A "days" string such as "mon|tue|sat". Separator-tolerant; unknown names are ignored. */
export function weekDaysFromNames(days: unknown): number {
  if (typeof days !== 'string' || days.trim() === '') return EVERY_DAY;
  let mask = EVERY_DAY;
  for (const part of days.toLowerCase().split(/[|,;/\s]+/)) {
    const t = part.trim();
    if (t.length < 3) continue;
    const key = t.slice(0, 3);   // "monday" and "mon" both land here
    for (let d = 1; d <= 7; d++) {
      if (NAMES[d - 1] === key) { mask |= bit(d); break; }
    }
  }
  return mask;
}

/**
 * The weekday selection on a schedule item, as a bitmask.
 *
 * Prefers the numeric "weekDays" array and falls back to the "days" string, so the screen
 * keeps working if either field is dropped; they always agree in practice.
 */
export function parseWeekDays(slot: Record<string, unknown> | null | undefined): number {
  if (slot == null) return EVERY_DAY;
  const mask = weekDaysFromArray(slot.weekDays);
  if (mask !== EVERY_DAY) return mask;
  return weekDaysFromNames(slot.days);
}

/** Whether the selection allows the given ISO weekday (1 = Monday ... 7 = Sunday). */
export function weekDaysInclude(mask: number, isoDay: number): boolean {
  if (mask === EVERY_DAY) return true;    // unrestricted
  if (isoDay < 1 || isoDay > 7) return false;
  return (mask & bit(isoDay)) !== 0;
}

/**
 * The ISO weekday (1 = Monday ... 7 = Sunday) of a "yyyy-MM-dd" date, or -1 if unreadable.
 *
 * Built on the device clock, the same one the session times use, so a screen in Sydney and
 * one in Perth each switch on their own local Monday.
 */
export function isoWeekday(isoDate: string | null | undefined): number {
  if (typeof isoDate !== 'string' || isoDate.trim() === '') return -1;
  const p = isoDate.trim().split('-');
  if (p.length < 3) return -1;
  const y = Number(p[0].trim());
  const m = Number(p[1].trim());
  const d = Number(p[2].trim());
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return -1;
  const c = new Date(y, m - 1, d);
  if (Number.isNaN(c.getTime())) return -1;
  // Date: 0 = Sunday ... 6 = Saturday.  ISO: 1 = Monday ... 7 = Sunday.
  return ((c.getDay() + 6) % 7) + 1;
}

/** The selection as the backend writes it ("mon|tue|sat"), or "every day" when unrestricted. */
export function describeWeekDays(mask: number): string {
  if (mask === EVERY_DAY) return 'every day';
  const parts: string[] = [];
  for (let d = 1; d <= 7; d++) {
    if ((mask & bit(d)) !== 0) parts.push(NAMES[d - 1]);
  }
  return parts.join('|');
}
