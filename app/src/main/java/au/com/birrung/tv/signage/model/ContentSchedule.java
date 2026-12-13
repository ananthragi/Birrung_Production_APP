package au.com.birrung.tv.signage.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * The full content assigned to a screen. Parses the NEW backend contract
 * (see BACKEND_REQUIREMENTS.md) and also gracefully adapts the CURRENT legacy
 * "data" slot array, so this module works before and after the backend upgrade.
 */
public class ContentSchedule {

    public final String companyName;
    public final String timezone;
    public final String mqttUrl;
    public final List<Playlist> playlists;

    public ContentSchedule(String companyName, String timezone, String mqttUrl, List<Playlist> playlists) {
        this.companyName = companyName;
        this.timezone = timezone;
        this.mqttUrl = mqttUrl;
        this.playlists = playlists;
    }

    /**
     * Active playlist for the current time.
     * A SPECIFIC timed session (e.g. Breakfast/Lunch/Dinner) ALWAYS wins over a full-day /
     * "forever" slot when both are active — this is what makes sessions actually switch
     * instead of the full-day slot always taking over.
     * Order: active timed session → active full-day slot → explicit default → first → null.
     */
    public Playlist getActivePlaylist() {
        return getActivePlaylistAt(Playlist.nowSeconds(), Playlist.today(), Playlist.yesterday());
    }

    /**
     * The same selection against a stated moment rather than the device clock.
     *
     * @param now   seconds since midnight
     * @param today "yyyy-MM-dd"
     */
    public Playlist getActivePlaylistAt(int now, String today) {
        return getActivePlaylistAt(now, today, Playlist.dayBefore(today));
    }

    /**
     * Selection at a stated moment, with the previous day supplied so that a session running
     * past midnight is judged against the date it started on.
     *
     * <p>Order, most specific first:
     * <ol>
     *   <li>a futured session -- it replaces the day's normal programme while it is on;</li>
     *   <li>a timed session confined to dates or weekdays;</li>
     *   <li>an undated timed session;</li>
     *   <li>a full-day session confined to dates or weekdays;</li>
     *   <li>an undated full-day ("forever") session;</li>
     *   <li>an explicit default, if the backend marks one.</li>
     * </ol>
     *
     * <p>The timed-beats-full-day rule is what makes sessions actually switch instead of the
     * forever slot always winning, and it is unchanged. Dates and weekdays add a second axis
     * underneath it: between two sessions that are otherwise equally specific, the one confined
     * to particular dates, or to the weekdays the operator ticked, was configured for today
     * deliberately, so it wins.
     */
    public Playlist getActivePlaylistAt(int now, String today, String yesterday) {
        Playlist futured = null;         // a futured session, active right now
        Playlist datedTimed = null;      // a timed session confined to dates or weekdays
        Playlist undatedTimed = null;    // a timed session that runs every day
        Playlist datedFullDay = null;    // an all-day session confined to dates or weekdays
        Playlist undatedFullDay = null;  // an all-day session that runs every day
        Playlist def = null;             // an explicit default, if the backend marks one

        for (Playlist p : playlists) {
            if (p.isDefault) { if (def == null) def = p; continue; }
            // A session confined to dates or to particular weekdays only exists on those days;
            // on every other day it is invisible and the rest of the schedule runs untouched.
            if (!p.appliesNow(today, yesterday, now)) continue;

            if (p.isFutured()) {
                if (futured == null) futured = p;
            } else if (p.isFullDay()) {
                if (p.isRestricted()) { if (datedFullDay == null) datedFullDay = p; }
                else if (undatedFullDay == null) undatedFullDay = p;
            } else {
                if (p.isRestricted()) { if (datedTimed == null) datedTimed = p; }
                else if (undatedTimed == null) undatedTimed = p;
            }
        }

        // Outside a futured session's own hours nothing is held back, so once its window ends
        // the regular sessions resume by themselves with no switch-back step.
        if (futured != null) return futured;
        if (datedTimed != null) return datedTimed;
        if (undatedTimed != null) return undatedTimed;
        if (datedFullDay != null) return datedFullDay;
        if (undatedFullDay != null) return undatedFullDay;
        if (def != null) return def;
        // Outside every configured session (and no full-day/default) -> nothing should play.
        // The caller shows the "No content configured at this time" screen.
        return null;
    }

    /** True when the schedule has content but NONE is scheduled for the current time. */
    public boolean isOutsideSession() {
        return !playlists.isEmpty() && getActivePlaylist() == null;
    }

    /**
     * Every media item that came from a backend playlist URL.
     *
     * <p>The screen tells the backend when playlist content is fully downloaded, so this is the
     * set that question is about. Items written directly into the schedule are covered by the
     * ordinary storage report instead.
     */
    public List<MediaFile> playlistBackedFiles() {
        List<MediaFile> out = new ArrayList<>();
        for (Playlist p : playlists) {
            if (p.isPlaylistBacked()) out.addAll(p.files);
        }
        return out;
    }

    public List<MediaFile> allFiles() {
        List<MediaFile> all = new ArrayList<>();
        for (Playlist p : playlists) all.addAll(p.files);
        return all;
    }

    /** A remote URL from the active playlist, used to measure real internet throughput. */
    public String getActiveContentUrl() {
        Playlist p = getActivePlaylist();
        if (p != null && !p.files.isEmpty()) return p.files.get(0).url;
        return null;
    }

    public static ContentSchedule parse(String json, String fallbackCompany, String fallbackMqtt) {
        return parse(json, fallbackCompany, fallbackMqtt, null);
    }

    /**
     * Parses a schedule, expanding any backend playlist ("/play/...") into its individual items
     * using manifests already held in {@code store}.
     *
     * <p>Expansion reads only the local cache and never the network, so this stays synchronous
     * and works with no connection -- a screen that reboots offline rebuilds exactly the playlist
     * it was playing before. Fetching manifests is {@link
     * au.com.birrung.tv.signage.playlist.PlaylistResolver}'s job and happens before a sync.
     *
     * @param store source of cached playlist manifests; null expands no playlists
     */
    public static ContentSchedule parse(String json, String fallbackCompany, String fallbackMqtt,
                                        au.com.birrung.tv.signage.playlist.PlaylistManifest.Source store) {
        List<Playlist> playlists = new ArrayList<>();
        String company = fallbackCompany;
        String tz = "";
        String mqtt = fallbackMqtt;

        try {
            String trimmed = json == null ? "" : json.trim();

            if (trimmed.startsWith("{")) {
                // New contract: { companyName, timezone, mqttUrl, playlists:[...] }
                JSONObject root = new JSONObject(trimmed);
                company = root.optString("companyName", fallbackCompany);
                tz = root.optString("timezone", "");
                mqtt = root.optString("mqttUrl", root.optString("MQTT_URL", fallbackMqtt));

                JSONArray pls = root.optJSONArray("playlists");
                if (pls != null) {
                    for (int i = 0; i < pls.length(); i++) {
                        JSONObject p = pls.optJSONObject(i);
                        if (p != null) playlists.add(Playlist.fromJson(p));
                    }
                } else {
                    JSONArray data = root.optJSONArray("data");
                    if (data != null) playlists.addAll(adaptLegacySlots(data, store, "slot", false));
                }

                // Special one-off sessions pinned to calendar dates. They are ordinary playlists
                // carrying a date range, so everything downstream -- downloading, validating,
                // offline fallback -- treats them like any other session with no special casing.
                JSONArray special = root.optJSONArray("futured_sessions");
                if (special != null) playlists.addAll(adaptLegacySlots(special, store, "special", true));
            } else if (trimmed.startsWith("[")) {
                // Legacy contract: [ { type, url, startTime, endTime }, ... ]
                playlists.addAll(adaptLegacySlots(new JSONArray(trimmed), store, "slot", false));
            }
        } catch (Exception e) {
            e.printStackTrace();
        }

        return new ContentSchedule(company, tz, mqtt, playlists);
    }

    /** Turn each legacy time slot into a playlist so it still plays locally. */
    private static List<Playlist> adaptLegacySlots(
            JSONArray data,
            au.com.birrung.tv.signage.playlist.PlaylistManifest.Source store,
            String idPrefix,
            boolean futured) {
        List<Playlist> out = new ArrayList<>();
        for (int i = 0; i < data.length(); i++) {
            JSONObject s = data.optJSONObject(i);
            if (s == null) continue;

            String slotId = idPrefix + i;
            String fromDate = s.optString("fromDate", "");
            String toDate = s.optString("toDate", "");
            // "Plays on" -- the weekdays the operator ticked in the portal. Absent on sessions
            // configured before that feature existed, which parse to "every day".
            int weekDays = WeekDays.parse(s);

            // A backend playlist: one URL standing for an ordered set of items. Expanded here
            // into ordinary media items so everything downstream -- downloading, validating,
            // storage accounting, offline fallback, playback -- needs no knowledge of playlists.
            if (au.com.birrung.tv.signage.playlist.PlaylistManifest.isPlaylistUrl(
                    s.optString("url", ""))) {
                List<MediaFile> items = expandPlaylist(s, store);
                // No manifest cached yet. Drop the session rather than inventing a file: the
                // resolver fetches the manifest before the next sync and the session reappears
                // fully formed. Keeping a placeholder here would hand the downloader an HTML
                // page to save as a .jpg.
                if (items.isEmpty()) continue;
                out.add(new Playlist(
                        slotId, slotId, "", false,
                        s.optString("startTime", "00:00"),
                        s.optString("endTime", "24:00"),
                        items, fromDate, toDate, futured, s.optString("url", ""), weekDays));
                continue;
            }

            // A PowerPoint slot carries no renderable file of its own: the backend has already
            // converted the deck into one PNG per slide under "pptData". Expand those into
            // ordinary image items so the existing download, caching, offline and playback
            // path handles them with no special casing further down.
            if (isPptSlot(s)) {
                // Ordinary slots keep the historic "ppt<i>_s<n>" ids so slides already on disk
                // stay addressable after this upgrade and are not fetched a second time.
                String pptBase = "slot".equals(idPrefix) ? ("ppt" + i) : ("ppt" + idPrefix + i);
                List<MediaFile> slides = expandPptSlides(s, pptBase);
                // No slides means nothing we can show. Skip the slot rather than trying to
                // download the .ppt itself, which the player cannot render.
                if (slides.isEmpty()) continue;
                out.add(new Playlist(
                        slotId, slotId, "", false,
                        s.optString("startTime", "00:00"),
                        s.optString("endTime", "24:00"),
                        slides, fromDate, toDate, futured, "", weekDays));
                continue;
            }

            JSONObject f = new JSONObject();
            try {
                f.put("id", slotId);
                f.put("type", s.optString("type", ""));
                f.put("url", s.optString("url", ""));
                f.put("order", 1);
                // Carry the backend's fileSize through so the app can verify a download is complete
                // (reject/resume truncated files) and pre-check storage before downloading.
                f.put("fileSize", s.optLong("fileSize", 0));
                // Version/checksum if the backend provides it (changes the local filename → re-download).
                f.put("version", s.optString("version", s.optString("checksum", "")));
            } catch (Exception ignored) { }

            List<MediaFile> files = new ArrayList<>();
            files.add(MediaFile.fromJson(f));

            out.add(new Playlist(
                    slotId, slotId, "", false,
                    s.optString("startTime", "00:00"),
                    s.optString("endTime", "24:00"),
                    files, fromDate, toDate, futured, "", weekDays));
        }
        return out;
    }

    /**
     * Turns a playlist slot into one media item per entry in its cached manifest.
     *
     * <p>Item ids are built from the PLAYLIST URL and the ITEM URL -- never from either one's
     * position. Two separate things depend on this.
     *
     * <p>The backend routinely points several sessions at the same playlist; the sample schedule
     * uses one playlist for its 9am, 12pm and 4pm sessions. Deriving ids from the slot index
     * would give the same file three different local names, so it would be downloaded three
     * times and occupy three times the storage budget.
     *
     * <p>Within a playlist, an id taken from the item's position would change for every item
     * after one that was inserted or removed. Adding a single item near the front of a long
     * playlist would then rename -- and so re-download -- everything following it, on every
     * screen, for content already sitting on disk. Keying on the item URL means an edit costs
     * exactly the items that actually changed. Playback order still follows the manifest, which
     * is carried separately in "order".
     */
    private static List<MediaFile> expandPlaylist(
            JSONObject slot,
            au.com.birrung.tv.signage.playlist.PlaylistManifest.Source store) {
        List<MediaFile> items = new ArrayList<>();
        if (store == null) return items;

        String playUrl = slot.optString("url", "");
        au.com.birrung.tv.signage.playlist.PlaylistManifest manifest = store.get(playUrl);
        if (manifest == null || manifest.isEmpty()) return items;

        String base = "pl" + Integer.toHexString(playUrl.hashCode());
        int order = 0;
        for (au.com.birrung.tv.signage.playlist.PlaylistManifest.Item it : manifest.items) {
            if (it.url == null || it.url.isEmpty()) continue;
            order++;

            // Per-item duration, falling back to the playlist's own default and then to
            // MediaFile's. Only images honour it; a video always plays to its natural end.
            int dur = it.durationSec > 0 ? it.durationSec : manifest.defaultSlideSec;

            JSONObject f = new JSONObject();
            try {
                f.put("id", base + "_" + Integer.toHexString(it.url.hashCode()));
                f.put("type", it.kind);
                f.put("url", it.url);
                f.put("order", order);
                // The manifest states no byte size, so downloads are verified by decoding the
                // file rather than by comparing lengths (MediaValidator already handles this).
                f.put("fileSize", 0);
                f.put("imageDuration", dur);
                // No "version": localFileName() already fingerprints the item URL, and this
                // backend gives each uploaded item a unique timestamped filename, so replacing
                // an item changes its URL and therefore its local name on its own.
            } catch (Exception ignored) { }
            items.add(MediaFile.fromJson(f));
        }
        return items;
    }

    /**
     * Builds the document stored in "schedule_json".
     *
     * <p>Schedules used to be saved as the bare "data" array. Special sessions arrive in a
     * second array, so the stored form is now an object holding both. {@link #parse} reads
     * either, which means a screen upgrading from an older build keeps playing from the array
     * it already has until its next refresh replaces it.
     */
    public static String bundle(String dataArrayJson, JSONArray futuredSessions) {
        try {
            String data = dataArrayJson == null ? "" : dataArrayJson.trim();
            JSONObject root = new JSONObject();
            root.put("data", new JSONArray(data.startsWith("[") ? data : "[]"));
            if (futuredSessions != null) root.put("futured_sessions", futuredSessions);
            return root.toString();
        } catch (Exception e) {
            return dataArrayJson == null ? "[]" : dataArrayJson;
        }
    }

    /**
     * The "data" array of a stored schedule, whichever form it was saved in.
     *
     * <p>{@link #preservePptSlides} compares against the previously stored schedule and ignores
     * anything that is not an array. Once schedules are stored as objects it would therefore
     * silently stop preserving slides and blank decks on every refresh, so callers unwrap the
     * array with this first.
     */
    public static String storedDataArray(String storedJson) {
        try {
            String t = storedJson == null ? "" : storedJson.trim();
            if (t.startsWith("[")) return t;
            if (t.startsWith("{")) {
                JSONArray data = new JSONObject(t).optJSONArray("data");
                if (data != null) return data.toString();
            }
        } catch (Exception ignored) { }
        return "[]";
    }

    /**
     * The special sessions held in a stored schedule, or null when it has none.
     *
     * <p>Used to carry special sessions across a refresh whose response does not mention them.
     * A missing key means the endpoint did not speak about special sessions, not that the
     * screen should forget the ones it was given at login -- taking it literally would quietly
     * cancel a Christmas message days before it was due to appear. An explicitly empty array
     * still clears them, so the backend can genuinely remove one.
     */
    public static JSONArray storedFuturedSessions(String storedJson) {
        try {
            String t = storedJson == null ? "" : storedJson.trim();
            if (t.startsWith("{")) return new JSONObject(t).optJSONArray("futured_sessions");
        } catch (Exception ignored) { }
        return null;
    }

    /**
     * Carries pre-rendered PPT slides across a schedule refresh.
     *
     * The login endpoint returns a deck as type "ppt" WITH its "pptData" slides, but the
     * refresh endpoint currently returns the same deck as type "unknown format" with no
     * slides at all. Taking that at face value would replace a working deck with nothing and
     * blank the screen. So when a refreshed slot points at a deck we already hold slides for,
     * those slides are kept.
     *
     * Matching is on the exact deck URL, so a genuinely new or replaced deck (the filename
     * carries a timestamp) never inherits the old slides.
     *
     * @return the incoming array as a string, with slides restored where applicable
     */
    public static String preservePptSlides(JSONArray incoming, String previousJson) {
        try {
            if (incoming == null) return "[]";
            String prev = previousJson == null ? "" : previousJson.trim();
            if (!prev.startsWith("[")) return incoming.toString();

            JSONArray old = new JSONArray(prev);
            java.util.HashMap<String, JSONArray> known = new java.util.HashMap<>();
            for (int i = 0; i < old.length(); i++) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                JSONArray slides = o.optJSONArray("pptData");
                String url = o.optString("url", "");
                if (slides != null && slides.length() > 0 && !url.isEmpty()) known.put(url, slides);
            }
            if (known.isEmpty()) return incoming.toString();

            for (int i = 0; i < incoming.length(); i++) {
                JSONObject n = incoming.optJSONObject(i);
                if (n == null) continue;
                if (n.optJSONArray("pptData") != null) continue;          // already has slides
                JSONArray slides = known.get(n.optString("url", ""));
                if (slides == null) continue;                              // different deck
                if (!isPptSlot(n)) continue;                               // not a deck at all
                n.put("pptData", slides);
            }
            return incoming.toString();
        } catch (Exception e) {
            return incoming == null ? "[]" : incoming.toString();
        }
    }

    /**
     * A PowerPoint slot, by any of the ways the backend can express it: the pre-rendered slide
     * array, a ppt/pptx type, or a deck URL. Matching only type=="ppt" missed real .pptx decks,
     * which then fell through to the normal file path and were handed to the image loader.
     */
    private static boolean isPptSlot(JSONObject s) {
        if (s.optJSONArray("pptData") != null) return true;
        String t = s.optString("type", "");
        if ("ppt".equalsIgnoreCase(t) || "pptx".equalsIgnoreCase(t)) return true;
        String u = s.optString("url", "").toLowerCase();
        int q = u.indexOf('?');
        if (q >= 0) u = u.substring(0, q);
        return u.endsWith(".ppt") || u.endsWith(".pptx");
    }

    /**
     * Turns the backend's "pptData" array into one image item per slide, ordered by slide
     * number and each showing for its own "duration" seconds.
     */
    private static List<MediaFile> expandPptSlides(JSONObject slot, String idBase) {
        List<MediaFile> slides = new ArrayList<>();
        JSONArray arr = slot.optJSONArray("pptData");
        if (arr == null) return slides;

        for (int j = 0; j < arr.length(); j++) {
            JSONObject sl = arr.optJSONObject(j);
            if (sl == null) continue;
            String url = sl.optString("url", "");
            if (url.isEmpty()) continue;

            int slideNo = sl.optInt("slide", j + 1);
            JSONObject f = new JSONObject();
            try {
                // Slide URLs live under a per-deck hash directory, so replacing the deck
                // produces new URLs -> new ids -> new local filenames -> automatic
                // re-download, with the old slides evicted as unreferenced.
                f.put("id", idBase + "_s" + slideNo);
                f.put("type", "image");   // every slide is a pre-rendered PNG
                f.put("url", url);
                f.put("fileSize", sl.optLong("fileSize", 0));
                f.put("order", slideNo);
                f.put("imageDuration", sl.optInt("duration", 0));  // 0 -> MediaFile's default
                // Deliberately NO "version": the local filename is built from id + version, and
                // the two endpoints do not agree on the slot's version field (the login payload
                // carries "1.0", the refresh payload carries none). That made the SAME slide map
                // to two different filenames -- ppt0_s2_<hash>_1.0.png and ppt0_s2_<hash>_v0.png --
                // so content downloaded under one name was invisible under the other, the player
                // had nothing to show, and each sync evicted what the previous one had fetched.
                // The id above already encodes the slide URL, which contains the per-deck content
                // hash, so it is a complete version marker on its own.
            } catch (Exception ignored) { }
            slides.add(MediaFile.fromJson(f));
        }

        // Play in slide order regardless of the order the array arrives in.
        Collections.sort(slides, new Comparator<MediaFile>() {
            @Override public int compare(MediaFile a, MediaFile b) {
                return Integer.compare(a.order, b.order);
            }
        });
        return slides;
    }
}
