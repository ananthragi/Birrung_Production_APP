/**
 * Ported from PlaylistController.playYouTube.
 *
 * Every assertion here corresponds to a failure seen on a real screen, so the page is pinned
 * rather than merely reviewed: a typo in this string does not fail a build, it fails silently
 * on a television in a venue.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { TIME_MESSAGE_PREFIX, youTubePageHtml } from '../signage/player/youTubePage.ts';

const ORIGIN = 'https://sandbox.birrung.com.au';

describe('the YouTube player page', () => {
  test('autoplay starts muted, which is the only way a browser permits it', () => {
    const html = youTubePageHtml('dQw4w9WgXcQ', '', 0, ORIGIN);
    assert.ok(html.includes("'autoplay':1"), 'autoplay on');
    assert.ok(html.includes("'mute':1"), 'and muted, or it will not start');
  });

  test('it unmutes as soon as the player is ready, so the venue hears it', () => {
    const html = youTubePageHtml('dQw4w9WgXcQ', '', 0, ORIGIN);
    assert.ok(html.includes('unMute()'));
    assert.ok(html.includes('setVolume(100)'));
  });

  test('it restarts itself on ENDED, so the loop never stops', () => {
    const html = youTubePageHtml('dQw4w9WgXcQ', '', 0, ORIGIN);
    assert.ok(html.includes('YT.PlayerState.ENDED'));
    assert.ok(html.includes('e.target.playVideo()'));
  });

  test('a single video loops by listing itself as its own playlist', () => {
    // YouTube's loop flag is ignored for a single video unless playlist names it.
    const html = youTubePageHtml('dQw4w9WgXcQ', '', 0, ORIGIN);
    assert.ok(html.includes("'loop':1"));
    assert.ok(html.includes("'playlist':'dQw4w9WgXcQ'"));
    assert.ok(html.includes("videoId:'dQw4w9WgXcQ'"));
  });

  test('a playlist link uses listType instead of a video id', () => {
    const html = youTubePageHtml('', 'PL1234567890', 0, ORIGIN);
    assert.ok(html.includes("'listType':'playlist'"));
    assert.ok(html.includes("'list':'PL1234567890'"));
    assert.ok(!html.includes('videoId:'), 'no video id for a playlist');
  });

  test('the origin is passed through, and is never youtube.com', () => {
    // A youtube.com origin makes the page pretend to BE youtube.com -> error 152.
    const html = youTubePageHtml('abc', '', 0, ORIGIN);
    assert.ok(html.includes(`'origin':'${ORIGIN}'`));
    assert.ok(!html.includes("'origin':'https://www.youtube.com'"));
  });

  test('the resume point is carried into the start parameter', () => {
    assert.ok(youTubePageHtml('abc', '', 0, ORIGIN).includes("'start':0"));
    assert.ok(youTubePageHtml('abc', '', 42, ORIGIN).includes("'start':42"));
  });

  test('it reports its position once a second, using the prefix the app parses', () => {
    const html = youTubePageHtml('abc', '', 0, ORIGIN);
    assert.ok(html.includes(`postMessage('${TIME_MESSAGE_PREFIX}'+pl.getCurrentTime())`));
    assert.ok(html.includes('},1000)'), 'once a second');
  });

  test('chrome is off: no controls, no related videos, no branding, no keyboard', () => {
    const html = youTubePageHtml('abc', '', 0, ORIGIN);
    for (const flag of ["'controls':0", "'rel':0", "'modestbranding':1", "'disablekb':1", "'fs':0"]) {
      assert.ok(html.includes(flag), `missing ${flag}`);
    }
  });

  test('the player fills the screen on a black background', () => {
    const html = youTubePageHtml('abc', '', 0, ORIGIN);
    assert.ok(html.includes('background:#000'));
    assert.ok(html.includes("height:'100%',width:'100%'"));
    assert.ok(html.includes('overflow:hidden'), 'no scrollbars on a television');
  });

  test('every brace and script tag is balanced', () => {
    // A broken page fails silently on a screen in a venue, so it is checked here instead.
    const html = youTubePageHtml('abc', '', 0, ORIGIN);
    assert.equal((html.match(/<script/g) ?? []).length, (html.match(/<\/script>/g) ?? []).length);
    const js = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    assert.equal(
      (js.match(/\{/g) ?? []).length,
      (js.match(/\}/g) ?? []).length,
      'unbalanced braces in the page script',
    );
    assert.equal((js.match(/\(/g) ?? []).length, (js.match(/\)/g) ?? []).length);
  });
});
