/**
 * Ported from Services/ApiDataSync's getMQTTscreens listener, plus ActivationCheck.java and
 * EmptySchedule.java.
 *
 * The ORDER these checks run in is the whole subject. Both the revoked and the no-content
 * replies arrive as HTTP 200 without a "status" key; Android read "status" first, threw, and
 * swallowed it -- which is why a deleted screen carried on playing yesterday's content forever.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { interpretScheduleResponse, clockTime } from '../signage/status/scheduleApi.ts';
import { revoked } from '../signage/status/activationCheck.ts';
import { announcedIn } from '../signage/status/emptySchedule.ts';

const STORED = JSON.stringify({ data: [], futured_sessions: [{ id: 'xmas', url: 'https://x/a.mp4' }] });

describe('a revoked activation code', () => {
  test('is recognised from the reply that has no status key at all', () => {
    const r = interpretScheduleResponse('{"error":"No Activation Code Found"}', STORED);
    assert.equal(r.kind, 'revoked');
  });

  test('is matched on the phrase, so a reworded message still signs the screen out', () => {
    for (const msg of ['Activation Code Not Found', 'Invalid activation code', 'ACTIVATION CODE expired']) {
      assert.equal(revoked({ error: msg }), true, msg);
    }
  });

  test('a reply carrying a schedule is a working screen, whatever else is in it', () => {
    assert.equal(revoked({ status: '1', error: 'No Activation Code Found' }), false);
  });

  test('a generic server fault NEVER signs the screen out', () => {
    for (const msg of ['Internal Server Error', 'Database unavailable', 'Bad Gateway']) {
      assert.equal(revoked({ error: msg }), false, msg);
    }
  });

  test('an HTML error page is not a verdict', () => {
    const page = '<html><body>' + 'activation code '.repeat(30) + '</body></html>';
    assert.equal(revoked({ error: page }), false, 'too long to be a verdict');
    assert.equal(interpretScheduleResponse(page, STORED).kind, 'failed');
  });
});

describe('a screen with nothing scheduled', () => {
  test('is recognised and does NOT sign the screen out', () => {
    const r = interpretScheduleResponse('{"error":"No Play Found"}', STORED);
    assert.equal(r.kind, 'no-content');
  });

  test('keeps the date-pinned sessions, because the reply said nothing about them', () => {
    const r = interpretScheduleResponse('{"error":"No Play Found"}', STORED);
    assert.equal(r.kind, 'no-content');
    const stored = JSON.parse((r as { scheduleJson: string }).scheduleJson) as Record<string, unknown>;
    assert.deepEqual(stored.futured_sessions, [{ id: 'xmas', url: 'https://x/a.mp4' }]);
  });

  test('a bare empty data array is deliberately NOT treated as no-content', () => {
    // Indistinguishable from a backend fault that answers that way, and the cost of being
    // wrong is a blank wall in a shop.
    assert.equal(announcedIn({ status: 0, data: [] }), false);
    assert.equal(interpretScheduleResponse('{"status":0,"data":[]}', STORED).kind, 'failed');
  });

  test('a generic fault never blanks the screen', () => {
    assert.equal(announcedIn({ error: 'Internal Server Error' }), false);
  });
});

describe('a real schedule', () => {
  const body = JSON.stringify({
    status: '1',
    MQTT_URL: 'tcp://162.214.70.64:1883',
    data: [{ id: '1', type: 'video', url: 'https://x/a.mp4', startTime: '00:00', endTime: '23:59' }],
  });

  test('is accepted and carries the broker url through', () => {
    const r = interpretScheduleResponse(body, '[]');
    assert.equal(r.kind, 'schedule');
    assert.equal((r as { mqttUrl: string }).mqttUrl, 'tcp://162.214.70.64:1883');
  });

  test('a response silent about futured sessions does not cancel them', () => {
    const r = interpretScheduleResponse(body, STORED);
    const stored = JSON.parse((r as { scheduleJson: string }).scheduleJson) as Record<string, unknown>;
    assert.deepEqual(stored.futured_sessions, [{ id: 'xmas', url: 'https://x/a.mp4' }]);
  });

  test('a response that DOES carry them replaces them', () => {
    const withFutured = JSON.stringify({ ...JSON.parse(body), futured_sessions: [] });
    const r = interpretScheduleResponse(withFutured, STORED);
    const stored = JSON.parse((r as { scheduleJson: string }).scheduleJson) as Record<string, unknown>;
    assert.deepEqual(stored.futured_sessions, []);
  });

  test('content_updated is read leniently, as the backend sends it either way', () => {
    for (const v of [1, '1', true, 'true']) {
      const b = JSON.stringify({ ...JSON.parse(body), content_updated: v });
      assert.equal((interpretScheduleResponse(b, '[]') as { contentUpdated: boolean }).contentUpdated,
        true, `content_updated=${JSON.stringify(v)}`);
    }
    assert.equal((interpretScheduleResponse(body, '[]') as { contentUpdated: boolean }).contentUpdated, false);
  });

  test('content_updated is also found on an individual item, where the backend puts it', () => {
    const b = JSON.stringify({
      status: '1',
      data: [{ id: '1', type: 'video', url: 'https://x/a.mp4', content_updated: '1' }],
    });
    assert.equal((interpretScheduleResponse(b, '[]') as { contentUpdated: boolean }).contentUpdated, true);
  });
});

describe('replies that must change nothing', () => {
  test('an unreadable body leaves the screen playing', () => {
    for (const body of ['', 'not json', '<html>502 Bad Gateway</html>']) {
      assert.equal(interpretScheduleResponse(body, STORED).kind, 'failed', JSON.stringify(body));
    }
  });

  test('JSON wrapped in an HTML page is still found', () => {
    const r = interpretScheduleResponse('<pre>{"error":"No Play Found"}</pre>', STORED);
    assert.equal(r.kind, 'no-content');
  });
});

describe('clockTime', () => {
  test('is zero-padded HH:mm in local time, as Android sends it', () => {
    assert.equal(clockTime(new Date(2026, 11, 28, 9, 5)), '09:05');
    assert.equal(clockTime(new Date(2026, 11, 28, 23, 59)), '23:59');
    assert.equal(clockTime(new Date(2026, 11, 28, 0, 0)), '00:00');
  });
});
