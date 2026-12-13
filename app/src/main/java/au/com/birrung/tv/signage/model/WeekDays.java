package au.com.birrung.tv.signage.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.Locale;

/**
 * The days of the week a session is allowed to play on.
 *
 * <p>The admin portal lets a session be pinned to particular weekdays ("Plays on: Mon, Tue, Sat"),
 * and the backend sends that on every schedule item two ways:
 *
 * <pre>
 *   "days":     "mon|tue|sat"
 *   "weekDays": [1, 2, 6]
 * </pre>
 *
 * <p>The numbers are ISO-8601 weekdays: <b>1 = Monday ... 7 = Sunday</b>. That is NOT what
 * {@link Calendar#DAY_OF_WEEK} uses (1 = Sunday ... 7 = Saturday), so every comparison goes
 * through {@link #isoWeekday}. Using the Calendar value directly would shift the whole week by
 * one and play Sunday's content on Monday.
 *
 * <p>Held as a bitmask -- bit {@code d-1} is set when day {@code d} is selected -- which is
 * immutable, cheap to test on the once-a-second schedule tick, and cannot be accidentally
 * modified after a Playlist is built.
 *
 * <p><b>An empty selection means every day.</b> Sessions created before this feature existed
 * carry neither field, and an empty array is indistinguishable from "the backend did not say".
 * Reading either as "no days at all" would silently blank every screen still running an older
 * session, so absence always means unrestricted.
 */
public final class WeekDays {

    private WeekDays() { }

    /** No restriction: the session plays on every day of the week. */
    public static final int EVERY_DAY = 0;

    private static final String[] NAMES = { "mon", "tue", "wed", "thu", "fri", "sat", "sun" };

    /**
     * The weekday selection on a schedule item, as a bitmask.
     *
     * <p>Prefers the numeric "weekDays" array and falls back to the "days" string, so the screen
     * keeps working if either field is dropped; they always agree in practice.
     */
    public static int parse(JSONObject slot) {
        if (slot == null) return EVERY_DAY;
        int mask = fromArray(slot.optJSONArray("weekDays"));
        if (mask != EVERY_DAY) return mask;
        return fromNames(slot.optString("days", ""));
    }

    /** A "weekDays" array of ISO day numbers. Values outside 1..7 are ignored. */
    public static int fromArray(JSONArray arr) {
        if (arr == null) return EVERY_DAY;
        int mask = EVERY_DAY;
        for (int i = 0; i < arr.length(); i++) {
            int d = arr.optInt(i, -1);          // coerces "2" as well as 2
            if (d >= 1 && d <= 7) mask |= bit(d);
        }
        return mask;
    }

    /** A "days" string such as "mon|tue|sat". Separator-tolerant; unknown names are ignored. */
    public static int fromNames(String days) {
        if (days == null || days.trim().isEmpty()) return EVERY_DAY;
        int mask = EVERY_DAY;
        for (String part : days.toLowerCase(Locale.US).split("[|,;/\\s]+")) {
            String t = part.trim();
            if (t.length() < 3) continue;
            String key = t.substring(0, 3);     // "monday" and "mon" both land here
            for (int d = 1; d <= 7; d++) {
                if (NAMES[d - 1].equals(key)) { mask |= bit(d); break; }
            }
        }
        return mask;
    }

    /** Whether the selection allows the given ISO weekday (1 = Monday ... 7 = Sunday). */
    public static boolean includes(int mask, int isoDay) {
        if (mask == EVERY_DAY) return true;     // unrestricted
        if (isoDay < 1 || isoDay > 7) return false;
        return (mask & bit(isoDay)) != 0;
    }

    /**
     * The ISO weekday (1 = Monday ... 7 = Sunday) of a "yyyy-MM-dd" date, or -1 if unreadable.
     *
     * <p>Built on the device calendar, the same clock the session times use, so a screen in
     * Sydney and one in Perth each switch on their own local Monday.
     */
    public static int isoWeekday(String isoDate) {
        if (isoDate == null || isoDate.trim().isEmpty()) return -1;
        try {
            String[] p = isoDate.trim().split("-");
            if (p.length < 3) return -1;
            Calendar c = Calendar.getInstance();
            c.clear();
            c.set(Integer.parseInt(p[0].trim()),
                  Integer.parseInt(p[1].trim()) - 1,
                  Integer.parseInt(p[2].trim()));
            // Calendar: 1 = Sunday ... 7 = Saturday.  ISO: 1 = Monday ... 7 = Sunday.
            return (c.get(Calendar.DAY_OF_WEEK) + 5) % 7 + 1;
        } catch (Exception e) {
            return -1;
        }
    }

    /** The selection as the backend writes it ("mon|tue|sat"), or "every day" when unrestricted. */
    public static String describe(int mask) {
        if (mask == EVERY_DAY) return "every day";
        StringBuilder sb = new StringBuilder();
        for (int d = 1; d <= 7; d++) {
            if ((mask & bit(d)) == 0) continue;
            if (sb.length() > 0) sb.append('|');
            sb.append(NAMES[d - 1]);
        }
        return sb.toString();
    }

    private static int bit(int isoDay) { return 1 << (isoDay - 1); }
}
