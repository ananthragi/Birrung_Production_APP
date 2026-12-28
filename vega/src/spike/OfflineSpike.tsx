/**
 * THROWAWAY SPIKE -- not part of the product.
 *
 * Answers one question the Vega documentation does not: can a signage screen download a
 * video to its own storage and play it back from there, with no network involved?
 *
 * Everything it learns is written with console.error, because that is the only JS logging
 * level observed to reach the device log (as "[KeplerScript-JavaScript]"). Grep the device
 * log for "[SPIKE]".
 *
 * The second run is the one that proves the point: the file is already on disk, so nothing
 * is fetched, and every URL the WebView sees is a file:// URL.
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { WebView } from '@amazon-devices/webview';
import * as FS from '@amazon-devices/expo-file-system';

// A real asset from the Birrung sandbox: 910,440 bytes, video/mp4.
const VIDEO_URL =
  'https://sandbox.birrung.com.au/uploads/screens/screenFile_2026-12-28_03-19-27.mp4';

const log = (...parts: unknown[]) => console.error('[SPIKE]', ...parts);

/** The local page that plays the downloaded file. Nothing in it touches the network. */
function playerHtml(localVideoUri: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>html,body{margin:0;background:#000;height:100%}video{width:100%;height:100%;object-fit:contain}</style>
</head><body>
<video id="v" src="${localVideoUri}" autoplay muted loop playsinline></video>
<script>
  var v = document.getElementById('v');
  function say(m){ try { window.ReactNativeWebView.postMessage(m); } catch(e){} }
  v.addEventListener('loadedmetadata', function(){ say('metadata duration=' + v.duration + ' w=' + v.videoWidth + ' h=' + v.videoHeight); });
  v.addEventListener('playing', function(){ say('PLAYING'); });
  v.addEventListener('timeupdate', function(){ if (v.currentTime > 0.6) say('PROGRESS t=' + v.currentTime.toFixed(2)); });
  v.addEventListener('error', function(){ say('VIDEO_ERROR code=' + (v.error && v.error.code)); });
</script></body></html>`;
}

export const OfflineSpike = () => {
  const [pageUri, setPageUri] = useState('');
  const [status, setStatus] = useState('starting');

  useEffect(() => {
    void (async () => {
      try {
        const dir = FS.documentDirectory ?? '';
        log('documentDirectory =', dir);

        // Storage headroom. Amazon's docs say capacity may read 0 on Vega -- record what
        // it actually does, because a signage build has to budget disk somehow.
        try {
          log('freeDisk  =', await FS.getFreeDiskStorageAsync());
          log('totalDisk =', await FS.getTotalDiskCapacityAsync());
        } catch (e) {
          log('disk query threw:', String(e));
        }

        const videoPath = dir + 'spike.mp4';
        const already = await FS.getInfoAsync(videoPath);

        if (already.exists) {
          // THE OFFLINE RUN: file is already here, so nothing below touches the network.
          log('RUN=OFFLINE  file already on disk, size =', (already as { size?: number }).size);
        } else {
          log('RUN=DOWNLOAD  fetching', VIDEO_URL);
          const t0 = Date.now();
          const res = await FS.downloadAsync(VIDEO_URL, videoPath);
          log('download status =', res.status, 'in', Date.now() - t0, 'ms');
          const info = await FS.getInfoAsync(videoPath);
          log('on disk:', info.exists, 'size =', (info as { size?: number }).size);
          if (!info.exists) { setStatus('download failed'); return; }
        }

        // Write the player page next to the video so both are local.
        const htmlPath = dir + 'spike.html';
        await FS.writeAsStringAsync(htmlPath, playerHtml('file://' + videoPath));
        log('wrote page file://' + htmlPath, '-> plays file://' + videoPath);

        // Vega's documentDirectory is a bare path, so add the scheme the WebView needs.
        setPageUri('file://' + htmlPath);
        setStatus('loading local page');
      } catch (e) {
        log('FAILED:', String(e));
        setStatus('failed: ' + String(e));
      }
    })();
  }, []);

  if (pageUri === '') {
    return <View style={styles.root}><Text style={styles.text}>{status}</Text></View>;
  }

  return (
    <WebView
      style={styles.root}
      source={{ uri: pageUri }}
      javaScriptEnabled
      domStorageEnabled
      allowFileAccess
      allowUniversalAccessFromFileURLs
      mediaPlaybackRequiresUserAction={false}
      onMessage={(e: { nativeEvent: { data: string } }) => log('page:', e.nativeEvent.data)}
      onLoadEnd={() => log('webview loaded', pageUri)}
      onError={(e: { nativeEvent: { code: number; description: string } }) =>
        log('webview error', e.nativeEvent.code, e.nativeEvent.description)}
    />
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  text: { color: '#FFFFFF', fontSize: 28, margin: 40 },
});
