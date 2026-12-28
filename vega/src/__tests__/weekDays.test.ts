/**
 * Ported from WeekDayScheduleTest.java.
 *
 * The "Plays on" weekday selection, against the exact login payloads captured from the
 * sandbox server. December 2026 is used throughout because its first full week lines up:
 *   Mon 2026-12-07  Tue 12-08  Wed 12-09  Thu 12-10  Fri 12-11  Sat 12-12  Sun 12-13
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  EVERY_DAY, describeWeekDays, isoWeekday, weekDaysFromArray, weekDaysFromNames, weekDaysInclude,
} from '../signage/model/weekDays.ts';
import {
  type ContentSchedule, parseSchedule, getActivePlaylistAt, allFiles, bundleSchedule,
} from '../signage/model/contentSchedule.ts';
import { hasWeekDays, weekDaysLabel } from '../signage/model/playlist.ts';

/** The real payload, with only the "days"/"weekDays" pair varying between cases. */
function login(days: string | null, weekDays: number[] | null): string {
  const slot: Record<string, unknown> = {
    fromDate: '', toDate: '', startTime: '00:00', endTime: '23:59:59', type: 'image',
    url: 'https://sandbox.birrung.com.au/uploads/screens/a.jpg',
    fileSize: '0', pptData: '', content_updated: 1,
  };
  if (days !== null) slot.days = days;
  if (weekDays !== null) slot.weekDays = weekDays;
  return JSON.stringify({
    success: 'LoggedIn Successfully.', status: 1, offLine: 1,
    data: [slot], futured_sessions: [], MQTT_URL: 'tcp://162.214.70.64:1883',
  });
}

const MON = '2026-12-07', TUE = '2026-12-08', WED = '2026-12-09', THU = '2026-12-10';
const FRI = '2026-12-11', SAT = '2026-12-12', SUN = '2026-12-13';
const WEEK = [MON, TUE, WED, THU, FRI, SAT, SUN];

const at = (h: number, m: number): number => h * 3600 + m * 60;
const parse = (body: string): ContentSchedule => parseSchedule(body, 'c', 'm', null);

/** The days of WEEK on which the schedule has something to play at noon. */
function playingDays(s: ContentSchedule): string {
  return WEEK
    .filter((d) => getActivePlaylistAt(s, at(12, 0), d) !== null)
    .map((d) => describeWeekDays(1 << (isoWeekday(d) - 1)))
    .join('|');
}

describe('the four captured payloads', () => {
  test('Tuesday and Saturday only', () => {
    assert.equal(playingDays(parse(login('tue|sat', [2, 6]))), 'tue|sat');
  });
  test('Monday, Tuesday, Saturday, Sunday', () => {
    assert.equal(playingDays(parse(login('mon|tue|sat|sun', [1, 2, 6, 7]))), 'mon|tue|sat|sun');
  });
  test('Monday only', () => {
    assert.equal(playingDays(parse(login('mon', [1]))), 'mon');
  });
  test('weekend only', () => {
    assert.equal(playingDays(parse(login('sat|sun', [6, 7]))), 'sat|sun');
  });
});

describe('the ISO numbering', () => {
  test('the backend numbers Monday as one and Sunday as seven', () => {
    // JavaScript's Date.getDay() counts Sunday as 0; reading the payload with that numbering
    // would shift every session by a day. These seven are the whole contract.
    const expected = [1, 2, 3, 4, 5, 6, 7];
    WEEK.forEach((d, i) => assert.equal(isoWeekday(d), expected[i], d));
  });

  test('Sunday is seven, not zero', () => {
    // The one a (dow % 7) conversion gets wrong, and the one the portal lists last.
    const s = parse(login('sun', [7]));
    assert.notEqual(getActivePlaylistAt(s, at(12, 0), SUN), null);
    assert.equal(getActivePlaylistAt(s, at(12, 0), MON), null);
  });
});

describe('nothing selected means every day', () => {
  const ALL = 'mon|tue|wed|thu|fri|sat|sun';

  test('a session with no weekday fields runs every day', () => {
    // Every session configured before this feature existed. Reading a missing field as "no
    // days at all" would blank those screens on the next refresh.
    const s = parse(login(null, null));
    assert.equal(playingDays(s), ALL);
    assert.equal(hasWeekDays(s.playlists[0]), false);
  });

  test('an empty selection runs every day rather than never', () => {
    // An empty array cannot be told apart from "the backend did not say", so it must not be
    // allowed to stop playback.
    assert.equal(playingDays(parse(login('', []))), ALL);
  });
});

describe('the two fields', () => {
  test('the days string alone is enough', () => {
    // Belt and braces: if the numeric array is ever dropped the screen keeps working.
    assert.equal(playingDays(parse(login('tue|sat', null))), 'tue|sat');
  });

  test('the weekDays array alone is enough', () => {
    assert.equal(playingDays(parse(login(null, [2, 6]))), 'tue|sat');
  });

  test('junk values are ignored rather than matched', () => {
    assert.equal(weekDaysFromNames('funday|someday'), EVERY_DAY);
    assert.equal(weekDaysFromArray([]), EVERY_DAY);
    assert.equal(weekDaysInclude(weekDaysFromNames('mon'), 0), false);
    assert.equal(weekDaysInclude(weekDaysFromNames('mon'), 8), false);
    assert.equal(isoWeekday('not a date'), -1);
    assert.equal(isoWeekday(''), -1);
    assert.equal(isoWeekday(null), -1);
  });

  test('full day names and stray whitespace still match', () => {
    assert.equal(weekDaysFromNames(' Monday , Tuesday '), weekDaysFromNames('mon|tue'));
  });
});

describe('interaction with the rest of the schedule', () => {
  test('a session running past midnight belongs to the day it started on', () => {
    // A Friday session 22:00 -> 02:00 is still Friday's session at 01:00 on the Saturday.
    const s = parse(JSON.stringify({ data: [{
      fromDate: '', toDate: '', startTime: '22:00', endTime: '02:00:59',
      type: 'image', url: 'https://x/a.jpg', days: 'fri', weekDays: [5],
    }]}));
    assert.notEqual(getActivePlaylistAt(s, at(22, 30), FRI), null, '22:30 Friday');
    assert.notEqual(getActivePlaylistAt(s, at(1, 0), SAT), null,
      '01:00 Saturday, still inside Friday\'s session');
    assert.equal(getActivePlaylistAt(s, at(1, 0), SUN), null, '01:00 Sunday is nobody\'s Friday');
    assert.equal(getActivePlaylistAt(s, at(22, 30), SAT), null,
      '22:30 Saturday is outside the Friday selection');
  });

  test('dates and weekdays both have to hold', () => {
    // The portal offers "Selected days" and "Custom Date" separately, but a session can carry
    // both: weekends, and only during the December fortnight.
    const s = parse(JSON.stringify({ data: [{
      fromDate: '2026-12-07', toDate: '2026-12-13', startTime: '00:00', endTime: '23:59:59',
      type: 'image', url: 'https://x/a.jpg', days: 'sat|sun', weekDays: [6, 7],
    }]}));
    assert.notEqual(getActivePlaylistAt(s, at(12, 0), SAT), null, 'inside the dates and a selected day');
    assert.equal(getActivePlaylistAt(s, at(12, 0), WED), null, 'inside the dates but a weekday');
    assert.equal(getActivePlaylistAt(s, at(12, 0), '2026-12-19'), null, 'a Saturday outside the dates');
  });

  test('a weekday session outranks an everyday session on its own day', () => {
    // Both are all-day; the one pinned to Monday was configured for today deliberately.
    const s = parse(JSON.stringify({ data: [
      { startTime: '00:00', endTime: '23:59:59', type: 'image', url: 'https://x/everyday.jpg' },
      { startTime: '00:00', endTime: '23:59:59', type: 'image', url: 'https://x/monday.jpg',
        days: 'mon', weekDays: [1] },
    ]}));
    const monday = getActivePlaylistAt(s, at(12, 0), MON);
    assert.notEqual(monday, null);
    assert.equal(hasWeekDays(monday!), true, 'the Monday session wins on Monday');

    const tuesday = getActivePlaylistAt(s, at(12, 0), TUE);
    assert.notEqual(tuesday, null, 'the everyday session still covers the rest of the week');
    assert.equal(hasWeekDays(tuesday!), false);
  });

  test('content for another day is still downloaded today', () => {
    // The whole point of the offline design: Saturday's artwork has to be on disk before
    // Saturday. Weekday selection decides what PLAYS, never what is fetched.
    const s = parse(login('sat', [6]));
    assert.equal(getActivePlaylistAt(s, at(12, 0), MON), null, 'nothing plays on a Monday');
    assert.equal(allFiles(s).length, 1, 'but the file is still in the download set');
  });

  test('the selection is reported back the way the backend wrote it', () => {
    assert.equal(weekDaysLabel(parse(login('mon|tue|sat|sun', [1, 2, 6, 7])).playlists[0]),
      'mon|tue|sat|sun');
    assert.equal(weekDaysLabel(parse(login(null, null)).playlists[0]), 'every day');
  });

  test('the selection survives being stored and reloaded', () => {
    // Schedules are saved as JSON and re-parsed on reboot; losing the field offline would
    // play Saturday's content on a Monday with no network to correct it.
    const data = (JSON.parse(login('tue|sat', [2, 6])) as { data: unknown[] }).data;
    const stored = bundleSchedule(JSON.stringify(data), []);
    assert.equal(playingDays(parse(stored)), 'tue|sat');
  });
});
