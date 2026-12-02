package au.com.birrung.tv.signage.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * A playlist assigned to a screen for a time window.
 * Time-slot matching mirrors the existing logic (full-day + midnight-cross support).
 */
public class Playlist {

    public final String id;
    public final String name;
    public final String version;
    public final boolean isDefault;
    public final String startTime;  // "HH:mm"
    public final String endTime;    // "HH:mm"
    public final List<MediaFile> files;

    /**
     * Calendar window for a special ("futured") session, as "yyyy-MM-dd"; empty for an ordinary
     * session. A special session replaces the normal schedule on the days it covers -- a
     * Christmas message on 25 December -- and once the day is over the regular sessions resume
     * on their own, with nothing to switch back.
     */
    public final String fromDate;
    public final String toDate;

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files) {
        this(id, name, version, isDefault, startTime, endTime, files, "", "");
    }

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files,
                    String fromDate, String toDate) {
        this.id = id == null ? "" : id;
        this.name = name == null ? "" : name;
        this.version = version == null ? "" : version;
        this.isDefault = isDefault;
        this.startTime = startTime;
        this.endTime = endTime;
        this.files = files;
        this.fromDate = fromDate == null ? "" : fromDate.trim();
        this.toDate = toDate == null ? "" : toDate.trim();
    }

    /** A special session, i.e. one pinned to particular calendar dates. */
    public boolean isSpecial() {
        return !fromDate.isEmpty() || !toDate.isEmpty();
    }

    /**
     * Whether this session applies on the given "yyyy-MM-dd" date.
     *
     * <p>Ordinary sessions apply every day. Special sessions apply only inside their date range,
     * inclusive at both ends -- the sample payload uses the same value for fromDate and toDate
     * to mean a single day.
     *
     * <p>ISO dates sort lexicographically, so plain string comparison is a correct range test
     * and avoids parsing (and the timezone traps that come with it).
     */
    public boolean appliesOn(String today) {
        if (!isSpecial()) return true;
        if (today == null || today.isEmpty()) return false;
        String from = fromDate.isEmpty() ? toDate : fromDate;
        String to = toDate.isEmpty() ? fromDate : toDate;
        return today.compareTo(from) >= 0 && today.compareTo(to) <= 0;
    }

    /** Today on the device, as "yyyy-MM-dd" -- the same clock the session times use. */
    public static String today() {
        Calendar c = Calendar.getInstance();
        return String.format(java.util.Locale.US, "%04d-%02d-%02d",
                c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH));
    }

    /** A slot that covers the whole day (a "forever"/default slot, not a timed session). */
    public boolean isFullDay() {
        if (!"00:00".equals(startTime) && !"00:00:00".equals(startTime)) return false;
        int end = toSeconds(endTime);
        return end >= 24 * 3600 - 1; // 23:59:59 or later (24:00, 24:00:59, ...)
    }

    public boolean isActiveAt(int nowSeconds) {
        int start = toSeconds(startTime);
        int end = toSeconds(endTime);
        if (start < 0 || end < 0) return false;

        // Full day
        if ("00:00".equals(startTime) && ("24:00".equals(endTime) || "23:59:59".equals(endTime)))
            return true;

        // Normal slot
        if (start <= end) return nowSeconds >= start && nowSeconds <= end;

        // Crosses midnight
        return nowSeconds >= start || nowSeconds <= end;
    }

    public static int toSeconds(String t) {
        try {
            if ("24:00".equals(t)) return 24 * 3600;
            String[] p = t.split(":");
            int h = Integer.parseInt(p[0].trim());
            int m = Integer.parseInt(p[1].trim());
            int s = p.length >= 3 ? Integer.parseInt(p[2].trim()) : 0;
            return h * 3600 + m * 60 + s;
        } catch (Exception e) {
            return -1;
        }
    }

    public static int nowSeconds() {
        Calendar c = Calendar.getInstance();
        return c.get(Calendar.HOUR_OF_DAY) * 3600
                + c.get(Calendar.MINUTE) * 60
                + c.get(Calendar.SECOND);
    }

    public static Playlist fromJson(JSONObject o) {
        List<MediaFile> files = new ArrayList<>();
        JSONArray arr = o.optJSONArray("files");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject f = arr.optJSONObject(i);
                if (f != null) files.add(MediaFile.fromJson(f));
            }
        }
        Collections.sort(files, new Comparator<MediaFile>() {
            @Override public int compare(MediaFile a, MediaFile b) {
                return Integer.compare(a.order, b.order);
            }
        });
        return new Playlist(
                o.optString("id", ""),
                o.optString("name", ""),
                o.optString("version", ""),
                o.optBoolean("isDefault", false),
                o.optString("startTime", "00:00"),
                o.optString("endTime", "24:00"),
                files,
                o.optString("fromDate", ""),
                o.optString("toDate", "")
        );
    }
}
