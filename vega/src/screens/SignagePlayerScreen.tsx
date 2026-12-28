/**
 * The signage screen: content fills the whole display, with no UI of its own.
 *
 * Ported from Activites/SignagePlayerActivity. All it does is render whatever PlaylistController
 * says should be on screen -- the controller holds every playback rule, and is tested on its own.
 * The only things decided here are how each surface is drawn and which overlay sits on top.
 *
 * The overlays are the Android ones: a full-screen loader the first time content is still
 * downloading, a small corner hint when new content is downloading behind content that is
 * already playing, and the offline and no-content screens.
 */
import React from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';

import { type PlayerState } from '../signage/player/playerState.ts';
import { VideoSurface } from '../signage/player/VideoSurface.tsx';
import { WebSurface } from '../signage/player/WebSurface.tsx';
import { LowSpeedIndicator } from '../signage/net/LowSpeedIndicator.tsx';
import type { Reading } from '../signage/net/networkSpeedMonitor.ts';

export interface SignagePlayerScreenProps {
  readonly state: PlayerState;
  /** file:// URL of the prepared YouTube page, when the surface is a YouTube item. */
  readonly webPageUri: string;
  readonly onFirstFrame: () => void;
  readonly onEnded: () => void;
  readonly onError: (detail: string) => void;
  readonly onWebTime: (seconds: number) => void;
  readonly onUnsupported: () => void;
  /** Whether the link is at or below the low-speed threshold, for the corner icon. */
  readonly lowSpeed?: boolean;
  /** The latest reading, for the field-diagnostic line. Left out on a customer build. */
  readonly reading?: Reading;
  /**
   * Real download progress for the file the screen is waiting on, 0..100. Negative, or left
   * out, means the size is unknown -- the loader then spins rather than claiming a figure,
   * exactly as showDownloadProgress's `percent < 0` guard does.
   */
  readonly downloadPercent?: number;
}

/** Vega needs the explicit scheme for a local file; an https URL is passed through. */
function imageUri(source: string, local: boolean): string {
  if (!local) return source;
  return source.startsWith('file://') ? source : 'file://' + source;
}

export function SignagePlayerScreen(props: SignagePlayerScreenProps): React.JSX.Element {
  const { state, webPageUri, onFirstFrame, onEnded, onError, onWebTime, onUnsupported } = props;
  const { surface, overlay, holdingFrame, showHolding } = state;

  // showDownloadProgress's guard: a negative percent means nothing is known about the size,
  // so the indicators are left as they are rather than shown at a made-up figure.
  // Which artwork the two full-screen states are using. Stepped down by onError only, so a
  // decode that fails once is not retried on every render.
  const [noContentArt, setNoContentArt] = React.useState(true);
  const [offlineArt, setOfflineArt] = React.useState(true);

  const raw = props.downloadPercent ?? -1;
  const known = raw >= 0;
  const percent = Math.max(0, Math.min(100, Math.round(raw)));

  // Vega has no PDF renderer. Report it once per surface so the rotation moves on rather than
  // the screen sitting on a blank frame.
  React.useEffect(() => {
    if (surface.kind === 'pdf') onUnsupported();
  }, [surface, onUnsupported]);

  return (
    <View style={styles.root}>
      {surface.kind === 'video' && (
        <VideoSurface
          key={surface.source}
          source={surface.source}
          local={surface.local}
          loop={surface.loop}
          onFirstFrame={onFirstFrame}
          onEnded={onEnded}
          onError={onError}
        />
      )}

      {surface.kind === 'image' && (
        <Image
          style={styles.fill}
          source={{ uri: imageUri(surface.source, surface.local) }}
          resizeMode="contain"
          onError={() => onError('image failed to decode')}
        />
      )}

      {surface.kind === 'web' && webPageUri !== '' && (
        // Keyed on the target so the same item is never torn down and restarted, which is what
        // made a YouTube video jump back to the beginning on every sync tick.
        <WebSurface key={surface.target} uri={webPageUri} onTime={onWebTime} onError={onError} />
      )}

      {/* Drawn ON TOP of a buffering video so the switch to it shows no black gap. */}
      {showHolding && holdingFrame !== '' && (
        <Image
          style={styles.fill}
          source={{ uri: imageUri(holdingFrame, true) }}
          resizeMode="contain"
        />
      )}

      {/* FIRST-TIME loader: the real 0..100% bar, indeterminate only while the size is
          unknown. An installer watching a blank screen needs to see it moving. */}
      {overlay === 'loader' && (
        <View style={styles.overlay}>
          {known ? (
            <View style={styles.barTrack}>
              <View style={[styles.barFill, { width: `${percent}%` }]} />
            </View>
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" />
          )}
          <Text style={styles.overlayText}>
            {known ? `Loading content… ${percent}%` : 'Loading content…'}
          </Text>
        </View>
      )}

      {/* UPDATE chip: old content keeps playing, so this is the only sign the new file is
          being saved. Same two sentences the Java swaps between at 100%. */}
      {overlay === 'updating' && (
        <View style={styles.cornerHint}>
          <ActivityIndicator size="small" color="#FFFFFF" />
          <Text style={styles.cornerHintText}>
            {known && percent >= 100
              ? 'Download Complete, Preparing Content'
              : 'New Content Loading, Please Wait'}
          </Text>
          {known && <Text style={styles.cornerHintPercent}>{percent}%</Text>}
        </View>
      )}

      {/* Outside every configured session: the client's own full-screen "no content"
          artwork, as showNoSession() draws drawable/no_content.

          VEGA DIVERGENCE: Android loads that file as an animated GIF through Glide. React
          Native animates GIFs on Android and iOS only, so this is its first frame. Same
          artwork, no motion. The words below are the fallback for a screen that cannot
          decode even that. */}
      {overlay === 'no-content' && (
        <View style={styles.imageScreen}>
          {noContentArt ? (
            <Image
              source={require('../assets/no-content.png')}
              style={styles.fill}
              resizeMode="contain"
              onError={() => setNoContentArt(false)}
            />
          ) : (
            <Text style={styles.screenText}>No content configured at this time</Text>
          )}
        </View>
      )}

      {/* Offline with nothing playable on disk: the client's branded "I'M OFFLINE" image on
          white, exactly as showNoInternet() prefers it, with the Java's own text fallback. */}
      {overlay === 'offline' && (
        <View style={styles.imageScreen}>
          {offlineArt ? (
            <Image
              source={require('../assets/offline.png')}
              style={styles.fill}
              resizeMode="contain"
              onError={() => setOfflineArt(false)}
            />
          ) : (
            <>
              <Text style={styles.screenTitle}>No Internet Connection</Text>
              <Text style={styles.screenText}>
                Content is not available on this device yet.
                Please connect to the internet to download content.
              </Text>
            </>
          )}
        </View>
      )}
      <LowSpeedIndicator low={props.lowSpeed === true} reading={props.reading} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  fill: StyleSheet.absoluteFillObject,
  // The Java draws both of these on the window's white background, not on the player's black.
  imageScreen: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#000000',
  },
  overlayTitle: { color: '#FFFFFF', fontSize: 44, fontWeight: 'bold', marginBottom: 12 },
  // The same two lines for a screen that has no artwork bundled -- dark, because the
  // full-screen states above are drawn on white rather than over the player's black.
  screenTitle: { color: '#212121', fontSize: 44, fontWeight: 'bold', marginBottom: 12, textAlign: 'center' },
  screenText: { color: '#555555', fontSize: 20, marginTop: 16, textAlign: 'center' },
  overlayText: { color: '#FFFFFF', fontSize: 20, marginTop: 16 },
  cornerHint: {
    position: 'absolute',
    right: 24,
    bottom: 24,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  cornerHintText: { color: '#FFFFFF', fontSize: 14, marginLeft: 8 },
  cornerHintPercent: { color: '#FFFFFF', fontSize: 14, marginLeft: 8, fontWeight: 'bold' },

  // The full-screen loader's determinate bar, standing in for the Android ProgressBar.
  barTrack: {
    width: '40%',
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.25)',
    overflow: 'hidden',
    marginBottom: 12,
  },
  barFill: { height: '100%', borderRadius: 3, backgroundColor: '#F58634' },
});
