/**
 * The small key/value store the playlist layer keeps its state in.
 *
 * Android uses SharedPreferences, one named file per concern. Vega has AsyncStorage, which is a
 * single flat namespace, so each store prefixes its keys instead. Naming the interface here
 * keeps the manifest cache and the ready-reporter testable without a device.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Numbers are stored as text, exactly as SharedPreferences.getLong defaults to 0 when absent. */
export async function getNumber(store: KeyValueStore, key: string): Promise<number> {
  const raw = await store.get(key);
  if (raw === null) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export async function setNumber(
  store: KeyValueStore,
  key: string,
  value: number,
): Promise<void> {
  await store.set(key, String(value));
}
