import * as React from 'react';
import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import {
  useHideSplashScreenCallback,
  usePreventHideSplashScreen,
} from '@amazon-devices/react-native-kepler';
import { LoginContainer } from './screens/LoginContainer.tsx';
import { SignageContainer } from './screens/SignageContainer.tsx';
import { clearCode, loadCode, saveCode } from './platform/storage.ts';
import { COLORS, sdp } from './ui/scale.ts';

type Phase =
  | { at: 'starting' }
  | { at: 'login' }
  | { at: 'playing'; code: string; noContent: boolean };

/**
 * Two screens and the path between them.
 *
 * The player is now the native signage screen rather than the WebView one that preceded it:
 * the content is decoded by the platform player from files on disk, so the screen keeps
 * playing with no internet. screens/PlayerScreen.tsx is left in the tree as the WebView
 * fallback until the native path has run in a venue.
 *
 * No navigation library: with exactly two destinations and no back stack to keep (Back
 * means "sign out?", not "go back"), a router would be more moving parts than the problem
 * has.
 */
export const App = () => {
  const [phase, setPhase] = useState<Phase>({ at: 'starting' });

  // Vega keeps the splash screen up until the app says otherwise. Nothing hides it for
  // us, so every path below has to reach a hide call -- including the failure paths, or
  // a screen that cannot load its page sits on the splash for ever with no way to tell
  // anyone why.
  usePreventHideSplashScreen();
  const hideSplash = useHideSplashScreenCallback();

  // A signage screen is power-cycled constantly, so one that has been activated before
  // must come straight back to its content without anyone touching a remote.
  useEffect(() => {
    void (async () => {
      const stored = await loadCode();
      setPhase(stored === ''
        ? { at: 'login' }
        : { at: 'playing', code: stored, noContent: false });
    })();
  }, []);

  if (phase.at === 'starting') {
    return (
      <View style={styles.splash}>
        <Image
          source={require('./assets/splash-logo.png')}
          style={styles.splashLogo}
          resizeMode="contain"
        />
      </View>
    );
  }

  if (phase.at === 'login') {
    return (
      <LoginContainer
        onReady={hideSplash}
        onSignedIn={(code, noContent) => {
          void saveCode(code);
          setPhase({ at: 'playing', code, noContent });
        }}
      />
    );
  }

  return (
    <SignageContainer
      sessionId={phase.code}
      onReady={hideSplash}
      onSignedOut={() => {
        void clearCode();
        setPhase({ at: 'login' });
      }}
      onRevoked={reason => {
        // The screen was deleted in the portal. Everything local is already cleared by the
        // host; all that is left is to forget the code and ask for a new one.
        console.log('[app] activation revoked: ' + reason);
        void clearCode();
        setPhase({ at: 'login' });
      }}
    />
  );
};

// drawable/splash_bg.xml: the white window background with drawable/logo_1 centred on it.
const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashLogo: { width: sdp(80), height: sdp(80) },
});
