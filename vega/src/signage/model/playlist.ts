/**
 * A playlist assigned to a screen for a time window. Ported from Playlist.java.
 * Time-slot matching mirrors Android exactly, midnight-crossing included.
 */

import { type MediaFile, mediaFileFromJson } from './mediaFile.ts';
import { EVERY_DAY, isoWeekday, parseWeekDays, weekDaysInclude, describeWeekDays } from './weekDays.ts';

export interface Playlist {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly isDefault: boolean;
  readonly startTime: string;   // "HH:mm"
  readonly endTime: string;     // "HH:mm"
  readonly files: readonly MediaFile[];

  /**
   * Calendar window for this session, as "yyyy-MM-dd"; empty on both ends when the session
   * runs every day. The backend sends these on ORDINARY sessions as well as futured ones.
   * With a range, the session exists only on those dates and only between its start and end
   * times; without one, it runs between those times every day.
   */
  readonly fromDate: string;
  readonly toDate: string;

  /**
   * Whether this session came from "futured_sessions" rather than from "data".
   *
   * Deliberately NOT inferred from the dates. Ordinary sessions carry date ranges too, and
   * the two mean different things: a dated ordinary session is just absent outside its dates,
   * whereas a futured session REPLACES the day's normal programme while it is on -- a
   * Christmas message that must beat the usual lunch session. Deriving this from the dates
   * would silently promote every dated ordinary session above the schedule it sits inside.
   */
  readonly futured: boolean;

  /**
   * The "/play/..." URL this session was expanded from, or "" when its file came straight
   * from the schedule. Used to report to the backend once a playlist's items are all held
   * locally, which is a statement about playlist-backed content specifically.
   */
  readonly playlistUrl: string;

  /**
   * The days of the week this session may play on, as a weekDays bitmask. EVERY_DAY (0) means
   * unrestricted, which is both the default and what a pre-feature session parses to.
   *
   * This sits ALONGSIDE the date range rather than replacing it, because the portal offers
   * the two as separate choices and a session can carry both: a Christmas-fortnight session
   * only meant to run at weekends needs the dates AND the days, and must satisfy both.
   */
  readonly weekDayMask: number;
}

export function makePlaylist(p: {
  id?: string; name?: string; version?: string; isDefault?: boolean;
  startTime?: string; endTime?: string; files: readonly MediaFile[];
  fromDate?: string; toDate?: string; futured?: boolean; playlistUrl?: string;
  weekDayMask?: number;
}): Playlist {
  return {
    id: p.id ?? '',
    name: p.name ?? '',
    version: p.version ?? '',
    isDefault: p.isDefault ?? false,
    startTime: p.startTime ?? '00:00',
    endTime: p.endTime ?? '24:00',
    files: p.files,
    fromDate: (p.fromDate ?? '').trim(),
    toDate: (p.toDate ?? '').trim(),
    futured: p.futured ?? false,
    playlistUrl: (p.playlistUrl ?? '').trim(),
    weekDayMask: p.weekDayMask ?? EVERY_DAY,
  };
}

export function toSeconds(t: string): number {
  if (t === '24:00') return 24 * 3600;
  const p = String(t ?? '').split(':');
  if (p.length < 2) return -1;
  const h = Number(p[0].trim());
  const m = Number(p[1].trim());
  const s = p.length >= 3 ? Number(p[2].trim()) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return -1;
  return h * 3600 + m * 60 + s;
}

/** A slot that covers the whole day (a "forever"/default slot, not a timed session). */
export function isFullDay(p: Playlist): boolean {
  if (p.startTime !== '00:00' && p.startTime !== '00:00:00') return false;
  const end = toSeconds(p.endTime);
  return end >= 24 * 3600 - 1;   // 23:59:59 or later (24:00, 24:00:59, ...)
}

export function isActiveAt(p: Playlist, nowSeconds: number): boolean {
  const start = toSeconds(p.startTime);
  const end = toSeconds(p.endTime);
  if (start < 0 || end < 0) return false;

  // Full day
  if (p.startTime === '00:00' && (p.endTime === '24:00' || p.endTime === '23:59:59')) return true;

  // Normal slot
  if (start <= end) return nowSeconds >= start && nowSeconds <= end;

  // Crosses midnight
  return nowSeconds >= start || nowSeconds <= end;
}

/** A slot whose end time is earlier in the day than its start, so it runs past midnight. */
export function crossesMidnight(p: Playlist): boolean {
  if (isFullDay(p)) return false;
  const s = toSeconds(p.startTime);
  const e = toSeconds(p.endTime);
  return s >= 0 && e >= 0 && s > e;
}

/** A session pinned to particular calendar dates, rather than one that runs every day. */
export function hasDateRange(p: Playlist): boolean {
  return p.fromDate !== '' || p.toDate !== '';
}

/** A session pinned to particular weekdays ("Plays on: Mon, Tue, Sat"). */
export function hasWeekDays(p: Playlist): boolean {
  return p.weekDayMask !== EVERY_DAY;
}

/**
 * A session the operator confined to particular dates or weekdays, rather than one left
 * running every day. Used to rank sessions: between two otherwise equally specific, the
 * restricted one was configured for today deliberately, so it wins. Dates and weekdays count
 * the same here -- "only on Mondays" is as deliberate a choice as "only on 25 December".
 */
export function isRestricted(p: Playlist): boolean {
  return hasDateRange(p) || hasWeekDays(p);
}

export function isFutured(p: Playlist): boolean { return p.futured; }
export function isPlaylistBacked(p: Playlist): boolean { return p.playlistUrl !== ''; }
export function weekDaysLabel(p: Playlist): string { return describeWeekDays(p.weekDayMask); }

/** Whether this session's weekday selection allows the day the given date falls on. */
export function playsOnWeekdayOf(p: Playlist, date: string): boolean {
  if (!hasWeekDays(p)) return true;
  return weekDaysInclude(p.weekDayMask, isoWeekday(date));
}

/**
 * ISO dates sort lexicographically, so plain string comparison is a correct range test and
 * avoids parsing (and the timezone traps that come with it).
 */
function inRange(p: Playlist, date: string): boolean {
  if (date === '') return false;
  const from = p.fromDate === '' ? p.toDate : p.fromDate;
  const to = p.toDate === '' ? p.fromDate : p.toDate;
  return date >= from && date <= to;
}

/**
 * Whether this session applies on the given "yyyy-MM-dd" date.
 *
 * Sessions with no date range apply every day. Dated sessions apply only inside their range,
 * inclusive at both ends -- the payload uses the same value for fromDate and toDate to mean a
 * single day, and sends a one-sided range when only one end is set.
 */
export function appliesOn(p: Playlist, today: string): boolean {
  if (!playsOnWeekdayOf(p, today)) return false;
  if (!hasDateRange(p)) return true;
  return inRange(p, today);
}

/**
 * Whether this session is on right now, taking its date range into account.
 *
 * A window that runs past midnight belongs to the day it STARTED on. A session running 14:46
 * to 02:46:59 is, at 01:00, still the session that began the previous evening, so it is
 * yesterday's date that has to be inside the range. Testing today's date instead would cut
 * that session dead at midnight on the range's last night.
 */
export function appliesNow(p: Playlist, today: string, yesterday: string, now: number): boolean {
  if (!isActiveAt(p, now)) return false;

  // The weekday is judged against the same day as the date, and for the same reason: a
  // "Friday" session running 22:00 to 02:00 is still Friday's session at 01:00 on Saturday.
  const startedOn = (crossesMidnight(p) && now <= toSeconds(p.endTime)) ? yesterday : today;

  if (!playsOnWeekdayOf(p, startedOn)) return false;
  if (!hasDateRange(p)) return true;
  return inRange(p, startedOn);
}

const pad = (n: number, w: number): string => String(n).padStart(w, '0');
const format = (c: Date): string =>
  `${pad(c.getFullYear(), 4)}-${pad(c.getMonth() + 1, 2)}-${pad(c.getDate(), 2)}`;

/** Today on the device, as "yyyy-MM-dd" -- the same clock the session times use. */
export function today(): string { return format(new Date()); }

/** Yesterday on the device, as "yyyy-MM-dd". */
export function yesterday(): string {
  const c = new Date();
  c.setDate(c.getDate() - 1);
  return format(c);
}

/** The calendar day before the given "yyyy-MM-dd", or "" if it cannot be read. */
export function dayBefore(isoDate: string): string {
  const p = String(isoDate ?? '').split('-');
  if (p.length < 3) return '';
  const y = Number(p[0].trim()), m = Number(p[1].trim()), d = Number(p[2].trim());
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
  const c = new Date(y, m - 1, d);
  if (Number.isNaN(c.getTime())) return '';
  c.setDate(c.getDate() - 1);
  return format(c);
}

export function nowSeconds(): number {
  const c = new Date();
  return c.getHours() * 3600 + c.getMinutes() * 60 + c.getSeconds();
}

export function playlistFromJson(o: Record<string, unknown>): Playlist {
  const files: MediaFile[] = [];
  const arr = o.files;
  if (Array.isArray(arr)) {
    for (const f of arr) {
      if (typeof f === 'object' && f !== null) files.push(mediaFileFromJson(f as Record<string, unknown>));
    }
  }
  files.sort((a, b) => a.order - b.order);

  const s = (k: string, d = ''): string => (typeof o[k] === 'string' ? (o[k] as string) : d);
  return makePlaylist({
    id: s('id'),
    name: s('name'),
    version: s('version'),
    isDefault: o.isDefault === true,
    startTime: s('startTime', '00:00'),
    endTime: s('endTime', '24:00'),
    files,
    fromDate: s('fromDate'),
    toDate: s('toDate'),
    futured: false,
    playlistUrl: '',
    weekDayMask: parseWeekDays(o),
  });
}
