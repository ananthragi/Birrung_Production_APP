package au.com.birrung.tv.signage.playlist;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;

/**
 * Decides whether the backend still needs to be told that this screen's playlist content is
 * downloaded, and identifies one particular set of content so the same news is not sent twice.
 *
 * <p>Deliberately free of Android types: this is the rule that governs how often the screen
 * talks to the server, so it is worth being able to test on its own.
 */
public final class PlaylistReadiness {

    private PlaylistReadiness() { }

    /**
     * A stable identifier for one exact set of playlist content.
     *
     * <p>Built from the local file names, which already fold in each item's URL, so it changes
     * precisely when the content does: adding, removing or replacing an item gives a different
     * value, while a reorder or a duration change -- neither of which alters what has to be on
     * disk -- gives the same one. Sorted first so the order items arrive in cannot make
     * unchanged content look new.
     *
     * <p>FNV-1a rather than {@code String.hashCode()}: the value is persisted and compared
     * across app versions and devices, and FNV-1a's 64 bits make a collision -- which would
     * silently suppress one report -- vanishingly unlikely.
     */
    public static String fingerprint(Collection<String> localFileNames) {
        if (localFileNames == null || localFileNames.isEmpty()) return "";
        List<String> names = new ArrayList<>(localFileNames);
        Collections.sort(names);

        long hash = 0xcbf29ce484222325L;          // FNV-1a 64-bit offset basis
        for (String n : names) {
            if (n == null) continue;
            for (int i = 0; i < n.length(); i++) {
                hash ^= n.charAt(i);
                hash *= 0x100000001b3L;           // FNV prime
            }
            hash ^= '\n';
            hash *= 0x100000001b3L;
        }
        return names.size() + "-" + Long.toHexString(hash);
    }

    /**
     * What gets recorded once the server confirms: the content set, tied to the screen that
     * reported it.
     *
     * <p>Signing out clears the screen's own preferences but not this file, so without the
     * session in the mark a device re-activated as a DIFFERENT screen would find the previous
     * screen's confirmation, decide the news had already been sent, and stay silent for good --
     * while the backend waited for a report from a session it had never heard from. Pairing the
     * two means a confirmation only ever counts for the screen that earned it.
     */
    public static String mark(String sessionId, String fingerprint) {
        if (fingerprint == null || fingerprint.isEmpty()) return "";
        String s = sessionId == null ? "" : sessionId.trim();
        return s + "|" + fingerprint;
    }

    /**
     * Whether to send a report now.
     *
     * <p>Three things must hold. There has to be playlist content at all; all of it has to be
     * on disk, because the claim being made is that the screen could play it with the network
     * unplugged; and this exact content must not already have been confirmed. The last
     * condition is what keeps a routine sync -- which finds everything present and downloads
     * nothing -- from posting on every pass.
     *
     * @param fingerprint   the current content set, or "" when there is no playlist content
     * @param lastConfirmed the set last confirmed by the server, or null/"" if none
     * @param allPresent    whether every playlist item is on local storage
     */
    public static boolean shouldReport(String fingerprint, String lastConfirmed,
                                       boolean allPresent) {
        return shouldReport(fingerprint, lastConfirmed, allPresent, false);
    }

    /**
     * @param announced the server said "content_updated" and is waiting to be told the screen
     *                  has caught up. It clears that flag when the screen reports, so a
     *                  re-check that finds nothing actually changed must STILL answer -- the
     *                  question was "have you caught up?", and the answer is yes. Staying
     *                  silent because the content matched would leave the flag raised for good,
     *                  and every later check would re-fetch every manifest to no purpose.
     */
    public static boolean shouldReport(String fingerprint, String lastConfirmed,
                                       boolean allPresent, boolean announced) {
        if (fingerprint == null || fingerprint.isEmpty()) return false;
        if (!allPresent) return false;
        return announced || !fingerprint.equals(lastConfirmed);
    }
}
