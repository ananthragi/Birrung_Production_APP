package au.com.birrung.tv.signage.status;

import org.json.JSONObject;

import java.util.Locale;

/**
 * Reads the schedule endpoint's reply for one thing only: has this screen's activation code
 * been taken away?
 *
 * <p>When a screen is deleted in the admin portal its activation code stops existing, and
 * "getMQTTscreens" answers with HTTP 200 and <code>{"error":"No Activation Code Found"}</code>
 * instead of a schedule. Until this check existed the reply simply failed to parse -- the
 * listener reached for "status", threw, and was swallowed -- so a deleted screen carried on
 * playing yesterday's content forever and never returned to the login page.
 *
 * <p>Plain Java on purpose -- no Android types -- so the rule can be pinned down by JVM tests.
 *
 * <h3>Why the rule is narrow</h3>
 * Acting on this means wiping the screen's session and sending it back to a login page that,
 * on a shop wall, nobody is standing in front of. Getting it wrong is expensive, so a reply
 * only counts as a revocation when it is a real answer from the application (it parsed as the
 * endpoint's JSON) <em>and</em> it names the activation code. A timeout, a captive portal, a
 * gateway error page or a generic server fault says nothing about the activation code, so none
 * of them can trip this; they leave the screen playing, which is what a signage screen should
 * do when the network misbehaves.
 */
public final class ActivationCheck {

    private ActivationCheck() { }

    /**
     * The value {@code MQTTAPicall}'s callback carries when the code is gone. Deliberately not
     * "0": that already means "no play found", an ordinary empty-schedule answer that must
     * leave the screen signed in.
     */
    public static final String STATUS_REVOKED = "revoked";

    /** Whether this reply means the activation code no longer exists. */
    public static boolean revoked(JSONObject response) {
        if (response == null) return false;
        // A reply that carries a schedule is a working screen, whatever else is in it.
        if ("1".equals(response.optString("status", ""))) return false;
        return namesTheCode(response.optString("error", ""))
                || namesTheCode(response.optString("message", ""));
    }

    /**
     * Matches on "activation code" rather than on the exact sentence, so a reworded message
     * ("Activation Code Not Found", "Invalid activation code") still signs the screen out.
     * Anything that does not mention it -- "Internal Server Error", "Database unavailable" --
     * is left alone and retried on the next poll.
     */
    private static boolean namesTheCode(String text) {
        if (text == null) return false;
        String t = text.toLowerCase(Locale.US);
        if (t.length() > 200) return false;   // a page, not a short verdict
        return t.contains("activation code");
    }
}
