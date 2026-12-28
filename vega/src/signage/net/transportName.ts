/**
 * Which link the device is using, named the way the Java named it.
 *
 * Separate from keplerNetInfo.ts, which imports the native package, so this -- the part with
 * the rules in it -- can be exercised without a device. Every logic module in this port keeps
 * platform imports at arm's length for the same reason.
 */
import type { Transport } from './networkSpeedMonitor.ts';

/** The fields this needs from a NetInfo state, named structurally rather than imported. */
export interface LinkState {
  readonly isConnected?: boolean | null;
  readonly type?: string;
}

/**
 * Maps the OS's link type onto the short names the readout shows.
 *
 * Shown beside the speeds because the complaint this readout was added for is an Ethernet
 * screen displaying the low-speed icon: the first thing worth knowing is whether the box is on
 * the cable at all, or has quietly fallen back to Wi-Fi.
 */
export function transportOf(state: LinkState | null | undefined): Transport {
  if (state == null) return 'NONE';
  if (state.isConnected === false) return 'NONE';
  switch (state.type) {
    case 'ethernet': return 'ETH';
    case 'wifi': return 'WIFI';
    case 'cellular': return 'CELL';
    case 'none': return 'NONE';
    case 'unknown': return 'NONE';
    case undefined: return 'NONE';
    default: return 'OTHER';
  }
}
