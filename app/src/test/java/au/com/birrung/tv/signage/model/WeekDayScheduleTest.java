package au.com.birrung.tv.signage.model;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * The "Plays on" weekday selection, against the exact login payloads captured from the sandbox
 * server after Ananth added the feature.
 *
 * <p>December 2026 is used throughout because its first full week lines up conveniently:
 * <pre>
 *   Mon 2026-12-07   Tue 12-08   Wed 12-09   Thu 12-10   Fri 12-11   Sat 12-12   Sun 12-13
 * </pre>
 */
public class WeekDayScheduleTest {

    /** The real payload, with only the "days"/"weekDays" pair varying between cases. */
    private static String login(String days, String weekDays) {
        return "{\"success\":\"LoggedIn Successfully.\",\"status\":1,\"offLine\":1,\"data\":["
                + "{\"fromDate\":\"\",\"toDate\":\"\",\"startTime\":\"00:00\",\"endTime\":\"23:59:59\","
                + "\"type\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/screens/a.jpg\","
                + "\"fileSize\":\"0\",\"pptData\":\"\",\"content_updated\":1"
                + (days == null ? "" : ",\"days\":\"" + days + "\"")
                + (weekDays == null ? "" : ",\"weekDays\":" + weekDays)
                + "}],\"futured_sessions\":[],\"MQTT_URL\":\"tcp://162.214.70.64:1883\"}";
    }

    private static final String MON = "2026-12-07";
    private static final String TUE = "2026-12-08";
    private static final String WED = "2026-12-09";
    private static final String THU = "2026-12-10";
    private static final String FRI = "2026-12-11";
    private static final String SAT = "2026-12-12";
    private static final String SUN = "2026-12-13";

    private static final String[] WEEK = { MON, TUE, WED, THU, FRI, SAT, SUN };

    private static int at(int h, int m) { return h * 3600 + m * 60; }

    /** The days of WEEK on which the schedule has something to play at noon. */
    private static String playingDays(ContentSchedule s) {
        StringBuilder sb = new StringBuilder();
        for (String d : WEEK) {
            if (s.getActivePlaylistAt(at(12, 0), d) == null) continue;
            if (sb.length() > 0) sb.append('|');
            sb.append(WeekDays.describe(1 << (WeekDays.isoWeekday(d) - 1)));
        }
        return sb.toString();
    }

    // ------------------------------------------------- the four captured payloads

    @Test
    public void tuesdayAndSaturdayOnly() {
        assertEquals("tue|sat", playingDays(
                ContentSchedule.parse(login("tue|sat", "[2,6]"), "c", "m", null)));
    }

    @Test
    public void mondayTuesdaySaturdaySunday() {
        assertEquals("mon|tue|sat|sun", playingDays(
                ContentSchedule.parse(login("mon|tue|sat|sun", "[1,2,6,7]"), "c", "m", null)));
    }

    @Test
    public void mondayOnly() {
        assertEquals("mon", playingDays(
                ContentSchedule.parse(login("mon", "[1]"), "c", "m", null)));
    }

    @Test
    public void weekendOnly() {
        assertEquals("sat|sun", playingDays(
                ContentSchedule.parse(login("sat|sun", "[6,7]"), "c", "m", null)));
    }

    // ------------------------------------------------- the ISO numbering

    @Test
    public void theBackendNumbersMondayAsOneAndSundayAsSeven() {
        // Calendar.DAY_OF_WEEK counts Sunday as 1; reading the payload with that numbering
        // would shift every session by a day. These seven are the whole contract.
        assertEquals(1, WeekDays.isoWeekday(MON));
        assertEquals(2, WeekDays.isoWeekday(TUE));
        assertEquals(3, WeekDays.isoWeekday(WED));
        assertEquals(4, WeekDays.isoWeekday(THU));
        assertEquals(5, WeekDays.isoWeekday(FRI));
        assertEquals(6, WeekDays.isoWeekday(SAT));
        assertEquals(7, WeekDays.isoWeekday(SUN));
    }

    @Test
    public void sundayIsSevenNotZero() {
        // The one that a (dow % 7) conversion gets wrong, and the one the portal lists last.
        ContentSchedule s = ContentSchedule.parse(login("sun", "[7]"), "c", "m", null);
        assertNotNull(s.getActivePlaylistAt(at(12, 0), SUN));
        assertNull(s.getActivePlaylistAt(at(12, 0), MON));
    }

    // ------------------------------------------------- nothing selected means every day

    @Test
    public void aSessionWithNoWeekdayFieldsRunsEveryDay() {
        // Every session configured before this feature existed. Reading a missing field as
        // "no days at all" would blank those screens on the next refresh.
        ContentSchedule s = ContentSchedule.parse(login(null, null), "c", "m", null);
        assertEquals("mon|tue|wed|thu|fri|sat|sun", playingDays(s));
        assertFalse(s.playlists.get(0).hasWeekDays());
    }

    @Test
    public void anEmptySelectionRunsEveryDayRatherThanNever() {
        // An empty array cannot be told apart from "the backend did not say", so it must not
        // be allowed to stop playback.
        assertEquals("mon|tue|wed|thu|fri|sat|sun",
                playingDays(ContentSchedule.parse(login("", "[]"), "c", "m", null)));
    }

    // ------------------------------------------------- the two fields

    @Test
    public void theDaysStringAloneIsEnough() {
        // Belt and braces: if the numeric array is ever dropped the screen keeps working.
        assertEquals("tue|sat",
                playingDays(ContentSchedule.parse(login("tue|sat", null), "c", "m", null)));
    }

    @Test
    public void theWeekDaysArrayAloneIsEnough() {
        assertEquals("tue|sat",
                playingDays(ContentSchedule.parse(login(null, "[2,6]"), "c", "m", null)));
    }

    @Test
    public void junkValuesAreIgnoredRatherThanMatched() {
        assertEquals(WeekDays.EVERY_DAY, WeekDays.fromNames("funday|someday"));
        assertEquals(WeekDays.EVERY_DAY, WeekDays.fromArray(new org.json.JSONArray()));
        assertFalse(WeekDays.includes(WeekDays.fromNames("mon"), 0));
        assertFalse(WeekDays.includes(WeekDays.fromNames("mon"), 8));
        assertEquals(-1, WeekDays.isoWeekday("not a date"));
        assertEquals(-1, WeekDays.isoWeekday(""));
        assertEquals(-1, WeekDays.isoWeekday(null));
    }

    @Test
    public void fullDayNamesAndStrayWhitespaceStillMatch() {
        assertEquals(WeekDays.fromNames("mon|tue"), WeekDays.fromNames(" Monday , Tuesday "));
    }

    // ------------------------------------------------- interaction with the rest

    @Test
    public void aSessionRunningPastMidnightBelongsToTheDayItStartedOn() {
        // A Friday session 22:00 -> 02:00 is still Friday's session at 01:00 on the Saturday.
        String json = "{\"data\":[{\"fromDate\":\"\",\"toDate\":\"\",\"startTime\":\"22:00\","
                + "\"endTime\":\"02:00:59\",\"type\":\"image\",\"url\":\"https://x/a.jpg\","
                + "\"days\":\"fri\",\"weekDays\":[5]}]}";
        ContentSchedule s = ContentSchedule.parse(json, "c", "m", null);

        assertNotNull("22:30 Friday", s.getActivePlaylistAt(at(22, 30), FRI));
        assertNotNull("01:00 Saturday, still inside Friday's session",
                s.getActivePlaylistAt(at(1, 0), SAT));
        assertNull("01:00 Sunday is nobody's Friday", s.getActivePlaylistAt(at(1, 0), SUN));
        assertNull("22:30 Saturday is outside the Friday selection",
                s.getActivePlaylistAt(at(22, 30), SAT));
    }

    @Test
    public void datesAndWeekdaysBothHaveToHold() {
        // The portal offers "Selected days" and "Custom Date" separately, but a session can
        // carry both: weekends, and only during the December fortnight.
        String json = "{\"data\":[{\"fromDate\":\"2026-12-07\",\"toDate\":\"2026-12-13\","
                + "\"startTime\":\"00:00\",\"endTime\":\"23:59:59\",\"type\":\"image\","
                + "\"url\":\"https://x/a.jpg\",\"days\":\"sat|sun\",\"weekDays\":[6,7]}]}";
        ContentSchedule s = ContentSchedule.parse(json, "c", "m", null);

        assertNotNull("inside the dates and a selected day", s.getActivePlaylistAt(at(12, 0), SAT));
        assertNull("inside the dates but a weekday", s.getActivePlaylistAt(at(12, 0), WED));
        assertNull("a Saturday outside the dates",
                s.getActivePlaylistAt(at(12, 0), "2026-12-19"));
    }

    @Test
    public void aWeekdaySessionOutranksAnEverydaySessionOnItsOwnDay() {
        // Both are all-day; the one pinned to Monday was configured for today deliberately.
        String json = "{\"data\":["
                + "{\"startTime\":\"00:00\",\"endTime\":\"23:59:59\",\"type\":\"image\","
                + "\"url\":\"https://x/everyday.jpg\"},"
                + "{\"startTime\":\"00:00\",\"endTime\":\"23:59:59\",\"type\":\"image\","
                + "\"url\":\"https://x/monday.jpg\",\"days\":\"mon\",\"weekDays\":[1]}]}";
        ContentSchedule s = ContentSchedule.parse(json, "c", "m", null);

        Playlist monday = s.getActivePlaylistAt(at(12, 0), MON);
        assertNotNull(monday);
        assertTrue("the Monday session wins on Monday", monday.hasWeekDays());

        Playlist tuesday = s.getActivePlaylistAt(at(12, 0), TUE);
        assertNotNull("the everyday session still covers the rest of the week", tuesday);
        assertFalse(tuesday.hasWeekDays());
    }

    @Test
    public void contentForAnotherDayIsStillDownloadedToday() {
        // The whole point of the offline design: Saturday's artwork has to be on disk before
        // Saturday. Weekday selection decides what PLAYS, never what is fetched.
        ContentSchedule s = ContentSchedule.parse(login("sat", "[6]"), "c", "m", null);
        assertNull("nothing plays on a Monday", s.getActivePlaylistAt(at(12, 0), MON));
        assertEquals("but the file is still in the download set", 1, s.allFiles().size());
    }

    @Test
    public void theSelectionIsReportedBackTheWayTheBackendWroteIt() {
        ContentSchedule s = ContentSchedule.parse(login("mon|tue|sat|sun", "[1,2,6,7]"), "c", "m", null);
        assertEquals("mon|tue|sat|sun", s.playlists.get(0).weekDaysLabel());
        assertEquals("every day",
                ContentSchedule.parse(login(null, null), "c", "m", null)
                        .playlists.get(0).weekDaysLabel());
    }

    @Test
    public void theSelectionSurvivesBeingStoredAndReloaded() throws Exception {
        // Schedules are saved as JSON and re-parsed on reboot; losing the field offline would
        // play Saturday's content on a Monday with no network to correct it.
        String stored = ContentSchedule.bundle(
                new org.json.JSONObject(login("tue|sat", "[2,6]")).optJSONArray("data").toString(),
                new org.json.JSONArray());
        assertEquals("tue|sat", playingDays(ContentSchedule.parse(stored, "c", "m", null)));
    }
}
