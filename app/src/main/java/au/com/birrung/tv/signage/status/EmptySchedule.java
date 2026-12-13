package au.com.birrung.tv.signage.status;

import org.json.JSONObject;

import java.util.Locale;

/**
 * Reads a schedule reply for one thing only: does this screen exist but have nothing scheduled?
 *
 * <p>A screen with no sessions configured answers with HTTP 200 and
 * <code>{"error":"No Play Found"}</code> instead of a schedule, from both "apklogin" and
 * "getMQTTscreens". That is not a failure: the activation code is good and the screen is a real
 * screen, the operator simply has not given it any content yet.
 *
 * <p>Both endpoints used to treat it as one. At login the message was shown as an activation
 * error and the screen was left stranded on the login page, so a newly created screen could not
 * be commissioned until someone had added content to it first. On refresh the reply reached for
 * "status", threw, and was swallowed by the catch -- so a screen whose content had just been
 * removed went on playing it indefinitely.
 *
 * <p>Plain Java on purpose -- no Android types -- so the rule can be pinned down by JVM tests.
 *
 * <h3>Why the rule is narrow</h3>
 * Acting on this blanks the screen. A reply therefore only counts when it is a real answer from
 * the application (it parsed as the endpoint's JSON) <em>and</em> it says in so many words that
 * there is no play. A timeout, a captive portal, a gateway error page or a generic server fault
 * says nothing about what is scheduled, so none of them can trip this and the screen keeps
 * playing -- which is what a signage screen should do when the network misbehaves.
 *
 * <p>In particular a bare <code>{"status":0,"data":[]}</code> is deliberately NOT matched. It
 * is indistinguishable from a backend fault that happens to answer that way, and the cost of
 * being wrong is a blank wall in a shop.
 *
 * @see ActivationCheck for the neighbouring case -- the code itself having been deleted, which
 *      signs the screen out instead of blanking it.
 */
public final class EmptySchedule {

    private EmptySchedule() { }

    /**
     * The value {@code MQTTAPicall}'s callback carries when the screen has nothing scheduled.
     *
     * <p>Deliberately not "0". That is the generic failure the callback has always used, and it
     * is ignored by the player; this one has to be acted on, by clearing the schedule and
     * showing the "no content configured" screen.
     */
    public static final String STATUS_NO_CONTENT = "no_content";

    /** Whether this reply means the screen is fine but has nothing scheduled. */
    public static boolean announcedIn(JSONObject response) {
        if (response == null) return false;
        // A reply that carries a schedule is a screen with content, whatever else is in it.
        if ("1".equals(response.optString("status", ""))) return false;
        return saysNoPlay(response.optString("error", ""))
                || saysNoPlay(response.optString("message", ""));
    }

    /** The server's own wording, for the log line. */
    public static String reason(JSONObject response) {
        if (response == null) return "no play found";
        String error = response.optString("error", "");
        if (!error.isEmpty()) return error;
        String message = response.optString("message", "");
        return message.isEmpty() ? "no play found" : message;
    }

    /**
     * Matches on "no play" rather than on the exact sentence, so a reworded message ("No Play
     * Found", "no plays found", "Play not found") still clears the screen. Anything that does
     * not say it -- "Internal Server Error", "Database unavailable" -- is left alone and
     * retried on the next poll.
     */
    private static boolean saysNoPlay(String text) {
        if (text == null) return false;
        String t = text.toLowerCase(Locale.US);
        if (t.length() > 200) return false;   // a page, not a short verdict
        return t.contains("no play") || t.contains("play not found");
    }
}
