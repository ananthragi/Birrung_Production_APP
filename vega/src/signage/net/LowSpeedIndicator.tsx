/**
 * The small "no wifi" mark in the bottom-right corner, and the diagnostic readout beside it.
 *
 * Ported from the lowSpeedDot and netStats views in layout-land/activity_android_tv1activity.xml
 * and layout-land/activity_login2.xml, which draw the same pair. Sizes are the layout's own
 * `_Nsdp` values through ui/scale.ts.
 *
 * It blinks rather than sitting there, because it is drawn over a customer's content: see
 * lowSpeedBlink.ts for the cadence the client asked for.
 */
import * as React from 'react';
import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { sdpFor } from '../../ui/scale.ts';
import { DOT_VISIBLE_MS, DOT_HIDDEN_MS } from './lowSpeedBlink.ts';
import { type Reading, oneLine } from './networkSpeedMonitor.ts';

export interface LowSpeedIndicatorProps {
  /** Whether the link is at or below the low-speed threshold. */
  readonly low: boolean;
  /**
   * The latest full reading, for the field-diagnostic line. Left undefined on a customer
   * build: the readout is there to be read off a screen that is misbehaving, and a venue
   * should never see it.
   */
  readonly reading?: Reading;
}

export function LowSpeedIndicator(props: LowSpeedIndicatorProps): React.JSX.Element | null {
  const { width } = useWindowDimensions();
  const sdp = sdpFor(width);
  const styles = React.useMemo(() => makeStyles(sdp), [width]);

  const [showing, setShowing] = useState(false);

  useEffect(() => {
    if (!props.low) {
      setShowing(false);
      return;
    }
    // Shown immediately, so a connection that has just dropped is reported at once.
    setShowing(true);
    let visible = true;
    const step = (): void => {
      visible = !visible;
      setShowing(visible);
      handle = setTimeout(step, visible ? DOT_VISIBLE_MS : DOT_HIDDEN_MS);
    };
    let handle = setTimeout(step, DOT_VISIBLE_MS);
    return () => clearTimeout(handle);
  }, [props.low]);

  // Unlike the icon, the readout does not blink: it is there to be read.
  const stats = props.reading === undefined ? null : (
    <Text style={styles.stats} numberOfLines={1}>{oneLine(props.reading)}</Text>
  );
  if (!showing && stats === null) return null;

  return (
    <View style={styles.corner} pointerEvents="none">
      {stats}
      {showing && (
        <Image
          source={require('../../assets/no-wifi.png')}
          style={styles.dot}
          resizeMode="contain"
        />
      )}
    </View>
  );
}

function makeStyles(sdp: (n: number) => number) {
  return StyleSheet.create({
    corner: {
      position: 'absolute',
      right: sdp(10),
      bottom: sdp(10),
      flexDirection: 'row',
      alignItems: 'center',
    },
    // ImageView: _14sdp square, alpha 0.6, bottom|end with a 10sdp margin.
    dot: { width: sdp(14), height: sdp(14), opacity: 0.6 },
    // TextView: immediately left of the icon, white on a dim panel, 7sdp.
    stats: {
      marginEnd: sdp(4),
      paddingHorizontal: sdp(4),
      backgroundColor: '#66000000',
      color: '#FFFFFF',
      fontSize: sdp(7),
      opacity: 0.6,
    },
  });
}
