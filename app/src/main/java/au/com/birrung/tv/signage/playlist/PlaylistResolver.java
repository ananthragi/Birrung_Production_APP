package au.com.birrung.tv.signage.playlist;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Fetches the manifest behind every playlist URL in a schedule and caches it locally.
 *
 * <p>Runs before a sync. The schedule says which playlists a screen should play, but not what is
 * inside them, so until the manifests are in hand there is nothing to download. Once they are
 * cached, {@link au.com.birrung.tv.signage.model.ContentSchedule} expands each playlist into
 * ordinary media items and the existing download / validate / play path handles them with no
 * special casing.
 *
 * <p>Failure is not treated as an error. A screen that is offline simply keeps the manifests it
 * already had, which is what lets a playlist keep playing through an outage. The callback reports
 * only whether anything CHANGED, so the caller can skip rebuilding the schedule when the fetch
 * merely confirmed what was already cached -- the common case on every reconnect.
 */
public class PlaylistResolver {

    private static final String TAG = "PlaylistResolver";

    public interface Callback {
        /**
         * @param changed true when at least one manifest was new or different, meaning the
         *                schedule should be re-parsed before syncing.
         */
        void onResolved(boolean changed);
    }

    /**
     * How long a playlist is trusted without re-asking, when the server has not said anything.
     *
     * <p>The backend announces playlist edits with "content_updated", and that is what normally
     * brings a change down. This interval is only the backstop for a message that never arrives
     * -- a reconnect at the wrong moment, a dropped notification -- so a screen cannot sit on
     * stale content indefinitely. It also keeps a download-retry loop from refetching every
     * manifest every fifteen seconds while a connection is poor.
     */
    private static final long RECHECK_INTERVAL_MS = 10 * 60_000L;

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build();

    private PlaylistResolver() { }

    /**
     * Resolves every playlist referenced by {@code scheduleJson}, then reports back on the main
     * thread. Always calls back exactly once, including when there is nothing to do or the
     * device is offline, so the caller can rely on it to continue the sync.
     */
    public static void resolve(final Context context, final String scheduleJson,
                               final boolean force, final Callback cb) {
        final Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            boolean changed = false;
            try {
                Set<String> urls = playlistUrlsIn(scheduleJson);
                if (!urls.isEmpty()) {
                    PlaylistManifestStore store = new PlaylistManifestStore(app);
                    long now = System.currentTimeMillis();
                    for (String url : urls) {
                        // A playlist keeps its URL when its contents are edited, so the schedule
                        // alone can never reveal that an item was added, removed, reordered or
                        // retimed. "content_updated" is the server saying so, and it is always
                        // acted on. Without it, re-ask only occasionally -- and always when the
                        // playlist has never been fetched, or nothing could play at all.
                        boolean mustAsk = force
                                || !store.has(url)
                                || now - store.lastCheckedAt(url) >= RECHECK_INTERVAL_MS;
                        if (!mustAsk) continue;

                        boolean updated = fetchInto(store, url);
                        store.markChecked(url, now);
                        if (updated) changed = true;
                    }
                }
            } catch (Throwable t) {
                // A resolver failure must never stop a sync: the screen falls back to whatever
                // manifests it already holds, which is exactly the offline behaviour.
                Log.e(TAG, "Playlist resolve failed safely", t);
            }
            final boolean result = changed;
            MAIN.post(() -> cb.onResolved(result));
        });
    }

    /**
     * Downloads one manifest and stores it.
     *
     * @return true when the stored manifest changed as a result.
     */
    private static boolean fetchInto(PlaylistManifestStore store, String playUrl) {
        String url = PlaylistManifest.manifestUrl(playUrl);
        try (Response response = CLIENT.newCall(new Request.Builder().url(url).build()).execute()) {
            if (!response.isSuccessful() || response.body() == null) {
                Log.e(TAG, "Manifest fetch failed (" + response.code() + "): " + url);
                return false;
            }
            String body = response.body().string();

            // Only store something that actually parses as a manifest. The endpoint answers 200
            // with an HTML page when "json=1" is missing or the code is unknown, and caching that
            // would replace a good playlist with one that can never expand.
            PlaylistManifest parsed = PlaylistManifest.parse(body);
            if (parsed == null) {
                Log.e(TAG, "Manifest response was not a manifest: " + url);
                return false;
            }

            boolean changed = store.put(playUrl, body);
            Log.e(TAG, "Manifest " + (changed ? "updated" : "unchanged") + " (" + parsed.items.size()
                    + " item(s), version " + parsed.version + "): " + playUrl);
            return changed;
        } catch (Exception e) {
            // Offline, DNS failure, timeout: keep what we have.
            Log.e(TAG, "Manifest unreachable, keeping cached copy: " + url + " (" + e + ")");
            return false;
        }
    }

    /**
     * Every distinct playlist URL mentioned in a schedule document.
     *
     * <p>Reads the raw JSON rather than a parsed schedule on purpose: a playlist with no cached
     * manifest yet expands to no media items, so by the time the schedule is parsed the URL that
     * needs fetching has already been dropped. The raw document always still has it.
     */
    private static Set<String> playlistUrlsIn(String scheduleJson) {
        Set<String> urls = new LinkedHashSet<>();
        try {
            String trimmed = scheduleJson == null ? "" : scheduleJson.trim();
            if (trimmed.startsWith("[")) {
                collect(new JSONArray(trimmed), urls);
            } else if (trimmed.startsWith("{")) {
                JSONObject root = new JSONObject(trimmed);
                collect(root.optJSONArray("data"), urls);
                collect(root.optJSONArray("futured_sessions"), urls);
                collect(root.optJSONArray("playlists"), urls);
            }
        } catch (Exception e) {
            Log.e(TAG, "Could not scan schedule for playlists", e);
        }
        return urls;
    }

    private static void collect(JSONArray arr, Set<String> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            String url = o.optString("url", "");
            if (PlaylistManifest.isPlaylistUrl(url)) out.add(url);
        }
    }
}
