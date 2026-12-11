package com.codespace.android;

import java.util.Locale;

/**
 * Native-side sensitive path classifier shared by every Android workspace write approval.
 * Keep this independent of Android APIs so it can be exercised by the host-side test suite.
 */
public final class WorkspaceSensitivePath {
    private WorkspaceSensitivePath() {}

    public static boolean isSensitive(String rawPathOrApprovalDetail) {
        if (rawPathOrApprovalDetail == null || rawPathOrApprovalDetail.trim().isEmpty()) return false;

        // Approval details sometimes append a byte count; classify the actual path, not the UI label.
        String firstLine = rawPathOrApprovalDetail.split("\\R", 2)[0].trim();
        firstLine = firstLine.replaceFirst("\\s+\\(\\d+\\s+bytes?\\)$", "");
        String normalized = firstLine.replace('\\', '/').toLowerCase(Locale.ROOT);

        for (String rawSegment : normalized.split("/")) {
            String segment = rawSegment.trim();
            if (segment.equals(".env") || segment.startsWith(".env.")) return true;
            if (segment.equals(".git") || segment.equals(".ssh") || segment.equals(".aws") || segment.equals(".azure")) return true;
            if (segment.equals(".npmrc") || segment.equals(".pypirc")) return true;
            if (segment.equals("credential") || segment.equals("credentials") ||
                    segment.matches("credentials?\\.[^.]+")) return true;
            if (segment.equals("secret") || segment.equals("secrets") ||
                    segment.matches("secrets?\\.[^.]+")) return true;
            if (segment.equals("id_rsa") || segment.equals("id_ed25519") ||
                    segment.equals("id_rsa.pub") || segment.equals("id_ed25519.pub")) return true;
            if (segment.matches(".+\\.(pem|key|p12|pfx)")) return true;
        }
        return false;
    }
}
