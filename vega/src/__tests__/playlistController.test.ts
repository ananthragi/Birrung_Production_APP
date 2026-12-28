/**
 * Ported from the contract stated in signage/player/PlaylistController.java.
 *
 * The Android class drives an ExoPlayer, an ImageView and a WebView directly, so it could only
 * ever be tested on a device and never was. The rules it encodes are the ones that took the
 * longest to get right in the field -- content switching without a gap, offline never deleting
 * the only copy, a buffering video never flashing black -- so they are pinned here.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { localFileName as localName, makeMediaFile, type MediaFile } from '../signage/model/mediaFile.ts';
import { makePlaylist } from '../signage/model/playlist.ts';
import {
  PlaylistController, THRESHOLD_MBPS, type ControllerEnv,
} from '../signage/player/playlistController.ts';
import { type PlayerState, type Surface } from '../signage/player/playerState.ts';
import { FakeTimers } from './fakeTimers.ts';

// --------------------------------------------------------------- test doubles

class Harness {
  readonly timers = new FakeTimers();
  readonly states: PlayerState[] = [];
  readonly errors: MediaFile[] = [];
  readonly streaming: { on: boolean; url: string }[] = [];
  lowBandwidthCalls = 0;

  local = new Set<string>();
  online = true;
  sessionPage = '';
  waitingForContentCalls = 0;
  readonly controller: PlaylistController;

  constructor() {
    const env: ControllerEnv = {
      isLocal: name => this.local.has(name),
      localPath: name => `/data/Birrung/${name}`,
      isOnline: () => this.online,
      sessionPageUrl: () => this.sessionPage,
    };
    this.controller = new PlaylistController(
      env,
      {
        onState: s => this.states.push(s),
        onContentError: f => this.errors.push(f),
        onLowBandwidth: () => {
          this.lowBandwidthCalls++;
        },
        onStreamingModeChanged: (on, url) => this.streaming.push({ on, url }),
        onWaitingForContent: () => {
          this.waitingForContentCalls++;
        },
      },
      this.timers,
    );
  }

  get state(): PlayerState {
    const s = this.states.at(-1);
    if (s === undefined) throw new Error('no state was emitted');
    return s;
  }
  get surface(): Surface {
    return this.state.surface;
  }
  markLocal(...files: MediaFile[]): void {
    for (const f of files) this.local.add(localName(f));
  }
}

const vid = (id: string, secs = 0): MediaFile =>
  makeMediaFile(id, 'video', `https://x/${id}.mp4`, 100, '', 0, secs);
const img = (id: string, secs = 8): MediaFile =>
  makeMediaFile(id, 'image', `https://x/${id}.jpg`, 100, '', 0, secs);
const youtube = (id: string): MediaFile =>
  makeMediaFile(id, 'url', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 0, '', 0, 0);

const list = (files: MediaFile[], id = 'p1') =>
  makePlaylist({ id, startTime: '00:00', endTime: '23:59:59', files });

// --------------------------------------------------------------------- tests

describe('local-first playback', () => {
  test('a downloaded video plays from local storage, not from its URL', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);

    h.controller.setPlaylist(list([v]));

    assert.equal(h.surface.kind, 'video');
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(v)}`);
    assert.equal((h.surface as { local: boolean }).local, true);
  });

  test('a single video loops, so there is no black frame between repeats', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));
    assert.equal((h.surface as { loop: boolean }).loop, true);
  });

  test('several videos do not loop individually -- the playlist advances instead', () => {
    const h = new Harness();
    const a = vid('a');
    const b = vid('b');
    h.markLocal(a, b);
    h.controller.setPlaylist(list([a, b]));
    assert.equal((h.surface as { loop: boolean }).loop, false);
  });

  test('an image shows for its stated duration, then the playlist advances', () => {
    const h = new Harness();
    const a = img('a', 8);
    const b = img('b', 8);
    h.markLocal(a, b);

    h.controller.setPlaylist(list([a, b]));
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(a)}`);

    h.timers.advance(7999);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(a)}`);

    h.timers.advance(2);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(b)}`);
  });

  test('a video advances when it ends, not on a timer', () => {
    const h = new Harness();
    const a = vid('a');
    const b = vid('b');
    h.markLocal(a, b);
    h.controller.setPlaylist(list([a, b]));

    h.timers.advance(60_000);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(a)}`);

    h.controller.onVideoEnded();
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(b)}`);
  });

  test('the rotation wraps around', () => {
    const h = new Harness();
    const a = vid('a');
    const b = vid('b');
    h.markLocal(a, b);
    h.controller.setPlaylist(list([a, b]));

    h.controller.onVideoEnded();
    h.controller.onVideoEnded();
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(a)}`);
  });

  test('an item that is not downloaded is skipped, not shown as a gap', () => {
    const h = new Harness();
    const a = vid('a');
    const b = vid('b');
    h.markLocal(b); // only b is on disk
    h.controller.setPlaylist(list([a, b]));
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(b)}`);
  });

  test('a raw PowerPoint deck never enters the rotation, even when downloaded', () => {
    const h = new Harness();
    const deck = makeMediaFile('d', 'ppt', 'https://x/deck.pptx', 10, '', 0, 0);
    const pic = img('p');
    h.markLocal(deck, pic);
    h.controller.setPlaylist(list([deck, pic]));
    // The deck is on disk, but it can never be rendered -- only the slide images the backend
    // derives from it. Without the guard it reaches the image branch and fails to decode.
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(pic)}`);
  });

  test('a deck-ALONE playlist waits on the loader, exactly as Android does', () => {
    // Faithful rather than ideal: with no playable item the controller takes the same
    // first-time branch as content that has not downloaded, and waits. Defensive only --
    // schedules carry slides, not decks -- but pinned so the behaviour is not changed by
    // accident on one platform and not the other.
    const h = new Harness();
    const deck = makeMediaFile('d', 'ppt', 'https://x/deck.pptx', 10, '', 0, 0);
    h.markLocal(deck);
    h.controller.setPlaylist(list([deck]));
    assert.equal(h.state.overlay, 'loader');
  });
});

describe('the holding frame covers a buffering video', () => {
  test('it is drawn on top until the first frame paints', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setHoldingFrame('/data/Birrung/holding.jpg');

    h.controller.setPlaylist(list([v]));
    assert.equal(h.state.showHolding, true, 'covering the buffering video');

    h.controller.onVideoFirstFrame();
    assert.equal(h.state.showHolding, false, 'revealed the instant the video paints');
  });

  test('with no holding frame there is nothing to draw on top', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));
    assert.equal(h.state.showHolding, false);
  });

  test('an image needs no holding frame -- it paints immediately', () => {
    const h = new Harness();
    const a = img('a');
    h.markLocal(a);
    h.controller.setHoldingFrame('/data/Birrung/holding.jpg');
    h.controller.setPlaylist(list([a]));
    assert.equal(h.state.showHolding, false);
  });
});

describe('new content never interrupts what is playing', () => {
  test('an update that is not downloaded shows the small hint and keeps playing', () => {
    const h = new Harness();
    const playing = vid('a');
    h.markLocal(playing);
    h.controller.setPlaylist(list([playing]));
    const before = h.surface;

    const incoming = vid('b'); // not downloaded
    h.controller.setPlaylist(list([incoming], 'p2'));

    assert.equal(h.state.overlay, 'updating');
    assert.deepEqual(h.surface, before, 'the old content is untouched');
    assert.equal(h.controller.isWaitingForNewContent(), true);
  });

  test('the switch happens once the new content lands', () => {
    const h = new Harness();
    const playing = vid('a');
    h.markLocal(playing);
    h.controller.setPlaylist(list([playing]));

    const incoming = vid('b');
    h.controller.setPlaylist(list([incoming], 'p2'));
    assert.equal(h.state.overlay, 'updating');

    h.markLocal(incoming); // the sync finished
    h.controller.setPlaylist(list([incoming], 'p2'));

    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(incoming)}`);
    assert.equal(h.state.overlay, 'none');
    assert.equal(h.controller.isWaitingForNewContent(), false);
  });

  test('the same playlist arriving again does not restart playback', () => {
    const h = new Harness();
    const a = vid('a');
    const b = vid('b');
    h.markLocal(a, b);
    h.controller.setPlaylist(list([a, b]));
    h.controller.onVideoEnded(); // now on b
    const count = h.states.length;

    h.controller.setPlaylist(list([a, b])); // an identical sync tick

    assert.equal(h.states.length, count, 'nothing was re-emitted');
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(b)}`);
  });

  test('FIRST TIME: nothing playing and nothing downloaded shows the full-screen loader', () => {
    const h = new Harness();
    h.controller.setPlaylist(list([vid('a')]));
    assert.equal(h.state.overlay, 'loader');
    assert.equal(h.surface.kind, 'none', 'never a partial file');
  });

  test('an empty playlist reports nothing to play', () => {
    const h = new Harness();
    h.controller.setPlaylist(list([]));
    assert.equal(h.state.overlay, 'no-content');
  });
});

describe('offline behaviour', () => {
  test('OFFLINE: a playback error retries the same file and never reports it corrupt', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));
    h.online = false;

    h.controller.onPlaybackError();
    assert.deepEqual(h.errors, [], 'the host is never told to re-download it');

    h.timers.advance(2500);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(v)}`);
  });

  test('ONLINE: a playback error on a local file asks the host to re-download it', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));
    h.online = true;

    h.controller.onPlaybackError();
    assert.deepEqual(h.errors.map(f => f.id), ['a']);
  });

  test('a failing stream backs off and moves to the next item', () => {
    const h = new Harness();
    const streamed = vid('a');
    const localVid = vid('b');
    h.markLocal(localVid);
    h.controller.setStreamable([localName(streamed)], [[localName(streamed), streamed.url]]);
    h.controller.setPlaylist(list([streamed, localVid]));
    assert.equal((h.surface as { local: boolean }).local, false, 'streaming a');

    h.controller.onPlaybackError();
    assert.deepEqual(h.errors, [], 'a stream failure is not a corrupt local file');

    h.timers.advance(3000);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(localVid)}`);
  });

  test('the offline fallback plays a file already on disk and loops it', () => {
    const h = new Harness();
    h.controller.playLocalFallback('old_abc.mp4');

    assert.equal(h.surface.kind, 'video');
    assert.equal((h.surface as { source: string }).source, '/data/Birrung/old_abc.mp4');
    assert.equal((h.surface as { loop: boolean }).loop, true);
    assert.equal(h.controller.getCurrentFileName(), 'old_abc.mp4');
  });

  test('a fallback image is shown as an image, not as a video', () => {
    const h = new Harness();
    h.controller.playLocalFallback('old_abc.jpg');
    assert.equal(h.surface.kind, 'image');
  });

  test('the same fallback is not re-prepared on every tick', () => {
    const h = new Harness();
    h.controller.playLocalFallback('old_abc.mp4');
    const count = h.states.length;
    h.controller.playLocalFallback('old_abc.mp4');
    assert.equal(h.states.length, count);
  });

  test('a fallback that hiccups is retried, never discarded', () => {
    const h = new Harness();
    h.controller.playLocalFallback('old_abc.mp4');
    h.online = false;

    h.controller.onPlaybackError();
    h.timers.advance(2500);

    assert.deepEqual(h.errors, []);
    assert.equal((h.surface as { source: string }).source, '/data/Birrung/old_abc.mp4');
  });

  test('scheduled content replaces the fallback once it downloads', () => {
    const h = new Harness();
    h.controller.playLocalFallback('old_abc.mp4');

    const fresh = vid('new');
    h.markLocal(fresh);
    h.controller.setPlaylist(list([fresh]));

    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(fresh)}`);
    assert.equal(h.controller.getCurrentFileName(), localName(fresh));
  });
});

describe('web and YouTube items', () => {
  test('a YouTube item becomes a web surface carrying its video id', () => {
    const h = new Harness();
    h.controller.setPlaylist(list([youtube('y')]));

    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { youTubeId: string }).youTubeId, 'dQw4w9WgXcQ');
    assert.equal((h.surface as { startAtSec: number }).startAtSec, 0);
  });

  test('the same web item is never reloaded, which would restart the video', () => {
    const h = new Harness();
    const y = youtube('y');
    h.controller.setPlaylist(list([y]));
    const before = h.surface;

    h.controller.setPlaylist(list([y])); // another sync tick
    assert.deepEqual(h.surface, before);
  });

  test('offline, a web item shows the offline screen rather than a dead player', () => {
    const h = new Harness();
    h.online = false;
    h.controller.setPlaylist(list([youtube('y')]));

    assert.equal(h.state.overlay, 'offline');
    assert.equal(h.surface.kind, 'none');
  });

  test('a connection too slow to stream also shows the offline screen', () => {
    const h = new Harness();
    h.controller.onNetworkSpeed(0.4); // below WEB_MIN_MBPS
    h.controller.setPlaylist(list([youtube('y')]));
    assert.equal(h.state.overlay, 'offline');
  });

  test('a failed speed probe is treated as no usable internet', () => {
    const h = new Harness();
    h.controller.onNetworkSpeed(-1);
    h.controller.setPlaylist(list([youtube('y')]));
    assert.equal(h.state.overlay, 'offline');
  });

  test('an unmeasured connection is given the benefit of the doubt at start-up', () => {
    const h = new Harness();
    h.controller.setPlaylist(list([youtube('y')]));
    assert.equal(h.surface.kind, 'web');
  });

  test('coming back online resumes from where the video stopped', () => {
    const h = new Harness();
    const y = youtube('y');
    h.controller.setPlaylist(list([y]));
    h.controller.onWebTime(42.7);

    h.online = false;
    h.controller.setPlaylist(list([y]));
    assert.equal(h.state.overlay, 'offline');

    h.online = true;
    h.controller.setPlaylist(list([y]));
    assert.equal((h.surface as { startAtSec: number }).startAtSec, 42);
  });

  test('an unparseable YouTube link is skipped rather than retried forever', () => {
    const h = new Harness();
    const bad = makeMediaFile('b', 'url', 'https://www.youtube.com/', 0, '', 0, 0);
    const good = img('g');
    h.markLocal(good);
    h.controller.setPlaylist(list([bad, good]));

    h.timers.advance(3000);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(good)}`);
  });

  test('a plain web page is loaded by url, with no YouTube handling', () => {
    const h = new Harness();
    const page = makeMediaFile('w', 'url', 'https://example.com/menu', 0, '', 0, 0);
    h.controller.setPlaylist(list([page]));

    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { url: string }).url, 'https://example.com/menu');
    assert.equal((h.surface as { youTubeId: string }).youTubeId, '');
  });
});

describe('streaming video and bandwidth', () => {
  function streamingHarness(): { h: Harness; f: MediaFile } {
    const h = new Harness();
    const f = vid('s');
    h.controller.setStreamable([localName(f)], [[localName(f), f.url]]);
    return { h, f };
  }

  test('a file that could not be stored is streamed from its URL', () => {
    const { h, f } = streamingHarness();
    h.controller.setPlaylist(list([f]));

    assert.equal(h.surface.kind, 'video');
    assert.equal((h.surface as { local: boolean }).local, false);
    assert.equal((h.surface as { source: string }).source, f.url);
    assert.deepEqual(h.streaming.at(-1), { on: true, url: f.url });
  });

  test('bandwidth at or below the threshold switches to the holding frame', () => {
    const { h, f } = streamingHarness();
    h.controller.setHoldingFrame('/data/Birrung/holding.jpg');
    h.controller.setPlaylist(list([f]));

    h.controller.onNetworkSpeed(THRESHOLD_MBPS);

    assert.equal(h.surface.kind, 'image');
    assert.equal((h.surface as { source: string }).source, '/data/Birrung/holding.jpg');
    assert.equal(h.lowBandwidthCalls, 1);
  });

  test('it switches once, not on every reading', () => {
    const { h, f } = streamingHarness();
    h.controller.setHoldingFrame('/data/Birrung/holding.jpg');
    h.controller.setPlaylist(list([f]));

    h.controller.onNetworkSpeed(2);
    h.controller.onNetworkSpeed(1);
    h.controller.onNetworkSpeed(3);
    assert.equal(h.lowBandwidthCalls, 1);
  });

  test('recovery resumes the stream automatically', () => {
    const { h, f } = streamingHarness();
    h.controller.setHoldingFrame('/data/Birrung/holding.jpg');
    h.controller.setPlaylist(list([f]));
    h.controller.onNetworkSpeed(2);
    assert.equal(h.surface.kind, 'image');

    h.controller.onNetworkSpeed(20);
    assert.equal(h.surface.kind, 'video');
    assert.equal((h.surface as { source: string }).source, f.url);
  });

  test('with no holding frame, low bandwidth shows the loader rather than a stale frame', () => {
    const { h, f } = streamingHarness();
    h.controller.setPlaylist(list([f]));
    h.controller.onNetworkSpeed(1);
    assert.equal(h.state.overlay, 'loader');
    assert.equal(h.surface.kind, 'none');
  });

  test('speed readings are ignored while playing a LOCAL video', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));

    h.controller.onNetworkSpeed(0.1);

    assert.equal(h.surface.kind, 'video', 'local playback is unaffected by bandwidth');
    assert.equal(h.lowBandwidthCalls, 0);
    assert.deepEqual(h.streaming.at(-1), { on: false, url: '' });
  });
});

describe('lifecycle', () => {
  test('the file on screen is reported so a sync never deletes it', () => {
    const h = new Harness();
    const v = vid('a');
    h.markLocal(v);
    h.controller.setPlaylist(list([v]));
    assert.equal(h.controller.getCurrentFileName(), localName(v));
  });

  test('nothing is reported as on screen before anything plays', () => {
    const h = new Harness();
    assert.equal(h.controller.getCurrentFileName(), '');
    assert.equal(h.controller.isPlaying(), false);
  });

  test('stop clears the surface and cancels pending work', () => {
    const h = new Harness();
    const a = img('a');
    h.markLocal(a);
    h.controller.setPlaylist(list([a]));
    assert.ok(h.timers.pendingCount > 0);

    h.controller.stop();
    assert.equal(h.controller.isPlaying(), false);
    assert.equal(h.timers.pendingCount, 0);
  });

  test('a released controller emits nothing further', () => {
    const h = new Harness();
    const a = img('a');
    h.markLocal(a);
    h.controller.setPlaylist(list([a]));

    h.controller.release();
    const count = h.states.length;
    h.controller.setPlaylist(list([a], 'p9'));
    h.controller.onNetworkSpeed(1);
    h.controller.onVideoEnded();

    assert.equal(h.states.length, count);
  });

  test('the active playlist id is reported for status updates', () => {
    const h = new Harness();
    const a = img('a');
    h.markLocal(a);
    h.controller.setPlaylist(list([a], 'lunch-session'));
    assert.equal(h.controller.getCurrentPlaylistId(), 'lunch-session');
  });
});

describe('PDF, which Vega cannot render', () => {
  test('it is offered as a pdf surface rather than silently dropped', () => {
    const h = new Harness();
    const doc = makeMediaFile('d', 'pdf', 'https://x/menu.pdf', 100, '', 0, 10);
    h.markLocal(doc);
    h.controller.setPlaylist(list([doc]));
    assert.equal(h.surface.kind, 'pdf');
  });

  test('the screen reporting it unsupported moves the rotation on', () => {
    const h = new Harness();
    const doc = makeMediaFile('d', 'pdf', 'https://x/menu.pdf', 100, '', 0, 10);
    const pic = img('p');
    h.markLocal(doc, pic);
    h.controller.setPlaylist(list([doc, pic]));
    assert.equal(h.surface.kind, 'pdf');

    h.controller.onSurfaceUnsupported();
    h.timers.advance(2000);
    assert.equal((h.surface as { source: string }).source, `/data/Birrung/${localName(pic)}`);
  });
});

describe('the session page: YouTube, PDF and PowerPoint', () => {
  const PAGE = 'https://sandbox.birrung.com.au/vlf9';
  const pdf = (id: string): MediaFile =>
    makeMediaFile(id, 'pdf', `https://x/${id}.pdf`, 100, '', 0, 0);
  const ppt = (id: string): MediaFile =>
    makeMediaFile(id, 'ppt', `https://x/${id}.pptx`, 100, '', 0, 0);

  function on(): Harness {
    const h = new Harness();
    h.sessionPage = PAGE;
    return h;
  }

  for (const [label, file] of [
    ['a YouTube link', youtube('y')],
    ['a PDF', pdf('d')],
    ['a PowerPoint', ppt('s')],
  ] as [string, MediaFile][]) {
    test(`${label} sends the whole session to this screen's own page`, () => {
      const h = on();
      h.controller.setPlaylist(list([file]));

      assert.equal(h.surface.kind, 'web');
      assert.equal((h.surface as { url: string }).url, PAGE);
      assert.equal(h.state.overlay, 'none');
      // Not the YouTube wrapper: the page plays the schedule itself.
      assert.equal((h.surface as { youTubeId: string }).youTubeId, '');
    });
  }

  test('one unrenderable item is enough -- a mixed session goes to the page too', () => {
    const h = on();
    const picture = img('a');
    h.markLocal(picture);

    h.controller.setPlaylist(list([picture, pdf('d')]));

    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { url: string }).url, PAGE);
  });

  test('images and videos are untouched: they still play from disk', () => {
    const h = on();
    const v = vid('a');
    h.markLocal(v);

    h.controller.setPlaylist(list([v]));

    assert.equal(h.surface.kind, 'video', 'a session the device can draw must not go to the page');
    assert.equal((h.surface as { local: boolean }).local, true);
  });

  test('a plain web URL keeps its own surface rather than the session page', () => {
    const h = on();
    const page = makeMediaFile('w', 'url', 'https://example.com/menu', 0, '', 0, 0);

    h.controller.setPlaylist(list([page]));

    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { url: string }).url, 'https://example.com/menu');
  });

  test('the page is not reloaded on every schedule tick, which would restart it', () => {
    const h = on();
    h.controller.setPlaylist(list([youtube('y')]));
    const after = h.states.length;

    for (let i = 0; i < 5; i++) h.controller.setPlaylist(list([youtube('y')]));

    assert.equal(h.states.length, after, 'no further state was emitted, so nothing reloaded');
  });

  test('offline it shows the offline screen, never a page that cannot load', () => {
    const h = on();
    h.online = false;

    h.controller.setPlaylist(list([pdf('d')]));

    assert.equal(h.state.overlay, 'offline');
    assert.equal(h.surface.kind, 'none');
    assert.equal(h.controller.isPlaying(), false);
  });

  test('and it comes back by itself when the connection returns', () => {
    const h = on();
    h.online = false;
    h.controller.setPlaylist(list([pdf('d')]));

    h.online = true;
    h.controller.setPlaylist(list([pdf('d')]));

    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { url: string }).url, PAGE);
  });

  test('a WebView error reloads the page instead of falling through to "no content"', () => {
    const h = on();
    h.controller.setPlaylist(list([youtube('y')]));

    h.controller.onPlaybackError();
    assert.notEqual(h.state.overlay, 'no-content', 'the page IS the session; there is no next item');

    // The next schedule tick puts it back up.
    h.controller.setPlaylist(list([youtube('y')]));
    assert.equal(h.surface.kind, 'web');
    assert.equal((h.surface as { url: string }).url, PAGE);
  });

  test('with no usable code the switch is off, so nothing loads a broken URL', () => {
    const h = new Harness();   // sessionPage stays ''
    h.controller.setPlaylist(list([pdf('d')]));

    assert.notEqual(h.surface.kind, 'web');
  });
});
