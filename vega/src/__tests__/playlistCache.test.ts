/**
 * Ported from signage/playlist/PlaylistReadiness.java, PlaylistManifestStore.java,
 * PlaylistResolver.java and PlaylistReadyReporter.java.
 *
 * The fingerprint cases carry values produced by running the Java original, so the two
 * platforms provably agree: a screen that reported under Android and is later re-flashed with
 * the Vega build must not re-report content the backend has already confirmed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { type ContentSchedule, parseSchedule } from '../signage/model/contentSchedule.ts';
import { makeMediaFile, localFileName } from '../signage/model/mediaFile.ts';
import { makePlaylist } from '../signage/model/playlist.ts';
import { PlaylistManifestStore } from '../signage/playlist/playlistManifestStore.ts';
import { fingerprint, mark, shouldReport } from '../signage/playlist/playlistReadiness.ts';
import { reportIfReady } from '../signage/playlist/playlistReadyReporter.ts';
import {
  RECHECK_INTERVAL_MS, playlistUrlsIn, resolvePlaylists, type GetText,
} from '../signage/playlist/playlistResolver.ts';
import { isSuccessBody } from '../signage/status/contentStatusApi.ts';
import { LocalStorageManager } from '../signage/storage/localStorageManager.ts';
import { MemoryKeyValueStore } from './memoryKeyValueStore.ts';
import { MP4_HEADER, MemoryFs, body } from './memoryFs.ts';

const PLAY_URL = 'https://sandbox.birrung.com.au/play/fybjvut924v3';

const MANIFEST = JSON.stringify({
  version: '7',
  items: [
    { id: '11', type: 'video', url: 'https://sandbox.birrung.com.au/uploads/a.mp4', duration: 10 },
    { id: '12', type: 'image', url: 'https://sandbox.birrung.com.au/uploads/b.jpg', duration: 5 },
  ],
});

describe('PlaylistReadiness.fingerprint matches the Java original', () => {
  // Values printed by running PlaylistReadiness.fingerprint under Java on this machine.
  const golden: [string[], string][] = [
    [['a_1f2e3d.mp4'], '1-594cba97428ddc09'],
    [['b.jpg', 'a.mp4'], '2-4420c9d471207b7a'],
    [
      ['screenFile_2026-12-28_03-19-27_9ab3c1.mp4', 'logo_7f.jpg', 'clip_deadbeef.mp4'],
      '3-769c2e79f611b281',
    ],
  ];
  for (const [names, expected] of golden) {
    test(`${names.length} name(s) -> ${expected}`, () => {
      assert.equal(fingerprint(names), expected);
    });
  }

  test('order cannot make unchanged content look new', () => {
    assert.equal(fingerprint(['a.mp4', 'b.jpg']), fingerprint(['b.jpg', 'a.mp4']));
  });

  test('nothing to report fingerprints as empty', () => {
    assert.equal(fingerprint([]), '');
    assert.equal(fingerprint(null), '');
    assert.equal(fingerprint(undefined), '');
  });

  test('adding, removing or replacing an item changes it', () => {
    const base = fingerprint(['a.mp4', 'b.jpg']);
    assert.notEqual(base, fingerprint(['a.mp4', 'b.jpg', 'c.png']), 'added');
    assert.notEqual(base, fingerprint(['a.mp4']), 'removed');
    assert.notEqual(base, fingerprint(['a.mp4', 'b2.jpg']), 'replaced');
  });
});

describe('PlaylistReadiness.mark', () => {
  test('ties a confirmation to the screen that earned it', () => {
    assert.equal(mark('sess1', '2-abc'), 'sess1|2-abc');
    assert.notEqual(mark('sess1', '2-abc'), mark('sess2', '2-abc'));
  });

  test('trims the session and refuses an empty fingerprint', () => {
    assert.equal(mark('  sess1 ', '2-abc'), 'sess1|2-abc');
    assert.equal(mark('sess1', ''), '');
  });
});

describe('PlaylistReadiness.shouldReport', () => {
  test('silent with no content, or while anything is missing', () => {
    assert.equal(shouldReport('', '', true), false);
    assert.equal(shouldReport('f1', '', false), false);
  });

  test('reports new content once, then stays silent', () => {
    assert.equal(shouldReport('f1', '', true), true);
    assert.equal(shouldReport('f1', 'f1', true), false);
    assert.equal(shouldReport('f2', 'f1', true), true);
  });

  test('an announced update is answered even when nothing actually changed', () => {
    // Otherwise the server's flag stays raised for good and every later check refetches
    // every manifest to no purpose.
    assert.equal(shouldReport('f1', 'f1', true, true), true);
  });

  test('an announcement still cannot force a report while items are missing', () => {
    assert.equal(shouldReport('f1', 'f1', false, true), false);
  });
});

describe('PlaylistManifestStore', () => {
  test('stores, reads back, and reports whether anything changed', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());

    assert.equal(await store.has(PLAY_URL), false);
    assert.equal(await store.put(PLAY_URL, MANIFEST), true, 'new');
    assert.equal(await store.put(PLAY_URL, MANIFEST), false, 'identical body is not a change');
    assert.equal(await store.has(PLAY_URL), true);

    const parsed = await store.get(PLAY_URL);
    assert.notEqual(parsed, null);
    assert.equal(parsed!.items.length, 2);
    assert.equal(parsed!.version, '7');
  });

  test('refuses empty urls and empty bodies', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    assert.equal(await store.put('', MANIFEST), false);
    assert.equal(await store.put(PLAY_URL, '   '), false);
    assert.equal(await store.put(PLAY_URL, null), false);
    assert.equal(await store.rawJson(''), '');
    assert.equal(await store.get(PLAY_URL), null);
  });

  test('a check is recorded separately from the body', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    assert.equal(await store.lastCheckedAt(PLAY_URL), 0);
    await store.markChecked(PLAY_URL, 1_700_000_000_000);
    assert.equal(await store.lastCheckedAt(PLAY_URL), 1_700_000_000_000);
    assert.equal(await store.has(PLAY_URL), false, 'a check alone stores no manifest');
  });

  test('the cache survives a new store over the same storage, as it must across a reboot', async () => {
    const kv = new MemoryKeyValueStore();
    await new PlaylistManifestStore(kv).put(PLAY_URL, MANIFEST);
    const reborn = new PlaylistManifestStore(kv);
    assert.equal((await reborn.get(PLAY_URL))!.items.length, 2);
  });

  test('source() serves only what has been primed, so the parser never blocks', async () => {
    const kv = new MemoryKeyValueStore();
    await new PlaylistManifestStore(kv).put(PLAY_URL, MANIFEST);

    const store = new PlaylistManifestStore(kv);
    assert.equal(store.source()(PLAY_URL), null, 'not primed yet');
    await store.prime([PLAY_URL]);
    assert.equal(store.source()(PLAY_URL)!.items.length, 2);
  });
});

describe('PlaylistResolver.playlistUrlsIn', () => {
  test('finds playlist urls in data, futured_sessions and playlists alike', () => {
    const json = JSON.stringify({
      data: [{ url: PLAY_URL }, { url: 'https://x/uploads/a.mp4' }],
      futured_sessions: [{ url: 'https://sandbox.birrung.com.au/play/xmas01' }],
      playlists: [{ url: 'https://sandbox.birrung.com.au/play/third' }],
    });
    assert.deepEqual(playlistUrlsIn(json), [
      PLAY_URL,
      'https://sandbox.birrung.com.au/play/xmas01',
      'https://sandbox.birrung.com.au/play/third',
    ]);
  });

  test('reads a bare array schedule too, and de-duplicates', () => {
    const json = JSON.stringify([{ url: PLAY_URL }, { url: PLAY_URL }]);
    assert.deepEqual(playlistUrlsIn(json), [PLAY_URL]);
  });

  test('unparseable or empty input yields nothing rather than throwing', () => {
    assert.deepEqual(playlistUrlsIn('<html>nope</html>'), []);
    assert.deepEqual(playlistUrlsIn(''), []);
    assert.deepEqual(playlistUrlsIn(null), []);
    assert.deepEqual(playlistUrlsIn('{"data":"not-an-array"}'), []);
  });
});

describe('PlaylistResolver.resolvePlaylists', () => {
  const scheduleJson = JSON.stringify({ data: [{ url: PLAY_URL }] });

  function fetcher(status: number, text: string, seen: string[] = []): GetText {
    return async (url: string) => {
      seen.push(url);
      return { status, text: async () => text };
    };
  }

  test('fetches an unseen playlist and reports a change', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const seen: string[] = [];

    const changed = await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST, seen), {
      log: () => {},
    });

    assert.equal(changed, true);
    assert.equal(seen.length, 1);
    assert.ok(seen[0]!.includes('json=1'), 'asks for the JSON form');
    assert.equal((await store.get(PLAY_URL))!.items.length, 2);
  });

  test('a recently checked playlist is left alone', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const now = 1_700_000_000_000;
    await store.put(PLAY_URL, MANIFEST);
    await store.markChecked(PLAY_URL, now);
    const seen: string[] = [];

    const changed = await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST, seen), {
      now: now + 1000,
      log: () => {},
    });

    assert.equal(changed, false);
    assert.deepEqual(seen, [], 'no request at all');
  });

  test('it is re-asked once the backstop interval has passed', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const now = 1_700_000_000_000;
    await store.put(PLAY_URL, MANIFEST);
    await store.markChecked(PLAY_URL, now);
    const seen: string[] = [];

    await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST, seen), {
      now: now + RECHECK_INTERVAL_MS,
      log: () => {},
    });
    assert.equal(seen.length, 1);
  });

  test('force re-asks immediately, which is what content_updated does', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const now = 1_700_000_000_000;
    await store.put(PLAY_URL, MANIFEST);
    await store.markChecked(PLAY_URL, now);
    const seen: string[] = [];

    await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST, seen), {
      now: now + 1000,
      force: true,
      log: () => {},
    });
    assert.equal(seen.length, 1);
  });

  test('an unchanged manifest is a fetch but not a change', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    await store.put(PLAY_URL, MANIFEST);

    const changed = await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST), {
      force: true,
      log: () => {},
    });
    assert.equal(changed, false);
  });

  test('OFFLINE: the cached manifest is kept, not cleared', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    await store.put(PLAY_URL, MANIFEST);
    const dead: GetText = async () => {
      throw new Error('ENOTFOUND');
    };

    const changed = await resolvePlaylists(store, scheduleJson, dead, {
      force: true,
      log: () => {},
    });

    assert.equal(changed, false);
    assert.equal((await store.get(PLAY_URL))!.items.length, 2, 'still playable offline');
  });

  test('an HTML page served in place of a manifest is never cached', async () => {
    // The endpoint answers 200 with HTML when json=1 is missing or the code is unknown.
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    await store.put(PLAY_URL, MANIFEST);

    const changed = await resolvePlaylists(
      store,
      scheduleJson,
      fetcher(200, '<!DOCTYPE html><html><body>Playlist</body></html>'),
      { force: true, log: () => {} },
    );

    assert.equal(changed, false);
    assert.equal((await store.get(PLAY_URL))!.items.length, 2, 'the good manifest survived');
  });

  test('an HTTP error leaves the cache untouched', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    await store.put(PLAY_URL, MANIFEST);
    const changed = await resolvePlaylists(store, scheduleJson, fetcher(500, 'oops'), {
      force: true,
      log: () => {},
    });
    assert.equal(changed, false);
    assert.equal((await store.get(PLAY_URL))!.items.length, 2);
  });

  test('a failed check still counts as a check, so it is not retried at once', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const now = 1_700_000_000_000;
    await resolvePlaylists(store, scheduleJson, fetcher(500, 'oops'), { now, log: () => {} });
    assert.equal(await store.lastCheckedAt(PLAY_URL), now);
  });

  test('resolving primes the parser, so the schedule can expand straight away', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    await resolvePlaylists(store, scheduleJson, fetcher(200, MANIFEST), { log: () => {} });

    const schedule = parseSchedule(scheduleJson, 'Birrung', '', store.source());
    const files = schedule.playlists.flatMap(p => [...p.files]);
    assert.equal(files.length, 2, 'the playlist expanded into its items');
  });

  test('a schedule with no playlists resolves to no change and no requests', async () => {
    const store = new PlaylistManifestStore(new MemoryKeyValueStore());
    const seen: string[] = [];
    const changed = await resolvePlaylists(
      store,
      JSON.stringify({ data: [{ url: 'https://x/uploads/a.mp4' }] }),
      fetcher(200, MANIFEST, seen),
      { log: () => {} },
    );
    assert.equal(changed, false);
    assert.deepEqual(seen, []);
  });
});

describe('ContentStatusApi.isSuccessBody', () => {
  test('only a positive confirmation counts', () => {
    assert.equal(isSuccessBody('{"success":"ok","status":1}'), true);
    assert.equal(isSuccessBody('{"success":"ok","status":0}'), false, 'status must be 1');
    assert.equal(isSuccessBody('{"status":1}'), false, 'success key required');
    assert.equal(isSuccessBody('{"success":"ok","status":1,"error":"x"}'), false);
  });

  test('a failure dressed as HTTP 200 HTML is still a failure', () => {
    assert.equal(isSuccessBody('<html><body>Not found</body></html>'), false);
    assert.equal(isSuccessBody(''), false);
    assert.equal(isSuccessBody(null), false);
    assert.equal(isSuccessBody('not json at all'), false);
  });

  test('JSON embedded in an HTML page is found, as on Android', () => {
    assert.equal(isSuccessBody('<pre>{"success":"ok","status":1}</pre>'), true);
  });

  test('status sent as a string still counts', () => {
    assert.equal(isSuccessBody('{"success":"ok","status":"1"}'), true);
  });
});

describe('PlaylistReadyReporter', () => {
  const SESSION = '94@vlf9';

  function okFetch(seen: string[] = []) {
    return async (url: string, init: { body: string }) => {
      seen.push(`${url}|${init.body}`);
      return { text: async () => '{"success":"ok","status":1}' };
    };
  }
  const failFetch = async () => ({ text: async () => '{"error":"nope"}' });

  async function setup(downloadedAll: boolean) {
    const fs = new MemoryFs();
    const storage = new LocalStorageManager(fs, 'Birrung');
    await storage.init();

    const a = makeMediaFile('11', 'video', 'https://x/a.mp4', 100, '', 0, 0);
    const b = makeMediaFile('12', 'image', 'https://x/b.jpg', 50, '', 1, 0);
    fs.seed(storage.localPath(a), body(MP4_HEADER, 100));
    if (downloadedAll) fs.seed(storage.localPath(b), body(MP4_HEADER, 50));

    const schedule: ContentSchedule = {
      companyName: 'Birrung',
      timezone: '',
      mqttUrl: '',
      playlists: [
        makePlaylist({
          id: 'p1', startTime: '00:00', endTime: '23:59:59',
          files: [a, b], playlistUrl: PLAY_URL,
        }),
      ],
    };
    return { fs, storage, schedule, a, b };
  }

  test('reports once every item is on disk, then stays silent', async () => {
    const { storage, schedule } = await setup(true);
    const kv = new MemoryKeyValueStore();
    const seen: string[] = [];

    const first = await reportIfReady(kv, SESSION, schedule, storage, okFetch(seen), {
      now: 1_000_000, log: () => {},
    });
    assert.equal(first, 'reported');
    assert.equal(seen.length, 1);
    assert.ok(seen[0]!.includes('update-status'));
    assert.ok(seen[0]!.includes('sessionId=94%40vlf9'), 'the session is urlencoded');

    const second = await reportIfReady(kv, SESSION, schedule, storage, okFetch(seen), {
      now: 1_000_000 + 10 * 60_000, log: () => {},
    });
    assert.equal(second, 'already-confirmed');
    assert.equal(seen.length, 1, 'a settled screen is silent');
  });

  test('stays silent while any item is still missing', async () => {
    const { storage, schedule } = await setup(false);
    const seen: string[] = [];
    const outcome = await reportIfReady(
      new MemoryKeyValueStore(), SESSION, schedule, storage, okFetch(seen),
      { now: 1_000_000, log: () => {} },
    );
    assert.equal(outcome, 'incomplete');
    assert.deepEqual(seen, []);
  });

  test('a failed report is not recorded, so the next sync tries again', async () => {
    const { storage, schedule } = await setup(true);
    const kv = new MemoryKeyValueStore();

    const first = await reportIfReady(kv, SESSION, schedule, storage, failFetch, {
      now: 1_000_000, log: () => {},
    });
    assert.equal(first, 'failed');

    const seen: string[] = [];
    const second = await reportIfReady(kv, SESSION, schedule, storage, okFetch(seen), {
      now: 1_000_000 + MIN_GAP, log: () => {},
    });
    assert.equal(second, 'reported');
    assert.equal(seen.length, 1);
  });

  test('a retry inside the minimum gap is held back', async () => {
    const { storage, schedule } = await setup(true);
    const kv = new MemoryKeyValueStore();
    await reportIfReady(kv, SESSION, schedule, storage, failFetch, { now: 1_000_000, log: () => {} });

    const seen: string[] = [];
    const outcome = await reportIfReady(kv, SESSION, schedule, storage, okFetch(seen), {
      now: 1_000_000 + 5_000, log: () => {},
    });
    assert.equal(outcome, 'rate-limited');
    assert.deepEqual(seen, []);
  });

  test('an announced update is answered even though the content is unchanged', async () => {
    const { storage, schedule } = await setup(true);
    const kv = new MemoryKeyValueStore();
    await reportIfReady(kv, SESSION, schedule, storage, okFetch(), { now: 1_000_000, log: () => {} });

    const seen: string[] = [];
    const outcome = await reportIfReady(kv, SESSION, schedule, storage, okFetch(seen), {
      now: 1_000_000 + MIN_GAP, serverAnnounced: true, log: () => {},
    });
    assert.equal(outcome, 'reported');
    assert.equal(seen.length, 1);
  });

  test('a device re-activated as a different screen reports again', async () => {
    const { storage, schedule } = await setup(true);
    const kv = new MemoryKeyValueStore();
    await reportIfReady(kv, SESSION, schedule, storage, okFetch(), { now: 1_000_000, log: () => {} });

    const seen: string[] = [];
    const outcome = await reportIfReady(kv, 'a-different-screen', schedule, storage, okFetch(seen), {
      now: 1_000_000 + MIN_GAP, log: () => {},
    });
    assert.equal(outcome, 'reported', 'the previous screen’s confirmation is not inherited');
    assert.equal(seen.length, 1);
  });

  test('a schedule with no playlist-backed content is never reported', async () => {
    const fs = new MemoryFs();
    const storage = new LocalStorageManager(fs, 'Birrung');
    await storage.init();
    const plain = makeMediaFile('1', 'video', 'https://x/a.mp4', 10, '', 0, 0);
    const schedule: ContentSchedule = {
      companyName: 'Birrung', timezone: '', mqttUrl: '',
      playlists: [makePlaylist({ id: 'p1', startTime: '00:00', endTime: '23:59:59', files: [plain] })],
    };
    const seen: string[] = [];
    const outcome = await reportIfReady(
      new MemoryKeyValueStore(), SESSION, schedule, storage, okFetch(seen), { log: () => {} },
    );
    assert.equal(outcome, 'no-playlists');
    assert.deepEqual(seen, []);
  });

  test('a streamed item does not block the report, but does identify the set', async () => {
    // A YouTube link is never written to disk. Waiting for it would leave the screen unable to
    // report for as long as it is in the playlist.
    const fs = new MemoryFs();
    const storage = new LocalStorageManager(fs, 'Birrung');
    await storage.init();
    const yt = makeMediaFile('9', 'video', 'https://www.youtube.com/watch?v=abc', 0, '', 0, 0);
    const vid = makeMediaFile('10', 'video', 'https://x/a.mp4', 100, '', 1, 0);
    fs.seed(storage.localPath(vid), body(MP4_HEADER, 100));

    const schedule: ContentSchedule = {
      companyName: 'Birrung', timezone: '', mqttUrl: '',
      playlists: [makePlaylist({
        id: 'p1', startTime: '00:00', endTime: '23:59:59',
        files: [yt, vid], playlistUrl: PLAY_URL,
      })],
    };
    const seen: string[] = [];
    const outcome = await reportIfReady(
      new MemoryKeyValueStore(), SESSION, schedule, storage, okFetch(seen), { log: () => {} },
    );
    assert.equal(outcome, 'reported');
    assert.ok(
      fingerprint([localFileName(yt), localFileName(vid)]).startsWith('2-'),
      'both items identify the set',
    );
  });
});

const MIN_GAP = 60_000;
