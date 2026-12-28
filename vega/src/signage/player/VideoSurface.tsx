/**
 * The video surface: what replaces ExoPlayer from the Android app.
 *
 * react-native-w3cmedia exposes the W3C HTMLMediaElement API, so the player object is driven
 * much as ExoPlayer was -- set a source, load, play, listen for ended and error. Two details
 * differ from the Android original and both are forced by the SDK:
 *
 *  - The player and its on-screen surface are separate. A VideoPlayer buffers with nothing
 *    visible until a KeplerVideoSurfaceView is mounted and its handle handed over, so the
 *    surface handle has to arrive before playback starts.
 *  - 'playing' is the closest event to ExoPlayer's onRenderedFirstFrame. It is what drops the
 *    holding image, so a buffering video still never shows a black gap.
 *
 * A signage screen plays for days without being touched, so the player is created once and
 * re-pointed at each new source rather than being torn down and rebuilt per item.
 */
import { KeplerVideoSurfaceView, VideoPlayer } from '@amazon-devices/react-native-w3cmedia';
import React from 'react';
import { StyleSheet, View } from 'react-native';

export interface VideoSurfaceProps {
  /** An absolute device path for local playback, or an https URL when streaming. */
  readonly source: string;
  readonly local: boolean;
  readonly loop: boolean;
  /** The first frame is on screen. */
  readonly onFirstFrame: () => void;
  readonly onEnded: () => void;
  readonly onError: (detail: string) => void;
}

/** Vega needs the explicit scheme for a local file; an https URL is passed through. */
function toUri(source: string, local: boolean): string {
  if (!local) return source;
  return source.startsWith('file://') ? source : 'file://' + source;
}

export function VideoSurface(props: VideoSurfaceProps): React.JSX.Element {
  const { source, local, loop, onFirstFrame, onEnded, onError } = props;

  const playerRef = React.useRef<VideoPlayer | null>(null);
  const [ready, setReady] = React.useState(false);
  // In state, not a ref: the surface can be created after the player is ready, and the effect
  // that starts playback has to re-run when it arrives.
  const [surfaceHandle, setSurfaceHandle] = React.useState<string | null>(null);

  // Keep the latest callbacks without re-creating the player when they change identity.
  const handlers = React.useRef({ onFirstFrame, onEnded, onError });
  handlers.current = { onFirstFrame, onEnded, onError };

  // --- create the player once, for the lifetime of the screen ---
  React.useEffect(() => {
    let cancelled = false;
    const player = new VideoPlayer();

    const onPlaying = (): void => handlers.current.onFirstFrame();
    const onEndedEvt = (): void => handlers.current.onEnded();
    const onErrorEvt = (e: unknown): void => {
      const detail =
        e !== null && typeof e === 'object' && 'type' in e ? String((e as { type: unknown }).type) : 'error';
      handlers.current.onError(detail);
    };

    player
      .initialize()
      .then(() => {
        if (cancelled) return;
        player.addEventListener('playing', onPlaying);
        player.addEventListener('ended', onEndedEvt);
        player.addEventListener('error', onErrorEvt);
        playerRef.current = player;
        setReady(true);
      })
      .catch((e: unknown) => {
        // Without a player there is nothing to show. Report it as a playback error so the
        // controller moves on rather than the screen sitting black.
        handlers.current.onError(e instanceof Error ? e.message : String(e));
      });

    return () => {
      cancelled = true;
      try {
        player.removeEventListener('playing', onPlaying);
        player.removeEventListener('ended', onEndedEvt);
        player.removeEventListener('error', onErrorEvt);
        player.pause();
        void player.deinitialize();
      } catch {
        // Tearing down a player that never initialised is not worth failing the unmount over.
      }
      playerRef.current = null;
    };
  }, []);

  // --- point it at the current source, once both the player and the surface exist ---
  React.useEffect(() => {
    const player = playerRef.current;
    if (!ready || player === null || surfaceHandle === null) return;

    player.setSurfaceHandle(surfaceHandle);

    try {
      player.loop = loop;
      player.autoplay = true;
      // Signage plays with sound; the Android build does the same.
      player.muted = false;
      player.volume = 1;
      player.src = toUri(source, local);
      player.load();
      void player.play().catch((e: unknown) => {
        handlers.current.onError(e instanceof Error ? e.message : String(e));
      });
    } catch (e) {
      handlers.current.onError(e instanceof Error ? e.message : String(e));
    }
  }, [ready, surfaceHandle, source, local, loop]);

  const onSurfaceViewCreated = React.useCallback((handle: string) => {
    setSurfaceHandle(handle);
  }, []);

  const onSurfaceViewDestroyed = React.useCallback(() => {
    setSurfaceHandle(null);
  }, []);

  return (
    <View style={styles.fill}>
      <KeplerVideoSurfaceView
        style={styles.fill}
        scalingmode="fit"
        onSurfaceViewCreated={onSurfaceViewCreated}
        onSurfaceViewDestroyed={onSurfaceViewDestroyed}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
});
