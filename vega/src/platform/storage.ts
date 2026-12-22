/**
 * Remembering the activation code between restarts.
 *
 * A signage screen is power-cycled constantly -- by cleaners, by timers, by the venue
 * closing -- and must come back up showing content without anyone typing anything.
 *
 * ---------------------------------------------------------------------------
 * UNVERIFIED: the import path below.
 *
 * Amazon publishes this library as "@amazon-devices/react-native-async-storage__async-storage".
 * Whether the IMPORT specifier stays the upstream one (as below) or becomes the scoped
 * package name is not stated in the docs I could read, and there is no SDK on this
 * machine to check against. Every other file imports from here and nowhere else, so if it
 * is wrong it is a one-line fix in one place.
 * ---------------------------------------------------------------------------
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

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
