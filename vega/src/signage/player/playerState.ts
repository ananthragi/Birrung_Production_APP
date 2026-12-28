/**
 * What the player screen should be showing, as plain data.
 *
 * The Android controller drives an ExoPlayer, an ImageView and a WebView by calling methods on
 * them. None of those exist on Vega, and React renders from state rather than being commanded,
 * so the controller is split in two: this module says WHAT should be on screen, and the screen
 * component decides how to draw it. That boundary is also what makes the playback rules
 * testable without a device.
 */

/** The content surface. Mirrors the three views the Android controller switches between. */
export type Surface =
  | { readonly kind: 'none' }
  | { readonly kind: 'image'; readonly source: string; readonly local: boolean }
  | {
      readonly kind: 'video';
      readonly source: string;
      readonly local: boolean;
      /** A single video loops seamlessly rather than showing a black frame between repeats. */
      readonly loop: boolean;
    }
  | {
      readonly kind: 'web';
      /** Identifies exactly what is loaded, so the screen never reloads and restarts a video. */
      readonly target: string;
      readonly url: string;
      readonly youTubeId: string;
      readonly youTubePlaylistId: string;
      /** Resume point in seconds after a connection drop; 0 to start from the beginning. */
      readonly startAtSec: number;
    }
  | {
      /**
       * Vega has no PDF renderer (Android used android.graphics.pdf.PdfRenderer, which has no
       * equivalent in the SDK). The surface is kept so the schedule logic stays identical and
       * the gap is visible; the screen reports it unsupported and the rotation moves on.
       */
      readonly kind: 'pdf';
      readonly source: string;
      readonly local: boolean;
    };

/**
 * What the host should show over the content.
 *
 * 'loader' is the first-time, full-screen wait -- nothing is playing yet.
 * 'updating' is the small corner hint: old content keeps playing while new content downloads.
 */
export type Overlay = 'none' | 'loader' | 'updating' | 'no-content' | 'offline';

export interface PlayerState {
  readonly surface: Surface;
  readonly overlay: Overlay;
  /**
   * A holding image drawn ON TOP of the surface until the video paints its first frame, so a
   * buffering video never shows a black gap. Empty when there is nothing to hold with.
   */
  readonly holdingFrame: string;
  readonly showHolding: boolean;
}

export const IDLE_STATE: PlayerState = {
  surface: { kind: 'none' },
  overlay: 'none',
  holdingFrame: '',
  showHolding: false,
};

export function surfaceKey(s: Surface): string {
  switch (s.kind) {
    case 'none':
      return 'none';
    case 'web':
      return `web:${s.target}`;
    default:
      return `${s.kind}:${s.source}`;
  }
}
