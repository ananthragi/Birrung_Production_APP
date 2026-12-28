import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  STATE_ABANDONED, STATE_PENDING, STATE_SYNCED, STATUS_LOGIN, STATUS_LOGOUT,
  describe as describeEvent, isLogout, makeEvent,
} from '../signage/status/sessionStatusEvent.ts';
import { kvStatusStore } from '../signage/status/kvStatusStore.ts';
import {
  GIVE_UP_AFTER_MS, KEEP_SYNCED_MS, MAX_ATTEMPTS, StatusSyncQueue,
} from '../signage/status/statusSyncQueue.ts';
import { SessionStatusManager } from '../signage/status/sessionStatusManager.ts';
import {
  type StatusTransport, type TransportResult,
  transportFail, transportOk, transportRejected,
} from '../signage/status/statusTransport.ts';
import { isGone, loginStatusApi, shorten } from '../signage/status/loginStatusApi.ts';
import { MemoryKeyValueStore } from './memoryKeyValueStore.ts';

/** A transport whose answer each call is scripted, and which records what it was asked. */
class FakeTransport implements StatusTransport {
  readonly sent: Array<{ sessionId: string; status: number }> = [];
  answers: TransportResult[] = [];
  fallback: TransportResult = transportOk();

  async send(sessionId: string, status: number): Promise<TransportResult> {
    this.sent.push({ sessionId, status });
    return this.answers.shift() ?? this.fallback;
  }
}

/** A clock the test moves by hand. */
function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) { now += ms; },
    set(v: number) { now = v; },
  };
}

function newStore() {
  const kv = new MemoryKeyValueStore();
  return { kv, store: kvStatusStore(kv) };
}

/** Reads the stored queue directly, to see records the StatusStore interface hides. */
function storedEvents(kv: MemoryKeyValueStore): Array<{ sessionId: string }> {
  const raw = kv.entries.get('queue');
  if (raw === undefined) return [];
  return (JSON.parse(raw) as { events: Array<{ sessionId: string }> }).events;
}

function storedCount(kv: MemoryKeyValueStore): number {
  return storedEvents(kv).length;
}

function sessionIds(kv: MemoryKeyValueStore): string {
  return storedEvents(kv).map(e => e.sessionId).join(',');
}

describe('the session status event', () => {
  test('a logout is distinguishable from a login', () => {
    assert.equal(isLogout(makeEvent({ id: 1, status: STATUS_LOGOUT, createdAt: 0 })), true);
    assert.equal(isLogout(makeEvent({ id: 1, status: STATUS_LOGIN, createdAt: 0 })), false);
  });

  test('a missing session id becomes empty rather than null', () => {
    const e = makeEvent({ id: 3, sessionId: null, status: STATUS_LOGIN, createdAt: 7 });
    assert.equal(e.sessionId, '');
    assert.equal(e.syncState, STATE_PENDING);
    assert.equal(e.retryCount, 0);
    assert.equal(e.syncedAt, null);
    assert.equal(e.lastAttemptAt, 0);
  });

  test('the description names the record, what it is and how it is going', () => {
    const e = makeEvent({
      id: 9, sessionId: 'abc', status: STATUS_LOGOUT, createdAt: 0, retryCount: 2,
    });
    assert.equal(describeEvent(e), '#9 logout session=abc state=pending retries=2');
  });
});

describe('the status store', () => {
  test('records are returned pending, oldest first', async () => {
    const { store } = newStore();
    await store.insertPending('s', STATUS_LOGIN, 300);
    await store.insertPending('s', STATUS_LOGOUT, 100);
    await store.insertPending('s', STATUS_LOGIN, 200);
    const pending = await store.pendingOldestFirst();
    assert.deepEqual(pending.map(e => e.createdAt), [100, 200, 300]);
  });

  test('two records made in the same millisecond keep the order they were made in', async () => {
    const { store } = newStore();
    const first = await store.insertPending('s', STATUS_LOGOUT, 500);
    const second = await store.insertPending('s', STATUS_LOGIN, 500);
    const pending = await store.pendingOldestFirst();
    assert.deepEqual(pending.map(e => e.id), [first, second]);
  });

  test('ids do not repeat, even after a record is deleted', async () => {
    const { store } = newStore();
    const a = await store.insertPending('s', STATUS_LOGIN, 1);
    await store.markSynced(a, 2);
    await store.deleteSyncedBefore(KEEP_SYNCED_MS + 10);
    const b = await store.insertPending('s', STATUS_LOGIN, 3);
    assert.notEqual(a, b);
  });

  test('a pending logout is seen; a synced one is not', async () => {
    const { store } = newStore();
    const id = await store.insertPending('s', STATUS_LOGOUT, 1);
    assert.equal(await store.hasPendingLogout(), true);
    await store.markSynced(id, 2);
    assert.equal(await store.hasPendingLogout(), false);
  });

  test('an abandoned logout stops blocking', async () => {
    const { store } = newStore();
    const id = await store.insertPending('s', STATUS_LOGOUT, 1);
    await store.markAbandoned(id, 'gone', 2);
    assert.equal(await store.hasPendingLogout(), false);
  });

  test('a failed attempt stays pending and counts up', async () => {
    const { store } = newStore();
    const id = await store.insertPending('s', STATUS_LOGIN, 1);
    await store.markAttemptFailed(id, 'timeout', 50);
    await store.markAttemptFailed(id, 'timeout again', 90);
    const [e] = await store.pendingOldestFirst();
    if (e === undefined) throw new Error('the record went missing');
    assert.equal(e.syncState, STATE_PENDING);
    assert.equal(e.retryCount, 2);
    assert.equal(e.lastError, 'timeout again');
    assert.equal(e.lastAttemptAt, 90);
  });

  test('cleanup removes finished records past the cut-off and keeps pending ones', async () => {
    const { store } = newStore();
    const synced = await store.insertPending('s', STATUS_LOGIN, 1);
    const abandoned = await store.insertPending('s', STATUS_LOGOUT, 2);
    await store.insertPending('s', STATUS_LOGIN, 3);
    await store.markSynced(synced, 10);
    await store.markAbandoned(abandoned, 'gone', 10);
    assert.equal(await store.deleteSyncedBefore(100), 2);
    assert.equal((await store.pendingOldestFirst()).length, 1);
  });

  test('a finished record newer than the cut-off is kept for diagnosis', async () => {
    const { store } = newStore();
    const id = await store.insertPending('s', STATUS_LOGIN, 1);
    await store.markSynced(id, 1_000);
    assert.equal(await store.deleteSyncedBefore(500), 0);
  });

  test('an unreadable queue reads as an empty one rather than throwing', async () => {
    const kv = new MemoryKeyValueStore();
    kv.entries.set('queue', 'not json at all');
    const store = kvStatusStore(kv);
    assert.deepEqual(await store.pendingOldestFirst(), []);
    assert.equal(await store.hasPendingLogout(), false);
    // And it recovers: the next record is stored normally.
    await store.insertPending('s', STATUS_LOGIN, 1);
    assert.equal((await store.pendingOldestFirst()).length, 1);
  });

  test('marking a record that is not there changes nothing', async () => {
    const { store } = newStore();
    await store.insertPending('s', STATUS_LOGIN, 1);
    await store.markSynced(999, 2);
    assert.equal((await store.pendingOldestFirst()).length, 1);
  });

  test('the queue survives being reloaded from storage', async () => {
    const kv = new MemoryKeyValueStore();
    await kvStatusStore(kv).insertPending('sess-1', STATUS_LOGOUT, 42);
    // A fresh store over the same storage, as happens after a power cut.
    const reopened = kvStatusStore(kv);
    const [e] = await reopened.pendingOldestFirst();
    if (e === undefined) throw new Error('the record did not survive');
    assert.equal(e.sessionId, 'sess-1');
    assert.equal(e.status, STATUS_LOGOUT);
    assert.equal(e.createdAt, 42);
  });
});

describe('the status sync queue', () => {
  test('a sign-in is stored before the network is touched', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogin('sess');
    assert.equal(transport.sent.length, 0, 'recording must not send anything by itself');
    assert.equal((await store.pendingOldestFirst()).length, 1);
  });

  test('a successful pass delivers everything and empties the queue', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const q = new StatusSyncQueue(store, transport, fakeClock().now);
    await q.recordLogin('a');
    await q.recordLogout('a');
    assert.equal(await q.syncPending(), true);
    assert.deepEqual(transport.sent, [
      { sessionId: 'a', status: STATUS_LOGIN },
      { sessionId: 'a', status: STATUS_LOGOUT },
    ]);
    assert.equal((await store.pendingOldestFirst()).length, 0);
  });

  test('a failure stops the pass, so a later record cannot overtake it', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.answers = [transportFail('offline')];
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    clock.advance(1);
    await q.recordLogin('b');

    assert.equal(await q.syncPending(), false);
    assert.equal(transport.sent.length, 1, 'the second record must not have been sent');
    assert.equal(transport.sent[0]?.status, STATUS_LOGOUT);
    assert.equal((await store.pendingOldestFirst()).length, 2);
  });

  test('a record that failed is not retried until its backoff has passed', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.answers = [transportFail('offline')];
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    await q.syncPending();
    assert.equal(transport.sent.length, 1);

    clock.advance(1_000);                      // well inside the 30 s first backoff
    assert.equal(await q.syncPending(), false);
    assert.equal(transport.sent.length, 1, 'it was retried too early');

    clock.advance(30_000);
    await q.syncPending();
    assert.equal(transport.sent.length, 2, 'it was not retried once due');
  });

  test('the backoff grows with each failure and is capped', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');

    // Four failures: 30 s, then 60 s, then 120 s, then 240 s.
    for (const wait of [0, 30_000, 60_000, 120_000]) {
      clock.advance(wait);
      await q.syncPending();
    }
    assert.equal(transport.sent.length, 4);

    // The cap is half an hour, so an hour is always enough however many failures preceded it.
    clock.advance(60 * 60_000);
    await q.syncPending();
    assert.equal(transport.sent.length, 5);
  });

  test('a definitive rejection is abandoned rather than retried forever', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.answers = [transportRejected('screen no longer exists')];
    const q = new StatusSyncQueue(store, transport, fakeClock().now);
    await q.recordLogout('a');
    assert.equal(await q.syncPending(), true, 'the pass must carry on past a dead record');
    assert.equal(await store.hasPendingLogout(), false);
  });

  test('a record behind an abandoned one is still delivered in the same pass', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.answers = [transportRejected('gone'), transportOk()];
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    clock.advance(1);
    await q.recordLogin('b');
    assert.equal(await q.syncPending(), true);
    assert.equal(transport.sent.length, 2);
    assert.equal((await store.pendingOldestFirst()).length, 0);
  });

  test('a record is given up on after a week of failures', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    await q.syncPending();                       // one attempt, so retryCount is 1
    assert.equal(await store.hasPendingLogout(), true);

    clock.advance(GIVE_UP_AFTER_MS);
    await q.syncPending();
    assert.equal(await store.hasPendingLogout(), false,
      'a week-old sign-out must stop blocking the screen');
  });

  test('a record never attempted is not abandoned by age alone', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    clock.advance(GIVE_UP_AFTER_MS * 2);
    await q.syncPending();
    // It was sent, not discarded: an old record that nobody ever tried is still worth sending.
    assert.equal(transport.sent.length, 1);
  });

  test('a record is given up on after enough attempts, however fast they failed', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('rejected');
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    for (let i = 0; i < MAX_ATTEMPTS + 1; i++) {
      clock.advance(60 * 60_000);               // always past the cap
      await q.syncPending();
    }
    assert.equal(await store.hasPendingLogout(), false);
    assert.equal(transport.sent.length, MAX_ATTEMPTS);
  });

  test('a login waits for an undelivered sign-out', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const q = new StatusSyncQueue(store, transport, fakeClock().now);
    await q.recordLogout('a');
    assert.equal(await q.canLoginNow(), false);
  });

  test('a login proceeds once the sign-out gets through', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogout('a');
    assert.equal(await q.canLoginNow(), false);

    transport.fallback = transportOk();
    clock.advance(60_000);
    assert.equal(await q.canLoginNow(), true);
  });

  test('a login proceeds immediately when nothing is outstanding', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const q = new StatusSyncQueue(store, transport, fakeClock().now);
    assert.equal(await q.canLoginNow(), true);
    assert.equal(transport.sent.length, 0, 'nothing to deliver means nothing to send');
  });

  test('a pending login alone never holds back a sign-in', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const q = new StatusSyncQueue(store, transport, fakeClock().now);
    await q.recordLogin('a');
    assert.equal(await q.canLoginNow(), true);
  });

  test('delivered records are cleaned up after the retention window', async () => {
    const { kv, store } = newStore();
    const transport = new FakeTransport();
    const clock = fakeClock();
    const q = new StatusSyncQueue(store, transport, clock.now);
    await q.recordLogin('a');
    await q.syncPending();
    assert.equal(storedCount(kv), 1, 'a delivered record is kept for diagnosis at first');

    clock.advance(KEEP_SYNCED_MS + 1);
    await q.recordLogin('b');
    await q.syncPending();
    // Only the second is left: the first aged out on this pass, so the queue cannot grow
    // without bound on a screen that is left running for months.
    assert.equal(storedCount(kv), 1);
    assert.equal(sessionIds(kv), 'b');
  });
});

describe('the sign-in status transport', () => {
  function respond(body: string, status = 200) {
    return async () => ({ text: async () => body, status });
  }
  const ENV = {
    name: 'sandbox' as const,
    baseUrl: 'https://example.test/',
    label: 'T',
    showNetStats: true,
  };

  test('a success body is accepted', async () => {
    const t = loginStatusApi(respond('{"success":"ok","status":1}'), ENV);
    assert.deepEqual(await t.send('sess', 1), transportOk());
  });

  test('a failure body is a retryable failure, not a rejection', async () => {
    const t = loginStatusApi(respond('{"error":"nope"}'), ENV);
    const r = await t.send('sess', 1);
    assert.equal(r.success, false);
    assert.equal(r.permanent, false);
  });

  test('"Screen not found." is a permanent rejection', async () => {
    const t = loginStatusApi(respond('Screen not found.'), ENV);
    const r = await t.send('sess', 2);
    assert.equal(r.success, false);
    assert.equal(r.permanent, true);
  });

  test('a gateway error page is retried, never read as a rejection', async () => {
    const t = loginStatusApi(respond('<html>504 Gateway Not Found</html>', 504), ENV);
    const r = await t.send('sess', 2);
    assert.equal(r.permanent, false);
  });

  test('an empty session id fails without a request', async () => {
    let called = false;
    const t = loginStatusApi(async () => { called = true; return { text: async () => '' }; }, ENV);
    const r = await t.send('   ', 1);
    assert.equal(r.success, false);
    assert.equal(called, false);
  });

  test('a thrown fetch is a retryable failure', async () => {
    const t = loginStatusApi(async () => { throw new Error('offline'); }, ENV);
    const r = await t.send('sess', 1);
    assert.equal(r.success, false);
    assert.equal(r.permanent, false);
  });

  test('the session id and status reach the body, form-urlencoded', async () => {
    let seen = '';
    const t = loginStatusApi(async (_url, init) => {
      seen = init.body;
      return { text: async () => '{"success":1,"status":1}', status: 200 };
    }, ENV);
    await t.send('a b/c', 2);
    assert.equal(seen, 'sessionId=a%20b%2Fc&status=2');
  });

  test('the endpoint is loginUpdates on the configured base', async () => {
    let seen = '';
    const t = loginStatusApi(async url => {
      seen = url;
      return { text: async () => '{"success":1,"status":1}', status: 200 };
    }, ENV);
    await t.send('a', 1);
    assert.equal(seen, 'https://example.test/loginUpdates');
  });

  test('isGone requires a 2xx and a short verdict', () => {
    assert.equal(isGone(200, 'Screen not found.'), true);
    assert.equal(isGone(200, 'no such screen'), true);
    assert.equal(isGone(404, 'Screen not found.'), false);
    assert.equal(isGone(200, 'x'.repeat(201) + 'not found'), false);
    assert.equal(isGone(200, ''), false);
    assert.equal(isGone(200, null), false);
  });

  test('shorten collapses whitespace and caps the length', () => {
    assert.equal(shorten('  a \n b  '), 'a b');
    assert.equal(shorten('x'.repeat(300)).length, 183);
    assert.equal(shorten(null), '');
  });
});

describe('the session status manager', () => {
  test('a sign-in is recorded and delivered', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const m = new SessionStatusManager(store, transport, fakeClock().now);
    await m.recordLogin('sess');
    assert.deepEqual(transport.sent, [{ sessionId: 'sess', status: STATUS_LOGIN }]);
  });

  test('a sign-out that cannot be delivered is kept, and blocks the next sign-in', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const m = new SessionStatusManager(store, transport, fakeClock().now);
    await m.recordLogout('sess');
    assert.equal(await store.hasPendingLogout(), true);
    assert.equal(await m.safeToLogin(), false);
  });

  test('the sign-in goes ahead once the sign-out is delivered', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    transport.fallback = transportFail('offline');
    const clock = fakeClock();
    const m = new SessionStatusManager(store, transport, clock.now);
    await m.recordLogout('sess');

    transport.fallback = transportOk();
    clock.advance(60_000);
    assert.equal(await m.safeToLogin(), true);
  });

  test('a local fault never locks the installer out', async () => {
    const broken = {
      insertPending: async () => { throw new Error('storage is gone'); },
      pendingOldestFirst: async () => { throw new Error('storage is gone'); },
      hasPendingLogout: async () => { throw new Error('storage is gone'); },
      markSynced: async () => { throw new Error('storage is gone'); },
      markAttemptFailed: async () => { throw new Error('storage is gone'); },
      markAbandoned: async () => { throw new Error('storage is gone'); },
      deleteSyncedBefore: async () => { throw new Error('storage is gone'); },
    };
    const m = new SessionStatusManager(broken, new FakeTransport(), fakeClock().now);
    assert.equal(await m.safeToLogin(), true);
  });

  test('work is serialised, so two calls cannot interleave their writes', async () => {
    const { store } = newStore();
    const transport = new FakeTransport();
    const m = new SessionStatusManager(store, transport, fakeClock().now);
    // Started together on purpose: without the promise chain, the second read-modify-write
    // would start from the same snapshot as the first and lose one of the records.
    await Promise.all([m.recordLogin('a'), m.recordLogout('a')]);
    assert.equal(transport.sent.length, 2);
  });
});
