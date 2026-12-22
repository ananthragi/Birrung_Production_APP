import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalise, screenPath, isWellFormed, contentUrl } from '../activation.ts';
import { SANDBOX, PRODUCTION } from '../config.ts';

describe('turning an activation code into a page', () => {
  test('the path is whatever follows the @', () => {
    assert.equal(screenPath('77@ghi7'), 'ghi7');
    assert.equal(screenPath('57@zox9'), 'zox9');
    assert.equal(screenPath('94@hry5'), 'hry5');
  });

  test('the environment decides the host', () => {
    assert.equal(contentUrl('77@ghi7', SANDBOX), 'https://sandbox.birrung.com.au/ghi7');
    assert.equal(contentUrl('77@ghi7', PRODUCTION), 'https://birrung.com.au/ghi7');
  });

  test('a code typed with stray spaces still works', () => {
    // An on-screen keyboard driven by a remote leaves these readily.
    assert.equal(contentUrl('  77@ghi7  ', SANDBOX), 'https://sandbox.birrung.com.au/ghi7');
    assert.equal(screenPath('77@ ghi7 '), 'ghi7');
  });

  test('case is left exactly as typed', () => {
    // The server answers /ghi7, /GHI7 and /Ghi7 alike, so there is nothing to normalise
    // and silently changing it would only confuse anyone comparing the two.
    assert.equal(screenPath('77@GHI7'), 'GHI7');
    assert.equal(contentUrl('77@Ghi7', SANDBOX), 'https://sandbox.birrung.com.au/Ghi7');
  });

  test('a path that could escape the site is refused', () => {
    // The path is concatenated straight onto the base URL. Without this guard a code of
    // "77@../../admin" would point the WebView at somewhere it was never meant to go.
    assert.equal(screenPath('77@../../admin'), '');
    assert.equal(screenPath('77@a/b'), '');
    assert.equal(screenPath('77@ghi7?x=1'), '');
    assert.equal(screenPath('77@gh i7'), '');
    assert.equal(contentUrl('77@../../admin', SANDBOX), '');
  });

  test('a code with no @, or nothing either side of it, is unusable', () => {
    for (const bad of ['garbage', '', '   ', '@ghi7', '77@', '77@@ghi7', '77@a@b']) {
      assert.equal(isWellFormed(bad), false, `expected "${bad}" to be rejected`);
      assert.equal(contentUrl(bad, SANDBOX), '');
    }
  });

  test('null and undefined are handled rather than thrown on', () => {
    assert.equal(normalise(null), '');
    assert.equal(normalise(undefined), '');
    assert.equal(screenPath(null), '');
    assert.equal(isWellFormed(null), false);
  });

  test('the screen number in front of the @ is not second-guessed', () => {
    // Its format is the backend's business; hard-coding "two digits" here would reject
    // valid codes the day that changes.
    assert.equal(isWellFormed('7@ghi7'), true);
    assert.equal(isWellFormed('1234@ghi7'), true);
    assert.equal(isWellFormed('abc@ghi7'), true);
  });
});
