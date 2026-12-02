package au.com.birrung.tv.signage.playlist;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Remembers the manifest behind each playlist URL.
 *
 * <p>This is what makes a playlist survive a restart with no internet. The schedule stored at
 * login only says "play the playlist at /play/fybjvut924v3"; the list of items inside it lives
 * behind a second request. Without a cache, a screen that reboots offline would know it is meant
 * to be playing a playlist but not what is in it -- and would show the offline screen even though
 * every item was already downloaded and sitting on disk.
 *
 * <p>So the manifest is written here as soon as it is fetched, and
 * {@link au.com.birrung.tv.signage.model.ContentSchedule} expands playlists from this cache
 * rather than from the network. The cache is consulted first and the network only refreshes it,
 * which means playback never waits on a request that may not succeed.
 *
 * <p>Entries are small (a few hundred bytes of JSON) and are keyed by the playlist URL, so a
 * playlist whose content is replaced server-side keeps the same key and is simply overwritten.
 */
public class PlaylistManifestStore implements PlaylistManifest.Source {

    private static final String PREFS = "playlist_manifests";

    private final SharedPreferences prefs;

    public PlaylistManifestStore(Context context) {
        this.prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String key(String playUrl) {
        return "m_" + Integer.toHexString(playUrl == null ? 0 : playUrl.hashCode());
    }

    /** The raw manifest body last stored for this playlist URL, or "" when none is held. */
    public String rawJson(String playUrl) {
        if (playUrl == null || playUrl.isEmpty()) return "";
        return prefs.getString(key(playUrl), "");
    }

    /** The parsed manifest for this playlist URL, or null when nothing usable is cached. */
    @Override
    public PlaylistManifest get(String playUrl) {
        String raw = rawJson(playUrl);
        if (raw.isEmpty()) return null;
        return PlaylistManifest.parse(raw);
    }

    public boolean has(String playUrl) {
        return !rawJson(playUrl).isEmpty();
    }

    /**
     * Stores a manifest body.
     *
     * @return true when this actually changed what was held, so the caller can tell whether the
     *         schedule needs rebuilding or whether the fetch merely confirmed what it already had.
     */
    public boolean put(String playUrl, String rawJson) {
        if (playUrl == null || playUrl.isEmpty()) return false;
        if (rawJson == null || rawJson.trim().isEmpty()) return false;

        String existing = rawJson(playUrl);
        if (existing.equals(rawJson)) return false;

        prefs.edit().putString(key(playUrl), rawJson).apply();
        return true;
    }
}
