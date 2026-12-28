/**
 * Puts the screen's own session page into the state the portal's "Fullscreen" button produces.
 *
 * The page at <origin>/<code> -- the one YouTube, PDF and PowerPoint sessions are handed to --
 * is written for a browser, and it carries a browser's furniture:
 *
 *  - `#mediaContainer` is laid out full-viewport but with `z-index:-1`, which puts it UNDER the
 *    body's own black background. In a browser the page is therefore black until something
 *    calls requestFullscreen(), which lifts the container into the top layer. That is exactly
 *    what the portal page is showing in a desktop Chrome: a black page and one button.
 *  - `#fullscreenBtn` is a fixed orange button in the bottom-right corner, at `z-index:9999`.
 *    It is the trigger for the above, and it is NOT inside `#mediaContainer`, which is why
 *    going full screen is what makes it disappear.
 *
 * A television has neither a pointer to click that button with nor any browser chrome to escape
 * from: the WebView already owns the whole display. So rather than drive the Fullscreen API --
 * which wants a user gesture, and which an embedded WebView may refuse outright -- the same end
 * state is reached with CSS, which cannot be refused and needs no gesture: the container is
 * lifted above the body background and told to fill the viewport, and the button is taken out.
 *
 * The rules are injected before the document's subresources load, so the page is never seen in
 * its browser form, and they are written against ids, so they apply again to whatever the
 * page's own 60-second poll swaps into the container -- an <img>, a <video> or another <iframe>.
 *
 * Nothing here touches the YouTube player page this app builds itself: that page's only element
 * is `#p`, so none of these selectors match it.
 */

/** The ids the portal page uses. Kept here so the test can pin them against the live page. */
export const SESSION_PAGE_IDS = {
  container: 'mediaContainer',
  element: 'mediaElement',
  button: 'fullscreenBtn',
} as const;

/** The marker on the injected <style>, so a reload cannot stack a second copy. */
const STYLE_ID = 'birrung-tv-fullscreen';

const CSS = [
  // The page sets these itself, but it is the one thing a television cannot recover from if a
  // later revision of the page drops them, so they are restated.
  'html,body{margin:0;padding:0;background:#000;overflow:hidden}',
  // Out of the top layer and out of the way. Hidden rather than removed: hidden also takes it
  // out of the focus order, so the D-pad cannot land on a button nobody can see.
  '#fullscreenBtn{display:none!important}',
  // What requestFullscreen() would have done: fill the display, and sit above the body's
  // background instead of the -1 the page ships with.
  '#mediaContainer{position:fixed!important;top:0!important;left:0!important;right:0!important;' +
    'bottom:0!important;width:100vw!important;height:100vh!important;z-index:2147483647!important;' +
    'background:#000!important}',
  // Whatever the container currently holds -- iframe, img or video -- fills it.
  '#mediaElement{width:100%!important;height:100%!important;border:0!important}',
].join('');

/**
 * The script handed to the WebView's `injectedJavaScriptBeforeContentLoaded`.
 *
 * That runs once the document element exists but before the rest of the page arrives, so there
 * is no <head> to rely on yet -- the style goes on whichever of the two is there, and goes on
 * again at DOMContentLoaded if the document was still parsing, which covers a page that
 * replaces its own head.
 */
export const SESSION_PAGE_FULLSCREEN_JS =
  '(function(){' +
  'var id=' + JSON.stringify(STYLE_ID) + ';' +
  'var css=' + JSON.stringify(CSS) + ';' +
  'function add(){' +
  'if(document.getElementById(id))return;' +
  'var s=document.createElement("style");' +
  's.id=id;' +
  's.appendChild(document.createTextNode(css));' +
  'var host=document.head||document.documentElement;' +
  'if(host)host.appendChild(s);' +
  '}' +
  'add();' +
  'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",add);}' +
  '})();';
