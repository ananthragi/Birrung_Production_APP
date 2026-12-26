import * as React from 'react';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CURRENT } from '../config.ts';
import { isWellFormed, normalise } from '../activation.ts';
import { signIn, INVALID_CODE_MESSAGE } from '../loginApi.ts';

/**
 * Asks for the activation code, exactly as the Android login screen does.
 *
 * ---------------------------------------------------------------------------
 * UNVERIFIED: whether a native TextInput gets an on-screen keyboard on Vega.
 *
 * Amazon documents a keyboard service for pages inside the WebView, but says nothing
 * about text entry in a native React Native screen. If this turns out not to work, the
 * fallbacks are (a) serve the login form as a web page in the WebView too, or (b) draw an
 * on-screen keypad here and drive it with the D-pad. Both are contained to this file.
 * ---------------------------------------------------------------------------
 */
export const LoginScreen = (props: {
  onReady: () => void;
  onSignedIn: (code: string, noContent: boolean) => void;
}) => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Nothing else is loading on this screen, so the splash can go as soon as it draws.
  useEffect(() => { props.onReady(); }, []);

  async function submit() {
    const entered = normalise(code);
    if (!isWellFormed(entered)) {
      // Caught before the request so an obviously wrong code gives an instant answer
      // rather than a round trip.
      setError(INVALID_CODE_MESSAGE);
      return;
    }
    setBusy(true);
    setError('');
    const result = await signIn(entered, CURRENT, (url, init) => fetch(url, init));
    setBusy(false);
    if (result.ok) {
      props.onSignedIn(result.code, result.noContent);
    } else {
      setError(result.message);
    }
  }

  return (
    <View style={styles.root}>
      <Text style={styles.brand}>{CURRENT.label}</Text>
      <Text style={styles.prompt}>Enter your activation code</Text>

      <TextInput
        style={styles.input}
        value={code}
        onChangeText={(t) => { setCode(t); if (error !== '') setError(''); }}
        placeholder="e.g. 77@ghi7"
        placeholderTextColor="#777777"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        hasTVPreferredFocus
        onSubmitEditing={submit}
      />

      <Pressable
        style={({ focused }) => [styles.button, focused && styles.buttonFocused, busy && styles.buttonBusy]}
        disabled={busy}
        onPress={submit}>
        {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.buttonText}>Activate</Text>}
      </Pressable>

      {/* Shown inline under the button, where the Android screen puts it. */}
      {error !== '' && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1F2A', alignItems: 'center', justifyContent: 'center', padding: 48 },
  brand: { color: '#FFFFFF', fontSize: 44, marginBottom: 8 },
  prompt: { color: '#AFC3CE', fontSize: 22, marginBottom: 32 },
  input: {
    width: 520, height: 64, borderRadius: 8, backgroundColor: '#FFFFFF',
    paddingHorizontal: 20, fontSize: 24, color: '#111111', textAlign: 'center',
  },
  button: { marginTop: 24, minWidth: 260, height: 60, borderRadius: 8, backgroundColor: '#1B7F9E', alignItems: 'center', justifyContent: 'center' },
  buttonFocused: { borderWidth: 3, borderColor: '#FFFFFF' },
  buttonBusy: { opacity: 0.7 },
  buttonText: { color: '#FFFFFF', fontSize: 22 },
  errorBox: { marginTop: 24, maxWidth: 640, backgroundColor: '#3A1212', borderRadius: 8, padding: 16 },
  errorText: { color: '#FF8A80', fontSize: 18, textAlign: 'center' },
});
