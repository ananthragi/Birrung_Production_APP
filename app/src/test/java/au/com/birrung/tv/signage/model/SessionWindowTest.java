package au.com.birrung.tv.signage.model;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * When a session is on, across the four shapes the portal can produce.
 *
 * <p>The portal offers the time window and the "Plays on" weekday selection as separate
 * choices, so all four combinations reach the screen:
 *
 * <pre>
 *   hours + days      play those hours, on those days
 *   no hours + days   play all day, on those days
 *   hours + no days   play those hours, every day
 *   no hours, no days a forever session
 * </pre>
 *
 * <p>and a date range sits on top of any of them, confining the session to those dates.
 *
 * <p>December 2026 is used throughout because its first full week lines up conveniently:
 * <pre>
 *   Mon 2026-12-07   Tue 12-08   Wed 12-09   Thu 12-10   Fri 12-11   Sat 12-12   Sun 12-13
 * </pre>
 */
public class SessionWindowTest {

    private static final String MON = "2026-12-07";
    private static final String TUE = "2026-12-08";
    private static final String WED = "2026-12-09";
    private static final String THU = "2026-12-10";
    private static final String FRI = "2026-12-11";
    private static final String SAT = "2026-12-12";
    private static final String SUN = "2026-12-13";

    private static int at(int h, int m) { return h * 3600 + m * 60; }

    /**
     * The real login payload. Each argument is written exactly as the backend writes it, so a
     * blank really is the empty string the schedule carries and not a missing key.
     */
    private static String login(String fromDate, String toDate,
                                String startTime, String endTime,
                                String days, String weekDays) {
        return "{\"success\":\"LoggedIn Successfully.\",\"status\":1,\"offLine\":1,\"data\":["
                + "{\"fromDate\":\"" + fromDate + "\",\"toDate\":\"" + toDate + "\""
                + (startTime == null ? "" : ",\"startTime\":\"" + startTime + "\"")
                + (endTime == null ? "" : ",\"endTime\":\"" + endTime + "\"")
                + ",\"type\":\"image\","
                + "\"url\":\"https://sandbox.birrung.com.au/uploads/screens/a.png\","
                + "\"fileSize\":346377,\"pptData\":\"\",\"content_updated\":1"
                + (days == null ? "" : ",\"days\":\"" + days + "\"")
                + (weekDays == null ? "" : ",\"weekDays\":" + weekDays)
                + "}],\"futured_sessions\":[],\"MQTT_URL\":\"tcp://162.214.70.64:1883\"}";
    }

    private static ContentSchedule parse(String json) {
        return ContentSchedule.parse(json, "c", "m", null);
    }

    /** Whether anything is scheduled on that date at that time. */
    private static boolean playing(ContentSchedule s, String date, int h, int m) {
        return s.getActivePlaylistAt(at(h, m), date) != null;
    }

    // ----------------------------------------------- hours + days (the captured payload)

    @Test
    public void hoursAndDaysPlayThoseHoursOnThoseDaysOnly() {
        // Captured from sandbox/apklogin on 30 December 2026.
        ContentSchedule s = parse(login("", "", "09:00", "12:00:59",
                "mon|wed|fri|sat|sun", "[1,3,5,6,7]"));

        assertTrue("inside the window on a selected day", playing(s, MON, 10, 0));
        assertTrue(playing(s, WED, 9, 0));
        assertTrue("the window is inclusive to its last second", playing(s, SUN, 12, 0));

        assertFalse("before the window", playing(s, MON, 8, 59));
        assertFalse("after the window", playing(s, MON, 13, 0));
        assertFalse("a day that was not selected", playing(s, TUE, 10, 0));
        assertFalse(playing(s, THU, 10, 0));
    }

    @Test
    public void theOtherCapturedPayloadPlaysMondayAndSaturdayNineToFive() {
        ContentSchedule s = parse(login("", "", "09:00", "17:00:59", "mon|sat", "[1,6]"));

        assertTrue(playing(s, MON, 12, 0));
        assertTrue(playing(s, SAT, 17, 0));
        assertFalse(playing(s, SAT, 17, 1));
        assertFalse(playing(s, SUN, 12, 0));
    }

    // ----------------------------------------------- no hours + days

    @Test
    public void blankHoursWithDaysPlayAllDayOnThoseDays() {
        // The case Ananth raised: the operator ticked the days and left the times alone.
        ContentSchedule s = parse(login("", "", "", "", "mon|wed|fri", "[1,3,5]"));

        assertTrue("the first second of a selected day", playing(s, MON, 0, 0));
        assertTrue(playing(s, WED, 12, 0));
        assertTrue("the last minute of a selected day", playing(s, FRI, 23, 59));

        assertFalse("a day that was not selected", playing(s, TUE, 12, 0));
        assertFalse(playing(s, SAT, 12, 0));
        assertFalse(playing(s, SUN, 0, 0));
    }

    @Test
    public void blankHoursCountAsAFullDaySessionRatherThanATimedOne() {
        // It has to rank as full-day, or it would outrank the timed sessions it is meant to
        // sit underneath.
        Playlist p = parse(login("", "", "", "", "mon", "[1]")).playlists.get(0);
        assertTrue("a session with no hours covers the whole day", p.isFullDay());
        assertFalse("and does not run past midnight into the next day", p.crossesMidnight());
    }

    @Test
    public void aTimedSessionStillBeatsAnAllDayWeekdaySession() {
        // An all-day Monday session with a lunch session inside it: lunch wins while it is on,
        // and the all-day session resumes afterwards rather than being lost for the day.
        String json = "{\"status\":1,\"offLine\":1,\"data\":["
                + "{\"fromDate\":\"\",\"toDate\":\"\",\"startTime\":\"\",\"endTime\":\"\","
                + "\"type\":\"image\",\"url\":\"https://x/all-day.png\",\"fileSize\":1,"
                + "\"days\":\"mon\",\"weekDays\":[1]},"
                + "{\"fromDate\":\"\",\"toDate\":\"\",\"startTime\":\"12:00\",\"endTime\":\"13:00:59\","
                + "\"type\":\"image\",\"url\":\"https://x/lunch.png\",\"fileSize\":1}"
                + "],\"futured_sessions\":[]}";
        ContentSchedule s = parse(json);

        assertEquals("all-day.png", fileNameAt(s, MON, 11, 0));
        assertEquals("the timed session wins inside its hours",
                "lunch.png", fileNameAt(s, MON, 12, 30));
        assertEquals("and the all-day session comes back afterwards",
                "all-day.png", fileNameAt(s, MON, 14, 0));
    }

    private static String fileNameAt(ContentSchedule s, String date, int h, int m) {
        Playlist p = s.getActivePlaylistAt(at(h, m), date);
        assertNotNull("nothing scheduled at " + date + " " + h + ":" + m, p);
        String url = p.files.get(0).url;
        return url.substring(url.lastIndexOf('/') + 1);
    }

    // ----------------------------------------------- no hours, no days

    @Test
    public void blankHoursAndNoDaysAreAForeverSession() {
        ContentSchedule s = parse(login("", "", "", "", "", "[]"));

        for (String d : new String[] { MON, TUE, WED, THU, FRI, SAT, SUN }) {
            assertTrue("forever session on " + d + " at midnight", playing(s, d, 0, 0));
            assertTrue("forever session on " + d + " at noon", playing(s, d, 12, 0));
            assertTrue("forever session on " + d + " at 23:59", playing(s, d, 23, 59));
        }
    }

    @Test
    public void absentTimeFieldsBehaveTheSameAsBlankOnes() {
        // Older payloads leave the keys out entirely rather than sending them empty.
        ContentSchedule s = parse(login("", "", null, null, "tue", "[2]"));
        assertTrue(playing(s, TUE, 3, 0));
        assertFalse(playing(s, WED, 3, 0));
    }

    // ----------------------------------------------- one end blank

    @Test
    public void aBlankEndTimeRunsToTheEndOfTheDay() {
        ContentSchedule s = parse(login("", "", "09:00", "", null, null));
        assertFalse(playing(s, MON, 8, 59));
        assertTrue(playing(s, MON, 9, 0));
        assertTrue(playing(s, MON, 23, 59));
    }

    @Test
    public void aBlankStartTimeRunsFromTheStartOfTheDay() {
        ContentSchedule s = parse(login("", "", "", "17:00:59", null, null));
        assertTrue(playing(s, MON, 0, 0));
        assertTrue(playing(s, MON, 17, 0));
        assertFalse(playing(s, MON, 17, 1));
    }

    // ----------------------------------------------- dates on top

    @Test
    public void datesWithBlankHoursPlayAllDayOnThoseDatesOnly() {
        ContentSchedule s = parse(login(WED, FRI, "", "", null, null));

        assertFalse("the day before the range", playing(s, TUE, 12, 0));
        assertTrue("the first day of the range, from midnight", playing(s, WED, 0, 0));
        assertTrue(playing(s, THU, 12, 0));
        assertTrue("the last day of the range, to the end of it", playing(s, FRI, 23, 59));
        assertFalse("the day after the range", playing(s, SAT, 12, 0));
    }

    @Test
    public void datesWithHoursPlayThoseHoursOnThoseDatesOnly() {
        ContentSchedule s = parse(login(WED, FRI, "09:00", "12:00:59", null, null));

        assertFalse(playing(s, WED, 8, 0));
        assertTrue(playing(s, WED, 10, 0));
        assertFalse(playing(s, WED, 13, 0));
        assertFalse("outside the range even inside the hours", playing(s, SAT, 10, 0));
    }

    @Test
    public void datesAndDaysMustBothHold() {
        // A fortnight-long session that is only meant to run on weekends.
        ContentSchedule s = parse(login(MON, SUN, "", "", "sat|sun", "[6,7]"));

        assertFalse("a weekday inside the range", playing(s, WED, 12, 0));
        assertTrue("a weekend day inside the range", playing(s, SAT, 12, 0));
        assertTrue(playing(s, SUN, 12, 0));
    }

    // ----------------------------------------------- the deliberate limit

    @Test
    public void anUnreadableTimeIsNotTreatedAsAllDay() {
        // "The operator did not set hours" and "the hours are corrupt" are different claims.
        // Only the first means all day; the second must not silently put a session on air.
        ContentSchedule s = parse(login("", "", "not-a-time", "12:00", null, null));
        assertNull(playing(s, MON, 10, 0) ? s.getActivePlaylistAt(at(10, 0), MON) : null);
        assertFalse(playing(s, MON, 10, 0));
    }
}
