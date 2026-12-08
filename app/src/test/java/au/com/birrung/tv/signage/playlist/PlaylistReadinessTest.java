package au.com.birrung.tv.signage.playlist;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

/**
 * When the screen tells the backend that its playlist content is downloaded.
 *
 * <p>Two mistakes matter here and they are not equally priced. Reporting too often turns every
 * sync into a request from every screen in the field; never reporting leaves the admin panel
 * showing a screen as out of date forever. So the rule is: report exactly once per distinct set
 * of content, and only once all of it would survive the network being unplugged.
 */
public class PlaylistReadinessTest {

    private static final String A = "pl1a_aaa.jpg";
    private static final String B = "pl1a_bbb.mp4";
    private static final String C = "pl1a_ccc.png";

    // ---------------------------------------------------------------- identifying content

    @Test
    public void theSameContentAlwaysGivesTheSameFingerprint() {
        assertEquals(PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)),
                     PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)));
    }

    @Test
    public void theOrderItemsArriveInDoesNotMatter() {
        // A reorder in the admin panel changes nothing about what has to be on disk, so it must
        // not look like new content and trigger another report.
        assertEquals(PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)),
                     PlaylistReadiness.fingerprint(Arrays.asList(C, A, B)));
    }

    @Test
    public void addingRemovingOrReplacingAnItemChangesTheFingerprint() {
        String three = PlaylistReadiness.fingerprint(Arrays.asList(A, B, C));
        assertNotEquals("an item was added", three,
                PlaylistReadiness.fingerprint(Arrays.asList(A, B, C, "pl1a_ddd.jpg")));
        assertNotEquals("an item was removed", three,
                PlaylistReadiness.fingerprint(Arrays.asList(A, B)));
        assertNotEquals("an item was replaced", three,
                PlaylistReadiness.fingerprint(Arrays.asList(A, B, "pl1a_zzz.png")));
    }

    @Test
    public void noContentGivesNoFingerprint() {
        assertEquals("", PlaylistReadiness.fingerprint(Collections.<String>emptyList()));
        assertEquals("", PlaylistReadiness.fingerprint(null));
    }

    @Test
    public void theFingerprintStatesHowManyItemsItCovers() {
        assertTrue(PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)).startsWith("3-"));
    }

    // ---------------------------------------------------------------- when to speak

    @Test
    public void readyAndUnreportedContentIsReported() {
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertTrue(PlaylistReadiness.shouldReport(fp, "", true));
        assertTrue(PlaylistReadiness.shouldReport(fp, null, true));
    }

    @Test
    public void contentStillDownloadingIsNotReported() {
        // The claim is that the screen could play this offline, so a missing item means no.
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertFalse(PlaylistReadiness.shouldReport(fp, "", false));
    }

    @Test
    public void theSameContentIsNeverReportedTwice() {
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertFalse("a routine sync that downloaded nothing must stay silent",
                PlaylistReadiness.shouldReport(fp, fp, true));
    }

    @Test
    public void anEditAfterAConfirmedReportIsReportedAgain() {
        String before = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        String after = PlaylistReadiness.fingerprint(Arrays.asList(A, B, C));
        assertTrue(PlaylistReadiness.shouldReport(after, before, true));
    }

    @Test
    public void aScreenWithNoPlaylistContentSaysNothing() {
        assertFalse(PlaylistReadiness.shouldReport("", "", true));
        assertFalse(PlaylistReadiness.shouldReport(null, null, true));
    }

    @Test
    public void aFailedReportIsRetriedBecauseNothingWasRecorded() {
        // The reporter only stores the fingerprint once the server confirms, so the next
        // completed sync sees an unreported set and tries again.
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertTrue(PlaylistReadiness.shouldReport(fp, "", true));   // first attempt, failed
        assertTrue(PlaylistReadiness.shouldReport(fp, "", true));   // so still outstanding
    }

    // ---------------------------------------------------------------- whose confirmation it is

    @Test
    public void aConfirmationBelongsToTheScreenThatEarnedIt() {
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertNotEquals(PlaylistReadiness.mark("77@siz3", fp),
                        PlaylistReadiness.mark("94@hry5", fp));
    }

    @Test
    public void reActivatingAsAnotherScreenReportsAgainEvenWithIdenticalContent() {
        // Signing out clears the screen's own preferences but not this record. A device
        // re-activated as a different screen must not inherit the previous screen's
        // confirmation and fall silent for good.
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B, C));
        String confirmedByOld = PlaylistReadiness.mark("77@siz3", fp);
        assertTrue(PlaylistReadiness.shouldReport(
                PlaylistReadiness.mark("94@hry5", fp), confirmedByOld, true));
    }

    @Test
    public void theSameScreenWithTheSameContentStaysSilent() {
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B, C));
        String mark = PlaylistReadiness.mark("77@siz3", fp);
        assertFalse(PlaylistReadiness.shouldReport(mark, mark, true));
    }

    @Test
    public void theSameScreenReportsAgainOnceItsContentChanges() {
        String before = PlaylistReadiness.mark("77@siz3", PlaylistReadiness.fingerprint(Arrays.asList(A, B)));
        String after = PlaylistReadiness.mark("77@siz3", PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)));
        assertTrue(PlaylistReadiness.shouldReport(after, before, true));
    }

    @Test
    public void noContentStillMeansNoMarkAndNothingToSay() {
        assertEquals("", PlaylistReadiness.mark("77@siz3", ""));
        assertEquals("", PlaylistReadiness.mark("77@siz3", null));
        assertFalse(PlaylistReadiness.shouldReport(PlaylistReadiness.mark("77@siz3", ""), "", true));
    }

    @Test
    public void aMissingSessionIdStillProducesAUsableMark() {
        String fp = PlaylistReadiness.fingerprint(Arrays.asList(A, B));
        assertEquals(PlaylistReadiness.mark(null, fp), PlaylistReadiness.mark("", fp));
        assertTrue(PlaylistReadiness.shouldReport(PlaylistReadiness.mark(null, fp), "", true));
    }

    // ---------------------------------------------------------------- answering the server

    @Test
    public void anAnnouncedUpdateIsAcknowledgedEvenWhenNothingChanged() {
        // The server lowers its flag only when the screen reports. A re-check that finds the
        // content identical must still answer, or the flag stays raised for good and every
        // later check re-fetches every manifest for nothing.
        String mark = PlaylistReadiness.mark("77@siz3",
                PlaylistReadiness.fingerprint(Arrays.asList(A, B, C)));
        assertFalse("no announcement -> stay silent",
                PlaylistReadiness.shouldReport(mark, mark, true, false));
        assertTrue("the server asked -> answer",
                PlaylistReadiness.shouldReport(mark, mark, true, true));
    }

    @Test
    public void anAnnouncementStillWaitsForTheContentToBeLocal() {
        // Being asked does not make a half-downloaded screen ready.
        String mark = PlaylistReadiness.mark("77@siz3",
                PlaylistReadiness.fingerprint(Arrays.asList(A, B)));
        assertFalse(PlaylistReadiness.shouldReport(mark, mark, false, true));
    }

    @Test
    public void anAnnouncementOnAScreenWithNoPlaylistsSaysNothing() {
        assertFalse(PlaylistReadiness.shouldReport("", "", true, true));
    }
}
