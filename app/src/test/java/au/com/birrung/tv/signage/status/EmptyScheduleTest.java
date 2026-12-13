package au.com.birrung.tv.signage.status;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

/**
 * "This screen has nothing scheduled" versus everything else it could be.
 *
 * <p>The replies below were captured from the sandbox server on 13 December 2026, against both
 * "apklogin" and "getMQTTscreens".
 */
public class EmptyScheduleTest {

    private static JSONObject json(String s) throws Exception { return new JSONObject(s); }

    // ---------------------------------------------------------------- it fires

    @Test
    public void theServersOwnReplyIsRecognised() throws Exception {
        // Verbatim, from a screen with a valid activation code and no sessions.
        assertTrue(EmptySchedule.announcedIn(json("{\"error\":\"No Play Found\"}")));
    }

    @Test
    public void rewordingAndCasingDoNotMatter() throws Exception {
        for (String body : new String[]{
                "{\"error\":\"no play found\"}",
                "{\"error\":\"NO PLAY FOUND\"}",
                "{\"error\":\"No Plays Found\"}",
                "{\"error\":\"Play not found\"}",
                "{\"message\":\"No Play Found\"}"}) {
            assertTrue(body, EmptySchedule.announcedIn(json(body)));
        }
    }

    @Test
    public void theServersWordingIsCarriedThroughForTheLog() throws Exception {
        assertEquals("No Play Found", EmptySchedule.reason(json("{\"error\":\"No Play Found\"}")));
        assertEquals("No Play Found", EmptySchedule.reason(json("{\"message\":\"No Play Found\"}")));
        assertEquals("no play found", EmptySchedule.reason(json("{}")));
        assertEquals("no play found", EmptySchedule.reason(null));
    }

    // ---------------------------------------------------------------- it must not fire

    @Test
    public void aWrongActivationCodeIsNotAnEmptySchedule() throws Exception {
        // The exact reply "apklogin" gives for a code that does not exist. Matching this would
        // sign a screen in on any well-formed guess, which is the worst outcome of the lot.
        assertFalse(EmptySchedule.announcedIn(json(
                "{\"error\":\"Incorrect activation code. Please check your code or enter"
                + " a different one\",\"status\":0}")));
    }

    @Test
    public void aDeletedScreenIsNotAnEmptySchedule() throws Exception {
        // That one signs the screen out instead; the two must never both fire.
        JSONObject deleted = json("{\"error\":\"No Activation Code Found\"}");
        assertTrue(ActivationCheck.revoked(deleted));
        assertFalse(EmptySchedule.announcedIn(deleted));
    }

    @Test
    public void aScheduleIsNeverTreatedAsEmptyHoweverItIsWorded() throws Exception {
        assertFalse(EmptySchedule.announcedIn(json(
                "{\"status\":1,\"offLine\":1,\"data\":[{\"url\":\"https://x/a.jpg\"}]}")));
        // Even if some unrelated field carries the phrase.
        assertFalse(EmptySchedule.announcedIn(json(
                "{\"status\":1,\"error\":\"No Play Found\",\"data\":[]}")));
    }

    @Test
    public void aServerFaultLeavesTheScreenPlaying() throws Exception {
        for (String body : new String[]{
                "{\"error\":\"Internal Server Error\"}",
                "{\"error\":\"Database unavailable\"}",
                "{\"error\":\"Invalid userid format\"}",
                "{\"status\":0}",
                "{}"}) {
            assertFalse(body, EmptySchedule.announcedIn(json(body)));
        }
        assertFalse(EmptySchedule.announcedIn(null));
    }

    @Test
    public void aBareEmptyDataArrayIsNotEnough() throws Exception {
        // Deliberately unmatched: indistinguishable from a backend fault that answers this way,
        // and acting on it blanks the screen.
        assertFalse(EmptySchedule.announcedIn(json("{\"status\":0,\"data\":[]}")));
    }

    @Test
    public void anErrorPageIsNotAVerdict() throws Exception {
        StringBuilder page = new StringBuilder("<html><body>No play found anywhere on ");
        while (page.length() < 400) page.append("this server. ");
        page.append("</body></html>");
        assertFalse(EmptySchedule.announcedIn(
                new JSONObject().put("error", page.toString())));
    }

    // ---------------------------------------------------------------- the pair of them

    @Test
    public void theTwoVerdictsAreMutuallyExclusive() throws Exception {
        // Every short reply either signs the screen out, blanks it, or leaves it alone --
        // never two at once.
        for (String body : new String[]{
                "{\"error\":\"No Play Found\"}",
                "{\"error\":\"No Activation Code Found\"}",
                "{\"error\":\"Incorrect activation code. Please check your code\",\"status\":0}",
                "{\"error\":\"Internal Server Error\"}",
                "{\"status\":1,\"data\":[]}"}) {
            JSONObject o = json(body);
            assertFalse(body, ActivationCheck.revoked(o) && EmptySchedule.announcedIn(o));
        }
    }

    @Test
    public void theTwoStatusCodesAreDistinct() {
        assertFalse(ActivationCheck.STATUS_REVOKED.equals(EmptySchedule.STATUS_NO_CONTENT));
        // And neither collides with the callback's existing values.
        assertFalse("1".equals(EmptySchedule.STATUS_NO_CONTENT));
        assertFalse("0".equals(EmptySchedule.STATUS_NO_CONTENT));
    }
}
