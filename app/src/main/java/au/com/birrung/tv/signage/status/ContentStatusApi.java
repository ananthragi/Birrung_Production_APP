package au.com.birrung.tv.signage.status;

import android.util.Log;

import java.util.concurrent.TimeUnit;

import okhttp3.FormBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Tells the backend that this screen now holds its playlist content locally.
 *
 * <p>The admin panel can change what is inside a playlist without the playlist's own URL ever
 * changing, so the server has no way of knowing whether a given screen has caught up. It
 * announces an edit with "content_updated"; this is the other half of that exchange -- the
 * screen confirming, once every item is on disk and would survive a power cut, that it is
 * showing the new content.
 *
 * <p>Lives beside {@link StatusApi} because the backend answers both in the same shape, and
 * reading that reply correctly is the subtle part: a failure also arrives as HTTP 200.
 */
public final class ContentStatusApi {

    private static final String TAG = "ContentStatusApi";

    // Single slash: BASE_URL already ends with one.
    private static final String ENDPOINT =
            au.com.birrung.tv.BuildConfig.BASE_URL + "update-status";

    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build();

    private ContentStatusApi() { }

    /**
     * Reports that content is ready. Blocking: callers run it off the main thread.
     *
     * @return true only when the server positively confirmed it. Anything else -- offline, a
     *         timeout, an error body, an unparseable reply -- is false, which leaves the screen
     *         to report again after the next sync rather than recording a confirmation that
     *         never happened.
     */
    public static boolean report(String sessionId) {
        if (sessionId == null || sessionId.trim().isEmpty()) {
            Log.e(TAG, "No sessionId; nothing to report");
            return false;
        }
        Request request = new Request.Builder()
                .url(ENDPOINT)
                .post(new FormBody.Builder()
                        .add("sessionId", sessionId.trim())
                        .build())
                .build();

        try (Response response = CLIENT.newCall(request).execute()) {
            ResponseBody rb = response.body();
            String body = rb == null ? "" : rb.string();
            boolean ok = StatusApi.isSuccessBody(body);
            Log.e(TAG, "sessionId=" + sessionId + " -> HTTP " + response.code()
                    + " ok=" + ok + " body=" + body);
            return ok;
        } catch (Throwable t) {
            Log.e(TAG, "Could not report content status: " + t);
            return false;
        }
    }
}
