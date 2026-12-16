package au.com.birrung.tv.signage.status;

import android.util.Log;

import java.util.concurrent.TimeUnit;

import okhttp3.FormBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Tells the backend what this screen's internet connection is actually managing.
 *
 * <p>The operator panel has no other way of knowing: a screen that is online enough to fetch
 * its playlist may still be on a link too slow to stream, and the only place that can measure
 * that is the screen itself. The backend asked to be told every fifteen minutes; the timing
 * lives in {@link au.com.birrung.tv.signage.net.NetworkReporter}, and this class is only the
 * one call.
 *
 * <p>Lives beside {@link StatusApi} because the backend answers it in the same shape, and
 * reading that reply correctly is the subtle part: a failure also arrives as HTTP 200.
 */
public final class NetworkStatusApi {

    private static final String TAG = "NetworkStatusApi";

    // Single slash: BASE_URL already ends with one.
    private static final String ENDPOINT =
            au.com.birrung.tv.BuildConfig.BASE_URL + "networkUpdate";

    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build();

    private NetworkStatusApi() { }

    /**
     * Reports one measurement. Blocking: callers run it off the main thread.
     *
     * <p>Nothing in the app depends on the outcome -- this is telemetry for the operator panel.
     * A failed report is logged and dropped rather than queued, because a stale speed reading
     * is worth nothing: the next one is fifteen minutes away and will be the current truth.
     *
     * @param downloadSpeed already formatted, e.g. "47.3 Mbps" -- see
     *                      {@link au.com.birrung.tv.signage.net.NetworkSpeedMonitor#apiValue(double)}
     * @return true only when the server positively confirmed it
     */
    public static boolean report(String sessionId, String downloadSpeed, String uploadSpeed) {
        if (sessionId == null || sessionId.trim().isEmpty()) {
            Log.e(TAG, "No sessionId; nothing to report against");
            return false;
        }
        Request request = new Request.Builder()
                .url(ENDPOINT)
                .post(new FormBody.Builder()
                        .add("sessionId", sessionId.trim())
                        .add("download_speed", downloadSpeed == null ? "" : downloadSpeed)
                        .add("upload_speed", uploadSpeed == null ? "" : uploadSpeed)
                        .build())
                .build();

        try (Response response = CLIENT.newCall(request).execute()) {
            ResponseBody rb = response.body();
            String body = rb == null ? "" : rb.string();
            boolean ok = StatusApi.isSuccessBody(body);
            Log.e(TAG, "sessionId=" + sessionId + " down=" + downloadSpeed + " up=" + uploadSpeed
                    + " -> HTTP " + response.code() + " ok=" + ok + " body=" + body);
            return ok;
        } catch (Throwable t) {
            Log.e(TAG, "Could not report network speed: " + t);
            return false;
        }
    }
}
