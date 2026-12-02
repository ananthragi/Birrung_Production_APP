package au.com.birrung.tv.signage.playlist;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The contents of a backend playlist, as served by a "/play/&lt;code&gt;" URL.
 *
 * <p>A playlist URL is not a media file. Opened in a browser it serves a self-contained HTML
 * player page; opened with {@code ?json=1} it serves the manifest this class parses:
 *
 * <pre>
 * {
 *   "name":    "Ananth",
 *   "version": "2026-12-01 01:39:41",
 *   "slide":   10,
 *   "gap":     false,
 *   "items": [
 *     { "kind":"image", "url":"https://.../pl15_...png", "dur":10, "name":"..." },
 *     { "kind":"video", "url":"https://.../pl15_...mp4", "dur":9,  "name":"..." }
 *   ]
 * }
 * </pre>
 *
 * <p>The app deliberately uses the JSON form rather than loading the HTML page in a WebView.
 * The HTML page streams from the server, which would mean a screen shows nothing after an
 * offline restart -- the opposite of how every other content type in this app behaves. Taking
 * the manifest instead lets each item be downloaded, validated and played by the existing
 * engine, so a playlist survives a power cut exactly like a single image or video does.
 */
public class PlaylistManifest {

    /**
     * Where expanded playlist contents are looked up.
     *
     * <p>Kept as an interface so schedule parsing depends on "something that can hand me a
     * manifest" rather than on Android storage. {@link PlaylistManifestStore} is the real
     * implementation; tests supply their own.
     */
    public interface Source {
        /** The manifest for this playlist URL, or null when none is held. */
        PlaylistManifest get(String playUrl);
    }

    /** One entry in a playlist. */
    public static class Item {
        public final String kind;      // "image" | "video"
        public final String url;       // direct, downloadable media url
        public final String name;      // backend label; diagnostics only
        public final int durationSec;  // how long to show it; <= 0 means "use the playlist default"

        public Item(String kind, String url, String name, int durationSec) {
            this.kind = kind == null ? "" : kind;
            this.url = url == null ? "" : url;
            this.name = name == null ? "" : name;
            this.durationSec = durationSec;
        }
    }

    public final String name;
    public final String version;
    public final int defaultSlideSec;
    public final List<Item> items;

    public PlaylistManifest(String name, String version, int defaultSlideSec, List<Item> items) {
        this.name = name == null ? "" : name;
        this.version = version == null ? "" : version;
        this.defaultSlideSec = defaultSlideSec;
        this.items = items == null ? new ArrayList<>() : items;
    }

    public boolean isEmpty() {
        return items.isEmpty();
    }

    /**
     * True when {@code url} points at a playlist rather than at a media file.
     *
     * <p>Matching is on the URL path, NOT on the slot's "type" field, because the backend does
     * not describe these consistently: the same playlist arrives as {@code "type":"image"} in a
     * regular session and as {@code "type":"url"} in a special session. Trusting "type" would
     * download the HTML page and save it as a .jpg in the first case, and render it in a WebView
     * in the second. The "/play/" path segment is the one dependable signal.
     */
    public static boolean isPlaylistUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String u = url.toLowerCase();
        int q = u.indexOf('?');
        if (q >= 0) u = u.substring(0, q);
        return u.contains("/play/");
    }

    /** The JSON form of a playlist URL: the same address with {@code json=1} added. */
    public static String manifestUrl(String playUrl) {
        if (playUrl == null || playUrl.isEmpty()) return "";
        if (playUrl.contains("json=1")) return playUrl;
        return playUrl + (playUrl.indexOf('?') >= 0 ? "&" : "?") + "json=1";
    }

    /**
     * Parses a manifest document. Returns null when the body is not a usable manifest, so the
     * caller can tell "fetched nothing" apart from "fetched an empty playlist".
     *
     * <p>The endpoint answers with {@code Content-Type: text/html} even for the JSON form, so
     * the content type is never consulted -- only the body's own shape.
     */
    public static PlaylistManifest parse(String json) {
        try {
            String trimmed = json == null ? "" : json.trim();
            if (!trimmed.startsWith("{")) return null;

            JSONObject root = new JSONObject(trimmed);
            JSONArray arr = root.optJSONArray("items");
            if (arr == null) return null;

            List<Item> items = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String url = o.optString("url", "");
                if (url.isEmpty()) continue;
                items.add(new Item(
                        o.optString("kind", ""),
                        url,
                        o.optString("name", ""),
                        o.optInt("dur", 0)));
            }

            return new PlaylistManifest(
                    root.optString("name", ""),
                    root.optString("version", ""),
                    root.optInt("slide", 0),
                    items);
        } catch (Exception e) {
            return null;
        }
    }
}
