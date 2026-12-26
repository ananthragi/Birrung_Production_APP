/**
 * Remembering the activation code between restarts.
 *
 * A signage screen is power-cycled constantly -- by cleaners, by timers, by the venue
 * closing -- and must come back up showing content without anyone typing anything.
 *
 * The import is the scoped package name, not the upstream one. The package's own
 * metadata carries a "temporary-alias-for-package" field naming
 * "@react-native-async-storage/async-storage", but that records what it is a port OF --
 * Metro still resolves it by the name it is published under, and the upstream specifier
 * fails the build with "could not be found within the project".
 */

import AsyncStorage from '@amazon-devices/react-native-async-storage__async-storage';

const KEY = 'birrung.activationCode';

export async function saveCode(code: string): Promise<void> {
  await AsyncStorage.setItem(KEY, code);
}

/** The stored code, or "" when the screen has never been signed in. */
export async function loadCode(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(KEY)) ?? '';
  } catch {
    // A screen that cannot read its own storage should show the login page rather than
    // refuse to start.
    return '';
  }
}

export async function clearCode(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // Signing out locally must never be blocked.
  }
}
