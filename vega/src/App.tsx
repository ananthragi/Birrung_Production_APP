import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { LoginScreen } from './screens/LoginScreen.tsx';
import { PlayerScreen } from './screens/PlayerScreen.tsx';
import { clearCode, loadCode, saveCode } from './platform/storage.ts';

type Phase =
  | { at: 'starting' }
  | { at: 'login' }
  | { at: 'playing'; code: string; noContent: boolean };

/**
 * Two screens and the path between them.
 *
 * No navigation library: with exactly two destinations and no back stack to keep (Back
 * means "sign out?", not "go back"), a router would be more moving parts than the problem
 * has.
 */
export default function App() {
  const [phase, setPhase] = useState<Phase>({ at: 'starting' });

  // A signage screen is power-cycled constantly, so a screen that has been activated once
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
        <ActivityIndicator size="large" color="#FFFFFF" />
      </View>
    );
  }

  if (phase.at === 'login') {
    return (
      <LoginScreen
        onSignedIn={(code, noContent) => {
          void saveCode(code);
          setPhase({ at: 'playing', code, noContent });
        }}
      />
    );
  }

  return (
    <PlayerScreen
      code={phase.code}
      noContent={phase.noContent}
      onSignedOut={() => {
        void clearCode();
        setPhase({ at: 'login' });
      }}
    />
  );
}

const styles = StyleSheet.create({
  splash: { flex: 1, backgroundColor: '#0B1F2A', alignItems: 'center', justifyContent: 'center' },
});
