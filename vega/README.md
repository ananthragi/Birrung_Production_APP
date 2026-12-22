# Birrung for Amazon Vega OS

A deliberately thin app: ask for an activation code, then show that screen's page from
the Birrung site full-screen for as long as the TV is on.

`77@ghi7` becomes `https://sandbox.birrung.com.au/ghi7` — the part after the `@` is the
screen's own path on the site. Production uses `https://birrung.com.au/` instead.

This is **online-only by design**. There is no download engine, no local storage, no
schedule and no playlist: the page does all of that. If the venue's connection drops, the
page stops. That is the trade for not rebuilding the Android signage engine in a second
language — see the Android app's `signage/` package for what is deliberately absent here.

## What works today

Run the tests — they need nothing installed beyond Node 22+:

    cd vega && npm test

23 tests, covering the two things that are pure logic and therefore provable without a
device:

- **`activation.ts`** — turning a code into a URL. Includes the guard that stops a code
  like `77@../../admin` from pointing the WebView off the site, since the path is
  concatenated straight onto the base URL.
- **`loginApi.ts`** — reading the sign-in reply. The subtle part, ported from Android: the
  server answers failures with HTTP 200, so the body is the only truth; `No Play Found`
  means a valid screen with nothing scheduled and must sign in rather than fail; and an
  unreachable server is reported as a connection problem, not a bad code.

Both were checked against the live sandbox endpoint, so the expected strings in the tests
are the server's real wording rather than guesses.

## What is NOT verified

None of the UI has ever been run. There is no Vega SDK or emulator on the build machine,
so everything below is written from Amazon's documentation and needs confirming the first
time this is built:

| Thing | Why it is in doubt |
|---|---|
| **Playback in the WebView** | Amazon documents H.264/H.265/VP8/VP9 and this page uses plain `<video>` and `<iframe>`, so it should work. Never run. |
| **Autoplay** | `mediaPlaybackRequiresUserAction={false}` is set, which the docs say is needed. If it is wrong the screen freezes on the first frame with nobody there to press a button. |
| **Text entry** | Amazon documents an on-screen keyboard for pages inside the WebView, and says nothing about a native `TextInput`. If it does not work: serve the login form as a web page too, or draw a D-pad keypad. Contained to `LoginScreen.tsx`. |
| **Back button** | Uses `BackHandler` plus `allowSystemKeyEvents`. Plausible, unconfirmed. |
| **`AsyncStorage` import path** | Amazon publishes the library under its own scope; whether the import specifier changes is not documented. Isolated in `platform/storage.ts` so it is a one-line fix. |
| **`manifest.toml`** | Incomplete. Regenerate from the SDK template and fold in the two documented sections already there. |
| **`AppRegistry` registration** | `index.js` uses the stock React Native call. |

## Known gaps against the Android app

- **`.mov` files will not play.** Amazon lists `.mov` as unsupported in the WebView, and
  the Android content model accepts it (`MediaFile.java`). Worth confirming with the
  backend team whether uploads are transcoded to MP4.
- **No offline fallback.** Covered above, but it is the difference a venue will notice.
- **No PDF or PowerPoint**, and **no self-update** — both are the page's problem now, or
  absent entirely.

## Layout

    src/config.ts              which backend this build talks to
    src/activation.ts          code -> URL                      (tested)
    src/loginApi.ts            sign in / sign out, reply parsing (tested)
    src/platform/storage.ts    remembering the code across reboots
    src/App.tsx                the two screens and the path between them
    src/screens/               LoginScreen, PlayerScreen
    src/components/            LogoutDialog

Platform-specific imports live in `platform/` and in the two screens, and nowhere else.
Everything in `activation.ts` and `loginApi.ts` is plain TypeScript that runs anywhere,
which is why it can be tested on a laptop with no Amazon tooling at all.
