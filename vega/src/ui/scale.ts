/**
 * The Android layouts' sdp units, reproduced.
 *
 * Every size in the Birrung layouts is an `@dimen/_Nsdp` from com.intuit.sdp, which picks a
 * value per screen-width bucket so a layout keeps its proportions from a phone to a television.
 * React Native has no equivalent, so the same proportions are derived here from the window
 * width -- which is what the buckets are a step function of anyway.
 *
 * Where the constant comes from. A 1080p television reports 960 x 540 dp at density 2, so
 * Android picks the sw540dp bucket, where sdp scales by 540/300 = 1.8. The login card is
 * `_200sdp` wide, which is therefore 360dp of a 960dp screen -- 37.5% of the width. Holding
 * that ratio gives one sdp = width / 533.33, and every other size in the layout follows from
 * the same figure, so the card, the logo, the input and the button keep their relationship to
 * each other exactly as they have it on Android.
 *
 * Using the width rather than the shorter side is deliberate: these screens are landscape on a
 * television and never rotate.
 */
import { Dimensions } from 'react-native';

/** 200sdp is 37.5% of the width on the bucket a 1080p television lands in. */
const SDP_DIVISOR = 200 / 0.375;

export function sdpFor(width: number): (n: number) => number {
  return (n: number) => (n * width) / SDP_DIVISOR;
}

/** One sdp step at the current window width. */
export function sdp(n: number): number {
  return sdpFor(Dimensions.get('window').width)(n);
}

/** The Android colour palette, from res/values/colors.xml and the button drawables. */
export const COLORS = {
  /** btn0_bg: the Submit button. */
  orange: '#F58634',
  /** colorPrimary / blue: the Configure Wi-Fi button. */
  blue: '#0170C1',
  bluePressed: '#01508A',
  white: '#FFFFFF',
  black: '#000000',
  grey: '#888888',
  /** bg_error_inline. */
  errorBackground: '#FDECEA',
  errorBorder: '#F5C2BD',
  errorText: '#C62828',
  /** The transient "back online" strip. */
  backOnline: '#1E8E3E',
} as const;
