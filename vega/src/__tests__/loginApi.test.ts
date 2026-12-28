import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceTimeZone, interpretLoginResponse, saysNoPlay, extractJson, signIn, signOut,
  INVALID_CODE_MESSAGE, OFFLINE_MESSAGE,
} from '../loginApi.ts';
import { SANDBOX } from '../config.ts';

const CODE = '77@ghi7';

describe('reading the login reply', () => {
  test('status 1 is a sign-in', () => {
    const r = interpretLoginResponse('{"status":"1","data":[]}', CODE);
    assert.deepEqual(r, {
      ok: true, code: CODE, noContent: false, scheduleJson: '{"data":[]}', mqttUrl: '',
    });
  });

  test('status as a number counts too', () => {
    // The backend sends 1 on some endpoints and "1" on others.
    assert.equal(interpretLoginResponse('{"status":1}', CODE).ok, true);
  });

  test('the real rejection the server sends is a failure, with its own wording', () => {
    // Verbatim from sandbox for a code that never existed.
    const body = '{"error":"Incorrect activation code. Please check your code or enter a different one","status":0}';
    const r = interpretLoginResponse(body, CODE);
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.message, INVALID_CODE_MESSAGE);
  });

  test('"No Play Found" signs the screen in and flags it as empty', () => {
    // A valid screen with nothing scheduled yet. Rejecting this was a real bug on Android.
    const r = interpretLoginResponse('{"error":"No Play Found"}', CODE);
    assert.deepEqual(r, {
      ok: true, code: CODE, noContent: true, scheduleJson: '{"data":[]}', mqttUrl: '',
    });
  });

  test('a failure arriving as HTTP 200 is still a failure', () => {
    assert.equal(interpretLoginResponse('{"error":"Invalid userid format","status":0}', CODE).ok, false);
  });

  test('junk, empty and HTML error pages are failures, never sign-ins', () => {
    for (const body of ['', '   ', 'not json', '<html><body>502 Bad Gateway</body></html>', '[]']) {
      assert.equal(interpretLoginResponse(body, CODE).ok, false, `expected "${body}" to fail`);
    }
  });

  test('JSON wrapped in an HTML page is still read', () => {
    // The backend has been seen serving JSON with an HTML preamble.
    const r = interpretLoginResponse('<br /><b>Notice</b>{"status":"1"}', CODE);
    assert.equal(r.ok, true);
  });
});

describe('what counts as "no content"', () => {
  test('the phrases the backend actually uses', () => {
    assert.equal(saysNoPlay('No Play Found'), true);
    assert.equal(saysNoPlay('no play found'), true);
    assert.equal(saysNoPlay('Play not found'), true);
  });

  test('a rejected code is not an empty screen', () => {
    assert.equal(saysNoPlay(INVALID_CODE_MESSAGE), false);
    assert.equal(saysNoPlay('Invalid userid format'), false);
  });

  test('a long page mentioning the words is not a verdict', () => {
    assert.equal(saysNoPlay('no play found ' + 'x'.repeat(300)), false);
  });

  test('non-strings do not throw', () => {
    for (const v of [null, undefined, 42, {}, []]) assert.equal(saysNoPlay(v), false);
  });
});

describe('extractJson', () => {
  test('returns null rather than throwing on anything unparseable', () => {
    for (const v of ['', 'nope', '{', '}{', '{bad json}']) assert.equal(extractJson(v), null);
  });
});

/** Reads one field back out of a form-urlencoded request body. */
function field(body: string, name: string): string | null {
  for (const pair of body.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    if (decodeURIComponent(pair.slice(0, eq)) === name) {
      return decodeURIComponent(pair.slice(eq + 1));
    }
  }
  return null;
}

describe('the network calls', () => {
  test('signIn posts the code as "sessioId", the spelling this endpoint wants', async () => {
    let seenUrl = '';
    let seenField: unknown = null;
    const r = await signIn(CODE, SANDBOX, async (url, init) => {
      seenUrl = url;
      seenField = field(init.body, 'sessioId');
      return { text: async () => '{"status":"1"}' };
    });
    assert.equal(seenUrl, 'https://sandbox.birrung.com.au/apklogin');
    assert.equal(seenField, CODE);
    assert.equal(r.ok, true);
  });

  test('the request body carries the code, and the "@" survives encoding', async () => {
    // The bug this guards: on the virtual device the body went out with no sessioId at
    // all, and the backend answers a missing field with the same wording it uses for a
    // wrong code -- so a broken request looked exactly like a rejected activation code.
    let seenBody = '';
    let seenType = '';
    await signIn(CODE, SANDBOX, async (_url, init) => {
      seenBody = init.body;
      seenType = init.headers['Content-Type'] ?? '';
      return { text: async () => '{"status":"1"}' };
    });
    assert.equal(seenType, 'application/x-www-form-urlencoded');
    assert.notEqual(seenBody, '');
    assert.ok(seenBody.startsWith('sessioId=77%40ghi7'), seenBody);
    assert.equal(field(seenBody, 'sessioId'), CODE);
  });

  test('an unreachable server is reported as a connection problem, not a bad code', async () => {
    const r = await signIn(CODE, SANDBOX, async () => { throw new Error('network down'); });
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.message, OFFLINE_MESSAGE);
  });

  test('signOut posts "sessionId" -- the other spelling -- and never throws', async () => {
    let seenField: unknown = null;
    await signOut(CODE, SANDBOX, async (_url, init) => {
      seenField = field(init.body, 'sessionId');
      return { text: async () => 'ok' };
    });
    assert.equal(seenField, CODE);
    // A screen with no internet must still be able to sign out locally.
    await signOut(CODE, SANDBOX, async () => { throw new Error('offline'); });
  });
});

describe('what the login reply leaves behind', () => {
  test('the schedule is kept, so a screen that goes offline straight after activation plays', () => {
    const body = '{"status":"1","data":[{"id":"1"}],"MQTT_URL":"wss://mqtt.example/ws"}';
    const r = interpretLoginResponse(body, CODE);
    assert.equal(r.ok, true);
    assert.equal(r.ok === true && r.scheduleJson, '{"data":[{"id":"1"}]}');
    assert.equal(r.ok === true && r.mqttUrl, 'wss://mqtt.example/ws');
  });

  test('special sessions are bundled with the regular ones, not dropped', () => {
    const body = '{"status":"1","data":[{"id":"1"}],"futured_sessions":[{"id":"x"}]}';
    const r = interpretLoginResponse(body, CODE);
    assert.equal(
      r.ok === true && r.scheduleJson,
      '{"data":[{"id":"1"}],"futured_sessions":[{"id":"x"}]}',
    );
  });

  test('a reply with no data array keeps nothing, rather than storing an empty schedule', () => {
    // Blanking a working screen because one reply omitted the array would be far worse than
    // waiting for the next refresh.
    const r = interpretLoginResponse('{"status":"1"}', CODE);
    assert.equal(r.ok === true && r.scheduleJson, '');
  });
});

describe('the time zone sent with a sign-in', () => {
  test('rides along, because sessions run on the screen\'s local clock', async () => {
    let seen: unknown = null;
    await signIn(CODE, SANDBOX, async (_url, init) => {
      seen = field(init.body, 'time_zone');
      return { text: async () => '{"status":"1"}' };
    });

    const zone = deviceTimeZone();
    if (zone === '') {
      assert.equal(seen, null, 'no Intl data -> the field is left off rather than guessed');
    } else {
      assert.equal(seen, zone);
      assert.ok(zone.includes('/') || zone === 'UTC', `${zone} is not an IANA identifier`);
    }
  });
});
