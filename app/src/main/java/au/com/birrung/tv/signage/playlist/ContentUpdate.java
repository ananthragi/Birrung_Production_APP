package au.com.birrung.tv.signage.playlist;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Reads the backend's "content_updated" announcement.
 *
 * <p>A playlist keeps the same "/play/&lt;code&gt;" URL for its whole life. Adding an item,
 * removing one, reordering them or changing how long one is shown all leave the schedule
 * byte-for-byte identical, so no amount of comparing schedules can reveal that anything
 * happened. This flag is the server saying so, and it is the only dependable signal that a
 * playlist's contents have moved on.
 *
 * <p>Deliberately free of Android types: it is the rule that decides whether a screen goes and
 * fetches new content, so it is worth being able to test on its own.
 */
public final class ContentUpdate {

    private ContentUpdate() { }

    /**
     * Whether a value of the flag means yes.
     *
     * <p>Lenient about the form, strict about the meaning. The field has been seen as the number
     * 1 and as the string "1", and the two mistakes are not equally priced: reading a "no" as
     * "yes" costs one wasted request, while reading a "yes" as "no" leaves a screen showing
     * content the client has already changed. So every recognised affirmative counts, and
     * everything else -- including null, empty and unexpected values -- means no.
     */
    public static boolean means(String value) {
        if (value == null) return false;
        String v = value.trim();
        return "1".equals(v) || "true".equalsIgnoreCase(v);
    }

    /**
     * Whether a JSON document announces updated playlist content.
     *
     * <p>Used for the MQTT payload, which has historically been a bare trigger whose body was
     * ignored ("CALL_API") and is not guaranteed to be JSON at all. Anything that cannot be
     * read means nothing was said -- never that content changed.
     */
    public static boolean announcedIn(String json) {
        try {
            String t = json == null ? "" : json.trim();
            if (!t.startsWith("{")) return false;
            return announcedInSchedule(new JSONObject(t));
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * Whether a schedule response announces updated content, wherever the flag is carried.
     *
     * <p>The backend puts "content_updated" on each session inside "data", not on the response
     * itself. Reading only the root therefore found nothing and silently answered "no" to every
     * announcement the server made -- which is the whole mechanism for noticing a playlist edit,
     * since editing a playlist leaves its URL, and so the schedule, byte-for-byte identical.
     *
     * <p>Checks the root as well, so that a backend which later moves the flag up a level, or an
     * MQTT payload that carries it bare, both keep working without another change here.
     */
    public static boolean announcedInSchedule(JSONObject root) {
        if (root == null) return false;
        if (means(root.optString("content_updated", "0"))) return true;
        return anyItemAnnounces(root.optJSONArray("data"))
                || anyItemAnnounces(root.optJSONArray("futured_sessions"));
    }

    private static boolean anyItemAnnounces(JSONArray arr) {
        if (arr == null) return false;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null && means(o.optString("content_updated", "0"))) return true;
        }
        return false;
    }
}
