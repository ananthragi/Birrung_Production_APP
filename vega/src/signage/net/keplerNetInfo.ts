/**
 * The device's own view of its network link.
 *
 * Replaces ConnectivityManager from NetworkSpeedMonitor.currentTransport(). The Vega package
 * offers the same shape as the NetInfo library the React Native world already knows -- a state
 * object with a `type` and `isConnected`, a `fetch()` for the current value and an
 * `addEventListener` for changes -- so the mapping is a rename rather than a rewrite.
 *
 * The module is declared in manifest.toml. An undeclared native module on Vega is silently
 * DENIED rather than reported, and the app then fails to mount, so the import and the manifest
 * entry go together.
 */
import NetInfo from '@amazon-devices/keplerscript-netmgr-lib';

import type { Transport, TransportSource } from './networkSpeedMonitor.ts';
import { transportOf } from './transportName.ts';

/** The transport source the speed monitor takes. Never throws: a fault reads as NONE. */
export const keplerTransport: TransportSource = async (): Promise<Transport> => {
  try {
    return transportOf(await NetInfo.fetch());
  } catch {
    return 'NONE';
  }
};

/** Whether the device currently believes it has a connection at all. */
export async function isOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    // isInternetReachable is undefined until the first reachability check completes, and a
    // screen that is plugged in and working must not be called offline while that is pending.
    return state.isConnected === true && state.isInternetReachable !== false;
  } catch {
    // The platform could not say. Assume online: the probe below will find out for real, and
    // declaring a working screen offline is the worse mistake.
    return true;
  }
};

/**
 * Calls back whenever the link comes or goes. Returns the unsubscribe function.
 *
 * This is what makes a pulled cable show on screen at once rather than at the next probe,
 * which is the role onLost had on Android.
 */
export function watchConnectivity(onChange: (online: boolean) => void): () => void {
  try {
    return NetInfo.addEventListener(state => {
      onChange(state.isConnected === true && state.isInternetReachable !== false);
    });
  } catch {
    return () => { /* nothing was subscribed */ };
  }
}
