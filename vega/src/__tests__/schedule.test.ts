/**
 * Ported from PlaylistScheduleTest.java, payload for payload.
 *
 * These are the exact bodies captured from the sandbox server and used to pin the Android
 * app's behaviour. Running the same cases against the TypeScript port is what makes
 * "identical logic" a checked claim rather than an intention.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseManifest, manifestUrl, isPlaylistUrl, type PlaylistManifest, type ManifestSource,
} from '../signage/playlist/playlistManifest.ts';
import { updateMeans, announcedIn, announcedInSchedule } from '../signage/playlist/contentUpdate.ts';
import { mediaFileFromJson, localFileName, isImage, isVideo, isWeb } from '../signage/model/mediaFile.ts';
import { isPlaylist as fileIsPlaylist } from '../signage/model/mediaFile.ts';
import {
  parseSchedule, getActivePlaylistAt, allFiles, playlistBackedFiles,
  bundleSchedule, storedDataArray, storedFuturedSessions,
} from '../signage/model/contentSchedule.ts';
import {
  makePlaylist, appliesOn, dayBefore, hasDateRange, isFullDay, isFutured,
} from '../signage/model/playlist.ts';

const PLAY_URL = 'https://sandbox.birrung.com.au/play/fybjvut924v3';

/** The real manifest body served by PLAY_URL + "?json=1". */
const MANIFEST = JSON.stringify({
  name: 'Ananth', version: '2026-12-01 01:39:41', slide: 10, gap: false,
  items: [
    { kind: 'image', url: 'https://sandbox.birrung.com.au/uploads/playlists/pl15_a.png', dur: 10, name: 'a' },
    { kind: 'image', url: 'https://sandbox.birrung.com.au/uploads/playlists/pl15_b.jpg', dur: 10, name: 'b' },
    { kind: 'video', url: 'https://sandbox.birrung.com.au/uploads/playlists/pl15_c.mp4', dur: 9, name: 'c' },
  ],
});

/** Payload 1: three timed sessions, all pointing at the SAME playlist. */
const TIMED_SESSIONS = JSON.stringify({
  data: [
    { startTime: '09:00', endTime: '11:00:59', type: 'image', url: PLAY_URL, fileSize: '0', pptData: '' },
    { startTime: '12:00', endTime: '15:00:59', type: 'image', url: PLAY_URL, fileSize: '0', pptData: '' },
    { startTime: '16:00', endTime: '18:00:59', type: 'image', url: PLAY_URL, fileSize: '0', pptData: '' },
  ],
});

/** Payload 2: an all-day session plus two special dated sessions. */
const FOREVER_PLUS_SPECIAL = JSON.stringify({
  data: [
    { startTime: '00:00', endTime: '24:00:59', type: 'image', url: PLAY_URL, fileSize: '0', pptData: '' },
  ],
  futured_sessions: [
    { fromDate: '2026-12-25', toDate: '2026-12-25', startTime: '00:00', endTime: '23:59:59',
      type: 'image', url: 'https://sandbox.birrung.com.au/uploads/screens/special_e127.jpg', fileSize: '0', pptData: '' },
    { fromDate: '2026-12-31', toDate: '2026-12-31', startTime: '00:00', endTime: '23:59:59',
      type: 'url', url: PLAY_URL, fileSize: '0', pptData: '' },
  ],
});

/** An undated session every day, plus a December session whose window runs past midnight. */
const DATED_AND_UNDATED = JSON.stringify({
  data: [
    { fromDate: '', toDate: '', startTime: '14:41', endTime: '14:45:59', type: 'image',
      url: 'https://sandbox.birrung.com.au/uploads/screens/everyday.mp4', fileSize: '1', pptData: '' },
    { fromDate: '2026-12-01', toDate: '2026-12-31', startTime: '14:46', endTime: '02:46:59', type: 'image',
      url: 'https://sandbox.birrung.com.au/uploads/screens/december.mp4', fileSize: '1', pptData: '' },
  ],
});

/** An all-day session every day, plus a timed session that only exists in a date window. */
const OVERLAPPING_DATED = JSON.stringify({
  data: [
    { fromDate: '', toDate: '', startTime: '00:00', endTime: '23:59:59', type: 'image',
      url: 'https://sandbox.birrung.com.au/uploads/screens/forever.jpg', fileSize: '1', pptData: '' },
    { fromDate: '', toDate: '', startTime: '09:00', endTime: '17:00', type: 'image',
      url: 'https://sandbox.birrung.com.au/uploads/screens/daily.jpg', fileSize: '1', pptData: '' },
    { fromDate: '2026-12-10', toDate: '2026-12-12', startTime: '09:00', endTime: '17:00', type: 'image',
      url: 'https://sandbox.birrung.com.au/uploads/screens/promo.jpg', fileSize: '1', pptData: '' },
  ],
});

/** An in-memory stand-in for the on-device manifest cache. */
function sourceWith(bodies: Record<string, string>): ManifestSource {
  return (playUrl: string): PlaylistManifest | null => {
    const raw = bodies[playUrl];
    return raw === undefined ? null : parseManifest(raw);
  };
}
const withManifest = (): ManifestSource => sourceWith({ [PLAY_URL]: MANIFEST });
const emptySource = (): ManifestSource => sourceWith({});

const at = (hour: number, minute: number): number => hour * 3600 + minute * 60;
const sched = (body: string, src: ManifestSource = withManifest()) =>
  parseSchedule(body, 'c', 'm', src);

describe('the playlist manifest', () => {
  test('parses items and durations', () => {
    const m = parseManifest(MANIFEST);
    assert.notEqual(m, null);
    assert.equal(m!.items.length, 3);
    assert.equal(m!.version, '2026-12-01 01:39:41');
    assert.equal(m!.defaultSlideSec, 10);
    assert.equal(m!.items[2].kind, 'video');
    assert.equal(m!.items[2].durationSec, 9);
  });

  test('the JSON form adds the json flag', () => {
    assert.equal(manifestUrl(PLAY_URL), PLAY_URL + '?json=1');
    assert.equal(manifestUrl('https://x/play/a?b=1'), 'https://x/play/a?b=1&json=1');
  });

  test('playlist URLs are recognised and ordinary ones are not', () => {
    assert.equal(isPlaylistUrl(PLAY_URL), true);
    assert.equal(isPlaylistUrl(PLAY_URL + '?json=1'), true);
    assert.equal(isPlaylistUrl('https://x/uploads/screens/special_e127.jpg'), false);
    assert.equal(isPlaylistUrl(''), false);
  });

  test('an HTML page is never accepted as a manifest', () => {
    // The endpoint answers 200 with the player page when json=1 is missing; caching that
    // would replace a working playlist with one that can never expand.
    assert.equal(parseManifest('<!DOCTYPE html><html><body>hi</body></html>'), null);
    assert.equal(parseManifest('{"name":"x"}'), null);   // no items array
  });
});

describe('expanding a playlist session', () => {
  test('a playlist session expands into its items', () => {
    const s = sched(TIMED_SESSIONS);
    assert.equal(s.playlists.length, 3);
    for (const p of s.playlists) assert.equal(p.files.length, 3);
  });

  test('sessions sharing a playlist share the same local files', () => {
    // The backend points all three sessions at one playlist. If item ids were derived from
    // the slot index the same three files would be downloaded three times.
    const s = sched(TIMED_SESSIONS);
    const a = s.playlists[0], b = s.playlists[2];
    for (let i = 0; i < 3; i++) {
      assert.equal(localFileName(a.files[i]), localFileName(b.files[i]));
    }
  });

  test('items keep their kind, duration and manifest order', () => {
    const p = sched(TIMED_SESSIONS).playlists[0];
    assert.equal(isImage(p.files[0]), true);
    assert.equal(isVideo(p.files[2]), true);
    assert.equal(p.files[0].imageDurationSec, 10);
    assert.equal(p.files[0].order, 1);
    assert.equal(p.files[2].order, 3);
  });

  test('a playlist is never treated as a file or as web content', () => {
    // type:"image" must not make it downloadable, type:"url" must not make it a WebView.
    for (const type of ['image', 'url']) {
      const f = mediaFileFromJson({ type, url: PLAY_URL });
      assert.equal(fileIsPlaylist(f), true);
      assert.equal(isWeb(f), false);
      assert.equal(isImage(f), false);
      assert.equal(isVideo(f), false);
    }
  });

  test('a session is dropped until its manifest is cached', () => {
    // Before the resolver has run there is nothing to play and nothing to download. The
    // session must disappear rather than leave a URL the downloader would save as a .jpg.
    assert.equal(sched(TIMED_SESSIONS, emptySource()).playlists.length, 0);
  });
});

describe('editing a playlist in the admin panel', () => {
  const item = (f: string, kind = 'image', dur = 10) =>
    ({ kind, url: `https://sandbox.birrung.com.au/uploads/playlists/${f}`, dur, name: f });
  const manifestOf = (...files: ReturnType<typeof item>[]) =>
    JSON.stringify({ name: 'Ananth', version: 'v', slide: 10, gap: false, items: files });

  const A = item('pl15_a.png'), B = item('pl15_b.jpg');
  const C = item('pl15_c.mp4', 'video', 9), D = item('pl15_d.png');

  const localNames = (manifest: string): string[] =>
    sched(TIMED_SESSIONS, sourceWith({ [PLAY_URL]: manifest }))
      .playlists[0].files.map(localFileName);

  const V1 = manifestOf(A, B, C);
  const V2 = manifestOf(A, B, C, D);                 // one appended
  const INSERTED_FIRST = manifestOf(D, A, B, C);     // one inserted at the front

  test('an item added in the panel appears on the next refresh', () => {
    assert.equal(localNames(V1).length, 3);
    assert.equal(localNames(V2).length, 4);
  });

  test('adding an item does not re-download the existing ones', () => {
    const before = localNames(V1), after = localNames(V2);
    for (const n of before) assert.ok(after.includes(n), `${n} must keep its local file`);
  });

  test('inserting an item at the front does not rename the rest', () => {
    // The expensive mistake: ids taken from an item's position would change for every item
    // after an insertion, so a one-item edit would re-download the whole playlist.
    const before = localNames(V1), after = localNames(INSERTED_FIRST);
    assert.equal(after.length, 4);
    for (const n of before) assert.ok(after.includes(n), `${n} must keep its local file`);
  });

  test('inserting an item still changes the play order', () => {
    const p = sched(TIMED_SESSIONS, sourceWith({ [PLAY_URL]: INSERTED_FIRST })).playlists[0];
    assert.ok(p.files[0].url.endsWith('pl15_d.png'));
    assert.equal(p.files[0].order, 1);
    assert.equal(p.files[3].order, 4);
  });

  test('removing an item drops it from the session', () => {
    assert.equal(localNames(V2).length, 4);
    assert.equal(localNames(V1).length, 3);
  });
});

describe('the content_updated flag', () => {
  test('is read in either form the backend sends it', () => {
    for (const v of ['1', ' 1 ', 'true', 1, true]) assert.equal(updateMeans(v), true, String(v));
  });

  test('anything else means no update', () => {
    // Misreading this as "yes" costs a wasted request; misreading it as "no" leaves a screen
    // showing content the client has already changed, so only a known yes counts.
    for (const v of ['0', '', '  ', '2', 'yes', 'null', null, undefined, 0, 2]) {
      assert.equal(updateMeans(v), false, `should not mean updated: ${String(v)}`);
    }
  });

  test('an MQTT payload can announce an update', () => {
    assert.equal(announcedIn('{"content_updated":1}'), true);
    assert.equal(announcedIn('{"content_updated":"1","x":2}'), true);
    assert.equal(announcedIn('{"content_updated":0}'), false);
  });

  test('a non-JSON MQTT payload is not an announcement', () => {
    // The message has historically been a bare trigger such as "CALL_API".
    for (const m of ['CALL_API', '', 'not json', '[1,2]', null]) {
      assert.equal(announcedIn(m), false, String(m));
    }
  });

  test('the flag is found on the sessions, not just the root', () => {
    // The backend puts content_updated on each entry inside "data". Reading only the root
    // answered "no" to every announcement it ever made.
    const body = JSON.stringify({ success: 'ok', status: 1, data: [
      { startTime: '06:00', endTime: '11:00:59', content_updated: '0' },
      { startTime: '11:01', endTime: '14:10:59', content_updated: '1' },
    ]});
    assert.equal(announcedIn(body), true);
    assert.equal(announcedInSchedule(JSON.parse(body) as Record<string, unknown>), true);
  });

  test('a futured session can announce an update too', () => {
    assert.equal(announcedIn('{"data":[{"content_updated":"0"}],"futured_sessions":[{"content_updated":"1"}]}'), true);
  });

  test('every session saying no means no', () => {
    const body = '{"status":1,"data":[{"content_updated":"0"},{"content_updated":"0"}],"futured_sessions":[]}';
    assert.equal(announcedIn(body), false);
    assert.equal(announcedInSchedule(JSON.parse(body) as Record<string, unknown>), false);
  });

  test('a root-level flag still works if the backend ever moves it', () => {
    assert.equal(announcedIn('{"content_updated":"1","data":[{"content_updated":"0"}]}'), true);
  });

  test('a schedule with no flag anywhere announces nothing', () => {
    assert.equal(announcedIn('{"status":1,"data":[{"startTime":"06:00","endTime":"11:00:59"}]}'), false);
    assert.equal(announcedInSchedule(null), false);
  });
});

describe('choosing what is on screen', () => {
  test('a timed session plays inside its window only', () => {
    const s = sched(TIMED_SESSIONS);
    assert.notEqual(getActivePlaylistAt(s, at(10, 0), '2026-12-02'), null);
    assert.equal(getActivePlaylistAt(s, at(11, 30), '2026-12-02'), null);   // between sessions
    assert.equal(getActivePlaylistAt(s, at(20, 0), '2026-12-02'), null);    // after the last
  });

  test('a special session is invisible on other days', () => {
    const p = getActivePlaylistAt(sched(FOREVER_PLUS_SPECIAL), at(12, 0), '2026-12-02');
    assert.notEqual(p, null);
    assert.equal(isFutured(p!), false);     // the ordinary all-day session runs
  });

  test('a special session overrides the all-day session on its date', () => {
    const p = getActivePlaylistAt(sched(FOREVER_PLUS_SPECIAL), at(12, 0), '2026-12-25');
    assert.notEqual(p, null);
    assert.equal(isFutured(p!), true);
    assert.equal(p!.files.length, 1);       // a single direct image, not a playlist
  });

  test('the regular schedule resumes by itself after the special day', () => {
    const p = getActivePlaylistAt(sched(FOREVER_PLUS_SPECIAL), at(9, 0), '2026-12-26');
    assert.notEqual(p, null);
    assert.equal(isFutured(p!), false);
  });

  test('a special session can itself be a playlist', () => {
    // The 31 Dec entry arrives as type:"url" pointing at a playlist.
    const p = getActivePlaylistAt(sched(FOREVER_PLUS_SPECIAL), at(18, 0), '2026-12-31');
    assert.notEqual(p, null);
    assert.equal(isFutured(p!), true);
    assert.equal(p!.files.length, 3);
  });

  test('special content is downloaded ahead of its date', () => {
    // Every session is in the schedule regardless of date, so the sync downloads a special
    // session's content before the day arrives rather than on the morning itself.
    const s = sched(FOREVER_PLUS_SPECIAL);
    assert.equal(s.playlists.length, 3);
    assert.ok(allFiles(s).length >= 4);
  });

  test('date ranges are inclusive at both ends', () => {
    const p = makePlaylist({
      id: 'x', name: 'x', startTime: '00:00', endTime: '23:59:59', files: [],
      fromDate: '2026-12-24', toDate: '2026-12-26',
    });
    for (const d of ['2026-12-24', '2026-12-25', '2026-12-26']) assert.equal(appliesOn(p, d), true, d);
    for (const d of ['2026-12-23', '2026-12-27']) assert.equal(appliesOn(p, d), false, d);
  });
});

describe('dates on ordinary sessions', () => {
  test('an undated session runs on every day', () => {
    const s = sched(DATED_AND_UNDATED);
    for (const day of ['2026-11-30', '2026-12-15', '2027-03-04']) {
      const p = getActivePlaylistAt(s, at(14, 43), day);
      assert.notEqual(p, null, `empty dates must mean every day: ${day}`);
      assert.equal(p!.fromDate, '');
    }
  });

  test('a dated session only runs inside its dates', () => {
    const s = sched(DATED_AND_UNDATED);
    assert.notEqual(getActivePlaylistAt(s, at(15, 0), '2026-12-15'), null);
    assert.equal(getActivePlaylistAt(s, at(15, 0), '2026-11-30'), null, 'before the range');
    assert.equal(getActivePlaylistAt(s, at(15, 0), '2027-01-02'), null, 'after the range');
  });

  test('a dated session still obeys its start and end time', () => {
    // Being inside the date range is not on its own enough to play.
    assert.equal(getActivePlaylistAt(sched(DATED_AND_UNDATED), at(10, 0), '2026-12-15'), null);
  });

  test('the two sessions hand over at their boundary', () => {
    const s = sched(DATED_AND_UNDATED);
    const before = getActivePlaylistAt(s, at(14, 43), '2026-12-15');
    const after = getActivePlaylistAt(s, at(14, 47), '2026-12-15');
    assert.notEqual(before, null);
    assert.notEqual(after, null);
    assert.notEqual(before!.id, after!.id, 'the dated session takes over at 14:46');
  });
});

describe('a window that runs past midnight', () => {
  test('is judged on the day it started', () => {
    // 14:46 -> 02:46:59, dated for December. At 01:00 on 16 Dec the screen is still inside
    // the session that began on the evening of the 15th.
    const s = sched(DATED_AND_UNDATED);
    assert.notEqual(getActivePlaylistAt(s, at(20, 0), '2026-12-15'), null);
    assert.notEqual(getActivePlaylistAt(s, at(1, 0), '2026-12-16'), null,
      'the small hours belong to the previous evening');
  });

  test('the last night of a range is not cut off at midnight', () => {
    // The range ends on 31 Dec, so the session starting that evening must play through to
    // 02:46 on 1 January rather than stopping dead at midnight.
    const s = sched(DATED_AND_UNDATED);
    assert.notEqual(getActivePlaylistAt(s, at(1, 0), '2027-01-01'), null);
    assert.equal(getActivePlaylistAt(s, at(20, 0), '2027-01-01'), null,
      "but the new day's own window is outside the range");
  });

  test('the morning before a range starts stays empty', () => {
    // 01:00 on 1 Dec belongs to 30 Nov, which is outside the range.
    assert.equal(getActivePlaylistAt(sched(DATED_AND_UNDATED), at(1, 0), '2026-12-01'), null);
  });

  test('dayBefore handles month and year boundaries', () => {
    assert.equal(dayBefore('2026-12-01'), '2026-11-30');
    assert.equal(dayBefore('2027-01-01'), '2026-12-31');
    assert.equal(dayBefore('2028-03-01'), '2028-02-29');   // leap year
    assert.equal(dayBefore('nonsense'), '');
  });
});

describe('which session wins', () => {
  test('a dated session beats an undated one covering the same hours', () => {
    const p = getActivePlaylistAt(sched(OVERLAPPING_DATED), at(12, 0), '2026-12-11');
    assert.notEqual(p, null);
    assert.equal(hasDateRange(p!), true, 'the session configured for these dates is the specific one');
  });

  test('the undated session returns once the dated one has passed', () => {
    const p = getActivePlaylistAt(sched(OVERLAPPING_DATED), at(12, 0), '2026-12-20');
    assert.notEqual(p, null);
    assert.equal(hasDateRange(p!), false, 'nothing has to be switched back');
    assert.equal(isFullDay(p!), false, 'and it is still the timed session, not the all-day one');
  });

  test('a timed session still beats the all-day session outside any date range', () => {
    // The pre-existing rule must survive the new date axis.
    const s = sched(OVERLAPPING_DATED);
    assert.equal(isFullDay(getActivePlaylistAt(s, at(12, 0), '2026-12-20')!), false);
    assert.equal(isFullDay(getActivePlaylistAt(s, at(20, 0), '2026-12-20')!), true);
  });

  test('a dated ordinary session is not treated as a futured one', () => {
    // Dates alone must not promote a session above the schedule it sits inside: only the
    // futured_sessions array does that.
    const s = sched(DATED_AND_UNDATED);
    for (const p of s.playlists) assert.equal(isFutured(p), false, 'no ordinary session is futured');
    assert.equal(hasDateRange(s.playlists[1]), true);
  });

  test('a futured session still outranks a dated ordinary one', () => {
    const p = getActivePlaylistAt(sched(FOREVER_PLUS_SPECIAL), at(12, 0), '2026-12-25');
    assert.notEqual(p, null);
    assert.equal(isFutured(p!), true);
  });
});

describe('which files a report covers', () => {
  test('only playlist-backed items count as playlist content', () => {
    const s = sched(FOREVER_PLUS_SPECIAL);
    // The direct 25 Dec image is content too, but it did not come from a playlist URL.
    assert.ok(allFiles(s).length > playlistBackedFiles(s).length);
    assert.ok(playlistBackedFiles(s).length > 0);
    for (const f of playlistBackedFiles(s)) {
      assert.equal(isPlaylistUrl(f.url), false, 'a playlist item carries its own real URL');
    }
  });

  test('a schedule with no playlists has nothing to report', () => {
    assert.equal(playlistBackedFiles(sched(DATED_AND_UNDATED)).length, 0);
  });
});

describe('how a schedule is stored', () => {
  test('both arrays are kept and stay readable', () => {
    const stored = bundleSchedule('[{"startTime":"00:00","endTime":"24:00"}]',
      JSON.parse('[{"fromDate":"2026-12-25","toDate":"2026-12-25"}]') as unknown[]);
    assert.ok(stored.includes('futured_sessions'));
    assert.equal((JSON.parse(storedDataArray(stored)) as unknown[]).length, 1);
    assert.notEqual(storedFuturedSessions(stored), null);
  });

  test('a schedule stored by an older build still parses', () => {
    // Older installs hold the bare "data" array. It must keep working until the next refresh.
    const legacy = '[{"startTime":"00:00","endTime":"24:00","type":"image","url":"https://x/a.jpg"}]';
    assert.equal(sched(legacy).playlists.length, 1);
    assert.equal(storedDataArray(''), '[]');   // nothing stored yet
  });
});
