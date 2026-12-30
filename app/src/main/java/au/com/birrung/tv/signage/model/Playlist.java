package au.com.birrung.tv.signage.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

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
     * Calendar window for this session, as "yyyy-MM-dd"; empty on both ends when the session
     * runs every day.
     *
     * <p>The backend now sends these on ORDINARY sessions as well as on futured ones. The rule
     * is the same either way: with a range, the session exists only on those dates and only
     * between its startTime and endTime; without one, it runs between those times every day.
     */
    public final String fromDate;
    public final String toDate;

    /**
     * Whether this session came from the "futured_sessions" array rather than from "data".
     *
     * <p>Deliberately NOT inferred from the dates. Ordinary sessions carry date ranges too now,
     * and the two mean different things: a dated ordinary session is just a session that is
     * absent outside its dates, whereas a futured session REPLACES the day's normal programme
     * while it is on -- a Christmas message that must beat the usual lunch session. Deriving
     * this from the dates would silently promote every dated ordinary session above the
     * schedule it was meant to sit inside.
     */
    public final boolean futured;

    /**
     * The "/play/..." URL this session was expanded from, or empty when its file came straight
     * from the schedule. Used to report to the backend once a playlist's items are all held
     * locally, which is a statement about playlist-backed content specifically.
     */
    public final String playlistUrl;

    /**
     * The days of the week this session may play on, as a {@link WeekDays} bitmask.
     *
     * <p>{@link WeekDays#EVERY_DAY} (0) means unrestricted, which is both the default and what
     * a session configured before this feature existed parses to.
     *
     * <p>This sits ALONGSIDE the date range rather than replacing it, because the portal offers
     * the two as separate choices ("Selected days" versus "Custom Date") and a session can
     * carry both: a Christmas-fortnight session that is only meant to run on weekends needs the
     * dates AND the days, and must satisfy both to play.
     */
    public final int weekDayMask;

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files) {
        this(id, name, version, isDefault, startTime, endTime, files, "", "");
    }

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files,
                    String fromDate, String toDate) {
        this(id, name, version, isDefault, startTime, endTime, files, fromDate, toDate, false, "");
    }

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files,
                    String fromDate, String toDate, boolean futured, String playlistUrl) {
        this(id, name, version, isDefault, startTime, endTime, files, fromDate, toDate,
                futured, playlistUrl, WeekDays.EVERY_DAY);
    }

    public Playlist(String id, String name, String version, boolean isDefault,
                    String startTime, String endTime, List<MediaFile> files,
                    String fromDate, String toDate, boolean futured, String playlistUrl,
                    int weekDayMask) {
        this.id = id == null ? "" : id;
        this.name = name == null ? "" : name;
        this.version = version == null ? "" : version;
        this.isDefault = isDefault;
        this.startTime = hoursOr(startTime, DAY_START);
        this.endTime = hoursOr(endTime, DAY_END);
        this.files = files;
        this.fromDate = fromDate == null ? "" : fromDate.trim();
        this.toDate = toDate == null ? "" : toDate.trim();
        this.futured = futured;
        this.playlistUrl = playlistUrl == null ? "" : playlistUrl.trim();
        this.weekDayMask = weekDayMask;
    }

    /** The start of the day, used when a session states no start time. */
    private static final String DAY_START = "00:00";
    /** The end of the day, used when a session states no end time. */
    private static final String DAY_END = "24:00";

    /**
     * A stated time, or the whole-day boundary when the session does not state one.
     *
     * <p>The portal offers the time window and the "Plays on" weekday selection as two separate
     * choices, so an operator can tick Monday, Wednesday and Friday and leave the hours alone.
     * That session means "all day, on those days", and the backend expresses it by sending the
     * times as empty strings.
     *
     * <p>An empty string is not the same as a missing key, and the difference was the whole bug:
     * the schedule carries {@code "startTime":""} as a present, empty value, so {@code optString}'s
     * default never applied, the blank reached {@link #toSeconds} unchanged, could not be read,
     * and {@link #isActiveAt} answered "not on" for every second of every day. A session the
     * operator had configured was simply never seen. Sessions that leave the keys out entirely
     * always worked, which is why this only showed up once the portal started sending them empty.
     *
     * <p>Normalising here rather than at each parse site means every route into a session -- the
     * login payload, the refresh payload, a schedule reloaded from disk after a restart, and the
     * tests -- gets the same answer, and {@link #isFullDay}, {@link #isActiveAt} and
     * {@link #crossesMidnight} all follow with no special case of their own.
     *
     * <p>Deliberately blanks only. A time that is present but unreadable is left exactly as it
     * was, so it still fails the time test: "the operator set no hours" and "the hours are
     * corrupt" are different claims, and only the first one means all day. Reading the second as
     * all day would put a session on air that nobody scheduled.
     */
    private static String hoursOr(String time, String wholeDayBoundary) {
        if (time == null) return wholeDayBoundary;
        String t = time.trim();
        return t.isEmpty() ? wholeDayBoundary : t;
    }

    /** A session pinned to particular calendar dates, rather than one that runs every day. */
    public boolean hasDateRange() {
        return !fromDate.isEmpty() || !toDate.isEmpty();
    }

    /** A session pinned to particular weekdays ("Plays on: Mon, Tue, Sat"). */
    public boolean hasWeekDays() {
        return weekDayMask != WeekDays.EVERY_DAY;
    }

    /**
     * A session the operator confined to particular dates or particular weekdays, rather than
     * one left running every day.
     *
     * <p>Used to rank sessions: between two that are otherwise equally specific, the restricted
     * one was configured for today deliberately, so it wins. Dates and weekdays count the same
     * here -- "only on Mondays" is as deliberate a choice as "only on 25 December".
     */
    public boolean isRestricted() {
        return hasDateRange() || hasWeekDays();
    }

    /** The weekday selection as the backend writes it, for logging. */
    public String weekDaysLabel() {
        return WeekDays.describe(weekDayMask);
    }

    /** A special session from "futured_sessions", which outranks the day's normal programme. */
    public boolean isFutured() { return futured; }

    /** A session whose items came from a backend playlist URL. */
    public boolean isPlaylistBacked() { return !playlistUrl.isEmpty(); }

    /**
     * Whether this session applies on the given "yyyy-MM-dd" date.
     *
     * <p>Sessions with no date range apply every day. Dated sessions apply only inside their
     * range, inclusive at both ends -- the payload uses the same value for fromDate and toDate
     * to mean a single day, and sends a one-sided range when only one end is set.
     *
     * <p>ISO dates sort lexicographically, so plain string comparison is a correct range test
     * and avoids parsing (and the timezone traps that come with it).
     */
    public boolean appliesOn(String today) {
        if (!playsOnWeekdayOf(today)) return false;
        if (!hasDateRange()) return true;
        return inRange(today);
    }

    /** Whether this session's weekday selection allows the day the given date falls on. */
    public boolean playsOnWeekdayOf(String date) {
        if (!hasWeekDays()) return true;
        return WeekDays.includes(weekDayMask, WeekDays.isoWeekday(date));
    }

    private boolean inRange(String date) {
        if (date == null || date.isEmpty()) return false;
        String from = fromDate.isEmpty() ? toDate : fromDate;
        String to = toDate.isEmpty() ? fromDate : toDate;
        return date.compareTo(from) >= 0 && date.compareTo(to) <= 0;
    }

    /**
     * Whether this session is on right now, taking its date range into account.
     *
     * <p>A window that runs past midnight belongs to the day it STARTED on. The schedule in use
     * has a session running 14:46 to 02:46:59 across all of December: at 01:00 the screen is
     * still inside the session that began the previous evening, so it is yesterday's date that
     * has to be inside the range. Testing today's date instead would cut that session dead at
     * midnight on the range's last night.
     *
     * @param today     "yyyy-MM-dd" for the current day
     * @param yesterday "yyyy-MM-dd" for the day before
     * @param now       seconds since midnight
     */
    public boolean appliesNow(String today, String yesterday, int now) {
        if (!isActiveAt(now)) return false;

        // The weekday is judged against the same day as the date, and for the same reason: a
        // "Friday" session running 22:00 to 02:00 is still Friday's session at 01:00 on the
        // Saturday morning. Testing the current weekday would cut it dead at midnight.
        String startedOn = (crossesMidnight() && now <= toSeconds(endTime)) ? yesterday : today;

        if (!playsOnWeekdayOf(startedOn)) return false;
        if (!hasDateRange()) return true;
        return inRange(startedOn);
    }

    /** A slot whose end time is earlier in the day than its start, so it runs past midnight. */
    public boolean crossesMidnight() {
        if (isFullDay()) return false;
        int s = toSeconds(startTime);
        int e = toSeconds(endTime);
        return s >= 0 && e >= 0 && s > e;
    }

    /** Today on the device, as "yyyy-MM-dd" -- the same clock the session times use. */
    public static String today() {
        Calendar c = Calendar.getInstance();
        return format(c);
    }

    /** Yesterday on the device, as "yyyy-MM-dd". */
    public static String yesterday() {
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, -1);
        return format(c);
    }

    /** The calendar day before the given "yyyy-MM-dd", or "" if it cannot be read. */
    public static String dayBefore(String isoDate) {
        try {
            String[] p = isoDate.split("-");
            Calendar c = Calendar.getInstance();
            c.clear();
            c.set(Integer.parseInt(p[0].trim()),
                  Integer.parseInt(p[1].trim()) - 1,
                  Integer.parseInt(p[2].trim()));
            c.add(Calendar.DAY_OF_MONTH, -1);
            return format(c);
        } catch (Exception e) {
            return "";
        }
    }

    private static String format(Calendar c) {
        return String.format(Locale.US, "%04d-%02d-%02d",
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
                o.optString("toDate", ""),
                false,
                "",
                WeekDays.parse(o)
        );
    }
}
