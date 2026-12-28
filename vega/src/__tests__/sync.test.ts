/**
 * Ported from the contract stated in signage/sync/ContentSyncManager.java.
 *
 * The cases that matter most are the ORDERING ones. The Java class is written the way it is
 * because of two field failures: content was deleted before its replacement had downloaded
 * (blank screen), and the loader bar reset or stalled. Those are pinned here.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { type ContentSchedule } from '../signage/model/contentSchedule.ts';
import { makeMediaFile, localFileName, type MediaFile } from '../signage/model/mediaFile.ts';
import { makePlaylist } from '../signage/model/playlist.ts';
import { LocalStorageManager } from '../signage/storage/localStorageManager.ts';
import { ContentSyncManager, type SyncCallback } from '../signage/sync/contentSyncManager.ts';
import { type SyncReport } from '../signage/sync/syncReport.ts';
import { HTML_HEADER, MP4_HEADER, MemoryFs, body } from './memoryFs.ts';

const DIR = '/data/Birrung';

function video(id: string, size: number): MediaFile {
  return makeMediaFile(id, 'video', `https://x/${id}.mp4`, size, '', 0, 0);
}

/** A session that is on air whatever the clock says, so the tests never depend on the time. */
function alwaysOn(files: MediaFile[], extra: Record<string, unknown> = {}) {
  return makePlaylist({ id: 'p1', startTime: '00:00', endTime: '23:59:59', files, ...extra });
}

function schedule(...playlists: ReturnType<typeof makePlaylist>[]): ContentSchedule {
  return { companyName: 'Birrung', timezone: '', mqttUrl: '', playlists };
}

interface Recorded {
  ready: string[];
  progress: number[];
  report: SyncReport | null;
}

function recorder(): { cb: SyncCallback; rec: Recorded } {
  const rec: Recorded = { ready: [], progress: [], report: null };
  return {
    rec,
    cb: {
      onFileReady: f => rec.ready.push(f.id),
      onProgress: (_f, pct) => rec.progress.push(pct),
      onComplete: r => {
        rec.report = r;
      },
    },
  };
}

async function fixture(company = 'Birrung') {
  const fs = new MemoryFs();
  const storage = new LocalStorageManager(fs, company);
  await storage.init();
  const sync = new ContentSyncManager(fs, storage, () => {});
  return { fs, storage, sync };
}

describe('ContentSyncManager downloads', () => {
  test('fetches what is missing and reports each file ready', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 100);
    const b = video('b', 200);
    for (const f of [a, b]) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, f.fileSize) });
    }
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([a, b])), { allowCleanup: true }, cb);

    assert.equal(report.downloaded, 2);
    assert.equal(report.failed.length, 0);
    assert.deepEqual(rec.ready, ['a', 'b']);
    assert.equal(fs.exists(storage.localPath(a)), true);
    assert.equal(fs.exists(storage.localPath(b)), true);
  });

  test('the ACTIVE session is fetched before anything else', async () => {
    const { fs, sync } = await fixture();
    const later = video('later', 10);
    const now = video('now', 10);
    for (const f of [later, now]) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 10) });
    }
    // The inactive session is listed first; the active one must still download first.
    const inactive = makePlaylist({ id: 'off', startTime: '03:00', endTime: '03:01', files: [later] });
    const { cb } = recorder();

    await sync.sync(schedule(inactive, alwaysOn([now])), { allowCleanup: true }, cb);

    assert.deepEqual(fs.downloads, [now.url, later.url]);
  });

  test('a file already present and valid is not re-fetched', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 100);
    fs.seed(storage.localPath(a), body(MP4_HEADER, 100));
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);

    assert.equal(report.alreadyPresent, 1);
    assert.equal(report.downloaded, 0);
    assert.deepEqual(fs.downloads, []);
    assert.deepEqual(rec.ready, ['a']);
  });

  test('a stored file that is actually an error page is replaced', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 0); // no stated size, so the sniff decides
    fs.seed(storage.localPath(a), body(HTML_HEADER, 300));
    fs.responses.set(a.url, { status: 200, bytes: body(MP4_HEADER, 300) });
    const { cb } = recorder();

    const report = await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);

    assert.equal(report.downloaded, 1);
    assert.deepEqual(fs.downloads, [a.url]);
  });

  test('a download that arrives as an error page is deleted, not played', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 0);
    fs.responses.set(a.url, { status: 200, bytes: body(HTML_HEADER, 300) });
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);

    assert.equal(report.downloaded, 0);
    assert.equal(report.failed.length, 1);
    assert.equal(fs.exists(storage.localPath(a)), false);
    assert.deepEqual(rec.ready, [], 'never announced as ready');
  });

  test('streamed and expanded kinds are announced ready but never downloaded', async () => {
    const { fs, sync } = await fixture();
    const yt = makeMediaFile('yt', 'video', 'https://www.youtube.com/watch?v=abc', 0, '', 0, 0);
    const deck = makeMediaFile('ppt', 'ppt', 'https://x/deck.pptx', 0, '', 1, 0);
    const list = makeMediaFile('pl', 'image', 'https://sandbox.birrung.com.au/play/xyz', 0, '', 2, 0);
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([yt, deck, list])), { allowCleanup: true }, cb);

    assert.deepEqual(fs.downloads, [], 'nothing fetched');
    assert.deepEqual(rec.ready.sort(), ['pl', 'ppt', 'yt']);
    assert.equal(report.downloaded, 0);
  });

  test('a file that cannot fit is recorded as a shortfall, and smaller ones still land', async () => {
    const { fs, sync } = await fixture();
    const huge = makeMediaFile('huge', 'video', 'https://x/huge.mp4', 50_000, '', 0, 0);
    const small = makeMediaFile('small', 'video', 'https://x/small.mp4', 100, '', 1, 0);
    fs.freeDisk = 1024 * 1024 * 1024 + 1000; // 1000 bytes of budget after the safety margin
    fs.responses.set(small.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb } = recorder();

    const report = await sync.sync(schedule(alwaysOn([huge, small])), { allowCleanup: true }, cb);

    assert.deepEqual(report.shortfall.map(f => f.id), ['huge']);
    assert.equal(report.downloaded, 1);
    assert.deepEqual(fs.downloads, [small.url]);
  });
});

describe('ContentSyncManager ordering guarantees', () => {
  test('old content is deleted only AFTER the replacement is on disk', async () => {
    const { fs, storage, sync } = await fixture();
    const outgoing = video('outgoing', 100);
    const incoming = video('incoming', 100);
    fs.seed(storage.localPath(outgoing), body(MP4_HEADER, 100));

    const seenWhenIncomingLanded: string[] = [];
    fs.responses.set(incoming.url, { status: 200, bytes: body(MP4_HEADER, 100) });

    const { cb } = recorder();
    const wrapped: SyncCallback = {
      ...cb,
      onFileReady: f => {
        if (f.id === 'incoming') seenWhenIncomingLanded.push(...fs.names(DIR));
        cb.onFileReady(f);
      },
    };

    await sync.sync(schedule(alwaysOn([incoming])), { allowCleanup: true }, wrapped);

    assert.ok(
      seenWhenIncomingLanded.includes(localFileName(outgoing)),
      'the outgoing file was still on disk when the new one became ready',
    );
    assert.equal(fs.exists(storage.localPath(outgoing)), false, 'and is gone by the end');
    assert.equal(fs.exists(storage.localPath(incoming)), true);
  });

  test('the file currently on screen survives a sync that no longer references it', async () => {
    const { fs, storage, sync } = await fixture();
    const onScreen = video('onscreen', 100);
    const fresh = video('fresh', 100);
    fs.seed(storage.localPath(onScreen), body(MP4_HEADER, 100));
    fs.responses.set(fresh.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb } = recorder();

    await sync.sync(
      schedule(alwaysOn([fresh])),
      { allowCleanup: true, protectedFileName: localFileName(onScreen) },
      cb,
    );

    assert.equal(fs.exists(storage.localPath(onScreen)), true);
  });

  test('a file downloaded during this run is never cleaned up by the same run', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 100);
    fs.responses.set(a.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb } = recorder();

    await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);
    assert.equal(fs.exists(storage.localPath(a)), true);
  });

  test('OFFLINE: nothing is validated and nothing is deleted', async () => {
    const { fs, storage, sync } = await fixture();
    // A stored file that WOULD fail validation, plus unreferenced content.
    const a = video('a', 0);
    fs.seed(storage.localPath(a), body(HTML_HEADER, 300));
    fs.seed(`${DIR}/orphan.mp4`, body(MP4_HEADER, 50));
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([a])), { allowCleanup: false }, cb);

    assert.equal(report.alreadyPresent, 1, 'trusted without validation');
    assert.deepEqual(fs.downloads, []);
    assert.equal(fs.exists(storage.localPath(a)), true, 'the only copy is kept');
    assert.equal(fs.exists(`${DIR}/orphan.mp4`), true, 'fallback content is kept');
    assert.deepEqual(rec.ready, ['a']);
  });

  test('cancelling mid-run stops the downloads and skips the cleanup', async () => {
    // The screen closing part-way through. Shutdown must never wipe good content, and the
    // files not yet reached must not be fetched.
    const { fs, sync } = await fixture();
    const a = makeMediaFile('a', 'video', 'https://x/a.mp4', 100, '', 0, 0);
    const b = makeMediaFile('b', 'video', 'https://x/b.mp4', 100, '', 1, 0);
    fs.seed(`${DIR}/orphan.mp4`, body(MP4_HEADER, 50));
    for (const f of [a, b]) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    }
    const { cb } = recorder();
    const wrapped: SyncCallback = {
      ...cb,
      onFileReady: f => {
        cb.onFileReady(f);
        if (f.id === 'a') sync.cancel();
      },
    };

    await sync.sync(schedule(alwaysOn([a, b])), { allowCleanup: true }, wrapped);

    assert.deepEqual(fs.downloads, [a.url], 'stopped before b');
    assert.equal(fs.exists(`${DIR}/orphan.mp4`), true, 'cleanup skipped on shutdown');
  });

  test('cancel() does not leak into the NEXT sync', async () => {
    // sync() clears the flag on entry, exactly as the Java does, so a stale cancel from a
    // previous run cannot silently disable a later one.
    const { fs, sync } = await fixture();
    const a = video('a', 100);
    fs.responses.set(a.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb } = recorder();

    sync.cancel();
    const report = await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);
    assert.equal(report.downloaded, 1);
  });

  test('cleanup removes content the schedule dropped', async () => {
    const { fs, storage, sync } = await fixture();
    const kept = video('kept', 100);
    fs.seed(storage.localPath(kept), body(MP4_HEADER, 100));
    fs.seed(`${DIR}/dropped.mp4`, body(MP4_HEADER, 50));
    const { cb } = recorder();

    await sync.sync(schedule(alwaysOn([kept])), { allowCleanup: true }, cb);

    assert.equal(fs.exists(storage.localPath(kept)), true);
    assert.equal(fs.exists(`${DIR}/dropped.mp4`), false);
  });
});

describe('ContentSyncManager progress', () => {
  test('rises monotonically, stays below 100 while working, then reports exactly 100', async () => {
    const { fs, sync } = await fixture();
    const files = [video('a', 100), video('b', 100), video('c', 100)];
    for (const f of files) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    }
    const { cb, rec } = recorder();

    await sync.sync(schedule(alwaysOn(files)), { allowCleanup: true }, cb);

    assert.ok(rec.progress.length > 0, 'progress was reported');
    for (let i = 1; i < rec.progress.length; i++) {
      assert.ok(rec.progress[i]! > rec.progress[i - 1]!, `not monotonic: ${rec.progress}`);
    }
    assert.equal(rec.progress.at(-1), 100, 'ends at a real 100');
    assert.ok(
      rec.progress.slice(0, -1).every(p => p <= 99),
      `100 was reported before the work finished: ${rec.progress}`,
    );
  });

  test('files of unknown size still advance the bar instead of freezing it', async () => {
    const { fs, sync } = await fixture();
    const files = [video('a', 0), video('b', 0)];
    for (const f of files) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    }
    const { cb, rec } = recorder();

    await sync.sync(schedule(alwaysOn(files)), { allowCleanup: true }, cb);

    assert.ok(rec.progress.length >= 2, `expected movement, got ${rec.progress}`);
    assert.equal(rec.progress.at(-1), 100);
  });

  test('nothing to download reports no progress at all, rather than a stuck bar', async () => {
    const { fs, storage, sync } = await fixture();
    const a = video('a', 100);
    fs.seed(storage.localPath(a), body(MP4_HEADER, 100));
    const { cb, rec } = recorder();

    await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);
    assert.deepEqual(rec.progress, []);
  });

  test('progress tracks only the ACTIVE session, not the whole schedule', async () => {
    const { fs, sync } = await fixture();
    const now = video('now', 100);
    const later = video('later', 100);
    for (const f of [now, later]) {
      fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    }
    const off = makePlaylist({ id: 'off', startTime: '03:00', endTime: '03:01', files: [later] });
    const { cb, rec } = recorder();

    await sync.sync(schedule(alwaysOn([now]), off), { allowCleanup: true }, cb);

    assert.equal(rec.progress.at(-1), 100, 'the active session alone decides 100%');
  });
});

describe('ContentSyncManager resilience', () => {
  test('a failing file does not stop the rest, and is reported', async () => {
    const { fs, storage, sync } = await fixture();
    const bad = makeMediaFile('bad', 'video', 'https://x/bad.mp4', 100, '', 0, 0);
    const good = makeMediaFile('good', 'video', 'https://x/good.mp4', 100, '', 1, 0);
    fs.responses.set(bad.url, { status: 500, bytes: body(HTML_HEADER, 20) });
    fs.responses.set(good.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb, rec } = recorder();

    const report = await sync.sync(schedule(alwaysOn([bad, good])), { allowCleanup: true }, cb);

    assert.deepEqual(report.failed.map(f => f.id), ['bad']);
    assert.equal(report.downloaded, 1);
    assert.deepEqual(rec.ready, ['good']);
    assert.equal(fs.exists(storage.localPath(good)), true);
  });

  test('onComplete always fires, and carries the usage figures', async () => {
    const { fs, sync } = await fixture();
    const a = video('a', 100);
    fs.responses.set(a.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const { cb, rec } = recorder();

    await sync.sync(schedule(alwaysOn([a])), { allowCleanup: true }, cb);

    assert.notEqual(rec.report, null);
    assert.equal(rec.report!.usageBytes, 100);
    assert.ok(rec.report!.budgetBytes > 0);
  });

  test('an empty schedule completes cleanly', async () => {
    const { sync } = await fixture();
    const { cb, rec } = recorder();
    const report = await sync.sync(schedule(), { allowCleanup: true }, cb);
    assert.equal(report.downloaded, 0);
    assert.notEqual(rec.report, null);
  });

  test('the same file in two sessions is downloaded once', async () => {
    const { fs, sync } = await fixture();
    const shared = video('shared', 100);
    fs.responses.set(shared.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    const second = makePlaylist({ id: 'p2', startTime: '03:00', endTime: '03:01', files: [shared] });
    const { cb } = recorder();

    const report = await sync.sync(schedule(alwaysOn([shared]), second), { allowCleanup: true }, cb);

    assert.deepEqual(fs.downloads, [shared.url]);
    assert.equal(report.downloaded, 1);
  });
});
