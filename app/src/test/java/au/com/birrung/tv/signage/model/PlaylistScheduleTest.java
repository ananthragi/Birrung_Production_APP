package au.com.birrung.tv.signage.model;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import au.com.birrung.tv.signage.playlist.PlaylistManifest;

import org.junit.Test;

import java.util.HashMap;
import java.util.Map;

/**
 * Covers the two schedule shapes the backend sends for the playlist feature, using the exact
 * payloads captured from the sandbox server.
 */
public class PlaylistScheduleTest {

    private static final String PLAY_URL = "https://sandbox.birrung.com.au/play/fybjvut924v3";

    /** The real manifest body served by PLAY_URL + "?json=1". */
    private static final String MANIFEST =
            "{\"name\":\"Ananth\",\"version\":\"2026-12-01 01:39:41\",\"slide\":10,\"gap\":false,"
            + "\"items\":["
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_a.png\",\"dur\":10,\"name\":\"a\"},"
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_b.jpg\",\"dur\":10,\"name\":\"b\"},"
            + "{\"kind\":\"video\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_c.mp4\",\"dur\":9,\"name\":\"c\"}"
            + "]}";

    /** Payload 1: three timed sessions, all pointing at the SAME playlist. */
    private static final String TIMED_SESSIONS =
            "{\"data\":["
            + "{\"startTime\":\"09:00\",\"endTime\":\"11:00:59\",\"type\":\"image\",\"url\":\"" + PLAY_URL + "\",\"fileSize\":\"0\",\"pptData\":\"\"},"
            + "{\"startTime\":\"12:00\",\"endTime\":\"15:00:59\",\"type\":\"image\",\"url\":\"" + PLAY_URL + "\",\"fileSize\":\"0\",\"pptData\":\"\"},"
            + "{\"startTime\":\"16:00\",\"endTime\":\"18:00:59\",\"type\":\"image\",\"url\":\"" + PLAY_URL + "\",\"fileSize\":\"0\",\"pptData\":\"\"}"
            + "]}";

    /** Payload 2: an all-day session plus two special dated sessions. */
    private static final String FOREVER_PLUS_SPECIAL =
            "{\"data\":["
            + "{\"startTime\":\"00:00\",\"endTime\":\"24:00:59\",\"type\":\"image\",\"url\":\"" + PLAY_URL + "\",\"fileSize\":\"0\",\"pptData\":\"\"}"
            + "],\"futured_sessions\":["
            + "{\"fromDate\":\"2026-12-25\",\"toDate\":\"2026-12-25\",\"startTime\":\"00:00\",\"endTime\":\"23:59:59\","
            + "\"type\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/screens/special_e127.jpg\",\"fileSize\":\"0\",\"pptData\":\"\"},"
            + "{\"fromDate\":\"2026-12-31\",\"toDate\":\"2026-12-31\",\"startTime\":\"00:00\",\"endTime\":\"23:59:59\","
            + "\"type\":\"url\",\"url\":\"" + PLAY_URL + "\",\"fileSize\":\"0\",\"pptData\":\"\"}"
            + "]}";

    /** An in-memory stand-in for the on-device manifest cache. */
    private static class FakeSource implements PlaylistManifest.Source {
        final Map<String, String> bodies = new HashMap<>();
        @Override public PlaylistManifest get(String playUrl) {
            String raw = bodies.get(playUrl);
            return raw == null ? null : PlaylistManifest.parse(raw);
        }
    }

    private static FakeSource sourceWithManifest() {
        FakeSource s = new FakeSource();
        s.bodies.put(PLAY_URL, MANIFEST);
        return s;
    }

    private static int at(int hour, int minute) {
        return hour * 3600 + minute * 60;
    }

    // ---------------------------------------------------------------- manifest

    @Test
    public void manifestParsesItemsAndDurations() {
        PlaylistManifest m = PlaylistManifest.parse(MANIFEST);
        assertNotNull(m);
        assertEquals(3, m.items.size());
        assertEquals("2026-12-01 01:39:41", m.version);
        assertEquals(10, m.defaultSlideSec);
        assertEquals("video", m.items.get(2).kind);
        assertEquals(9, m.items.get(2).durationSec);
    }

    @Test
    public void manifestUrlAddsJsonFlag() {
        assertEquals(PLAY_URL + "?json=1", PlaylistManifest.manifestUrl(PLAY_URL));
        assertEquals("https://x/play/a?b=1&json=1",
                PlaylistManifest.manifestUrl("https://x/play/a?b=1"));
    }

    @Test
    public void playlistUrlsAreRecognisedAndOrdinaryUrlsAreNot() {
        assertTrue(PlaylistManifest.isPlaylistUrl(PLAY_URL));
        assertTrue(PlaylistManifest.isPlaylistUrl(PLAY_URL + "?json=1"));
        assertTrue(!PlaylistManifest.isPlaylistUrl("https://x/uploads/screens/special_e127.jpg"));
        assertTrue(!PlaylistManifest.isPlaylistUrl(""));
    }

    @Test
    public void htmlPageIsNeverAcceptedAsAManifest() {
        // The endpoint answers 200 with the player page when json=1 is missing; caching that
        // would replace a working playlist with one that can never expand.
        assertNull(PlaylistManifest.parse("<!DOCTYPE html><html><body>hi</body></html>"));
        assertNull(PlaylistManifest.parse("{\"name\":\"x\"}"));   // no items array
    }

    // ---------------------------------------------------------------- expansion

    @Test
    public void playlistSessionExpandsIntoItsItems() {
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", sourceWithManifest());
        assertEquals(3, s.playlists.size());
        for (Playlist p : s.playlists) assertEquals(3, p.files.size());
    }

    @Test
    public void sessionsSharingAPlaylistShareTheSameLocalFiles() {
        // The backend points all three sessions at one playlist. If item ids were derived from
        // the slot index, the same three files would be downloaded three times and would occupy
        // three times the storage budget.
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", sourceWithManifest());
        Playlist a = s.playlists.get(0);
        Playlist b = s.playlists.get(2);
        for (int i = 0; i < 3; i++) {
            assertEquals(a.files.get(i).localFileName(), b.files.get(i).localFileName());
        }
    }

    @Test
    public void playlistItemsKeepTheirKindAndDuration() {
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", sourceWithManifest());
        Playlist p = s.playlists.get(0);
        assertTrue(p.files.get(0).isImage());
        assertTrue(p.files.get(2).isVideo());
        assertEquals(10, p.files.get(0).imageDurationSec);
        // Order is the manifest's order.
        assertEquals(1, p.files.get(0).order);
        assertEquals(3, p.files.get(2).order);
    }

    @Test
    public void aPlaylistIsNeverTreatedAsAFileOrAsWebContent() {
        // type:"image" must not make it downloadable, and type:"url" must not make it a WebView.
        MediaFile asImage = MediaFile.fromJson(json("image", PLAY_URL));
        MediaFile asUrl = MediaFile.fromJson(json("url", PLAY_URL));
        for (MediaFile f : new MediaFile[]{asImage, asUrl}) {
            assertTrue(f.isPlaylist());
            assertTrue(!f.isWeb());
            assertTrue(!f.isImage());
            assertTrue(!f.isVideo());
        }
    }

    private static org.json.JSONObject json(String type, String url) {
        org.json.JSONObject o = new org.json.JSONObject();
        try { o.put("type", type); o.put("url", url); } catch (Exception ignored) { }
        return o;
    }

    @Test
    public void sessionIsDroppedUntilItsManifestIsCached() {
        // Before the resolver has run there is nothing to play and nothing to download. The
        // session must disappear rather than leave a URL the downloader would save as a .jpg.
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", new FakeSource());
        assertTrue(s.playlists.isEmpty());
    }

    // ---------------------------------------------------------------- playlist edits

    /** The same playlist after a fourth item was added from the admin panel. */
    private static final String MANIFEST_V2 =
            "{\"name\":\"Ananth\",\"version\":\"2026-12-02 22:28:45\",\"slide\":10,\"gap\":false,"
            + "\"items\":["
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_a.png\",\"dur\":10,\"name\":\"a\"},"
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_b.jpg\",\"dur\":10,\"name\":\"b\"},"
            + "{\"kind\":\"video\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_c.mp4\",\"dur\":9,\"name\":\"c\"},"
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_d.png\",\"dur\":10,\"name\":\"menu\"}"
            + "]}";

    /** The same playlist with a new item inserted at the FRONT rather than appended. */
    private static final String MANIFEST_INSERTED_FIRST =
            "{\"name\":\"Ananth\",\"version\":\"2026-12-02 23:00:00\",\"slide\":10,\"gap\":false,"
            + "\"items\":["
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_d.png\",\"dur\":10,\"name\":\"menu\"},"
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_a.png\",\"dur\":10,\"name\":\"a\"},"
            + "{\"kind\":\"image\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_b.jpg\",\"dur\":10,\"name\":\"b\"},"
            + "{\"kind\":\"video\",\"url\":\"https://sandbox.birrung.com.au/uploads/playlists/pl15_c.mp4\",\"dur\":9,\"name\":\"c\"}"
            + "]}";

    private static java.util.List<String> localNames(String manifest) {
        FakeSource src = new FakeSource();
        src.bodies.put(PLAY_URL, manifest);
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", src);
        java.util.List<String> names = new java.util.ArrayList<>();
        for (MediaFile f : s.playlists.get(0).files) names.add(f.localFileName());
        return names;
    }

    @Test
    public void anItemAddedInThePanelAppearsOnTheNextRefresh() {
        assertEquals(3, localNames(MANIFEST).size());
        assertEquals(4, localNames(MANIFEST_V2).size());
    }

    @Test
    public void addingAnItemDoesNotRedownloadTheExistingOnes() {
        java.util.List<String> before = localNames(MANIFEST);
        java.util.List<String> after = localNames(MANIFEST_V2);
        assertTrue("the three original items must keep their local files",
                after.containsAll(before));
    }

    @Test
    public void insertingAnItemAtTheFrontDoesNotRenameTheRest() {
        // The expensive mistake: ids taken from an item's position would change for every item
        // after an insertion, so a one-item edit would re-download the whole playlist.
        java.util.List<String> before = localNames(MANIFEST);
        java.util.List<String> after = localNames(MANIFEST_INSERTED_FIRST);
        assertEquals(4, after.size());
        assertTrue(after.containsAll(before));
    }

    @Test
    public void insertingAnItemStillChangesThePlayOrder() {
        FakeSource src = new FakeSource();
        src.bodies.put(PLAY_URL, MANIFEST_INSERTED_FIRST);
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", src);
        Playlist p = s.playlists.get(0);
        // Stable file names must not cost us the manifest's ordering.
        assertTrue(p.files.get(0).url.endsWith("pl15_d.png"));
        assertEquals(1, p.files.get(0).order);
        assertEquals(4, p.files.get(3).order);
    }

    @Test
    public void removingAnItemDropsItFromTheSession() {
        assertEquals(4, localNames(MANIFEST_V2).size());
        assertEquals(3, localNames(MANIFEST).size());
    }

    // ---------------------------------------------------------------- content_updated

    @Test
    public void theServerFlagIsReadInEitherFormTheBackendSendsIt() {
        assertTrue(au.com.birrung.tv.signage.playlist.ContentUpdate.means("1"));
        assertTrue(au.com.birrung.tv.signage.playlist.ContentUpdate.means(" 1 "));
        assertTrue(au.com.birrung.tv.signage.playlist.ContentUpdate.means("true"));
    }

    @Test
    public void anythingElseMeansNoUpdate() {
        // Misreading this as "yes" costs only a wasted request; misreading it as "no" leaves a
        // screen showing content the client has already changed, so only a known yes counts.
        for (String v : new String[]{"0", "", "  ", "2", "yes", "null", null}) {
            assertFalse("should not mean updated: " + v,
                    au.com.birrung.tv.signage.playlist.ContentUpdate.means(v));
        }
    }

    @Test
    public void anMqttPayloadCanAnnounceAnUpdate() {
        assertTrue(au.com.birrung.tv.signage.playlist.ContentUpdate.announcedIn("{\"content_updated\":1}"));
        assertTrue(au.com.birrung.tv.signage.playlist.ContentUpdate.announcedIn("{\"content_updated\":\"1\",\"x\":2}"));
        assertFalse(au.com.birrung.tv.signage.playlist.ContentUpdate.announcedIn("{\"content_updated\":0}"));
    }

    @Test
    public void aNonJsonMqttPayloadIsNotAnAnnouncement() {
        // The message has historically been a bare trigger such as "CALL_API".
        for (String m : new String[]{"CALL_API", "", "not json", "[1,2]", null}) {
            assertFalse(au.com.birrung.tv.signage.playlist.ContentUpdate.announcedIn(m));
        }
    }

    // ---------------------------------------------------------------- selection

    @Test
    public void timedSessionPlaysInsideItsWindowOnly() {
        ContentSchedule s = ContentSchedule.parse(TIMED_SESSIONS, "c", "m", sourceWithManifest());
        assertNotNull(s.getActivePlaylistAt(at(10, 0), "2026-12-02"));
        assertNull(s.getActivePlaylistAt(at(11, 30), "2026-12-02"));   // between sessions
        assertNull(s.getActivePlaylistAt(at(20, 0), "2026-12-02"));    // after the last
    }

    @Test
    public void specialSessionIsInvisibleOnOtherDays() {
        ContentSchedule s = ContentSchedule.parse(FOREVER_PLUS_SPECIAL, "c", "m", sourceWithManifest());
        Playlist p = s.getActivePlaylistAt(at(12, 0), "2026-12-02");
        assertNotNull(p);
        assertTrue(!p.isSpecial());        // the ordinary all-day session runs
    }

    @Test
    public void specialSessionOverridesTheAllDaySessionOnItsDate() {
        ContentSchedule s = ContentSchedule.parse(FOREVER_PLUS_SPECIAL, "c", "m", sourceWithManifest());
        Playlist p = s.getActivePlaylistAt(at(12, 0), "2026-12-25");
        assertNotNull(p);
        assertTrue(p.isSpecial());
        assertEquals(1, p.files.size());   // a single direct image, not a playlist
    }

    @Test
    public void regularScheduleResumesByItselfAfterTheSpecialDay() {
        ContentSchedule s = ContentSchedule.parse(FOREVER_PLUS_SPECIAL, "c", "m", sourceWithManifest());
        Playlist p = s.getActivePlaylistAt(at(9, 0), "2026-12-26");
        assertNotNull(p);
        assertTrue(!p.isSpecial());
    }

    @Test
    public void aSpecialSessionCanItselfBeAPlaylist() {
        // The 31 Dec entry arrives as type:"url" pointing at a playlist.
        ContentSchedule s = ContentSchedule.parse(FOREVER_PLUS_SPECIAL, "c", "m", sourceWithManifest());
        Playlist p = s.getActivePlaylistAt(at(18, 0), "2026-12-31");
        assertNotNull(p);
        assertTrue(p.isSpecial());
        assertEquals(3, p.files.size());
    }

    @Test
    public void specialContentIsDownloadedAheadOfItsDate() {
        // Every session is in the schedule regardless of date, so the sync downloads a special
        // session's content before the day arrives rather than on the morning itself.
        ContentSchedule s = ContentSchedule.parse(FOREVER_PLUS_SPECIAL, "c", "m", sourceWithManifest());
        assertEquals(3, s.playlists.size());
        assertTrue(s.allFiles().size() >= 4);
    }

    @Test
    public void dateRangesAreInclusiveAtBothEnds() {
        Playlist p = new Playlist("x", "x", "", false, "00:00", "23:59:59",
                new java.util.ArrayList<>(), "2026-12-24", "2026-12-26");
        assertTrue(p.appliesOn("2026-12-24"));
        assertTrue(p.appliesOn("2026-12-25"));
        assertTrue(p.appliesOn("2026-12-26"));
        assertTrue(!p.appliesOn("2026-12-23"));
        assertTrue(!p.appliesOn("2026-12-27"));
    }

    // ---------------------------------------------------------------- storage format

    @Test
    public void storedScheduleKeepsBothArraysAndStaysReadable() throws Exception {
        String stored = ContentSchedule.bundle("[{\"startTime\":\"00:00\",\"endTime\":\"24:00\"}]",
                new org.json.JSONArray("[{\"fromDate\":\"2026-12-25\",\"toDate\":\"2026-12-25\"}]"));
        assertTrue(stored.contains("futured_sessions"));
        assertEquals(1, new org.json.JSONArray(
                ContentSchedule.storedDataArray(stored)).length());
        assertNotNull(ContentSchedule.storedFuturedSessions(stored));
    }

    @Test
    public void scheduleStoredByAnOlderBuildStillParses() {
        // Older installs hold the bare "data" array. It must keep working until the next refresh.
        String legacy = "[{\"startTime\":\"00:00\",\"endTime\":\"24:00\",\"type\":\"image\","
                + "\"url\":\"https://x/a.jpg\"}]";
        ContentSchedule s = ContentSchedule.parse(legacy, "c", "m", sourceWithManifest());
        assertEquals(1, s.playlists.size());
        assertEquals("[]", ContentSchedule.storedDataArray("")); // nothing stored yet
    }
}
