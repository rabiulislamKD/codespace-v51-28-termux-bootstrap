package com.codespace.android;

public final class SafWorkspacePathHarness {
    private static int checks = 0;

    private static void check(boolean condition, String label) {
        checks++;
        if (!condition) throw new AssertionError("FAIL: " + label);
    }

    private static void equal(String expected, String actual, String label) {
        check(expected.equals(actual), label + " (expected=" + expected + ", actual=" + actual + ")");
    }

    public static void main(String[] args) {
        final String root = SafWorkspacePath.ROOT;
        equal(root, SafWorkspacePath.normalize(root), "virtual root is preserved");
        equal(root, SafWorkspacePath.normalize(root + "/"), "root trailing slash is normalized");
        equal(root + "/src/Main.kt", SafWorkspacePath.normalize(root + "/src/Main.kt"), "virtual URI prefix survives normalization");
        equal(root + "/src/Main.kt", SafWorkspacePath.normalize(root + "//src//Main.kt/"), "duplicate suffix separators collapse without damaging authority");
        equal("src/Main.kt", SafWorkspacePath.normalize("./src//Main.kt/"), "relative path normalization remains compatible");
        equal("src/Main.kt", SafWorkspacePath.relativePath(root + "/src/Main.kt"), "virtual path maps to workspace-relative path");
        equal("", SafWorkspacePath.relativePath(root), "workspace root maps to empty relative path");
        equal("src/Main.kt", SafWorkspacePath.relativePath("src/Main.kt"), "ordinary relative path remains unchanged");

        check(SafWorkspacePath.isSafe(root), "virtual root is safe");
        check(SafWorkspacePath.isSafe(root + "/src/Main.kt"), "virtual workspace file path is safe");
        check(SafWorkspacePath.isSafe("./src/Main.kt"), "leading ./ relative paths remain compatible");
        check(SafWorkspacePath.isSafe(SafWorkspacePath.normalize("./src/Main.kt")), "normalized leading ./ path remains safe");
        check(SafWorkspacePath.isSafe("folder/foo..bar.txt"), "two dots inside a filename are not traversal");
        check(!SafWorkspacePath.isSafe("../outside"), "parent traversal rejected");
        check(!SafWorkspacePath.isSafe(root + "/../outside"), "virtual-root traversal rejected");
        check(!SafWorkspacePath.isSafe("/storage/emulated/0/file"), "absolute path rejected");
        check(!SafWorkspacePath.isSafe(root + "//src/file"), "empty virtual path segment rejected");
        check(!SafWorkspacePath.isSafe("src//file"), "empty relative path segment rejected");
        check(!SafWorkspacePath.isSafe("src/./file"), "dot path segment rejected");
        check(!SafWorkspacePath.isSafe("saf://other-root/file"), "foreign URI scheme rejected");
        check(!SafWorkspacePath.isSafe("file:///etc/passwd"), "file URI rejected");
        check(!SafWorkspacePath.isSafe("src/CON.txt"), "Windows reserved device path rejected");
        check(!SafWorkspacePath.isSafe("src/bad\nname"), "control characters rejected");
        check(!SafWorkspacePath.isSafe(""), "empty path rejected");
        check(!SafWorkspacePath.isSafe("src/"), "trailing empty segment rejected");

        System.out.println(checks + "/" + checks + " checks passed");
    }
}
