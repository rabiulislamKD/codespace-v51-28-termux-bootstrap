package com.codespace.android;

/**
 * Strict, host-testable path handling for the UWB SAF virtual workspace.
 * The virtual URI must be preserved as a URI prefix; collapsing its // would turn
 * saf://workspace/file into saf:/workspace/file and make the advertised root unusable.
 */
public final class SafWorkspacePath {
    public static final String ROOT = "saf://workspace";

    private SafWorkspacePath() {}

    private static boolean isRootQualified(String value) {
        return ROOT.equals(value) || value.startsWith(ROOT + "/");
    }

    public static String normalize(String raw) {
        if (raw == null) return "";
        String value = raw.replace('\\', '/');
        if (isRootQualified(value)) {
            String suffix = value.substring(ROOT.length());
            while (suffix.contains("//")) suffix = suffix.replace("//", "/");
            if (suffix.length() > 1 && suffix.endsWith("/")) {
                suffix = suffix.substring(0, suffix.length() - 1);
            }
            if (suffix.isEmpty() || "/".equals(suffix)) return ROOT;
            if (!suffix.startsWith("/")) suffix = "/" + suffix;
            return ROOT + suffix;
        }

        while (value.contains("//")) value = value.replace("//", "/");
        if (value.startsWith("./")) value = value.substring(2);
        if (value.length() > 1 && value.endsWith("/")) value = value.substring(0, value.length() - 1);
        return value;
    }

    public static boolean isWorkspaceRoot(String normalized) {
        return ROOT.equals(normalized);
    }

    /** Returns a workspace-relative path. The workspace root itself maps to the empty string. */
    public static String relativePath(String normalized) {
        if (normalized == null || normalized.isEmpty() || ROOT.equals(normalized)) return "";
        if (normalized.startsWith(ROOT + "/")) return normalized.substring(ROOT.length() + 1);
        return normalized;
    }

    /**
     * Validates the normalized virtual path without allowing absolute paths, traversal,
     * empty segments, control characters, URI schemes or Windows device-name aliases.
     */
    public static boolean isSafe(String raw) {
        if (raw == null || raw.isEmpty()) return false;
        if (raw.length() > 1024) return false;

        // Validate the caller's original separators before normalization. Otherwise
        // an empty segment such as "src//file" could be silently repaired.
        String rawValue = raw.replace('\\', '/');
        if (rawValue.startsWith("./")) rawValue = rawValue.substring(2);
        if (ROOT.equals(rawValue) || (ROOT + "/").equals(rawValue)) return true;
        final String rawRelative;
        if (rawValue.startsWith(ROOT + "/")) {
            rawRelative = rawValue.substring(ROOT.length() + 1);
        } else {
            // Reject foreign URI schemes before normalization can turn :// into :/.
            if (rawValue.startsWith("/") || rawValue.contains("://")) return false;
            rawRelative = rawValue;
        }
        if (rawRelative.isEmpty() || rawRelative.startsWith("/") || rawRelative.endsWith("/")
                || rawRelative.contains("//")) return false;

        String value = normalize(rawValue);
        if (ROOT.equals(value)) return true;
        final String relative;
        if (value.startsWith(ROOT + "/")) {
            relative = value.substring(ROOT.length() + 1);
        } else {
            if (value.startsWith("/") || value.contains("://")) return false;
            relative = value;
        }
        if (relative.isEmpty() || relative.startsWith("/") || relative.endsWith("/")) return false;
        String[] segments = relative.split("/", -1);
        if (segments.length > 64) return false;
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment) || segment.length() > 255) return false;
            for (int index = 0; index < segment.length(); index++) {
                char ch = segment.charAt(index);
                if (ch < 0x20 || ch == 0x7f) return false;
            }
            if (segment.matches("(?i)^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\\..*)?$")) return false;
        }
        return true;
    }
}
