package au.com.birrung.tv.signage.net;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.InputStream;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;

/**
 * Continuously reports internet speed in Mbps to a listener (on the main thread).
 *
 *  - When NOT streaming: reports the Wi-Fi LINK speed via WifiManager. This is cheap,
 *    instant, and uses no data — perfect for the always-on top indicator during the
 *    99% of the time we play from local storage.
 *  - When streaming: actively PROBES real throughput by range-downloading a small
 *    chunk (~256 KB) of the current media URL, giving an accurate figure for the
 *    5 Mbps fallback decision.
 */
public class NetworkSpeedMonitor {

    public interface Listener {
        /** @param mbps speed in Mbps (-1 if unknown/offline); @param linkSpeed true = Wi-Fi link, false = measured throughput */
        void onSpeed(double mbps, boolean linkSpeed);
    }

    /**
     * A full reading, for the on-screen diagnostic readout. Separate from {@link Listener} so
     * the indicator logic -- and LoginActivity, which also listens -- are untouched by it.
     */
    public interface ReadingListener {
        void onReading(Reading reading);
    }

    /** One measurement: what the link is, and what it managed in each direction. */
    public static final class Reading {
        /** "ETH", "WIFI", "CELL", "OTHER" or "NONE". */
        public final String transport;
        /** Mbps, or {@link #FAILED} / {@link #TOO_FAST_TO_MEASURE}. */
        public final double downMbps;
        /** Mbps, {@link #FAILED}, or {@link #NOT_MEASURED} between upload probes. */
        public final double upMbps;

        public Reading(String transport, double downMbps, double upMbps) {
            this.transport = transport;
            this.downMbps = downMbps;
            this.upMbps = upMbps;
        }

        /** One short line for the corner of the screen. */
        public String oneLine() {
            return transport + "  dn " + format(downMbps) + "  up " + format(upMbps);
        }
    }

    /** The probe could not reach the reference server at all. */
    public static final double FAILED = -1;
    /** Connected, but the transfer finished too quickly to time -- i.e. comfortably fast. */
    public static final double TOO_FAST_TO_MEASURE = 1000.0;
    /** No upload probe on this cycle; upload is sampled less often than download. */
    public static final double NOT_MEASURED = -2;

    /**
     * At or below this, the screen shows the low-speed / offline icon. Set by the client:
     * 5 Mbps originally, lowered to 2 Mbps on 19 December 2026.
     *
     * <p>Lives here rather than in either screen because the player and the login screen both
     * draw the same icon, and a threshold written out twice is a threshold that drifts.
     */
    public static final double LOW_SPEED_MBPS = 2.0;

    /**
     * Whether a reading should light the low-speed icon.
     *
     * <p>Note that {@link #FAILED} (-1) counts as low: a probe that could not reach the
     * reference server at all is reported the same way a genuinely slow link is. That is a
     * known limitation, and the on-screen readout exists to tell the two apart.
     */
    public static boolean isLowSpeed(double mbps) {
        return mbps <= LOW_SPEED_MBPS;
    }

    /**
     * A reading as short display text.
     *
     * <p>The failure case is spelled out rather than shown as a number, because "the reference
     * server was unreachable" and "the link is slow" are the two things this readout exists to
     * tell apart, and both currently drive the same low-speed icon.
     */
    public static String format(double mbps) {
        if (mbps == NOT_MEASURED) return "--";
        if (mbps == FAILED) return "FAIL";
        if (mbps >= TOO_FAST_TO_MEASURE) return "fast";
        if (mbps < 0) return "--";
        return String.format(java.util.Locale.US, "%.1f", mbps);
    }

    /**
     * A reading in the form the backend's networkUpdate endpoint takes: a number and a unit,
     * e.g. "47.3 Mbps" or "100 Kbps". Matches the samples the backend team supplied.
     *
     * <p>A probe that could not complete is reported as "0 Mbps" rather than left out, so the
     * operator panel always holds a value for every screen. Note that 0 therefore means "this
     * screen could not transfer anything to the reference server", which on a venue network
     * that blocks the reference host is not the same as "this link is dead" -- the screen may
     * be playing perfectly. Nothing in the app decides anything on this figure.
     */
    public static String apiValue(double mbps) {
        if (mbps >= TOO_FAST_TO_MEASURE) return "1000 Mbps";   // faster than the probe can time
        if (mbps < 0) return "0 Mbps";                         // FAILED or NOT_MEASURED
        if (mbps < 1.0) return String.format(java.util.Locale.US, "%.0f Kbps", mbps * 1000.0);
        return String.format(java.util.Locale.US, "%.1f Mbps", mbps);
    }

    private static final String TAG = "SpeedMonitor";
    // Fast, reliable CDN endpoint for measuring the DEVICE'S internet speed (like a speed test).
    // Measuring the content server instead would report that server's per-connection limit,
    // not the real internet speed. Configurable via setDefaultSpeedUrl().
    private static final String DEFAULT_SPEED_URL = "https://speed.cloudflare.com/__down?bytes=1048576";
    // Probing costs real bandwidth AND CPU on a low-power TV box (TLS + decompress), which competes
    // with the video decoder and adds heat. Probing 512KB every 3s was ~600 MB/hour of traffic and
    // constant load. A signage screen only needs this for the low-speed indicator, so probe less
    // often and with a smaller sample (~60 MB/hour). Full disconnection is still detected INSTANTLY
    // via the ConnectivityManager onLost callback, so the indicator stays responsive.
    private static final long INTERVAL_STREAMING_MS = 5000;   // react faster only while streaming video
    private static final long INTERVAL_IDLE_MS = 15000;       // normal local playback
    // We download a larger sample and IGNORE the first part, because a short transfer
    // finishes during TCP slow-start and under-reports speed on fast links (false "low").
    private static final long WARMUP_BYTES = 64 * 1024;        // skip TCP slow-start
    private static final long PROBE_TOTAL_BYTES = 256 * 1024;  // download up to 256 KB
    private static final long MIN_MEASURED_BYTES = 64 * 1024;  // need >=64 KB measured to trust
    private static final double OK_SENTINEL = TOO_FAST_TO_MEASURE; // "measured fine / can't measure" → not low

    // Upload is measured for diagnostics only -- nothing in the app decides anything on it --
    // and every probe is real traffic off the venue's connection, so it is sampled once every
    // few download cycles rather than on each one.
    private static final String UPLOAD_URL = "https://speed.cloudflare.com/__up";
    private static final int UPLOAD_EVERY_N_CYCLES = 4;
    private static final int UPLOAD_BYTES = 256 * 1024;

    private final Context ctx;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)   // detect "offline" quickly
            .readTimeout(4, TimeUnit.SECONDS)
            .writeTimeout(8, TimeUnit.SECONDS)  // an upload sample may legitimately take longer
            .retryOnConnectionFailure(true) // retry on a fresh connection if a pooled one is dead
            .build();

    private Thread worker;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile boolean streaming = false;
    private volatile String probeUrl = null;          // stream URL, used ONLY while streaming a video
    private volatile String defaultSpeedUrl = DEFAULT_SPEED_URL;
    private final Object sleepLock = new Object();
    // Held for the duration of a probe. Two probes running at once share the same link and
    // each under-reports the other, so the periodic report and the on-screen loop take turns
    // rather than measuring over the top of one another.
    private final Object probeLock = new Object();
    private volatile ReadingListener readingListener;
    private int cycle = 0;

    public NetworkSpeedMonitor(Context ctx, Listener listener) {
        this.ctx = ctx.getApplicationContext();
        this.listener = listener;
    }

    /**
     * Receives a full reading for the on-screen diagnostic readout. Optional: when unset,
     * nothing extra is measured and no upload traffic is generated.
     */
    public void setReadingListener(ReadingListener l) { this.readingListener = l; }

    /** Turn on active throughput probing (used while streaming a video). */
    public void setStreaming(boolean streaming) { this.streaming = streaming; }

    /** Stream URL to measure while streaming a video (null = measure the internet reference instead). */
    public void setProbeUrl(String url) { this.probeUrl = url; }

    /** Override the internet-speed reference endpoint (e.g. a backend-hosted CDN test file). */
    public void setDefaultSpeedUrl(String url) {
        if (url != null && !url.isEmpty()) this.defaultSpeedUrl = url;
    }

    public void start() {
        if (running.getAndSet(true)) return;
        worker = new Thread(this::loop, "net-speed-monitor");
        worker.setDaemon(true);
        worker.start();
    }

    public void stop() {
        running.set(false);
        synchronized (sleepLock) { sleepLock.notifyAll(); }
    }

    /** Re-measure immediately (e.g. the instant connectivity returns) instead of waiting for the timer. */
    public void pokeNow() {
        synchronized (sleepLock) { sleepLock.notifyAll(); }
    }

    private void loop() {
        while (running.get()) {
            // While streaming a video, measure the actual stream server (buffering risk).
            // Otherwise measure the device's real internet speed against a fast CDN reference.
            String url = (streaming && probeUrl != null && !probeUrl.isEmpty())
                    ? probeUrl : defaultSpeedUrl;
            final double mbps;
            synchronized (probeLock) {
                mbps = probeThroughput(url);

                // Diagnostics, only while something is displaying them.
                ReadingListener rl = readingListener;
                if (rl != null) {
                    double up = NOT_MEASURED;
                    // No point uploading to a server we just failed to reach, and on a genuinely
                    // dead link it would only burn the write timeout on every cycle.
                    if (mbps != FAILED && (cycle % UPLOAD_EVERY_N_CYCLES) == 0) {
                        up = probeUpload();
                    }
                    final Reading reading = new Reading(currentTransport(), mbps, up);
                    main.post(() -> rl.onReading(reading));
                }
            }
            main.post(() -> listener.onSpeed(mbps, false));
            cycle++;

            long waitMs = streaming ? INTERVAL_STREAMING_MS : INTERVAL_IDLE_MS;
            synchronized (sleepLock) {
                try { sleepLock.wait(waitMs); } catch (InterruptedException ignored) { }
            }
        }
    }

    /**
     * One complete, fresh reading: download then upload, for the periodic report to the
     * backend. Blocking -- it can take several seconds -- so call it off the main thread.
     *
     * <p>Always measured against the internet reference, never the stream server, even while a
     * video is playing: what is being reported is the venue's connection, not how one CDN is
     * serving one file.
     */
    public Reading measureNow() {
        synchronized (probeLock) {
            double down = probeThroughput(defaultSpeedUrl);
            // A link that could not fetch anything will not upload either; attempting it only
            // burns the write timeout and delays the report.
            double up = (down == FAILED) ? FAILED : probeUpload();
            return new Reading(currentTransport(), down, up);
        }
    }

    /**
     * Which link the device is actually using right now.
     *
     * <p>Shown beside the speeds because the complaint this readout was added for is an
     * Ethernet screen displaying the low-speed icon: the first thing worth knowing is whether
     * the box is on the cable at all, or has quietly fallen back to Wi-Fi.
     */
    private String currentTransport() {
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                    ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return "NONE";
            android.net.Network n = cm.getActiveNetwork();
            if (n == null) return "NONE";
            android.net.NetworkCapabilities c = cm.getNetworkCapabilities(n);
            if (c == null) return "NONE";
            if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) return "ETH";
            if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) return "WIFI";
            if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) return "CELL";
            return "OTHER";
        } catch (Throwable t) {
            return "NONE";
        }
    }

    /**
     * Measures upload throughput by posting a fixed block and timing the write itself.
     *
     * <p>Timed inside the request body rather than around the call, so connect, TLS and the
     * server's response are excluded for the same reason they are on the download side.
     *
     * @return Mbps, or {@link #FAILED} if the upload could not be completed
     */
    private double probeUpload() {
        try {
            final byte[] block = new byte[16 * 1024];
            final long[] span = new long[2];     // [0] = first write, [1] = last write

            RequestBody body = new RequestBody() {
                @Override public MediaType contentType() {
                    return MediaType.parse("application/octet-stream");
                }
                @Override public long contentLength() { return UPLOAD_BYTES; }
                @Override public void writeTo(BufferedSink sink) throws java.io.IOException {
                    int sent = 0;
                    span[0] = System.nanoTime();
                    while (sent < UPLOAD_BYTES) {
                        int n = Math.min(block.length, UPLOAD_BYTES - sent);
                        sink.write(block, 0, n);
                        sent += n;
                    }
                    sink.flush();
                    span[1] = System.nanoTime();
                }
            };

            Request req = new Request.Builder().url(UPLOAD_URL).post(body).build();
            try (Response resp = client.newCall(req).execute()) {
                if (!resp.isSuccessful()) return FAILED;
                long elapsedNs = span[1] - span[0];
                if (span[0] == 0 || elapsedNs <= 0) return FAILED;
                if (elapsedNs < 2_000_000L) return TOO_FAST_TO_MEASURE;
                double seconds = elapsedNs / 1_000_000_000.0;
                double mbps = (UPLOAD_BYTES * 8.0 / seconds) / 1_000_000.0;
                Log.d(TAG, "Upload probe: " + UPLOAD_BYTES + " bytes in "
                        + String.format(java.util.Locale.US, "%.3f", seconds) + "s = "
                        + String.format(java.util.Locale.US, "%.1f", mbps) + " Mbps");
                return mbps;
            }
        } catch (Exception e) {
            Log.w(TAG, "Upload probe failed: " + e.getMessage());
            return FAILED;
        }
    }

    /**
     * Measures download throughput accurately by timing ONLY the data transfer
     * (first byte → last byte), excluding DNS/TCP/TLS/server-response latency.
     * Returns:
     *   - the measured Mbps when the sample is big enough to trust,
     *   - OK_SENTINEL when connected but the sample was too small/fast to measure,
     *   - -1 when the connection failed (offline / server unreachable).
     */
    private double probeThroughput(String url) {
        try {
            Request req = new Request.Builder()
                    .url(url)
                    .addHeader("Range", "bytes=0-" + (PROBE_TOTAL_BYTES - 1))
                    .addHeader("Cache-Control", "no-cache")
                    .build();

            try (Response resp = client.newCall(req).execute()) {
                ResponseBody body = resp.body();
                if (body == null) return -1;

                InputStream in = body.byteStream();
                byte[] buf = new byte[16 * 1024];
                long total = 0;      // all bytes read (incl. warm-up)
                long measured = 0;   // bytes counted for the speed calc (after warm-up)
                long start = -1;     // timer starts AFTER warm-up, so TCP slow-start is excluded
                int r;
                while ((r = in.read(buf)) != -1) {
                    total += r;
                    if (total <= WARMUP_BYTES) continue;   // ignore slow-start ramp-up
                    if (start < 0) start = System.nanoTime();
                    measured += r;
                    if (total >= PROBE_TOTAL_BYTES) break; // cap download even if server ignored Range
                }

                // Small file or not enough steady-state data to measure → treat as OK (no false "low").
                if (start < 0 || measured < MIN_MEASURED_BYTES) return OK_SENTINEL;
                long elapsedNs = System.nanoTime() - start;
                if (elapsedNs < 2_000_000L) return OK_SENTINEL; // finished almost instantly → clearly fast

                double seconds = elapsedNs / 1_000_000_000.0;
                double mbps = (measured * 8.0 / seconds) / 1_000_000.0;
                Log.d(TAG, "Probe: " + measured + " bytes in " + String.format("%.3f", seconds) + "s = "
                        + String.format("%.1f", mbps) + " Mbps");
                return mbps;
            }
        } catch (Exception e) {
            Log.w(TAG, "Speed probe failed (offline/unreachable): " + e.getMessage());
            return -1; // connection failed → offline
        }
    }
}
