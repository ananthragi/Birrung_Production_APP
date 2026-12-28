/**
 * The KeyValueStore backed by AsyncStorage, for use on a device.
 *
 * The import is the scoped package name for the same reason platform/storage.ts gives: Metro
 * resolves by the published name, not by the upstream library the package is a port of.
 */
import AsyncStorage from '@amazon-devices/react-native-async-storage__async-storage';

import type { KeyValueStore } from './keyValueStore.ts';

/** `namespace` stands in for SharedPreferences' per-file naming. */
export function asyncKeyValueStore(namespace: string): KeyValueStore {
  const full = (key: string): string => `${namespace}.${key}`;
  return {
    async get(key) {
      try {
        return await AsyncStorage.getItem(full(key));
      } catch {
        // A screen that cannot read its own cache falls back to fetching, never to failing.
        return null;
      }
    },
    async set(key, value) {
      try {
        await AsyncStorage.setItem(full(key), value);
      } catch {
        // Losing a cache entry costs a refetch. Never worth failing a sync over.
      }
    },
    async remove(key) {
      try {
        await AsyncStorage.removeItem(full(key));
      } catch {
        /* as above */
      }
    },
  };
}
