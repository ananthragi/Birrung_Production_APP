import type { KeyValueStore } from '../signage/playlist/keyValueStore.ts';

/** An in-memory KeyValueStore, standing in for AsyncStorage. */
export class MemoryKeyValueStore implements KeyValueStore {
  readonly entries = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.entries.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.entries.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.entries.delete(key);
  }
}
