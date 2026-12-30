# Birrung TV — How the App Works

A plain-English walk-through of the Android digital-signage app, from the moment it is
installed on a TV to the moment someone signs it out. No code — just what happens, in order,
and the reasoning behind each decision.

If you are new to this project, read sections 1 and 2 first. Everything after that is the
journey a screen actually takes, step by step.

---

## 1. What this app is

Birrung TV turns an ordinary Android TV or Fire TV into a **digital signage screen** — the kind
of screen you see on a wall in a shop, a café, a gym or a reception area, showing images, videos
and web pages on a loop all day.

There are two sides to the product:

- **The admin portal** (a website, not covered here). A client logs in, uploads images and
  videos, groups them into playlists, and decides which screen shows what, and when.
- **This app**, which runs on the TV. It signs itself in once with an activation code, then
  does what the portal tells it — for years, unattended, with nobody holding a remote.

Everything in the app's design comes from that last sentence. Nobody is standing in front of
the screen. If something goes wrong, there is no one there to tap "Retry".

---

## 2. The three rules that explain almost every decision

Nearly every piece of logic in this app traces back to one of these three rules. If you
understand them, the rest of the document will feel obvious rather than arbitrary.

### Rule 1 — The screen must never go blank

A blank screen in a shop window is the worst possible outcome — worse than showing slightly
old content. So whenever the app is unsure, it keeps playing what it already has.

This is why, for example, a server error is never treated as "you have no content". A timeout,
a hotel Wi-Fi login page, or a gateway error page all say *nothing* about what the screen should
be showing, so none of them can stop playback. Only a clear, specific answer from the real
backend — in so many words — is allowed to blank a screen or sign it out.

### Rule 2 — Everything plays from local storage

The app never streams from the server during normal playback. Every image, video, PDF page and
slide is **downloaded to the TV's internal storage first**, checked, and only then played.

This is what lets a screen survive a power cut, a router reboot, or a week-long internet outage.
Pull the network cable out of a Birrung screen and it keeps playing its loop exactly as before.
(The two exceptions are YouTube links and live web pages, which by their nature cannot be
downloaded. Those need internet, and the app knows it.)

### Rule 3 — Anything the server needs to be told is recorded locally first

Sign-ins, sign-outs, "I've finished downloading" — all of these are written down on the device
before anyone tries to send them. If the send fails, the record stays and is retried later. The
device never waits for the network before carrying on with what the user asked.

---

## 3. One app, six builds

The same source code produces several different apps, picked at build time along two
independent axes.

**Which server does it talk to?**

| Variant | Server | App name on the TV |
|---|---|---|
| Production | `birrung.com.au` | Birrung |
| Staging | `staging.birrung.com.au` | Birrung Staging |
| Sandbox | `sandbox.birrung.com.au` | Birrung Sandbox |

Three separate apps with three separate names, so a tester's sandbox screen and a client's live
screen can sit side by side on the same TV without confusion.

**How was it distributed?**

- **Sideload** — installed by hand or by the installer app. This build can update *itself*
  (see section 11) and includes an extra "play files from a USB stick" mode.
- **Play Store** — installed from Google Play. Google Play's rules forbid an app from
  downloading and installing its own updates, so the self-update engine is replaced with a
  do-nothing stand-in; Play handles updates instead.

**Version numbers.** The app shows two numbers, for example `Version 2.0.3  •  Build 126121915`.
The version name is for humans. The build number encodes when the build was cut — major version,
year, month, day, build-of-the-day, and a digit for which variant it is — so that a screenshot
from a client tells you exactly which build they are running.

---

## 4. Step one — Installing the app

A TV is set up once, by a technician or by the client following written steps:

1. The app is installed (sideloaded from a file, or from the Play Store).
2. The TV is connected to Wi-Fi or Ethernet.
3. The app is opened.

Nothing else is configured on the device. No server address to type, no settings screen — the
server is baked into the build, and everything else comes down from the portal once the screen
is activated.

---

## 5. Step two — Opening the app (the splash screen)

The first thing that appears is the Birrung logo, as a short animation. This is not only
decoration: it gives the app a moment to decide where to send the user, and it gives a slow TV
time to warm up rather than flashing an empty screen.

While the logo plays, the app asks itself one question: **has this screen been activated
before?**

- **No activation code stored** → the activation screen (section 6).
- **Already activated** → straight to the signage player (section 8). The user never sees the
  activation screen again, even after a power cut, a reboot, or months of use.
- **Already activated, and this is a sideload build with the local-file mode enabled** →
  a file browser, so a technician can play media straight off a USB stick for testing. Ordinary
  screens never see this.

The whole point is that an unattended screen that loses power at 3 a.m. is back showing content
within seconds of the power returning, with nobody involved.

---

## 6. Step three — The activation screen

This is the only screen a human ever interacts with. It asks for an **activation code** — a
short code the client generates in the admin portal for each screen they own.

### What the user sees

A single input box and a button. Plus, depending on circumstances:

- **A connection warning and a "Configure Wi-Fi" button** when the TV is offline. The button
  opens the TV's own network settings, because that is the only thing the user can usefully do
  about it.
- **A green "Back online" strip** for a few seconds when the connection returns, so the person
  setting the screen up gets positive confirmation rather than having to guess.
- **A small slow-connection icon** that blinks on and off when the link is too slow to stream
  video (currently below 2 Mbps). It blinks rather than sits there permanently so it reads as a
  warning without becoming part of the furniture.

### How the app decides whether it is "online"

This sounds trivial but is not, and it is worth explaining because it caused real problems.

Android can tell an app "you have a validated internet connection". That answer **goes stale** —
it can keep saying yes for minutes after the router has died. So the app combines two things:

1. What Android reports about the network interface, and
2. Whether a real request to a real server actually succeeded just now.

Only when both agree is the screen treated as online. This is why the app notices an outage
within seconds instead of insisting everything is fine while nothing loads.

### What happens when the code is submitted

1. **The button changes immediately** — it turns green and says "Done". The user gets instant
   feedback that their press registered, which matters a lot on a TV remote where key presses
   are easy to miss. (If nothing has come back after twenty seconds, the button reverts by
   itself so the screen is never stuck.)

2. **Any outstanding sign-out is delivered first.** If this device was previously signed out
   while offline, the server still believes the old session is live and would reject a new
   sign-in with "already logged in". So the app flushes that queue before it even sends the
   request. If it genuinely cannot, it tells the user rather than sending a request it knows
   will fail. (See section 12 for how that queue works.)

3. **The activation request goes out**, carrying the code, the app's current version number, and
   the TV's time zone. The time zone matters because schedules are written in the client's local
   time, not the server's.

### What comes back, and the three ways it can go

**Success.** The server returns a session identifier, the screen's schedule, the address of the
live-updates broker, and a few flags. All of it is saved on the device, and the app moves to the
signage player.

**"No Play Found".** The activation code is perfectly valid — the screen exists in the
portal — but the client has not given it any content yet. This is deliberately treated as a
**successful** activation with an empty schedule. Before this was handled properly, a brand-new
screen could not be commissioned at all: you had to add content in the portal *before* you could
activate the TV, which is backwards. Now the screen activates, shows a "no content configured"
message, and starts playing the moment the client adds something.

**Anything else** — a wrong code, an expired code, a server fault — is shown inline on the
screen, in the server's own words, so the message the client reads matches the message their
support person sees in the portal. The one exception is the generic "invalid activation code"
text, which is replaced with the app's own friendlier wording.

---

## 7. What the server sends back, and what it means

Understanding this payload makes everything downstream clear. The activation response contains:

- **A session identifier.** This is the screen's identity from now on. Every later request
  carries it. It is stored on the device and only cleared by a sign-out or a revocation.
- **The schedule** — the list of *what to play and when*. Covered in section 9.
- **A live-updates broker address.** The app connects to it so the portal can push changes
  instantly rather than waiting for the next poll.
- **An "offline" flag**, telling the app whether this screen is a signage player or the simpler
  local-file player.
- **A version number and a download path**, used by the self-update mechanism (section 11).

---

## 8. Step four — The signage player

This is the screen that runs for the rest of the device's life. It has no visible controls. The
only interactive thing on it is the **Back button**, which brings up the sign-out dialog.

When it starts up, it does several things at once:

- **Keeps the TV awake.** The screen must never sleep or show a screensaver.
- **Shows a loading indicator** while it works out what it is supposed to play.
- **Immediately plays whatever it already has locally**, before contacting the server at all.
  This is Rule 2 in action: a screen that reboots with no internet starts playing within
  seconds, from disk, exactly where it left off.
- **Connects to the live-updates broker** so changes from the portal arrive instantly.
- **Starts several background timers**: a once-a-second check of whether the scheduled session
  has changed, a content check every thirty seconds, a speed measurement, and a report to the
  server every fifteen minutes.
- **Starts downloading** anything the schedule says it needs but does not yet have.

### The loading states, and why there are two of them

There is an important distinction here that is easy to miss:

- **If nothing is playing yet** and content is still downloading, the screen shows a
  **full-screen loader**. It will not play a half-downloaded file — a truncated video freezes
  or crashes the decoder, which looks far worse than a loading spinner.
- **If something is already playing** and new content starts downloading, the screen shows only
  a **small chip in the corner**. The old content keeps playing for the entire download, however
  long it takes, and only switches over when the new content is complete and verified.

A client should never see their screen go blank because new content was being fetched.

---

## 9. How the app decides what to play right now

The schedule is a list of **sessions**. Each session says: *play this content, between these
hours*, and optionally *only on these dates* and *only on these days of the week*.

Every second, the app re-asks "which session applies right now?" and answers it with a strict
order of precedence. The first match wins:

1. **A special ("futured") session** — a Christmas message, a one-off promotion. These override
   everything, which is the whole point of them.
2. **A timed session restricted to particular dates or weekdays** — the most specific normal
   session wins.
3. **A timed session with no restrictions.**
4. **A full-day session restricted to dates or weekdays.**
5. **A full-day session with no restrictions.**
6. **An explicitly marked default session**, for when nothing else applies.
7. **Nothing** — the "no content scheduled" screen.

Some details worth knowing:

- **Sessions can cross midnight.** A session running 22:00 to 02:00 is correctly understood as
  one window, not an impossible one.
- **Weekdays are counted the international way** — Monday is day 1, Sunday is day 7. Android's
  own calendar counts Sunday as day 1, so every comparison is converted. Getting this wrong
  would shift the entire week by one day and play Sunday's content on Monday.
- **"No days selected" means every day, not no days.** Sessions created before the weekday
  feature existed carry no day information at all, and reading that as "never play" would
  silently blank every older screen in the field.
- **Dated ordinary sessions and dated special sessions are different things**, even though both
  carry dates. An ordinary dated session simply does not exist outside its dates. A special
  session *replaces* the normal programme while it is running. The app never infers one from
  the other.

---

## 10. Playlists, and the different kinds of content

### What a playlist is

The portal lets a client build a **playlist** — a named, ordered collection of images and
videos — and assign that one playlist to several screens. The schedule then refers to the
playlist by a short web address rather than listing its contents.

This creates a specific problem the app has to solve. **A playlist keeps the same address for
its entire life.** A client can add an item, remove one, reorder them, or change how long each
one shows — and the schedule the screen receives is byte-for-byte identical. No amount of
comparing schedules can reveal that anything happened.

Two mechanisms close that gap:

1. **The server announces it.** When a playlist is edited, the server raises a "content updated"
   flag. That is the dependable signal, and the screen acts on it immediately.
2. **The screen re-checks anyway**, every ten minutes, as a backstop for an announcement that
   never arrived — a reconnect at the wrong moment, a dropped message.

### How a playlist's contents reach the screen

That playlist address serves two different things. Opened in a browser, it is a self-contained
web player page. Asked for its JSON form, it returns a plain list of the items inside.

**The app deliberately uses the list, not the web page.** The web page streams from the server,
which would mean a screen that restarts while offline shows nothing — the exact opposite of how
every other kind of content in this app behaves. Taking the list instead means each item gets
downloaded, checked and played by the normal engine, so a playlist survives a power cut exactly
like a single video does.

The contents of each playlist are also **remembered on the device**. Without that, a screen that
rebooted with no internet would know it was supposed to be playing a playlist but not what was
in it — and would show the offline screen even though every single item was already sitting on
its disk, ready to play.

### The kinds of content supported

- **Images** — shown for a set number of seconds each, defaulting to eight.
- **Videos** — played to the end, then the loop advances.
- **PDFs** — the first page is rendered as an image, off the main thread so the screen does not
  stutter, at double resolution for sharpness.
- **PowerPoint decks** — never played directly. The backend converts a deck into one image per
  slide, and the app plays those images in slide order, each for its own duration.
- **YouTube links** — streamed, because they cannot be downloaded. Hosted inside a frame on the
  project's own web address (loading them any other way is refused by YouTube with an error).
  They start muted and are unmuted immediately, which is the only reliable way to get automatic
  playback to begin. Playback position is reported continuously so the video can resume rather
  than restart.
- **Web pages** — loaded live. Like YouTube, these need internet.

### What happens when the connection is too slow

The app measures real throughput, not just "am I connected". Two thresholds matter:

- Below **5 Mbps**, streamed video is not attempted — the screen falls back to local content
  rather than showing a buffering wheel.
- Below **1 Mbps**, web pages and YouTube are not attempted either.

If the scheduled content is a web page or YouTube video and there is no usable connection, the
screen says so plainly instead of sitting on a spinner.

---

## 11. Downloading and storing content

### The download process

Content is fetched on a background thread, in a deliberate order: **the session that is playing
right now comes first**, so the screen on the wall becomes correct as fast as possible, and
everything else follows.

For each item:

- **If it is already on disk, it is skipped.** Most syncs download nothing at all.
- **Downloads resume.** A file is written to a temporary name and renamed only when complete. If
  the connection drops at 90%, the next attempt continues from 90% rather than starting again —
  which matters enormously on a slow link with a large video.
- **Videos are verified before being trusted.** The server does not always report a file's size,
  and sometimes serves a large video incompletely. The app reads the finished file's internal
  index to confirm it is a complete, playable video. A truncated file is rejected rather than
  played, because a truncated video means a frozen screen or a crashed decoder.
- **Images are verified too** — they must actually decode to real pixels.

### Where files live, and how space is managed

Files are kept in the app's own private folder, named after the client's company. They are
invisible to the TV's gallery app and survive reboots.

The app works to a storage budget — roughly 16 GB, or whatever the device can actually spare,
whichever is smaller, always leaving a safety margin of free disk so the TV itself never runs
out of room.

When space is needed:

- **Content that is no longer in the schedule is deleted**, along with older versions of files
  that have been replaced.
- If that is not enough, the **least recently played** files are deleted — but never the ones
  the current schedule needs.
- If the schedule genuinely does not fit in the budget, the shortfall is **reported to the
  server**, so the operator dashboard can warn the client rather than leaving them wondering why
  a screen is not showing everything.

### How the app knows when a file has changed

Each file's name on disk is built from the item's web address. When a client replaces an item,
the backend gives the new file a different address, which produces a different local name, which
means the screen downloads it automatically and the old one is cleaned up as unreferenced. There
is no separate "has this changed?" check to get wrong.

The same idea is used for identity inside playlists: an item's identifier is derived from the
playlist's address and the item's address, never from its position in the list. So **reordering
a playlist does not re-download anything**, and one playlist shared by three sessions is stored
once, not three times.

---

## 12. Staying in sync with the portal

A screen keeps itself current through four independent mechanisms, so that no single failure
leaves it stale.

1. **Live push.** The app holds a connection to a message broker. When the portal changes
   something, the screen is told at once and refreshes within seconds.
2. **Polling.** Every thirty seconds the app checks for content changes anyway, in case a pushed
   message was missed.
3. **On reconnect.** The moment the network comes back after an outage, the app refreshes.
4. **Push notifications.** A separate channel for messages the broker cannot carry.

There is a minimum gap between refreshes, so that several of these firing at once — which they
routinely do, for example when a TV reconnects — produces one refresh rather than four.

When a refresh fails, the app retries with a **growing delay**: fifteen seconds, then longer,
up to a minute. A screen in a shop with flaky Wi-Fi backs off politely instead of hammering the
server all day.

### Two subtleties in how refresh replies are read

- **A refresh that does not mention special sessions does not cancel them.** The refresh
  endpoint sometimes omits them entirely. Taking that literally would quietly cancel a Christmas
  message days before it was due. An *explicitly empty* list still clears them, so the portal
  can genuinely remove one.
- **A refresh that returns a PowerPoint deck without its slides does not blank the deck.** The
  activation endpoint returns a deck with its rendered slides; the refresh endpoint currently
  returns the same deck with none. If the screen already holds slides for that exact deck, it
  keeps them. A genuinely new deck has a different address, so it never inherits the old slides.

Both of these are cases of Rule 1: when the server's answer is ambiguous, keep playing.

---

## 13. What the screen reports back to the server

The screen is not only a receiver. It tells the portal several things so the operator dashboard
can show the state of every screen they own.

- **Sign-ins and sign-outs** (section 14).
- **Connection speed**, every fifteen minutes. The screen is the only thing that can measure
  this — a screen online enough to fetch its playlist may still be on a link too slow to stream.
  A failed report is *not* retried: a speed reading describes the moment it was taken, and the
  next one is only fifteen minutes away. Queueing them would just fill the dashboard with stale
  figures after an outage.
- **"My content is ready"**, once every item behind a playlist is on disk. This is the other half
  of the "content updated" exchange from section 10 — the screen confirming it has caught up.
  This is sent only when the content set has actually changed since the server last confirmed
  one, so a screen sitting on settled content is silent no matter how often it syncs. A failed
  report is simply not recorded, which means a screen that finished downloading while offline
  reports as soon as it is back, with no retry timer of its own.
- **Storage and sync health**, including any shortfall.

---

## 14. Step five — Signing out

Pressing **Back** on the remote brings up a confirmation dialog. It shows the app's version and
build number — which is how a support person finds out what a client is actually running — and
has Cancel and Yes buttons, with **Cancel focused first** so a stray key press cannot sign a
screen out by accident.

Choosing Yes does all of this:

1. Records the sign-out locally.
2. Tells the server (fire-and-forget — the device does not wait).
3. Disconnects from the live-updates broker, on a background thread so a dead network cannot
   freeze the screen.
4. Clears the stored session, schedule and settings.
5. Returns to the activation screen.

### Why sign-out is recorded before it is sent

This is Rule 3, and it exists because of a real failure mode.

If a screen is signed out while offline, and the sign-out is simply lost, the server still
believes that session is live. The next person who tries to activate that screen is rejected with
"already logged in" — and there is nothing they can do about it from the TV.

So instead:

- Every sign-in and sign-out is written to a small local database as **pending**.
- A background queue delivers them to the server **in the order they happened** — it stops at
  the first failure rather than skipping past it, because a late sign-out must never be
  overtaken by a later sign-in.
- Failures are retried with a growing delay, from thirty seconds up to half an hour.
- **A sign-in is blocked while a sign-out is still pending**, which is exactly the protection
  described in section 6.

But that protection is itself dangerous if it lasts forever: one undeliverable message would
leave a screen permanently unusable, with no way out except someone visiting the site and
clearing the app's data. So a record is **given up on** after a week, or after twenty-five
attempts, whichever comes first — far longer than any outage this is meant to survive, and a
sign-out that old has no value left anyway. Once abandoned, it stops blocking sign-ins.

The server can also answer that a session simply does not exist. That is a final answer, not a
transport failure, so the record is dropped rather than retried forever. The app is careful to
require a genuine success response before reading such a message, precisely so that a gateway
error page containing the words "not found" cannot be mistaken for a real rejection.

---

## 15. Being switched off remotely

When a client deletes a screen in the portal, its activation code stops existing. The server
then answers the schedule request with "No Activation Code Found" instead of a schedule.

The app treats this as a **revocation**: it clears the session and everything associated with it
and returns to the activation screen. Nothing is sent to the server — the server is the one that
ended the relationship.

The test for this is deliberately narrow. Signing a screen out means sending it back to a login
page that, on a shop wall, nobody is standing in front of. Getting it wrong is expensive. So a
reply only counts as a revocation when it is a real answer from the application **and** it
mentions the activation code. A timeout, a captive portal, a gateway error or a generic server
fault says nothing about the activation code, so none of them can trip it — they leave the screen
playing, which is what a signage screen should do when the network misbehaves.

The same narrowness applies to the neighbouring case, "No Play Found", which clears the schedule
and shows the no-content message. A bare "empty list" response is deliberately *not* matched,
because it is indistinguishable from a backend fault that happens to answer that way, and the
cost of being wrong is a blank wall in a shop.

---

## 16. How the app updates itself

Sideloaded screens are typically in places nobody visits. They have to update themselves.

Every activation and every schedule refresh carries the version the server expects and where to
download it. When that differs from what is running:

1. The new app file is downloaded quietly in the background. **Playback is never interrupted by
   the download.**
2. Before anything is offered for install, the downloaded file is checked: it must declare the
   same application identity **and** be signed with the same certificate as the running app.
   Without that check, anything able to change the download address or intercept the download
   could put a completely different application on every screen in the field.
3. A one-line release note is shown briefly — describing the build about to be installed, not
   the one currently running — and then the install proceeds on its own after a few seconds
   rather than waiting for a button press, because unattended screens are the norm.
4. The system installer opens. This final confirmation is unavoidable: an ordinary Android app
   cannot install silently without root or device-owner privileges.
5. If the TV has not yet been granted permission to install apps from this source, the app
   watches for the user granting it in settings, then **brings itself back to the front and
   carries on**, so the person does not have to find their own way back.

Play Store builds skip all of this entirely.

---

## 17. The journey in one page

1. The app is installed on the TV and opened.
2. The Birrung logo animation plays while the app checks whether this screen has been activated.
3. Not activated → the activation screen. The user types the code from the portal.
4. Any pending sign-out is delivered first, then the code is sent with the app version and the
   TV's time zone.
5. The server returns a session, a schedule, and a broker address. All of it is saved.
6. The signage player opens. It immediately plays whatever is already on disk.
7. In the background, it fetches any playlist contents it does not know about, then downloads
   and verifies every file the schedule needs — current session first.
8. Once a second, it works out which session applies right now and plays it: images for their
   duration, videos to the end, slides in order, web pages and YouTube live.
9. It stays current through live push, a thirty-second poll, reconnect refreshes and push
   notifications — and keeps playing through any outage, because everything is local.
10. It reports back: connection speed every fifteen minutes, storage health, and a confirmation
    whenever it finishes downloading new playlist content.
11. Pressing Back offers sign-out. Signing out clears the device and returns to step 3; the
    sign-out itself is queued and delivered even if the network is down at the time.
12. If the screen is deleted in the portal, it signs itself out automatically and returns to
    step 3.

---

## Glossary

| Term | Meaning |
|---|---|
| **Activation code** | The short code from the admin portal that ties one TV to one screen record. Entered once. |
| **Session** | Two meanings, unfortunately. (a) The screen's identity after activation. (b) One scheduled block of content with a time window. Context makes it clear. |
| **Schedule** | The whole list of scheduled blocks a screen has been given. |
| **Playlist** | A named, ordered collection of media built in the portal and referred to by a stable web address. |
| **Special / futured session** | A session that overrides the normal programme while it is running — a Christmas message, a promotion. |
| **Sync** | One pass of "work out what I need, download what is missing, delete what is not needed". |
| **Revocation** | The portal deleting a screen, which signs the TV out automatically. |
| **Sideload** | Installed outside the Play Store. These builds can update themselves. |
