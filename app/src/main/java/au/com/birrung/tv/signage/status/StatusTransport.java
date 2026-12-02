package au.com.birrung.tv.signage.status;

/** Sends one status change to the server. Swappable, and faked in unit tests. */
public interface StatusTransport {

    class Result {
        public final boolean success;
        public final String error;   // why it failed; null on success
        /**
         * The server answered and the answer will never change -- typically because the session
         * no longer exists. Retrying cannot help, so the caller stops rather than queueing it
         * forever. Distinct from {@link #fail}, which means "could not deliver, try later".
         */
        public final boolean permanent;

        private Result(boolean success, String error, boolean permanent) {
            this.success = success;
            this.error = error;
            this.permanent = permanent;
        }

        public static Result ok() { return new Result(true, null, false); }

        /** Could not be delivered. Stays queued and is retried. */
        public static Result fail(String why) {
            return new Result(false, why == null ? "unknown" : why, false);
        }

        /** Delivered, and definitively rejected. Dropped rather than retried. */
        public static Result rejected(String why) {
            return new Result(false, why == null ? "rejected" : why, true);
        }
    }

    Result send(String sessionId, int status);
}
