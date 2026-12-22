package au.com.birrung.tv.signage.net;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * The values the screen puts on the wire for the backend's networkUpdate endpoint.
 *
 * <p>Worth pinning because the endpoint takes free text: a wrong unit, a comma from a European
 * locale, or a raw sentinel would all be accepted by the server and only show up as nonsense
 * in the operator panel weeks later.
 */
public class NetworkReportFormatTest {

    @Test
    public void anOrdinaryReadingIsANumberAndAUnit() {
        assertEquals("47.3 Mbps", NetworkSpeedMonitor.apiValue(47.3));
        assertEquals("5.0 Mbps", NetworkSpeedMonitor.apiValue(5.0));
        assertEquals("1.0 Mbps", NetworkSpeedMonitor.apiValue(1.0));
    }

    @Test
    public void belowOneMegabitIsReportedInKilobits() {
        // The backend's own sample used "100Kbps", so a slow link is expected in these units
        // rather than as "0.1 Mbps".
        assertEquals("100 Kbps", NetworkSpeedMonitor.apiValue(0.1));
        assertEquals("512 Kbps", NetworkSpeedMonitor.apiValue(0.512));
    }

    @Test
    public void aProbeThatCouldNotCompleteIsReportedAsZero() {
        assertEquals("0 Mbps", NetworkSpeedMonitor.apiValue(NetworkSpeedMonitor.FAILED));
        assertEquals("0 Mbps", NetworkSpeedMonitor.apiValue(NetworkSpeedMonitor.NOT_MEASURED));
    }

    @Test
    public void aLinkTooFastToTimeIsCappedRatherThanSentAsASentinel() {
        // 1000.0 is the monitor's "connected, finished too quickly to measure" marker. Sending
        // it unchanged would be indistinguishable from a real gigabit reading, which is fine --
        // what matters is that it never leaves as a negative number or as "1000.0 Mbps" with a
        // decimal that implies precision we do not have.
        assertEquals("1000 Mbps", NetworkSpeedMonitor.apiValue(NetworkSpeedMonitor.TOO_FAST_TO_MEASURE));
        assertEquals("1000 Mbps", NetworkSpeedMonitor.apiValue(2500.0));
    }

    @Test
    public void theDecimalSeparatorIsAlwaysADot() {
        // A TV box set to a European locale would otherwise send "47,3 Mbps".
        java.util.Locale was = java.util.Locale.getDefault();
        try {
            java.util.Locale.setDefault(java.util.Locale.GERMANY);
            assertEquals("47.3 Mbps", NetworkSpeedMonitor.apiValue(47.3));
        } finally {
            java.util.Locale.setDefault(was);
        }
    }

    @Test
    public void theReportIntervalIsTheFifteenMinutesTheBackendAskedFor() {
        assertEquals(15 * 60 * 1000L, NetworkReporter.INTERVAL_MS);
    }

    @Test
    public void theLowSpeedIconThresholdIsTwoMegabits() {
        // Set by the client: 5 Mbps originally, lowered to 2 on 19 December 2026.
        assertEquals(2.0, NetworkSpeedMonitor.LOW_SPEED_MBPS, 0.0001);
        assertTrue(NetworkSpeedMonitor.isLowSpeed(1.9));
        assertTrue("the threshold is inclusive", NetworkSpeedMonitor.isLowSpeed(2.0));
        assertFalse(NetworkSpeedMonitor.isLowSpeed(2.1));
    }

    @Test
    public void whatUsedToTripTheIconBetweenTwoAndFiveNoLongerDoes() {
        // The whole point of the change: 3 Mbps used to show the icon and must not now.
        assertFalse(NetworkSpeedMonitor.isLowSpeed(3.0));
        assertFalse(NetworkSpeedMonitor.isLowSpeed(5.0));
    }

    @Test
    public void aProbeThatFailedStillCountsAsLow() {
        // -1 means the reference server was unreachable, which the icon must still report --
        // this is also why it cannot tell a blocked probe from a slow link on its own.
        assertTrue(NetworkSpeedMonitor.isLowSpeed(NetworkSpeedMonitor.FAILED));
        assertFalse(NetworkSpeedMonitor.isLowSpeed(NetworkSpeedMonitor.TOO_FAST_TO_MEASURE));
    }
}
