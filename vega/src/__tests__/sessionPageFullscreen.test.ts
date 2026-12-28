/**
 * The session page is served by the portal, not by this app, so the only thing holding the
 * injection to it is the set of element ids. If the portal renames one, these tests are the
 * place that says so -- not a television in a venue showing a black screen with an orange
 * button on it.
 *
 * The sample below is the page as served for an active screen on 28 Dec 2026, trimmed to the
 * structure the injection depends on.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  SESSION_PAGE_FULLSCREEN_JS,
  SESSION_PAGE_IDS,
} from '../signage/player/sessionPageFullscreen.ts';

/** What the portal serves, structurally: a buried container and a button over the top of it. */
const PAGE =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Birrung</title>' +
  '<style>html,body{margin:0;background:#000;height:100%;overflow:hidden}</style></head><body>' +
  '<div id="mediaContainer" style="position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:-1;">' +
  '<iframe id="mediaElement" src="https://www.youtube.com/embed/TJxVlyBHttM?autoplay=1" ' +
  'style="width:100%;height:100%;border:0;" allowfullscreen></iframe></div>' +
  '<button id="fullscreenBtn" tabindex="0" style="position:fixed;bottom:20px;right:20px;' +
  'z-index:9999;">Fullscreen</button></body></html>';

describe('the session page, put into its full-screen state', () => {
  test('it targets the ids the portal page actually uses', () => {
    for (const id of Object.values(SESSION_PAGE_IDS)) {
      assert.ok(PAGE.includes('id="' + id + '"'), id + ' is on the page');
      assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('#' + id), id + ' is in the injection');
    }
  });

  test('the orange button goes, because full screen is what hides it in a browser', () => {
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('#fullscreenBtn{display:none!important}'));
  });

  test('the container comes out from under the body background', () => {
    // The page ships z-index:-1, which is why it is black in a browser until the button is
    // pressed. Anything less than a top-of-the-stack value leaves that unfixed.
    assert.ok(PAGE.includes('z-index:-1'), 'the page still buries the container');
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('z-index:2147483647!important'));
  });

  test('the container fills the display', () => {
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('position:fixed!important'));
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('width:100vw!important'));
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('height:100vh!important'));
  });

  test('it says nothing about the player page this app builds itself', () => {
    // That page's only element is #p. A selector that reached it would restyle a working
    // YouTube embed for no reason.
    assert.ok(!SESSION_PAGE_FULLSCREEN_JS.includes('#p{'));
    assert.ok(!/[^a-zA-Z-]body\s*\{[^}]*position/.test(SESSION_PAGE_FULLSCREEN_JS));
  });

  test('it survives being injected twice, which a reload will do', () => {
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('if(document.getElementById(id))return;'));
  });

  test('it does not wait for a <head> that may not exist yet', () => {
    // It runs after the document element is created but before the rest of the page lands.
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('document.head||document.documentElement'));
    assert.ok(SESSION_PAGE_FULLSCREEN_JS.includes('DOMContentLoaded'));
  });

  test('it asks for no user gesture, because a television cannot give one', () => {
    // requestFullscreen() needs one and an embedded WebView may refuse it outright; the CSS
    // reaches the same end state and cannot be refused.
    assert.ok(!SESSION_PAGE_FULLSCREEN_JS.includes('requestFullscreen'));
    assert.ok(!SESSION_PAGE_FULLSCREEN_JS.includes('click()'));
  });

  test('it is a single balanced expression', () => {
    const js = SESSION_PAGE_FULLSCREEN_JS;
    assert.equal((js.match(/\{/g) ?? []).length, (js.match(/\}/g) ?? []).length);
    assert.equal((js.match(/\(/g) ?? []).length, (js.match(/\)/g) ?? []).length);
    assert.ok(js.startsWith('(function(){') && js.endsWith('})();'));
    // It is handed to the WebView as one string, so a stray newline or quote would break it.
    assert.ok(!js.includes('\n'));
  });

  test('it actually appends a style element when run', () => {
    const appended: { id: string; text: string }[] = [];
    const doc = {
      readyState: 'loading',
      head: null as unknown,
      documentElement: {
        appendChild(node: { id: string; text: string }) {
          appended.push(node);
        },
      },
      getElementById: () => (appended.length > 0 ? appended[0] : null),
      createElement: () => ({ id: '', text: '', appendChild(t: string) { this.text += t; } }),
      createTextNode: (t: string) => t,
      addEventListener: () => {},
    };
    const run = new Function('document', SESSION_PAGE_FULLSCREEN_JS);
    run(doc);
    run(doc); // a reload must not stack a second copy
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.id, 'birrung-tv-fullscreen');
    assert.ok(appended[0]?.text.includes('#fullscreenBtn'));
  });
});
