package au.com.birrung.tv.signage.status;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/**
 * Pins down when a screen is sent back to the login page.
 *
 * <p>Two different mistakes are possible and only one of them is cheap. Missing a revocation
 * leaves a deleted screen playing stale content, which someone notices. Inventing one wipes a
 * working screen's session and parks it on a login page in a shop where nobody is waiting to
 * type a code. The "must not" cases below are the ones that matter.
 */
public class ActivationCheckTest {

    private static JSONObject json(String body) throws JSONException {
        return new JSONObject(body);
    }

    // ---- the reply that started this ----

    @Test
    public void theServersActualDeletedScreenReplyRevokes() throws JSONException {
        assertTrue(ActivationCheck.revoked(json("{\"error\":\"No Activation Code Found\"}")));
    }

    @Test
    public void wordingAndCaseMayChangeWithoutBreakingIt() throws JSONException {
        assertTrue(ActivationCheck.revoked(json("{\"error\":\"Activation Code Not Found\"}")));
        assertTrue(ActivationCheck.revoked(json("{\"error\":\"Invalid activation code\"}")));
        assertTrue(ActivationCheck.revoked(json("{\"error\":\"ACTIVATION CODE HAS BEEN REMOVED\"}")));
        assertTrue(ActivationCheck.revoked(json("{\"error\":\"This activation code no longer exists\"}")));
    }

    @Test
    public void theMessageKeyIsReadToo() throws JSONException {
        assertTrue(ActivationCheck.revoked(json("{\"message\":\"No Activation Code Found\"}")));
    }

    // ---- must NOT sign a working screen out ----

    @Test
    public void aWorkingScheduleIsNeverARevocation() throws JSONException {
        assertFalse(ActivationCheck.revoked(json(
                "{\"success\":\"LoggedIn Successfully.\",\"status\":1,\"offLine\":1,"
                        + "\"data\":[],\"MQTT_URL\":\"tcp://162.214.70.64:1883\"}")));
    }

    @Test
    public void aScheduleThatAlsoCarriesAnErrorStringStaysSignedIn() throws JSONException {
        // status 1 means the screen exists; whatever else is in the reply, do not sign out.
        assertFalse(ActivationCheck.revoked(json(
                "{\"status\":1,\"error\":\"activation code warning\",\"data\":[]}")));
    }

    @Test
    public void anOrdinaryServerFaultIsNotARevocation() throws JSONException {
        assertFalse(ActivationCheck.revoked(json("{\"error\":\"Internal Server Error\"}")));
        assertFalse(ActivationCheck.revoked(json("{\"error\":\"Database unavailable\"}")));
        assertFalse(ActivationCheck.revoked(json("{\"error\":\"Too many requests\"}")));
    }

    @Test
    public void anEmptyScheduleIsNotARevocation() throws JSONException {
        // "no play found" -- nothing is scheduled right now. The screen is still registered.
        assertFalse(ActivationCheck.revoked(json("{\"status\":0,\"data\":[]}")));
    }

    @Test
    public void nothingAtAllIsNotARevocation() throws JSONException {
        assertFalse(ActivationCheck.revoked(null));
        assertFalse(ActivationCheck.revoked(json("{}")));
        assertFalse(ActivationCheck.revoked(json("{\"error\":\"\"}")));
    }

    @Test
    public void anErrorPageThatHappensToMentionTheCodeIsIgnored() throws JSONException {
        // A long body is a page, not a verdict. Requiring a short message stops a proxy or
        // debug dump that quotes the phrase from signing every screen out at once.
        StringBuilder page = new StringBuilder("<html><body>Activation code lookup failed");
        while (page.length() < 400) page.append(" and here is a stack trace line");
        page.append("</body></html>");
        JSONObject o = new JSONObject();
        o.put("error", page.toString());
        assertFalse(ActivationCheck.revoked(o));
    }

    // ---- the callback value ----

    @Test
    public void theRevokedStatusIsDistinctFromTheOrdinaryFailure() {
        // "0" already means "no play found", which must leave the screen signed in.
        assertFalse("0".equals(ActivationCheck.STATUS_REVOKED));
        assertFalse("1".equals(ActivationCheck.STATUS_REVOKED));
    }
}
