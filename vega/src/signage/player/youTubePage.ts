/**
 * Builds the page that hosts a YouTube embed.
 *
 * Lifted out of the surface component so it can be tested: it is a string of JavaScript that has
 * to be exactly right, and every detail in it was learned from a failure on a real screen.
 *
 *  - The embed sits in an <iframe> on a page served from a REAL, non-YouTube origin. A
 *    youtube.com base URL makes the page pretend to BE youtube.com and fails with error 152;
 *    loading the embed URL directly sends no referrer and fails with error 153.
 *  - It STARTS muted, because autoplay is only permitted muted, then unmutes on ready.
 *  - It restarts itself on ENDED as a safety net, so the loop never stops.
 *  - It reports its position once a second, so a connection drop resumes from the same point
 *    rather than restarting the video.
 *
 * Carried over from PlaylistController.playYouTube almost character for character. The one
 * change is how the position gets back to the app: postMessage, because Vega's WebView has no
 * equivalent of addJavascriptInterface. The YouTube iframe is a different origin and could
 * never reach either one, which is why this reporting lives on our own page rather than in it.
 */

/** Prefix of the position messages the page posts back. */
export const TIME_MESSAGE_PREFIX = 't:';

export function youTubePageHtml(
  videoId: string,
  playlistId: string,
  startAtSec: number,
  origin: string,
): string {
  const playerVars =
    "'autoplay':1,'mute':1,'controls':0,'playsinline':1,'modestbranding':1," +
    `'rel':0,'iv_load_policy':3,'fs':0,'disablekb':1,'start':${startAtSec}` +
    `,'origin':'${origin}'`;

  const idVars =
    videoId !== ''
      ? `videoId:'${videoId}', playerVars:{${playerVars},'loop':1,'playlist':'${videoId}'}`
      : `playerVars:{${playerVars},'loop':1,'listType':'playlist','list':'${playlistId}'}`;

  return (
    '<!DOCTYPE html><html><head>' +
    "<meta name='viewport' content='width=device-width, initial-scale=1'>" +
    '<style>html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}' +
    '#p{width:100%;height:100%}</style></head><body><div id="p"></div>' +
    "<script src='https://www.youtube.com/iframe_api'></script><script>" +
    "var pl;function onYouTubeIframeAPIReady(){pl=new YT.Player('p',{height:'100%',width:'100%'," +
    idVars +
    ',events:{' +
    "'onReady':function(e){try{e.target.unMute();e.target.setVolume(100);}catch(x){}e.target.playVideo();}," +
    "'onStateChange':function(e){if(e.data===YT.PlayerState.ENDED){e.target.playVideo();}}" +
    '}});' +
    'setInterval(function(){try{if(pl&&pl.getCurrentTime){' +
    `window.ReactNativeWebView.postMessage('${TIME_MESSAGE_PREFIX}'+pl.getCurrentTime());}}catch(x){}},1000);}` +
    '</script></body></html>'
  );
}
