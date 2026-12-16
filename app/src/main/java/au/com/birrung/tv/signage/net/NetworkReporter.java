package au.com.birrung.tv.signage.net;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import au.com.birrung.tv.signage.status.NetworkStatusApi;

/**
 * Sends this screen's measured internet speed to the backend every fifteen minutes.
 *
 * <p>The operator panel shows a connection figure per screen, and the screen is the only thing
 * that can measure it. The cadence was set by the backend team.
 *
 * <p>This runs on every build, not only the test ones. The on-screen readout beside the
 * low-speed icon is a field-diagnostic aid gated on SHOW_NET_STATS; this is a product feature,
 * and it is what makes a customer screen probe upload at all (one 256 KB sample per quarter
 * hour, which is nothing against the video the same screen downloads).
 *
 * <p>Failures are not retried. A speed reading describes the moment it was taken, so a report
 * that could not be delivered is worth less than the one due fifteen minutes later; queueing
 * them would only fill the panel with stale figures after an outage.
 */
public final class NetworkReporter {

    private static final String TAG = "NetworkReporter";

    /** The interval the backend team asked for. */
    public static final long INTERVAL_MS = 15 * 60 * 1000L;

    /**
     * The first report goes out shortly after launch rather than a quarter hour later, so a
     * screen that was just set up -- or has just been power-cycled by someone chasing this very
     * problem -- shows a figure in the panel while they are still looking at it. Delayed a
     * little so it does not compete with the content sync that starts at the same moment.
     */
    private static final long FIRST_DELAY_MS = 60 * 1000L;

    private final Context ctx;
    private final NetworkSpeedMonitor monitor;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "net-reporter");
        t.setDaemon(true);
        return t;
    });

    private volatile boolean running;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            io.execute(NetworkReporter.this::reportOnce);
            // Rescheduled before the work rather than after it, so a slow probe cannot make the
            // interval drift longer every time.
            handler.postDelayed(this, INTERVAL_MS);
        }
    };

    public NetworkReporter(Context ctx, NetworkSpeedMonitor monitor) {
        this.ctx = ctx.getApplicationContext();
        this.monitor = monitor;
    }

    public void start() {
        if (running) return;
        running = true;
        handler.postDelayed(tick, FIRST_DELAY_MS);
    }

    public void stop() {
        running = false;
        handler.removeCallbacks(tick);
        io.shutdownNow();
    }

    /** Measure, then tell the backend. Runs on the reporter thread. */
    private void reportOnce() {
        String sessionId = ctx.getSharedPreferences("Userdata", Context.MODE_PRIVATE)
                .getString("sessionId", "");
        if (sessionId == null || sessionId.trim().isEmpty()) {
            // Signed out, or not signed in yet. Nothing to key a reading against.
            Log.e(TAG, "No sessionId; skipping this report");
            return;
        }

        NetworkSpeedMonitor.Reading r = monitor.measureNow();
        if (r.downMbps == NetworkSpeedMonitor.FAILED) {
            // Reported anyway, as zero: the panel showing a figure for every screen is the
            // point. Logged plainly because this is also what a blocked reference host looks
            // like on a perfectly healthy venue link.
            Log.e(TAG, "Reference server unreachable on " + r.transport
                    + "; reporting zero (this is not proof the link is down)");
        }
        NetworkStatusApi.report(sessionId,
                NetworkSpeedMonitor.apiValue(r.downMbps),
                NetworkSpeedMonitor.apiValue(r.upMbps));
    }
}
