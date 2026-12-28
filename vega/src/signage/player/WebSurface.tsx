/**
 * The web surface: YouTube embeds and plain web pages, which are streamed and never stored.
 *
 * Ported from PlaylistController.playYouTube. The page it builds is the Android one almost
 * character for character, and for the same hard-won reasons:
 *
 *  - The embed must sit in an <iframe> on a page served from a REAL, non-YouTube origin. A
 *    youtube.com base URL makes the page pretend to BE youtube.com and fails with error 152;
 *    loading the embed URL directly sends no referrer and fails with error 153.
 *  - It must START muted, because autoplay is only permitted muted, then unmute on ready.
 *  - It restarts itself on ENDED as a safety net so the loop never stops.
 *  - It reports its position once a second so a connection drop can resume from the same point
 *    instead of restarting the video.
 *
 * The position is reported with postMessage rather than Android's addJavascriptInterface, which
 * Vega's WebView has no equivalent of. The YouTube iframe is a different origin and cannot reach
 * either one, which is why the reporting code lives on our own page.
 *
 * ONE UNRESOLVED DIFFERENCE. Android serves this page with loadDataWithBaseURL, which lets it
 * claim the project's own domain as its origin without anything being hosted there. Vega's
 * WebView takes a uri and nothing else, so the page is written to local storage and loaded over
 * file://, which means its origin is file:// rather than the domain passed in &origin=. Plain
 * web pages are unaffected. Whether YouTube accepts it has to be settled on a device; if it
 * answers with error 152 or 153, the fix is for the backend to host this page -- a few lines of
 * static HTML taking the video id as a query parameter -- and for the screen to load that URL
 * instead, which is also closer to what Android does.
 */
import { WebView } from '@amazon-devices/webview';
import React from 'react';
import { StyleSheet } from 'react-native';

import { SESSION_PAGE_FULLSCREEN_JS } from './sessionPageFullscreen.ts';
import { TIME_MESSAGE_PREFIX } from './youTubePage.ts';

export interface WebSurfaceProps {
  /**
   * What to load: a plain page's own https URL, or the file:// URL of the YouTube player page
   * the screen has written to local storage.
   */
  readonly uri: string;
  readonly onTime: (seconds: number) => void;
  readonly onError: (detail: string) => void;
}

export function WebSurface(props: WebSurfaceProps): React.JSX.Element {
  const { uri, onTime, onError } = props;

  const onMessage = React.useCallback(
    (e: { nativeEvent: { data: string } }) => {
      const data = e.nativeEvent.data;
      if (data.startsWith(TIME_MESSAGE_PREFIX)) {
        const n = Number(data.slice(TIME_MESSAGE_PREFIX.length));
        if (Number.isFinite(n)) onTime(n);
      }
    },
    [onTime],
  );

  return (
    <WebView
      style={styles.fill}
      source={{ uri }}
      javaScriptEnabled
      domStorageEnabled
      mediaPlaybackRequiresUserAction={false}
      // The portal's session page ships a browser's furniture: the media sits under the body
      // background until its orange "Fullscreen" button is clicked, and that button then sits
      // in the corner of the screen. A television has nothing to click it with, so the end
      // state is set directly instead. See sessionPageFullscreen.ts; it matches nothing on the
      // YouTube page this app builds for itself.
      injectedJavaScriptBeforeContentLoaded={SESSION_PAGE_FULLSCREEN_JS}
      // NOTE: allowSystemKeyEvents must stay OFF. With it on, the WebView keeps the remote's
      // keys to itself and Back never reaches BackHandler -- measured on the device: the
      // sign-out dialog could not be opened over a full-screen page at all. Off, Back opens
      // the dialog and signing out works, which is the behaviour the venue needs. The page
      // itself needs no keys.
      onMessage={onMessage}
      onError={() => onError('web surface failed to load')}
    />
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
});
