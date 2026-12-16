package au.com.birrung.tv.signage.status;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * How the networkUpdate endpoint's reply is read.
 *
 * <p>The endpoint answers in the same shape as the other status endpoints, so it shares their
 * parser. These pin that it really does -- in particular that the exact body the backend team
 * demonstrated counts as success, and that a failure, which also arrives as HTTP 200, does not.
 */
public class NetworkStatusReplyTest {

    @Test
    public void theReplyTheBackendTeamDemonstratedIsASuccess() {
        assertTrue(StatusApi.isSuccessBody(
                "{\n    \"success\": \"Status Updated Successfully.\",\n    \"status\": 1\n}"));
    }

    @Test
    public void anErrorBodyIsNotASuccessEvenThoughItArrivesAsHttp200() {
        assertFalse(StatusApi.isSuccessBody("{\"error\":\"Invalid sessionId format\"}"));
        assertFalse(StatusApi.isSuccessBody("{\"success\":\"...\",\"status\":0}"));
    }

    @Test
    public void anEmptyOrUnparseableReplyIsNotASuccess() {
        assertFalse(StatusApi.isSuccessBody(""));
        assertFalse(StatusApi.isSuccessBody(null));
        assertFalse(StatusApi.isSuccessBody("<html><body>502 Bad Gateway</body></html>"));
    }
}
