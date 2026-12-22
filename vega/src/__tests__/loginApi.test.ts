import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpretLoginResponse, saysNoPlay, extractJson, signIn, signOut,
  INVALID_CODE_MESSAGE, OFFLINE_MESSAGE,
} from '../loginApi.ts';
import { SANDBOX } from '../config.ts';

const CODE = '77@ghi7';

describe('reading the login reply', () => {
  test('status 1 is a sign-in', () => {
    const r = interpretLoginResponse('{"status":"1","data":[]}', CODE);
    assert.deepEqual(r, { ok: true, code: CODE, noContent: false });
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
    assert.deepEqual(r, { ok: true, code: CODE, noContent: true });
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

describe('the network calls', () => {
  test('signIn posts the code as "sessioId", the spelling this endpoint wants', async () => {
    let seenUrl = '';
    let seenField: unknown = null;
    const r = await signIn(CODE, SANDBOX, async (url, init) => {
      seenUrl = url;
      seenField = (init.body as FormData).get('sessioId');
      return { text: async () => '{"status":"1"}' };
    });
    assert.equal(seenUrl, 'https://sandbox.birrung.com.au/apklogin');
    assert.equal(seenField, CODE);
    assert.equal(r.ok, true);
  });

  test('an unreachable server is reported as a connection problem, not a bad code', async () => {
    const r = await signIn(CODE, SANDBOX, async () => { throw new Error('network down'); });
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.message, OFFLINE_MESSAGE);
  });

  test('signOut posts "sessionId" -- the other spelling -- and never throws', async () => {
    let seenField: unknown = null;
    await signOut(CODE, SANDBOX, async (_url, init) => {
      seenField = (init.body as FormData).get('sessionId');
      return { text: async () => 'ok' };
    });
    assert.equal(seenField, CODE);
    // A screen with no internet must still be able to sign out locally.
    await signOut(CODE, SANDBOX, async () => { throw new Error('offline'); });
  });
});
