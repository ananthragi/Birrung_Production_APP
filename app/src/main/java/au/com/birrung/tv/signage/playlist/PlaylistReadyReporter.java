package au.com.birrung.tv.signage.playlist;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import au.com.birrung.tv.signage.model.ContentSchedule;
import au.com.birrung.tv.signage.model.MediaFile;
import au.com.birrung.tv.signage.status.ContentStatusApi;
import au.com.birrung.tv.signage.storage.LocalStorageManager;

/**
 * Reports to the backend, once a sync settles, that every item behind this screen's playlist
 * URLs is now on local storage.
 *
 * <p>Called after each sync completes. Nearly every call does nothing: it returns before
 * touching the network unless the content set has actually changed since the server last
 * confirmed one, so a screen sitting on settled content is silent no matter how often it syncs.
 *
 * <p>A failed report is simply not recorded, so the next completed sync tries again. That is
 * what makes a screen which finished downloading while offline report as soon as it is back,
 * with no retry timer of its own.
 */
public final class PlaylistReadyReporter {

    private static final String TAG = "PlaylistReady";

    private static final String PREFS = "playlist_ready";
    private static final String KEY_CONFIRMED = "confirmed_fingerprint";
    private static final String KEY_LAST_TRY = "last_attempt_at";

    /**
     * Shortest gap between two attempts at the same content set. Only a failing report can
     * repeat at all -- a confirmed one is recorded and never sent again -- so this exists to
     * keep the download-retry loop, which syncs on a backoff while items are missing, from
     * turning into a request every few seconds the moment the last item lands.
     */
    private static final long MIN_RETRY_GAP_MS = 60_000L;

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private PlaylistReadyReporter() { }

    public static void reportIfReady(final Context context, final String sessionId,
                                     ContentSchedule schedule, LocalStorageManager storage) {
        reportIfReady(context, sessionId, schedule, storage, false);
    }

    /**
     * @param serverAnnounced the schedule carried "content_updated", so the server is waiting
     *                        for confirmation and will not lower the flag until it arrives.
     */
    public static void reportIfReady(final Context context, final String sessionId,
                                     ContentSchedule schedule, LocalStorageManager storage,
                                     boolean serverAnnounced) {
        if (context == null || schedule == null || storage == null) return;

        List<MediaFile> items = schedule.playlistBackedFiles();
        if (items.isEmpty()) return;                 // no playlists on this screen

        // "Ready" means ready offline, so every item has to be a real file on disk. An item
        // being streamed because storage ran short is not ready, and neither is one still
        // downloading.
        List<String> names = new ArrayList<>();
        int missing = 0;
        for (MediaFile f : items) {
            if (f.url == null || f.url.isEmpty()) continue;
            // Every item identifies the content set, including ones that are streamed.
            names.add(f.localFileName());
            // A YouTube link, a raw deck or a nested playlist URL is never written to disk --
            // the sync loop skips all three. Waiting for one to appear locally would leave the
            // screen unable to report for as long as the item is in the playlist, so judge
            // readiness only on the items that are actually downloaded.
            if (f.isWeb() || f.isPpt() || f.isPlaylist()) continue;
            if (!storage.isDownloaded(f)) missing++;
        }
        if (names.isEmpty()) return;

        // Tied to the screen, not just the content: this file outlives a sign-out, so a device
        // re-activated as another screen must not inherit the previous one's confirmation.
        final String mark = PlaylistReadiness.mark(sessionId, PlaylistReadiness.fingerprint(names));
        final SharedPreferences prefs =
                context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String confirmed = prefs.getString(KEY_CONFIRMED, "");

        if (!PlaylistReadiness.shouldReport(mark, confirmed, missing == 0, serverAnnounced)) {
            if (missing > 0) {
                Log.e(TAG, "Not reporting yet: " + missing + " of " + names.size()
                        + " playlist item(s) still missing");
            }
            return;
        }

        long now = System.currentTimeMillis();
        long lastTry = prefs.getLong(KEY_LAST_TRY, 0L);
        if (now - lastTry < MIN_RETRY_GAP_MS) return;
        prefs.edit().putLong(KEY_LAST_TRY, now).apply();

        Log.e(TAG, "All " + names.size() + " playlist item(s) local -> telling the backend"
                + (serverAnnounced ? " (server asked)" : ""));
        EXECUTOR.execute(() -> {
            if (!ContentStatusApi.report(sessionId)) {
                // Left unrecorded on purpose: the next completed sync reports again.
                Log.e(TAG, "Report failed; will try again after the next sync");
                return;
            }
            prefs.edit().putString(KEY_CONFIRMED, mark).apply();
            Log.e(TAG, "Backend confirmed content status for " + mark);
        });
    }
}
