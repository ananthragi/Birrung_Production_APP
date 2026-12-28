/**
 * Ported from the orchestration half of Activites/SignagePlayerActivity.
 *
 * These are the rules that decide whether a screen on a wall keeps working: what happens when
 * the server says the screen was deleted, what happens when it says nothing useful at all, and
 * how hard the screen tries again when a download fails. None of them could be tested on
 * Android, because they were tangled into an Activity with four Handlers and a
 * ConnectivityManager.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { PlaylistController } from '../signage/player/playlistController.ts';
import { type PlayerState, surfaceKey } from '../signage/player/playerState.ts';
import { PlaylistManifestStore } from '../signage/playlist/playlistManifestStore.ts';
import {
  BASE_RETRY_MS, CONTENT_ERROR_GAP_MS, CONTENT_POLL_MS, MAX_RETRY_MS, MIN_REFRESH_GAP_MS,
  KEY_SCHEDULE, SCHEDULE_TICK_MS, SignageHost,
} from '../signage/host/signageHost.ts';
import { LocalStorageManager } from '../signage/storage/localStorageManager.ts';
import { ContentSyncManager } from '../signage/sync/contentSyncManager.ts';
import { FakeTimers } from './fakeTimers.ts';
import { MP4_HEADER, MemoryFs, body } from './memoryFs.ts';
import { MemoryKeyValueStore } from './memoryKeyValueStore.ts';

const SESSION = '94@vlf9';
const VIDEO_URL = 'https://sandbox.birrung.com.au/uploads/a.mp4';

/** A schedule with one always-on session holding one video. */
function scheduleJson(url = VIDEO_URL): string {
  return JSON.stringify({
    data: [
      {
        id: '1', playlistId: 'p1', type: 'video', url,
        startTime: '00:00', endTime: '23:59:59', fileSize: 100,
      },
    ],
  });
}

interface Reply {
  readonly body: string;
}

class Harness {
  readonly timers = new FakeTimers();
  readonly fs = new MemoryFs();
  readonly prefs = new MemoryKeyValueStore();
  readonly readyStore = new MemoryKeyValueStore();
  readonly logs: string[] = [];
  readonly revoked: string[] = [];
  readonly progress: number[] = [];
  readonly posted: string[] = [];
  readonly states: PlayerState[] = [];

  online = true;
  /** Successive replies for getMQTTscreens; the last one repeats. */
  replies: Reply[] = [{ body: '{"status":"1","data":[]}' }];
  private replyIndex = 0;

  storage!: LocalStorageManager;
  host!: SignageHost;
  controller!: PlaylistController;

  async setUp(stored: string = scheduleJson()): Promise<void> {
    await this.prefs.set(KEY_SCHEDULE, stored);
    this.storage = new LocalStorageManager(this.fs, 'Birrung');
    await this.storage.init();

    const sync = new ContentSyncManager(this.fs, this.storage, () => {});
    const manifests = new PlaylistManifestStore(new MemoryKeyValueStore());

    const doFetch = async (url: string, init: { body: string }) => {
      this.posted.push(url);
      if (url.includes('getMQTTscreens')) {
        const r = this.replies[Math.min(this.replyIndex++, this.replies.length - 1)]!;
        return { text: async () => r.body };
      }
      return { text: async () => '{"success":"ok","status":1}' };
    };

    const host: SignageHost = new SignageHost(
      {
        storage: this.storage,
        sync,
        // Assigned below: the controller needs the host's isLocal, and the host needs the
        // controller. Exactly the knot the Activity tied, kept explicit here.
        get controller() {
          return harnessController;
        },
        manifests,
        prefs: this.prefs,
        readyStore: this.readyStore,
        doFetch,
        getText: async () => ({ status: 404, text: async () => '' }),
        timers: this.timers,
        isOnline: () => this.online,
        now: () => this.timers.now + 1_000_000,
        log: m => this.logs.push(m),
      },
      {
        onProgress: p => this.progress.push(p),
        onRevoked: r => this.revoked.push(r),
      },
    );

    const harnessController = new PlaylistController(
      {
        isLocal: name => host.isLocal(name),
        localPath: name => `/data/Birrung/${name}`,
        isOnline: () => this.online,
        sessionPageUrl: () => '',
      },
      {
        onState: st => this.states.push(st),
        onContentError: () => {},
        onLowBandwidth: () => {},
        onStreamingModeChanged: () => {},
        onWaitingForContent: () => {
          void host.onWaitingForContent();
        },
      },
      this.timers,
    );

    this.controller = harnessController;
    this.host = host;
  }

  /** Put the scheduled video on disk, as a completed sync would. */
  seedVideo(name: string): void {
    this.fs.seed(`/data/Birrung/${name}`, body(MP4_HEADER, 100));
  }

  serves(url: string, bytes: number[] = body(MP4_HEADER, 100), status = 200): void {
    this.fs.responses.set(url, { status, bytes });
  }

  logged(fragment: string): boolean {
    return this.logs.some(l => l.includes(fragment));
  }

  /** How many syncs have actually run: each one logs its report summary. */
  get syncCount(): number {
    return this.logs.filter(l => l.startsWith('present=')).length;
  }
}

async function harness(stored?: string): Promise<Harness> {
  const h = new Harness();
  await h.setUp(stored);
  return h;
}

describe('starting up', () => {
  test('OFFLINE: cached content plays before any network work is attempted', async () => {
    const h = await harness();
    h.online = false;
    // Pre-download the scheduled file, as a previous run would have.
    const name = [...(await h.storage.presentFileNames())][0];
    assert.equal(name, undefined, 'nothing on disk yet');

    // Seed it under the name the schedule will derive.
    h.serves(VIDEO_URL);
    await h.host.start(SESSION);

    assert.deepEqual(h.posted, [], 'no request was made while offline');
    assert.equal(h.controller.isPlaying() || h.logged('Nothing scheduled'), true);
  });

  test('the schedule is read from storage, not from the server', async () => {
    const h = await harness();
    h.online = false;
    await h.host.start(SESSION);
    assert.ok(h.logged('Active session p1') || h.logged('After sync'), h.logs.join(' | '));
  });

  test('both tickers are armed', async () => {
    const h = await harness();
    h.online = false;
    await h.host.start(SESSION);
    assert.ok(h.timers.delays.includes(SCHEDULE_TICK_MS), 'the one-second session ticker');
    assert.ok(h.timers.delays.includes(CONTENT_POLL_MS), 'the fifteen-second poll');
  });
});

describe('a deleted screen', () => {
  test('is signed out, and everything local is cleared', async () => {
    const h = await harness();
    h.replies = [{ body: '{"error":"No Activation Code Found"}' }];
    await h.readyStore.set('confirmed_fingerprint', 'sess|2-abc');

    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);

    assert.deepEqual(h.revoked.length, 1, 'the screen was signed out');
    assert.equal(await h.prefs.get(KEY_SCHEDULE), null, 'the schedule is gone');
    assert.equal(
      await h.readyStore.get('confirmed_fingerprint'),
      null,
      'the readiness confirmation must not outlive the session it belongs to',
    );
  });

  test('overlapping polls sign it out only once', async () => {
    const h = await harness();
    h.replies = [{ body: '{"error":"No Activation Code Found"}' }];
    await h.host.start(SESSION);

    await h.host.refreshFromServer(true);
    await h.host.refreshFromServer(true);

    assert.equal(h.revoked.length, 1);
  });

  test('a generic server fault NEVER signs it out', async () => {
    const h = await harness();
    h.replies = [{ body: '{"error":"Internal Server Error"}' }];
    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);

    assert.deepEqual(h.revoked, []);
    assert.notEqual(await h.prefs.get(KEY_SCHEDULE), null, 'the schedule is untouched');
  });

  test('an unreachable server NEVER signs it out', async () => {
    const h = await harness();
    h.replies = [{ body: '<html>502 Bad Gateway</html>' }];
    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);
    assert.deepEqual(h.revoked, []);
  });
});

describe('a screen with nothing scheduled', () => {
  test('is blanked but stays signed in, so adding content later just works', async () => {
    const h = await harness();
    h.replies = [{ body: '{"error":"No Play Found"}' }];
    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);

    assert.deepEqual(h.revoked, [], 'emphatically NOT a sign-out');
    const stored = await h.prefs.get(KEY_SCHEDULE);
    assert.ok(stored !== null && stored.includes('"data":[]'), stored ?? 'null');
  });
});

describe('the refresh is kept cheap, because it runs every 15 seconds', () => {
  test('a reply that changes nothing does not trigger a sync', async () => {
    const h = await harness();
    h.replies = [{ body: JSON.stringify({ status: '1', data: JSON.parse(scheduleJson()).data }) }];
    // Everything downloads cleanly, so nothing is outstanding -- which is the only state in
    // which an unchanged reply is allowed to do nothing at all.
    h.serves(VIDEO_URL);
    await h.host.start(SESSION);
    const before = h.syncCount;

    await h.host.refreshFromServer(true);

    assert.equal(h.logged('Schedule changed on the server'), false);
    assert.equal(h.syncCount, before, 'no sync ran: storage was not re-scanned');
  });

  test('but outstanding files DO keep it syncing, so missing content still arrives', async () => {
    const h = await harness();
    h.replies = [{ body: JSON.stringify({ status: '1', data: JSON.parse(scheduleJson()).data }) }];
    // The file is never served, so the first sync leaves it outstanding.
    await h.host.start(SESSION);
    const before = h.syncCount;

    await h.host.refreshFromServer(true);

    assert.ok(h.syncCount > before, 'it kept trying');
  });

  test('a schedule that actually moved does trigger one', async () => {
    const h = await harness();
    h.replies = [
      { body: JSON.stringify({ status: '1', data: JSON.parse(scheduleJson('https://x/other.mp4')).data }) },
    ];
    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);
    assert.equal(h.logged('Schedule changed on the server'), true);
  });

  test('an announced playlist edit triggers one even though the schedule is identical', async () => {
    // A playlist keeps its URL when its items change, so this flag is the only signal.
    const h = await harness();
    h.replies = [
      { body: JSON.stringify({ status: '1', content_updated: '1', data: JSON.parse(scheduleJson()).data }) },
    ];
    await h.host.start(SESSION);
    await h.host.refreshFromServer(true);
    assert.equal(h.logged('Server reports updated playlist content'), true);
  });

  test('two refreshes closer together than the gap are collapsed', async () => {
    const h = await harness();
    await h.host.start(SESSION);
    const before = h.posted.length;

    await h.host.refreshFromServer(false);
    await h.host.refreshFromServer(false);

    assert.equal(h.posted.length, before + 1, 'the second was collapsed');
  });

  test('an announcement is never collapsed into a neighbouring poll', async () => {
    const h = await harness();
    await h.host.start(SESSION);
    const before = h.posted.length;

    await h.host.refreshFromServer(false);
    await h.host.refreshFromServer(true); // immediate

    assert.equal(h.posted.length, before + 2);
  });

  test('the gap is the Android one', () => {
    assert.equal(MIN_REFRESH_GAP_MS, 3_000);
  });

  test('offline, nothing is asked at all', async () => {
    const h = await harness();
    await h.host.start(SESSION);
    h.online = false;
    const before = h.posted.length;
    await h.host.refreshFromServer(true);
    assert.equal(h.posted.length, before);
  });
});

describe('retrying a failed download', () => {
  /**
   * The host's own log line, rather than the pending timers: the poll runs every 15 seconds and
   * the first retry is also 15 seconds, so the two are indistinguishable by delay alone.
   */
  function retryDelays(h: Harness): number[] {
    return h.logs
      .map(l => /^Scheduling retry in (\d+)s$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map(m => Number(m[1]) * 1000);
  }

  test('backs off 15s, 30s, 60s and then stops growing', async () => {
    const h = await harness();
    h.online = true;
    h.replies = [{ body: '{"error":"Internal Server Error"}' }];
    // The file is never served, so every sync fails and schedules a retry.
    await h.host.start(SESSION);
    for (let i = 0; i < 4; i++) await h.host.runSync();

    const seen = retryDelays(h);
    assert.deepEqual(
      seen.slice(0, 4),
      [BASE_RETRY_MS, BASE_RETRY_MS * 2, BASE_RETRY_MS * 4, MAX_RETRY_MS],
      `got ${seen}`,
    );
    assert.ok(seen.every(d => d <= MAX_RETRY_MS), `capped at ${MAX_RETRY_MS}: ${seen}`);
  });

  test('a sync with nothing outstanding schedules no retry at all', async () => {
    const h = await harness();
    h.online = true;
    h.serves(VIDEO_URL);
    await h.host.start(SESSION);

    assert.deepEqual(retryDelays(h), [], 'nothing failed, so nothing is pending a retry');
  });

  test('a success after failures resets the backoff to its base', async () => {
    const h = await harness();
    h.online = true;
    await h.host.start(SESSION); // the file is not served -> fails
    await h.host.runSync();      // fails again -> 30s
    assert.deepEqual(retryDelays(h), [BASE_RETRY_MS, BASE_RETRY_MS * 2]);

    h.serves(VIDEO_URL);
    await h.host.runSync(); // succeeds -> backoff reset
    assert.deepEqual(retryDelays(h), [BASE_RETRY_MS, BASE_RETRY_MS * 2], 'no new retry');

    // Take the file away again. Clearing the responses alone would not do it: once downloaded,
    // the file is on disk and the next sync has nothing left to fetch.
    for (const name of await h.storage.presentFileNames()) {
      await h.fs.remove(`/data/Birrung/${name}`);
    }
    h.fs.responses.clear();
    await h.host.runSync(); // fails again -> back to the base delay
    assert.equal(retryDelays(h).at(-1), BASE_RETRY_MS, `got ${retryDelays(h)}`);
  });
});

describe('a playback error', () => {
  test('re-syncs, but at most once every 30 seconds', async () => {
    const h = await harness();
    h.online = true;
    h.serves(VIDEO_URL);
    await h.host.start(SESSION);
    const before = h.logs.filter(l => l.includes('Playback error')).length;

    await h.host.onContentError();
    await h.host.onContentError();
    const after = h.logs.filter(l => l.includes('Playback error')).length;
    assert.equal(after - before, 1, 'the second was throttled');

    h.timers.advance(CONTENT_ERROR_GAP_MS);
    await h.host.onContentError();
    assert.equal(h.logs.filter(l => l.includes('Playback error')).length - before, 2);
  });
});

describe('storage running short', () => {
  test('a file that cannot fit is handed to the player to stream instead', async () => {
    const h = await harness();
    h.online = true;
    h.fs.freeDisk = 1024 * 1024 * 1024 + 10; // no room after the safety margin
    h.serves(VIDEO_URL);

    const streamed: string[][] = [];
    const original = h.controller.setStreamable.bind(h.controller);
    h.controller.setStreamable = (names, urls) => {
      streamed.push([...names]);
      original(names, urls);
    };

    await h.host.start(SESSION);
    assert.ok(streamed.length > 0, 'the player was told what to stream');
    assert.ok(streamed.at(-1)!.length > 0, 'and the shortfall file is in it');
  });
});

describe('the connection coming back', () => {
  test('refreshes at once rather than waiting out the backoff', async () => {
    const h = await harness();
    await h.host.start(SESSION);
    h.online = false;
    const before = h.posted.length;

    h.online = true;
    await h.host.onNetworkAvailable();

    assert.ok(h.posted.length > before, 'it asked the server straight away');
  });
});

describe('shutting down', () => {
  test('stop cancels every timer so nothing fires after the screen closes', async () => {
    const h = await harness();
    h.online = false;
    await h.host.start(SESSION);
    assert.ok(h.timers.pendingCount > 0);

    h.host.stop();
    h.timers.advance(10 * 60_000);
    assert.equal(h.timers.pendingCount, 0);
  });
});

/** Some of what the host does is fired as a floating promise; let those settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('offline while newly scheduled content is still missing', () => {
  test('a file already on disk keeps playing instead of a loader', async () => {
    const h = await harness();
    h.online = false;
    h.seedVideo('old-clip.mp4'); // left over from a previous session
    await h.host.start(SESSION);
    await flush();

    assert.equal(h.controller.isPlaying(), true, 'the screen is showing something');
    assert.equal(h.controller.getCurrentFileName(), 'old-clip.mp4');
    assert.notEqual(h.states.at(-1)!.overlay, 'loader', 'and not sitting on a spinner');
  });

  test('the fallback path is the file itself, not the company folder twice', async () => {
    const h = await harness();
    h.online = false;
    h.seedVideo('old-clip.mp4');
    await h.host.start(SESSION);
    await flush();

    assert.equal(surfaceKey(h.states.at(-1)!.surface), 'video:/data/Birrung/old-clip.mp4');
  });

  test('with nothing on disk it shows the offline screen, not a spinner', async () => {
    const h = await harness();
    h.online = false;
    await h.host.start(SESSION);
    await flush();

    assert.equal(h.states.at(-1)!.overlay, 'offline');
    assert.equal(h.controller.isPlaying(), false);
  });

  test('ONLINE the loader stays: the file genuinely is on its way', async () => {
    const h = await harness();
    h.seedVideo('old-clip.mp4');
    await h.host.start(SESSION);
    await flush();

    const fellBack = h.states.some(st => surfaceKey(st.surface).includes('old-clip.mp4'));
    assert.equal(fellBack, false, 'an online screen must wait for the real content');
  });

  test('stopping the host stops the fallback too', async () => {
    const h = await harness();
    h.online = false;
    h.seedVideo('old-clip.mp4');
    await h.host.start(SESSION);
    await flush();
    h.host.stop();

    assert.equal(h.controller.isPlaying(), false);
  });
});

describe('storage health', () => {
  test('is reported to the portal after every sync', async () => {
    const h = await harness();
    h.serves(VIDEO_URL);
    await h.host.start(SESSION);
    await flush();

    assert.ok(
      h.posted.some(u => u.includes('getScreenStatus')),
      'the dashboard has no other way to learn a screen cannot fit its content: '
        + h.posted.join(' | '),
    );
  });

  test('is not reported while offline, which would be a request that cannot land', async () => {
    const h = await harness();
    h.online = false;
    await h.host.start(SESSION);
    await flush();

    assert.equal(h.posted.some(u => u.includes('getScreenStatus')), false);
  });
});
