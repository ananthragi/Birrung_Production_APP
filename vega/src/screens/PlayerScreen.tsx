import React, { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { WebView } from '@amazon-devices/webview';
import { CURRENT } from '../config.ts';
import { contentUrl } from '../activation.ts';
import { signOut } from '../loginApi.ts';
import { LogoutDialog } from '../components/LogoutDialog.tsx';

/**
 * The screen itself: this venue's page, full bleed, for as long as the screen is on.
 *
 * Unlike the Android player there is no download, no schedule and no local content -- the
 * page handles all of that and is online-only by design. If the venue's connection drops,
 * the page stops. That is the trade this build makes for its simplicity.
 */
export function PlayerScreen(props: { code: string; noContent: boolean; onSignedOut: () => void }) {
  const [askingToLogout, setAskingToLogout] = useState(false);
  const [failure, setFailure] = useState('');
  const url = contentUrl(props.code, CURRENT);

  // Back opens the sign-out confirmation rather than leaving the app, matching Android.
  // Returning true tells the system we handled it, which is what stops Vega from closing
  // the app underneath us.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setAskingToLogout((open) => !open);   // Back again closes it, as on Android
      return true;
    });
    return () => sub.remove();
  }, []);

  async function confirmLogout() {
    setAskingToLogout(false);
    // Told to the server first, so the activation code is released, but never waited on:
    // a screen with no internet must still be able to sign out. Mirrors Android exactly.
    void signOut(props.code, CURRENT, (u, init) => fetch(u, init));
    props.onSignedOut();
  }

  if (url === '') {
    // Unreachable in practice -- the login screen validates before it gets here -- but a
    // blank WebView would be a baffling thing to debug on a wall-mounted screen.
    return <Centred text={'This screen’s activation code is not usable.\nPlease sign in again.'} />;
  }

  return (
    <View style={styles.root}>
      <WebView
        style={styles.web}
        source={{ uri: url }}
        // Without this the page waits for a button press that nobody on a signage screen
        // will ever make, and the screen sits frozen on the first frame. Vega defaults it
        // to true.
        mediaPlaybackRequiresUserAction={false}
        javaScriptEnabled
        // Off by default on Vega. The page does not use localStorage today, but a future
        // version failing silently would be a miserable thing to chase.
        domStorageEnabled
        // Lets the page see the remote's keys; also required for Back to reach us.
        allowSystemKeyEvents
        hasTVPreferredFocus
        onError={() => setFailure('Could not load this screen’s content.')}
        onHttpError={(e: { nativeEvent?: { statusCode?: number } }) =>
          setFailure('The server returned an error (' + (e?.nativeEvent?.statusCode ?? '?') + ').')
        }
        onLoad={() => setFailure('')}
      />

      {/* The page itself says "no content configured" when there is none, so there is
          nothing to draw here for that case -- noContent is carried through only so the
          login step can log why a screen signed in with nothing on it. */}

      {failure !== '' && (
        <View style={styles.failureStrip}>
          <Text style={styles.failureText}>{failure}</Text>
        </View>
      )}

      <LogoutDialog
        visible={askingToLogout}
        onCancel={() => setAskingToLogout(false)}
        onConfirm={confirmLogout}
      />
    </View>
  );
}

function Centred(props: { text: string }) {
  return (
    <View style={styles.centred}>
      <Text style={styles.centredText}>{props.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  web: { flex: 1, backgroundColor: '#000000' },
  centred: { flex: 1, backgroundColor: '#0B1F2A', alignItems: 'center', justifyContent: 'center', padding: 48 },
  centredText: { color: '#FFFFFF', fontSize: 26, textAlign: 'center', lineHeight: 38 },
  failureStrip: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.75)', padding: 12 },
  failureText: { color: '#FF8A80', fontSize: 16, textAlign: 'center' },
});
