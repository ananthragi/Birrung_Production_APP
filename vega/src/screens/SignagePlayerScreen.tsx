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
}

/** Vega needs the explicit scheme for a local file; an https URL is passed through. */
function imageUri(source: string, local: boolean): string {
  if (!local) return source;
  return source.startsWith('file://') ? source : 'file://' + source;
}

export function SignagePlayerScreen(props: SignagePlayerScreenProps): React.JSX.Element {
  const { state, webPageUri, onFirstFrame, onEnded, onError, onWebTime, onUnsupported } = props;
  const { surface, overlay, holdingFrame, showHolding } = state;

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

      {overlay === 'loader' && (
        <View style={styles.overlay}>
          <ActivityIndicator size="large" color="#FFFFFF" />
          <Text style={styles.overlayText}>Loading content…</Text>
        </View>
      )}

      {overlay === 'updating' && (
        <View style={styles.cornerHint}>
          <ActivityIndicator size="small" color="#FFFFFF" />
          <Text style={styles.cornerHintText}>New content loading…</Text>
        </View>
      )}

      {overlay === 'no-content' && (
        <View style={styles.overlay}>
          <Text style={styles.overlayText}>No content configured at this time</Text>
        </View>
      )}

      {overlay === 'offline' && (
        <View style={styles.overlay}>
          <Text style={styles.overlayTitle}>I'm offline</Text>
          <Text style={styles.overlayText}>Check this screen's internet connection</Text>
        </View>
      )}
      <LowSpeedIndicator low={props.lowSpeed === true} reading={props.reading} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  fill: StyleSheet.absoluteFillObject,
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#000000',
  },
  overlayTitle: { color: '#FFFFFF', fontSize: 44, fontWeight: 'bold', marginBottom: 12 },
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
});
