import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  FAILED, INTERVAL_IDLE_MS, INTERVAL_STREAMING_MS, LARGE_BYTES, LOW_SPEED_MBPS,
  NOT_MEASURED, NetworkSpeedMonitor, SMALL_BYTES, TOO_FAST_TO_MEASURE, UPLOAD_BYTES,
  UPLOAD_EVERY_N_CYCLES, type MonitorDeps, type ProbeFetch, apiValue, format, isLowSpeed,
  measureNow, oneLine, probeDownload, probeUpload,
} from '../signage/net/networkSpeedMonitor.ts';
import { transportOf } from '../signage/net/transportName.ts';
import {
  DOT_HIDDEN_MS, DOT_VISIBLE_MS, nextBlinkStep,
} from '../signage/net/lowSpeedBlink.ts';
import {
  FIRST_DELAY_MS, INTERVAL_MS, NetworkReporter,
} from '../signage/net/networkReporter.ts';
import { reportNetworkSpeed } from '../signage/status/networkStatusApi.ts';
import {
  ENDPOINT as STORAGE_ENDPOINT, reportStorageStatus, storageStatusFields,
} from '../signage/status/storageStatusReporter.ts';
import { emptyReport } from '../signage/sync/syncReport.ts';
import { makeMediaFile } from '../signage/model/mediaFile.ts';

const OK_BODY = '{"success":"ok","status":1}';

/**
 * Lets every already-resolved promise settle. The probes await nothing real -- the fetches in
 * this file resolve immediately -- so draining the microtask queue is enough, and it keeps the
 * tests free of timers.
 */
async function flush(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}
const ENV = {
  name: 'sandbox' as const,
  baseUrl: 'https://example.test/',
  label: 'T',
  showNetStats: true,
};

/**
 * A fetch whose every reply costs a fixed latency plus the bytes asked for at a chosen rate,
 * so a test can state a link speed and assert the probe recovers it.
 */
function linkAt(mbps: number, latencyMs: number) {
  let now = 1_000;
  const calls: string[] = [];
  const doFetch: ProbeFetch = async (url, init) => {
    calls.push(url);
    const asked = init.headers.Range ?? '';
    const match = /bytes=0-(\d+)/.exec(asked);
    const bytes = match === null ? UPLOAD_BYTES : Number(match[1]) + 1;
    now += latencyMs + (bytes * 8) / (mbps * 1_000_000) * 1000;
    return { ok: true, status: 200, text: async () => 'x'.repeat(16) };
  };
  return {
    calls,
    deps: {
      doFetch, now: () => now, transport: async () => 'ETH' as const,
      speedUrl: 'https://probe.test/down', uploadUrl: 'https://probe.test/up',
    } satisfies MonitorDeps,
  };
}

describe('reading a speed', () => {
  test('the low-speed threshold is the two megabits the client settled on', () => {
    assert.equal(LOW_SPEED_MBPS, 2.0);
    assert.equal(isLowSpeed(1.9), true);
    assert.equal(isLowSpeed(2.0), true, 'at the threshold counts as low, as the Java does');
    assert.equal(isLowSpeed(2.1), false);
  });

  test('an unreachable reference server counts as low speed', () => {
    assert.equal(isLowSpeed(FAILED), true);
  });

  test('a link too fast to time is not low', () => {
    assert.equal(isLowSpeed(TOO_FAST_TO_MEASURE), false);
  });

  test('the display text tells a failure apart from a slow link', () => {
    assert.equal(format(FAILED), 'FAIL');
    assert.equal(format(NOT_MEASURED), '--');
    assert.equal(format(TOO_FAST_TO_MEASURE), 'fast');
    assert.equal(format(12.34), '12.3');
  });

  test('the one-line readout names the link and both directions', () => {
    assert.equal(
      oneLine({ transport: 'ETH', downMbps: 47.25, upMbps: NOT_MEASURED }),
      'ETH  dn 47.3  up --');
  });

  test('the API value carries its unit, and a failure is reported as zero', () => {
    assert.equal(apiValue(47.25), '47.3 Mbps');
    assert.equal(apiValue(0.1), '100 Kbps');
    assert.equal(apiValue(FAILED), '0 Mbps');
    assert.equal(apiValue(NOT_MEASURED), '0 Mbps');
    assert.equal(apiValue(TOO_FAST_TO_MEASURE), '1000 Mbps');
  });
});

describe('the download probe', () => {
  test('it recovers the link speed despite a large fixed latency', async () => {
    // 10 Mbps behind 400 ms of handshake. Timing one request end to end would have read
    // roughly 4 Mbps here and lit the low-speed icon on a link twice the threshold.
    const { deps } = linkAt(10, 400);
    const mbps = await probeDownload(deps);
    assert.ok(Math.abs(mbps - 10) < 0.01, `expected about 10 Mbps, got ${mbps}`);
  });

  test('it reads the same speed whatever the latency, which is the point of two samples',
    async () => {
      const quiet = await probeDownload(linkAt(25, 5).deps);
      const laggy = await probeDownload(linkAt(25, 900).deps);
      assert.ok(Math.abs(quiet - laggy) < 0.01, `${quiet} vs ${laggy}`);
    });

  test('it reports a genuinely slow link as low', async () => {
    const mbps = await probeDownload(linkAt(1.2, 50).deps);
    assert.equal(isLowSpeed(mbps), true);
  });

  test('it samples the small size first, then the large one', async () => {
    const { calls, deps } = linkAt(10, 10);
    await probeDownload(deps);
    assert.equal(calls.length, 2);
    assert.ok(calls[0]?.includes(`n=${SMALL_BYTES}`));
    assert.ok(calls[1]?.includes(`n=${LARGE_BYTES}`));
  });

  test('each request carries a cache-buster, so a cache is never what is measured', async () => {
    const { calls, deps } = linkAt(10, 10);
    await probeDownload(deps);
    assert.notEqual(calls[0], calls[1]);
    assert.ok(calls.every(u => u.includes('t=')));
  });

  test('a link too fast to resolve is reported as fast, never as slow', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => ({ ok: true, text: async () => 'x' }),
      now: () => 1_000,                      // no time passes at all
      transport: async () => 'ETH',
    };
    assert.equal(await probeDownload(deps), TOO_FAST_TO_MEASURE);
  });

  test('an unreachable server is FAILED, not zero', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => { throw new Error('offline'); },
      now: () => 1_000, transport: async () => 'NONE',
    };
    assert.equal(await probeDownload(deps), FAILED);
  });

  test('an HTTP error is FAILED rather than an impossibly fast link', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => ({ ok: false, status: 503, text: async () => 'busy' }),
      now: () => 1_000, transport: async () => 'ETH',
    };
    assert.equal(await probeDownload(deps), FAILED);
  });

  test('an empty body is FAILED: nothing was transferred to time', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => ({ ok: true, text: async () => '' }),
      now: () => 1_000, transport: async () => 'ETH',
    };
    assert.equal(await probeDownload(deps), FAILED);
  });

  test('a second request that fails after a good first one is still FAILED', async () => {
    let n = 0;
    const deps: MonitorDeps = {
      doFetch: async () => {
        n += 1;
        if (n === 1) return { ok: true, text: async () => 'xxxx' };
        throw new Error('the link went down mid-probe');
      },
      now: () => 1_000, transport: async () => 'ETH',
    };
    assert.equal(await probeDownload(deps), FAILED);
  });
});

describe('the upload probe', () => {
  test('it posts a fixed block and reports a figure', async () => {
    let seenBody = '';
    let now = 0;
    const deps: MonitorDeps = {
      doFetch: async (_url, init) => {
        seenBody = init.body ?? '';
        now += 200;                           // 256 KB in 0.2 s is about 10 Mbps
        return { ok: true, text: async () => '' };
      },
      now: () => now, transport: async () => 'ETH',
    };
    const mbps = await probeUpload(deps);
    assert.equal(seenBody.length, UPLOAD_BYTES);
    assert.ok(Math.abs(mbps - 10.485) < 0.01, `got ${mbps}`);
  });

  test('a refused upload is FAILED', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => ({ ok: false, status: 403, text: async () => '' }),
      now: () => 0, transport: async () => 'ETH',
    };
    assert.equal(await probeUpload(deps), FAILED);
  });

  test('a thrown upload is FAILED', async () => {
    const deps: MonitorDeps = {
      doFetch: async () => { throw new Error('offline'); },
      now: () => 0, transport: async () => 'ETH',
    };
    assert.equal(await probeUpload(deps), FAILED);
  });
});

describe('a full reading', () => {
  test('it carries the transport and both directions', async () => {
    const r = await measureNow(linkAt(20, 30).deps);
    assert.equal(r.transport, 'ETH');
    assert.ok(r.downMbps > 0);
    assert.ok(r.upMbps > 0);
  });

  test('a dead link skips the upload rather than burning the timeout', async () => {
    let posts = 0;
    const deps: MonitorDeps = {
      doFetch: async (_url, init) => {
        if (init.method === 'POST') posts += 1;
        throw new Error('offline');
      },
      now: () => 0, transport: async () => 'NONE',
    };
    const r = await measureNow(deps);
    assert.equal(r.downMbps, FAILED);
    assert.equal(r.upMbps, FAILED);
    assert.equal(posts, 0, 'nothing should have been uploaded to a server we cannot reach');
  });
});

describe('the repeating monitor', () => {
  /** Captures what was scheduled instead of waiting for it. */
  function captureTimers() {
    const delays: number[] = [];
    let pending: (() => void) | null = null;
    return {
      delays,
      fire() { const f = pending; pending = null; f?.(); },
      timers: {
        setTimer: (fn: () => void, ms: number) => { delays.push(ms); pending = fn; return 1; },
        clearTimer: () => { pending = null; },
      },
    };
  }

  test('it reports a speed and schedules the next look', async () => {
    const seen: number[] = [];
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(
      linkAt(10, 20).deps, { onSpeed: v => seen.push(v) }, t.timers);
    m.start();
    await flush();
    assert.equal(seen.length, 1);
    assert.deepEqual(t.delays, [INTERVAL_IDLE_MS]);
    m.stop();
  });

  test('streaming shortens the interval', async () => {
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(linkAt(10, 20).deps, {}, t.timers);
    m.setStreaming(true);
    m.start();
    await flush();
    assert.deepEqual(t.delays, [INTERVAL_STREAMING_MS]);
    m.stop();
  });

  test('no reading listener means no upload traffic at all', async () => {
    let posts = 0;
    const base = linkAt(10, 20);
    const deps: MonitorDeps = {
      ...base.deps,
      doFetch: async (url, init) => {
        if (init.method === 'POST') posts += 1;
        return base.deps.doFetch(url, init);
      },
    };
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(deps, { onSpeed: () => { } }, t.timers);
    m.start();
    await flush();
    m.stop();
    assert.equal(posts, 0);
  });

  test('with a reading listener, upload is sampled only every few cycles', async () => {
    let posts = 0;
    const base = linkAt(10, 20);
    const deps: MonitorDeps = {
      ...base.deps,
      doFetch: async (url, init) => {
        if (init.method === 'POST') posts += 1;
        return base.deps.doFetch(url, init);
      },
    };
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(deps, { onReading: () => { } }, t.timers);
    m.start();
    await flush();
    assert.equal(posts, 1, 'the first cycle samples upload');

    // Exactly one more upload across the next full round of cycles.
    for (let i = 0; i < UPLOAD_EVERY_N_CYCLES; i++) {
      await m.tick();
    }
    m.stop();
    assert.equal(posts, 2, `one upload per ${UPLOAD_EVERY_N_CYCLES} cycles, saw ${posts}`);
  });

  test('a stopped monitor schedules nothing further', async () => {
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(linkAt(10, 20).deps, {}, t.timers);
    m.start();
    await flush();
    const scheduled = t.delays.length;
    m.stop();
    await m.tick();
    assert.equal(t.delays.length, scheduled);
  });

  test('starting twice does not run two loops', async () => {
    const t = captureTimers();
    const m = new NetworkSpeedMonitor(linkAt(10, 20).deps, {}, t.timers);
    m.start();
    m.start();
    await flush();
    assert.equal(t.delays.length, 1);
    m.stop();
  });
});

describe('the transport name', () => {
  test('each link type maps to the short name the readout uses', () => {
    assert.equal(transportOf({ isConnected: true, type: 'ethernet' } as never), 'ETH');
    assert.equal(transportOf({ isConnected: true, type: 'wifi' } as never), 'WIFI');
    assert.equal(transportOf({ isConnected: true, type: 'cellular' } as never), 'CELL');
    assert.equal(transportOf({ isConnected: true, type: 'vpn' } as never), 'OTHER');
    assert.equal(transportOf({ isConnected: true, type: 'unknown' } as never), 'NONE');
  });

  test('a disconnected device is NONE whatever it says its type is', () => {
    assert.equal(transportOf({ isConnected: false, type: 'wifi' } as never), 'NONE');
  });

  test('no state at all is NONE rather than a crash', () => {
    assert.equal(transportOf(null), 'NONE');
    assert.equal(transportOf(undefined), 'NONE');
  });
});

describe('reporting a speed to the backend', () => {
  test('the measurement reaches the body under the agreed field names', async () => {
    let seen = '';
    const ok = await reportNetworkSpeed('sess', '47.3 Mbps', '12.0 Mbps', async (_u, init) => {
      seen = init.body;
      return { text: async () => OK_BODY };
    }, ENV);
    assert.equal(ok, true);
    assert.equal(seen,
      'sessionId=sess&download_speed=47.3%20Mbps&upload_speed=12.0%20Mbps');
  });

  test('it posts to networkUpdate on the configured base', async () => {
    let seen = '';
    await reportNetworkSpeed('sess', '1 Mbps', '1 Mbps', async url => {
      seen = url;
      return { text: async () => OK_BODY };
    }, ENV);
    assert.equal(seen, 'https://example.test/networkUpdate');
  });

  test('a failure body is false, even though it arrives as HTTP 200', async () => {
    const ok = await reportNetworkSpeed('sess', '1 Mbps', '1 Mbps',
      async () => ({ text: async () => '{"error":"nope"}', status: 200 }), ENV);
    assert.equal(ok, false);
  });

  test('no session id sends nothing', async () => {
    let called = false;
    const ok = await reportNetworkSpeed('  ', '1 Mbps', '1 Mbps', async () => {
      called = true;
      return { text: async () => OK_BODY };
    }, ENV);
    assert.equal(ok, false);
    assert.equal(called, false);
  });

  test('a thrown fetch is false rather than an error out of the reporter', async () => {
    const ok = await reportNetworkSpeed('sess', '1 Mbps', '1 Mbps',
      async () => { throw new Error('offline'); }, ENV);
    assert.equal(ok, false);
  });
});

describe('the quarter-hourly reporter', () => {
  function captureTimers() {
    const delays: number[] = [];
    let pending: (() => void) | null = null;
    return {
      delays,
      fire() { const f = pending; pending = null; f?.(); },
      setTimer: (fn: () => void, ms: number) => { delays.push(ms); pending = fn; return 1; },
      clearTimer: () => { pending = null; },
    };
  }

  test('the first report is soon after launch, then every fifteen minutes', async () => {
    const t = captureTimers();
    const r = new NetworkReporter({
      monitor: linkAt(10, 20).deps,
      doFetch: async () => ({ text: async () => OK_BODY }),
      env: ENV,
      sessionId: () => 'sess',
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    });
    r.start();
    assert.deepEqual(t.delays, [FIRST_DELAY_MS]);
    t.fire();
    // Rescheduled before the probe runs, so a slow probe cannot stretch the interval.
    assert.deepEqual(t.delays, [FIRST_DELAY_MS, INTERVAL_MS]);
    r.stop();
  });

  test('a report carries a measured figure', async () => {
    let seen = '';
    const r = new NetworkReporter({
      monitor: linkAt(10, 20).deps,
      doFetch: async (_u, init) => { seen = init.body; return { text: async () => OK_BODY }; },
      env: ENV,
      sessionId: () => 'sess',
    });
    assert.equal(await r.reportOnce(), true);
    assert.ok(seen.includes('download_speed=10.0%20Mbps'), seen);
  });

  test('an unreachable reference server is still reported, as zero', async () => {
    let seen = '';
    const r = new NetworkReporter({
      monitor: {
        doFetch: async () => { throw new Error('offline'); },
        now: () => 0, transport: async () => 'ETH',
      },
      doFetch: async (_u, init) => { seen = init.body; return { text: async () => OK_BODY }; },
      env: ENV,
      sessionId: () => 'sess',
    });
    await r.reportOnce();
    assert.ok(seen.includes('download_speed=0%20Mbps'), seen);
  });

  test('nothing is sent while the screen is signed out', async () => {
    let called = false;
    const r = new NetworkReporter({
      monitor: linkAt(10, 20).deps,
      doFetch: async () => { called = true; return { text: async () => OK_BODY }; },
      env: ENV,
      sessionId: () => '',
    });
    assert.equal(await r.reportOnce(), false);
    assert.equal(called, false);
  });

  test('a stopped reporter does not report when its timer was already in flight', async () => {
    const t = captureTimers();
    let called = false;
    const r = new NetworkReporter({
      monitor: linkAt(10, 20).deps,
      doFetch: async () => { called = true; return { text: async () => OK_BODY }; },
      env: ENV,
      sessionId: () => 'sess',
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    });
    r.start();
    r.stop();
    t.fire();
    await flush();
    assert.equal(called, false);
  });
});

describe('reporting storage health', () => {
  const file = (url: string) => makeMediaFile(url, 'video', url, 0, '', 0, 0);

  test('the fields name what the dashboard needs to warn on', () => {
    const report = {
      ...emptyReport(),
      downloaded: 3,
      alreadyPresent: 7,
      usageBytes: 5 * 1024 * 1024 * 1024,
      budgetBytes: 2 * 1024 * 1024 * 1024,
      shortfall: [file('a.mp4'), file('b.mp4')],
    };
    assert.deepEqual(storageStatusFields('sess', report), {
      userid: 'sess',
      status: '1',
      storageUsedMB: '5120',
      storageFreeMB: '2048',
      filesDownloaded: '3',
      filesPresent: '7',
      shortfall: '2',
    });
  });

  test('it posts to the screen-status endpoint the Java reuses', async () => {
    let seen = '';
    await reportStorageStatus('sess', emptyReport(), async url => {
      seen = url;
      return { text: async () => OK_BODY };
    }, ENV);
    assert.equal(seen, 'https://example.test/' + STORAGE_ENDPOINT);
  });

  test('a signed-out screen reports nothing', async () => {
    let called = false;
    const ok = await reportStorageStatus('', emptyReport(), async () => {
      called = true;
      return { text: async () => OK_BODY };
    }, ENV);
    assert.equal(ok, false);
    assert.equal(called, false);
  });

  test('a thrown fetch never escapes: this is telemetry, not a decision', async () => {
    const ok = await reportStorageStatus('sess', emptyReport(),
      async () => { throw new Error('offline'); }, ENV);
    assert.equal(ok, false);
  });
});

describe('the low-speed blink', () => {
  test('the cadence is the twice a minute the client asked for', () => {
    assert.equal(DOT_VISIBLE_MS, 10_000);
    assert.equal(DOT_HIDDEN_MS, 20_000);
    assert.equal(60_000 / (DOT_VISIBLE_MS + DOT_HIDDEN_MS), 2);
  });

  test('a shown icon hides next, for the longer half of the cycle', () => {
    assert.deepEqual(nextBlinkStep(true), { showing: false, holdMs: DOT_HIDDEN_MS });
  });

  test('a hidden icon shows next, for the shorter half', () => {
    assert.deepEqual(nextBlinkStep(false), { showing: true, holdMs: DOT_VISIBLE_MS });
  });

  test('the cycle alternates rather than settling', () => {
    let showing = true;
    const seen: boolean[] = [showing];
    for (let i = 0; i < 4; i++) {
      showing = nextBlinkStep(showing).showing;
      seen.push(showing);
    }
    assert.deepEqual(seen, [true, false, true, false, true]);
  });
});
