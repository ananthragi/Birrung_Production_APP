/**
 * The login screen plus the connectivity it needs.
 *
 * Ported from the network half of Activites/LoginActivity: a ConnectivityManager callback
 * driving the offline guidance and the "Back online" strip, and a NetworkSpeedMonitor driving
 * the corner icon -- so the installer can see the state of the link BEFORE activating a screen,
 * rather than activating it and finding out from the player.
 *
 * It is its own container, mounted only while the login screen is up, so the probes stop the
 * moment the player takes over and there is never a second monitor running beside
 * SignageContainer's.
 */
import * as React from 'react';
import { useEffect, useState } from 'react';

import { LoginScreen } from './LoginScreen.tsx';
import { type LoginSuccess } from '../loginApi.ts';
import { asyncKeyValueStore } from '../signage/playlist/asyncKeyValueStore.ts';
import { KEY_MQTT, KEY_SCHEDULE } from '../signage/host/signageHost.ts';
import { isOnline as linkIsOnline, keplerTransport, watchConnectivity }
  from '../signage/net/keplerNetInfo.ts';
import { NetworkSpeedMonitor, isLowSpeed } from '../signage/net/networkSpeedMonitor.ts';

export interface LoginContainerProps {
  readonly onReady: () => void;
  readonly onSignedIn: (code: string, noContent: boolean) => void;
}

/**
 * Keeps what the login reply carried, as LogviceCallCompleteListener does before it starts
 * the player activity. Awaited, so the player never opens before its schedule is on disk.
 */
async function keep(result: LoginSuccess): Promise<void> {
  try {
    const prefs = asyncKeyValueStore('signage');
    if (result.scheduleJson !== '') await prefs.set(KEY_SCHEDULE, result.scheduleJson);
    if (result.mqttUrl !== '') await prefs.set(KEY_MQTT, result.mqttUrl);
  } catch (e) {
    // Not fatal: the player's first refresh fetches the schedule again anyway. Losing it
    // only costs the offline-immediately-after-activation case.
    console.log('[login] could not keep the login schedule: ' + String(e));
  }
}

export function LoginContainer(props: LoginContainerProps): React.JSX.Element {
  // Assumed up until the first probe answers: the login screen must not flash the offline
  // guidance at a screen that is perfectly well connected.
  const [online, setOnline] = useState(true);
  const [low, setLow] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const monitor = new NetworkSpeedMonitor(
      {
        doFetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) =>
          fetch(url, init),
        now: () => Date.now(),
        transport: keplerTransport,
      },
      { onSpeed: mbps => { if (!cancelled) setLow(isLowSpeed(mbps)); } },
    );
    monitor.start();

    void (async () => {
      const up = await linkIsOnline();
      if (!cancelled) setOnline(up);
    })();

    const unwatch = watchConnectivity(isUp => {
      if (cancelled) return;
      setOnline(isUp);
      // Measure again at once rather than waiting out the cycle, so the corner icon clears
      // as soon as the cable is back in.
      if (isUp) monitor.pokeNow();
    });

    return () => {
      cancelled = true;
      unwatch();
      monitor.stop();
    };
  }, []);

  return (
    <LoginScreen
      onReady={props.onReady}
      onSignedIn={result => {
        void keep(result).finally(() => props.onSignedIn(result.code, result.noContent));
      }}
      online={online}
      lowSpeed={low}
    />
  );
}
