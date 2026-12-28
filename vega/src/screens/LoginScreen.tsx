/**
 * Asks for the activation code.
 *
 * Ported from layout-land/activity_login2.xml and Activites/LoginActivity: the venue background,
 * a centred white card holding the logo, the code field and the orange Submit button, with the
 * inline error directly beneath it. Every size is the layout's own `_Nsdp` value, converted by
 * ui/scale.ts, so the card keeps the proportions it has on Android.
 *
 * Text entry on this screen uses the remote's sequence: ENTER to open the field, type, ENTER
 * to commit, then DOWN to Submit.
 *
 * VEGA DIVERGENCE: the field is focused with FocusManager rather than `hasTVPreferredFocus`.
 * That prop is deprecated and Apple-TV-only in this React Native, so on this OS it silently
 * does nothing -- the screen opened with the field unfocused and the first ENTER went
 * nowhere, which on a wall-mounted screen looks like a remote that is not working.
 */
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, ImageBackground, Pressable, StyleSheet, Text, TextInput,
  findNodeHandle, useWindowDimensions, View,
} from 'react-native';
import { FocusManager } from '@amazon-devices/react-native-kepler';

import { isWellFormed, normalise } from '../activation.ts';
import { CURRENT } from '../config.ts';
import { INVALID_CODE_MESSAGE, type LoginSuccess, signIn } from '../loginApi.ts';
import { LowSpeedIndicator } from '../signage/net/LowSpeedIndicator.tsx';
import { sessionStatus } from '../signage/status/sessionStatus.ts';
import { COLORS, sdpFor } from '../ui/scale.ts';

/** LoginActivity's wording, unchanged: the installer gets the same sentence on both apps. */
export const PENDING_LOGOUT_MESSAGE =
  'Finishing your previous sign out. Please check your internet connection and try again.';

/** R.string.noInternet, shown when Submit is pressed with no connection. */
export const NO_INTERNET_MESSAGE = 'No Internet';

/** R.string.offline_configure_wifi. */
const OFFLINE_MESSAGE = 'System is currently offline';

/** R.string.back_online, and LoginActivity's BACK_ONLINE_MS. */
const BACK_ONLINE_MESSAGE = 'Back online';
const BACK_ONLINE_MS = 3_000;

export interface LoginScreenProps {
  readonly onReady: () => void;
  readonly onSignedIn: (result: LoginSuccess) => void;
  /** Whether the screen can currently reach the internet, for the offline guidance. */
  readonly online?: boolean;
  /**
   * Whether the link is at or below the low-speed threshold, for the corner icon. Undefined
   * means nothing is measuring, which is the case until a speed monitor is running: the icon
   * then never draws, rather than claiming a link is fine that nobody has looked at.
   */
  readonly lowSpeed?: boolean;
}

export function LoginScreen(props: LoginScreenProps): React.JSX.Element {
  const { width } = useWindowDimensions();
  const sdp = sdpFor(width);
  const styles = React.useMemo(() => makeStyles(sdp), [width]);

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submitFocused, setSubmitFocused] = useState(false);
  const inputRef = useRef<TextInput | null>(null);

  const online = props.online ?? true;

  // The connection is only ever called out when it is a problem, or when it has just been
  // fixed -- there is no standing "Online" badge. updateConnectivity(), in one hook.
  const [backOnline, setBackOnline] = useState(false);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setBackOnline(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setBackOnline(true);
    const t = setTimeout(() => setBackOnline(false), BACK_ONLINE_MS);
    return () => clearTimeout(t);
  }, [online]);

  // Nothing else is loading on this screen, so the splash can go as soon as it draws.
  useEffect(() => {
    props.onReady();
  }, []);

  // The remote should be able to start typing straight away, with no hunting for the field.
  // After the mounting frame, or there is no native view to hand focus to yet.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const tag = findNodeHandle(inputRef.current);
        if (tag !== null) FocusManager.focus(tag);
      } catch (e) {
        console.log('[login] could not place focus: ' + String(e));
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  async function submit(): Promise<void> {
    const entered = normalise(code);
    if (!isWellFormed(entered)) {
      // Caught before the request so an obviously wrong code answers instantly rather than
      // after a round trip.
      setError(INVALID_CODE_MESSAGE);
      return;
    }
    if (!online) {
      // LoginActivity's Toast, inline: there is no point sending a request that cannot land,
      // and "No Internet" is a far clearer answer than a timeout several seconds later.
      setError(NO_INTERNET_MESSAGE);
      return;
    }
    setBusy(true);
    setError('');

    // A sign-out made while offline may still be sitting in the queue. The server has to hear
    // about it BEFORE this login, or it still believes the old session is live and answers
    // "already logged in" -- a screen that then cannot be activated at all. Ported from
    // LoginActivity's whenSafeToLogin gate, message included.
    const clear = await sessionStatus().safeToLogin();
    if (!clear) {
      setBusy(false);
      setError(PENDING_LOGOUT_MESSAGE);
      return;
    }

    const result = await signIn(entered, CURRENT, (url, init) => fetch(url, init));
    setBusy(false);
    if (result.ok) props.onSignedIn(result);
    else setError(result.message);
  }

  return (
    <ImageBackground
      source={require('../assets/login-background.png')}
      style={styles.background}
      resizeMode="cover">
      <View style={styles.card}>
        <View style={styles.cardInner}>
          <Image
            source={require('../assets/logo.png')}
            style={styles.logo}
            resizeMode="contain"
          />

          <TextInput
            ref={inputRef}
            style={styles.input}
            value={code}
            onChangeText={t => {
              setCode(t);
              if (error !== '') setError('');
            }}
            placeholder="Activation Code"
            placeholderTextColor="#9E9E9E"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            onSubmitEditing={() => void submit()}
          />

          <Pressable
            focusable
            style={[styles.button, submitFocused && styles.buttonFocused, busy && styles.buttonBusy]}
            onFocus={() => setSubmitFocused(true)}
            onBlur={() => setSubmitFocused(false)}
            disabled={busy}
            onPress={() => void submit()}>
            {busy ? (
              <ActivityIndicator color={COLORS.white} />
            ) : (
              <Text style={styles.buttonText}>Submit</Text>
            )}
          </Pressable>

          {/* Inline activation error, directly under the button, replacing Android's popup. */}
          {error !== '' && (
            <View style={styles.errorBox}>
              <Text style={styles.errorIcon}>!</Text>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {!online && <Text style={styles.offlineMessage}>{OFFLINE_MESSAGE}</Text>}
        </View>
      </View>

      {/* The green strip along the bottom edge, up for three seconds once the connection
          comes back. It shares that edge with the low-speed icon, so the icon stands down
          while it is up rather than the two drawing over each other. */}
      {backOnline && (
        <View style={styles.backOnlineStrip}>
          <Text style={styles.backOnlineText}>{BACK_ONLINE_MESSAGE}</Text>
        </View>
      )}

      {/* The same corner icon the player draws, as layout-land/activity_login2.xml has it. */}
      <LowSpeedIndicator low={props.lowSpeed === true && !backOnline} />
    </ImageBackground>
  );
}

function makeStyles(sdp: (n: number) => number) {
  return StyleSheet.create({
    background: { flex: 1, alignItems: 'center', justifyContent: 'center' },

    // CardView: _200sdp wide, 10sdp corners, 3sdp elevation.
    card: {
      width: sdp(200),
      backgroundColor: COLORS.white,
      borderRadius: sdp(10),
      elevation: sdp(3),
      shadowColor: COLORS.black,
      shadowOpacity: 0.25,
      shadowRadius: sdp(3),
      shadowOffset: { width: 0, height: sdp(1) },
    },
    // The inner LinearLayout's 10sdp margin on every side.
    cardInner: { margin: sdp(10) },

    // ImageView: _120sdp x _68sdp, centred.
    logo: { width: sdp(120), height: sdp(68), alignSelf: 'center' },

    // EditText: match_parent x _20sdp, 10sdp side margins, 5sdp top, 10sdp start padding,
    // 8sdp text, inside the outlined box the Material style drew.
    input: {
      height: sdp(20),
      marginHorizontal: sdp(10),
      marginTop: sdp(5),
      paddingStart: sdp(10),
      paddingEnd: sdp(5),
      fontSize: sdp(8),
      color: COLORS.black,
      borderWidth: 1,
      borderColor: '#BDBDBD',
      borderRadius: sdp(5),
      backgroundColor: COLORS.white,
    },

    // Button: _50sdp x _20sdp, centred, 10sdp margin, btn0_bg orange with 10sdp corners.
    button: {
      width: sdp(50),
      height: sdp(20),
      alignSelf: 'center',
      margin: sdp(10),
      borderRadius: sdp(10),
      backgroundColor: COLORS.orange,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // btn0_bg draws a white stroke; it is zero-width at rest, so the ring only shows the
    // button that has the remote's focus. Without it there is nothing on screen to say
    // where a press would land.
    buttonFocused: { borderWidth: sdp(1), borderColor: COLORS.white },
    buttonBusy: { opacity: 0.7 },
    buttonText: { color: COLORS.white, fontSize: sdp(8) },

    // bg_error_inline: #FDECEA on a 1dp #F5C2BD border, 6sdp corners, 5sdp padding.
    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: sdp(10),
      padding: sdp(5),
      borderRadius: sdp(6),
      backgroundColor: COLORS.errorBackground,
      borderWidth: 1,
      borderColor: COLORS.errorBorder,
    },
    errorIcon: {
      width: sdp(10),
      height: sdp(10),
      marginEnd: sdp(5),
      textAlign: 'center',
      color: '#E63329',
      fontSize: sdp(8),
      fontWeight: 'bold',
    },
    errorText: { flex: 1, color: COLORS.errorText, fontSize: sdp(7), fontWeight: 'bold' },

    // layout-land/activity_login2.xml: match_parent, bottom, #1E8E3E, 4sdp padding, 8sdp bold.
    backOnlineStrip: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: COLORS.backOnline,
      padding: sdp(4),
      alignItems: 'center',
      justifyContent: 'center',
    },
    backOnlineText: { color: COLORS.white, fontSize: sdp(8), fontWeight: 'bold' },

    offlineMessage: {
      marginTop: sdp(4),
      marginHorizontal: sdp(10),
      textAlign: 'center',
      color: COLORS.grey,
      fontSize: sdp(7),
    },
  });
}
