/**
 * Everything the signage screen needs, assembled and wired together.
 *
 * Ported from the half of Activites/SignagePlayerActivity that builds the pieces and connects
 * them: the storage manager, the downloader, the playlist controller, the schedule host, the
 * speed monitor and the quarter-hourly report. The rules live in those modules and are tested
 * without a device; this file only joins them up and renders the result.
 *
 * It is deliberately the only place that knows both the device packages and the logic modules,
 * so everything below it stays testable.
 */
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';

import { CURRENT } from '../config.ts';
import { keplerFs } from '../signage/storage/keplerFs.ts';
import { LocalStorageManager } from '../signage/storage/localStorageManager.ts';
import { ContentSyncManager } from '../signage/sync/contentSyncManager.ts';
import { PlaylistController } from '../signage/player/playlistController.ts';
import { PlaylistManifestStore } from '../signage/playlist/playlistManifestStore.ts';
import { asyncKeyValueStore } from '../signage/playlist/asyncKeyValueStore.ts';
import { KEY_COMPANY, SignageHost } from '../signage/host/signageHost.ts';
import { IDLE_STATE, type PlayerState } from '../signage/player/playerState.ts';
import { youTubePageHtml } from '../signage/player/youTubePage.ts';
import { fileUrl, joinPath } from '../signage/storage/fsPort.ts';
import { NetworkSpeedMonitor, type Reading, isLowSpeed } from '../signage/net/networkSpeedMonitor.ts';
import { NetworkReporter } from '../signage/net/networkReporter.ts';
import { isOnline as linkIsOnline, keplerTransport, watchConnectivity }
  from '../signage/net/keplerNetInfo.ts';
import { SessionStatusManager } from '../signage/status/sessionStatusManager.ts';
import { kvStatusStore } from '../signage/status/kvStatusStore.ts';
import { loginStatusApi } from '../signage/status/loginStatusApi.ts';
import { SignagePlayerScreen } from './SignagePlayerScreen.tsx';

/** Set to true on a sandbox build to show the speed readout in the corner. */
const SHOW_NET_STATS = false;

export interface SignageContainerProps {
  readonly sessionId: string;
  readonly onReady: () => void;
  /** The screen was deleted in the portal: drop the stored code and go back to login. */
  readonly onRevoked: (reason: string) => void;
}

const doFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) =>
  fetch(url, init);

export function SignageContainer(props: SignageContainerProps): React.JSX.Element {
  const [state, setState] = useState<PlayerState>(IDLE_STATE);
  const [webPageUri, setWebPageUri] = useState('');
  const [reading, setReading] = useState<Reading | undefined>(undefined);
  const [low, setLow] = useState(false);

  // Mutable, and read from callbacks that outlive a render, so refs rather than state.
  const online = useRef(true);
  const host = useRef<SignageHost | null>(null);
  const controller = useRef<PlaylistController | null>(null);
  const monitor = useRef<NetworkSpeedMonitor | null>(null);
  const reporter = useRef<NetworkReporter | null>(null);
  const readyCalled = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let unwatch: () => void = () => { };

    void (async () => {
      const fs = keplerFs();
      const prefs = asyncKeyValueStore('signage');
      const readyStore = asyncKeyValueStore('playlistReady');

      // The folder is named after the company, which the last schedule recorded. Read before
      // the manager is built, so a screen coming back from a power cut finds its own files
      // rather than creating a second folder beside them.
      const companyName = (await prefs.get(KEY_COMPANY)) ?? '';
      const storage = new LocalStorageManager(fs, companyName);
      await storage.init();
      if (cancelled) return;

      const sync = new ContentSyncManager(fs, storage);
      const manifests = new PlaylistManifestStore(asyncKeyValueStore('playlistManifests'));

      const player = new PlaylistController(
        {
          isLocal: name => host.current?.isLocal(name) ?? false,
          localPath: name => joinPath(storage.companyDir, name),
          isOnline: () => online.current,
        },
        {
          onState: s => { if (!cancelled) setState(s); },
          onContentError: () => { void host.current?.onContentError(); },
          onLowBandwidth: () => { void host.current?.runSync(); },
          onStreamingModeChanged: streaming => monitor.current?.setStreaming(streaming),
        },
      );
      controller.current = player;

      const h = new SignageHost(
        {
          storage, sync, controller: player, manifests, prefs, readyStore,
          doFetch,
          getText: (url: string) => fetch(url),
          isOnline: () => online.current,
        },
        {
          onProgress: () => { /* the overlay shows a file at a time; see the storage notes */ },
          onRevoked: reason => props.onRevoked(reason),
        },
      );
      host.current = h;

      // The sign-in is told to the server here rather than on the login screen, so a screen
      // that was already activated before this build still announces itself on every start.
      const status = new SessionStatusManager(
        kvStatusStore(asyncKeyValueStore('sessionStatus')),
        loginStatusApi(doFetch, CURRENT),
      );
      void status.recordLogin(props.sessionId);

      const monitorDeps = {
        doFetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) =>
          fetch(url, init),
        now: () => Date.now(),
        transport: keplerTransport,
      };
      const m = new NetworkSpeedMonitor(monitorDeps, {
        onSpeed: mbps => {
          // Reacting to the first reading rather than an average, so the icon appears the
          // moment speed drops and clears the moment it recovers.
          if (!cancelled) setLow(isLowSpeed(mbps));
          player.onNetworkSpeed(mbps);
        },
        onReading: SHOW_NET_STATS ? r => { if (!cancelled) setReading(r); } : undefined,
      });
      monitor.current = m;
      m.start();

      const rep = new NetworkReporter({
        monitor: monitorDeps, doFetch, env: CURRENT, sessionId: () => props.sessionId,
      });
      reporter.current = rep;
      rep.start();

      // A pulled cable shows at once rather than at the next probe fifteen seconds later.
      online.current = await linkIsOnline();
      unwatch = watchConnectivity(isUp => {
        const was = online.current;
        online.current = isUp;
        if (isUp && !was) {
          m.pokeNow();
          void h.onNetworkAvailable();
          void status.syncNow();
        }
        player.refreshAvailability();
      });

      await h.start(props.sessionId);
      if (!readyCalled.current) {
        readyCalled.current = true;
        props.onReady();
      }
    })();

    return () => {
      cancelled = true;
      unwatch();
      reporter.current?.stop();
      monitor.current?.stop();
      host.current?.stop();
      controller.current?.release();
    };
  }, [props.sessionId]);

  // The splash must come down even if the first pass above threw, or a screen that cannot
  // reach its backend sits on the splash for ever with nothing on it to explain why.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!readyCalled.current) {
        readyCalled.current = true;
        props.onReady();
      }
    }, 4_000);
    return () => clearTimeout(t);
  }, []);

  // A YouTube item needs a page to host the iframe in. Vega's WebView takes only a uri -- there
  // is no loadDataWithBaseURL here -- so the page is written to local storage and loaded over
  // file://. Written once per item, keyed on the surface target so the same video is never
  // reloaded and restarted.
  const surface = state.surface;
  const target = surface.kind === 'web' ? surface.target : '';
  useEffect(() => {
    if (surface.kind !== 'web') {
      setWebPageUri('');
      return;
    }
    // A plain web page is loaded directly; only YouTube needs a wrapper.
    if (surface.youTubeId === '' && surface.youTubePlaylistId === '') {
      setWebPageUri(surface.url);
      return;
    }
    let dropped = false;
    void (async () => {
      const fs = keplerFs();
      // Written beside the media rather than in a cache folder: Vega's file system port
      // exposes one directory, and the WebView must be able to read the page back over file://.
      const path = joinPath(fs.documentDirectory, 'youtube.html');
      const html = youTubePageHtml(
        surface.youTubeId, surface.youTubePlaylistId, surface.startAtSec, 'file://');
      try {
        await fs.writeUtf8(path, html);
        if (!dropped) setWebPageUri(fileUrl(path));
      } catch {
        // Nothing to show here; the controller's own error path moves the rotation on.
        if (!dropped) setWebPageUri('');
      }
    })();
    return () => { dropped = true; };
  }, [target]);

  return (
    <SignagePlayerScreen
      state={state}
      webPageUri={webPageUri}
      lowSpeed={low}
      reading={reading}
      onFirstFrame={() => controller.current?.onVideoFirstFrame()}
      onEnded={() => controller.current?.onVideoEnded()}
      onError={detail => {
        // The controller takes no detail -- it treats every playback failure the same way --
        // so the reason is logged here, where it is the only record of what actually broke.
        console.log('[player] ' + detail);
        controller.current?.onPlaybackError();
      }}
      onWebTime={seconds => controller.current?.onWebTime(seconds)}
      onUnsupported={() => controller.current?.onSurfaceUnsupported()}
    />
  );
}
