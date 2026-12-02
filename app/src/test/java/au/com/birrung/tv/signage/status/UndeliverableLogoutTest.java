package au.com.birrung.tv.signage.status;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * A sign-out that the server will never accept must not lock the screen out of signing in.
 *
 * <p>This is the failure that stranded a screen in the field: it held a sign-out for a session
 * the server did not have, answered "Screen not found." every time, and refused every activation
 * attempt from then on. The only recovery was clearing app data on site.
 */
public class UndeliverableLogoutTest {

    private static final String SESSION = "20@blo6";

    private FakeStatusStore store;
    private FakeTransport transport;
    private StatusSyncQueue queue;

    private void build() {
        store = new FakeStatusStore();
        transport = new FakeTransport();
        queue = new StatusSyncQueue(store, transport, () -> store.now);
    }

    // ---------------------------------------------------------------- definitive rejection

    @Test
    public void aRejectedLogoutStopsBlockingSignIn() {
        build();
        transport.rejectEverything = true;
        queue.recordLogout(SESSION);

        assertTrue("login should be refused before the queue is drained", store.hasPendingLogout());
        assertTrue(queue.canLoginNow());
        assertFalse(store.hasPendingLogout());
    }

    @Test
    public void aRejectedLogoutIsAbandonedRatherThanRetried() {
        build();
        transport.rejectEverything = true;
        long id = store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, store.now);

        queue.syncPending();

        assertEquals(SessionStatusEvent.STATE_ABANDONED, store.byId(id).syncState);
        assertEquals("it must not be sent again", 1, transport.sent.size());

        queue.syncPending();
        assertEquals("still not sent again", 1, transport.sent.size());
    }

    @Test
    public void aRejectionDoesNotHoldUpTheRecordsBehindIt() {
        build();
        transport.rejectEverything = true;
        store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, 10L);
        store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGIN, 20L);

        queue.syncPending();

        assertEquals(2, transport.sent.size());
        assertTrue(store.pendingOldestFirst().isEmpty());
    }

    // ---------------------------------------------------------------- the retry cap

    @Test
    public void aLogoutThatKeepsFailingIsEventuallyGivenUpOn() {
        build();
        transport.failEverything = true;                 // a plain failure, not a rejection
        long id = store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, store.now);

        // Keep trying, stepping past each backoff window, for longer than the give-up window.
        long start = store.now;
        while (store.now - start < StatusSyncQueue.GIVE_UP_AFTER_MS + 60_000L) {
            queue.syncPending();
            store.now += 31 * 60_000L;                   // past the capped 30-minute backoff
        }
        queue.syncPending();

        assertEquals(SessionStatusEvent.STATE_ABANDONED, store.byId(id).syncState);
        assertFalse("the screen must be able to sign in again", store.hasPendingLogout());
    }

    @Test
    public void aBriefOutageStillRetriesAndSucceeds() {
        // The cap must not throw away a sign-out that is merely late: this is the ordinary case
        // of a screen losing its connection for a while.
        build();
        transport.failUntilAttempt = 3;
        long id = store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, store.now);

        for (int i = 0; i < 4; i++) {
            queue.syncPending();
            store.now += 31 * 60_000L;
        }

        assertEquals(SessionStatusEvent.STATE_SYNCED, store.byId(id).syncState);
        assertFalse(store.hasPendingLogout());
    }

    @Test
    public void abandonedRecordsAreTidiedAwayLikeSyncedOnes() {
        build();
        transport.rejectEverything = true;
        store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, store.now);
        queue.syncPending();
        assertEquals(1, store.rows.size());

        store.now += StatusSyncQueue.KEEP_SYNCED_MS + 1;
        queue.syncPending();

        assertTrue("abandoned rows must not accumulate forever", store.rows.isEmpty());
    }

    // ---------------------------------------------------------------- reading the server

    @Test
    public void theServersNotFoundReplyIsReadAsDefinitive() {
        // Exactly what sandbox.birrung.com.au returns for a session it does not have.
        assertTrue(StatusApi.isGone(200, "Screen not found."));
        assertTrue(StatusApi.isGone(200, "  screen NOT FOUND.  "));
    }

    @Test
    public void transportFailuresAreNeverMistakenForRejections() {
        // A gateway error page is a delivery failure and must stay queued, even though it very
        // likely contains the words "not found".
        assertFalse(StatusApi.isGone(404, "Not Found"));
        assertFalse(StatusApi.isGone(502, "<html><title>502 Bad Gateway</title></html>"));
        assertFalse(StatusApi.isGone(500, "Screen not found."));

        StringBuilder page = new StringBuilder("<html><body>");
        while (page.length() < 400) page.append("the page was not found. ");
        assertFalse("a full HTML page is not a short verdict",
                StatusApi.isGone(200, page.toString()));
    }

    @Test
    public void anOrdinaryFailureIsStillRetried() {
        build();
        transport.failEverything = true;
        long id = store.insertPending(SESSION, SessionStatusEvent.STATUS_LOGOUT, store.now);

        queue.syncPending();

        assertEquals(SessionStatusEvent.STATE_PENDING, store.byId(id).syncState);
        assertTrue("a late sign-out must still hold back a sign-in", store.hasPendingLogout());
    }
}
