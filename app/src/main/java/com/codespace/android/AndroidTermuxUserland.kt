package com.codespace.android

import android.content.Context
import android.system.Os
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipFile
import org.json.JSONObject

/**
 * Built-in Termux-style userland. The bootstrap is built for com.codespace.android,
 * so binaries keep their hardcoded /data/data/<applicationId>/files/usr prefix.
 */
internal object AndroidTermuxUserland {
    const val ASSET_ZIP = "codespace-runtime/termux/bootstrap-aarch64.zip"
    const val ASSET_SHA256 = "codespace-runtime/termux/bootstrap-aarch64.zip.sha256"
    private const val MAX_DOWNLOAD_BYTES = 600L * 1024L * 1024L
    private const val MAX_ZIP_ENTRIES = 40_000
    private const val STAMP = ".codespace-termux-userland"

    @Volatile private var installing = false

    fun prefix(context: Context): File {
        val canonical = File("/data/data/${context.packageName}/files/usr")
        return if (canonical.exists()) canonical else File(context.filesDir, "usr")
    }

    fun home(context: Context): File = File(context.filesDir, "home")

    fun shell(context: Context): File = File(prefix(context), "bin/bash")

    fun isInstalled(context: Context): Boolean =
        shell(context).isFile && shell(context).canExecute() && File(prefix(context), STAMP).isFile

    fun environment(context: Context, tmpDir: File): LinkedHashMap<String, String> {
        val root = prefix(context)
        val homeDir = home(context)
        val tmp = File(root, "tmp")
        if (!tmp.exists() && !tmp.mkdirs()) throw IllegalStateException("Could not create Termux tmp directory")
        homeDir.mkdirs()
        return linkedMapOf(
            "PATH" to "${root.absolutePath}/bin:/system/bin:/system/xbin",
            "HOME" to homeDir.absolutePath,
            "PREFIX" to root.absolutePath,
            "TMPDIR" to tmp.absolutePath,
            "SHELL" to "${root.absolutePath}/bin/bash",
            "LANG" to "en_US.UTF-8",
            "TERM" to "xterm-256color",
            "COLORTERM" to "truecolor",
            "TERMUX_VERSION" to "codespace-builtin",
            "ANDROID_ROOT" to "/system",
            "ANDROID_DATA" to "/data"
        )
    }

    fun status(context: Context): JSONObject = JSONObject()
        .put("installed", isInstalled(context))
        .put("installing", installing)
        .put("prefix", prefix(context).absolutePath)
        .put("home", home(context).absolutePath)
        .put("shell", shell(context).absolutePath)

    @Synchronized
    fun install(context: Context, url: String?, sha256: String?, progress: (String, Int) -> Unit) {
        require(!installing) { "A Termux userland install is already running" }
        require(android.os.Build.SUPPORTED_ABIS.firstOrNull() == "arm64-v8a") {
            "The built-in userland is available on arm64-v8a devices only"
        }
        installing = true
        val filesDir = context.filesDir
        val staging = File(filesDir, "usr-staging")
        val backup = File(filesDir, "usr-old")
        val zip = File(cacheDir(context), "termux-bootstrap.zip")
        try {
            progress("Preparing", 0)
            if (staging.exists()) deleteRecursively(staging)
            if (backup.exists()) deleteRecursively(backup)
            staging.mkdirs()

            val expected = resolveChecksum(context, sha256)
            val source = if (hasAsset(context, ASSET_ZIP)) {
                progress("Reading bundled bootstrap", 5)
                context.assets.open(ASSET_ZIP).use { input -> copyTo(input, zip) }
                zip
            } else {
                require(!url.isNullOrBlank()) {
                    "No bundled bootstrap and no URL supplied. Provide a pinned https URL and sha256."
                }
                downloadHttps(url, zip, progress)
                zip
            }
            progress("Verifying SHA-256", 45)
            val actual = sha256File(source)
            require(actual.equals(expected, true)) {
                "Bootstrap SHA-256 mismatch: expected $expected, got $actual"
            }

            progress("Extracting", 50)
            extract(source, staging, progress)

            val stamp = File(staging, STAMP)
            stamp.writeText("prefix=com.codespace.android\nabi=arm64-v8a\nsha256=$expected\n")
            File(staging, "tmp").mkdirs()
            home(context).mkdirs()

            val finalRoot = File(filesDir, "usr")
            if (finalRoot.exists()) {
                require(finalRoot.renameTo(backup)) { "Could not move the previous userland aside" }
            }
            if (!staging.renameTo(finalRoot)) {
                if (backup.exists()) backup.renameTo(finalRoot)
                throw IllegalStateException("Could not publish the staged userland")
            }
            if (backup.exists()) deleteRecursively(backup)
            progress("Installed", 100)
        } finally {
            installing = false
            runCatching { zip.delete() }
        }
    }

    private fun cacheDir(context: Context): File = File(context.cacheDir, "termux").apply { mkdirs() }

    private fun hasAsset(context: Context, name: String): Boolean = try {
        context.assets.open(name).use { true }
    } catch (_: Exception) { false }

    private fun resolveChecksum(context: Context, supplied: String?): String {
        val assetChecksum = if (hasAsset(context, ASSET_SHA256)) {
            context.assets.open(ASSET_SHA256).bufferedReader().use { it.readText().trim().split(Regex("\\s+")).firstOrNull() ?: "" }
        } else ""
        val expected = supplied?.trim()?.takeUnless { it.isBlank() } ?: assetChecksum
        require(expected.matches(Regex("(?i)^[a-f0-9]{64}$"))) { "A valid SHA-256 checksum is required" }
        if (assetChecksum.isNotBlank()) require(assetChecksum.equals(expected, true)) {
            "Supplied SHA-256 does not match the bundled bootstrap checksum"
        }
        return expected.lowercase()
    }

    private fun downloadHttps(rawUrl: String, target: File, progress: (String, Int) -> Unit) {
        var current = rawUrl
        repeat(6) { hop ->
            require(hop < 5) { "Too many redirects while downloading the bootstrap" }
            val connection = URL(current).openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.requestMethod = "GET"
            when (val status = connection.responseCode) {
                in 300..399 -> {
                    val location = connection.getHeaderField("Location")
                    connection.disconnect()
                    require(!location.isNullOrBlank()) { "Redirect without Location" }
                    current = java.net.URI(current).resolve(location!!).toString()
                    require(current.startsWith("https://", true)) { "Only HTTPS redirects are allowed" }
                    return@repeat
                }
                200 -> {
                    val declared = connection.contentLengthLong
                    require(declared <= 0 || declared <= MAX_DOWNLOAD_BYTES) { "Bootstrap exceeds the 600 MB limit" }
                    val output = java.io.BufferedOutputStream(target.outputStream())
                    connection.inputStream.use { input ->
                        val buffer = ByteArray(64 * 1024); var total = 0L
                        while (true) {
                            val read = input.read(buffer); if (read < 0) break
                            total += read
                            require(total <= MAX_DOWNLOAD_BYTES) { "Bootstrap exceeds the 600 MB limit" }
                            output.write(buffer, 0, read)
                            if (declared > 0 && total % (8L * 1024L * 1024L) < 64 * 1024L) {
                                progress("Downloading", (10 + (total * 30 / declared)).toInt().coerceAtMost(40))
                            }
                        }
                    }
                    output.flush(); output.close(); connection.disconnect()
                    return
                }
                else -> {
                    connection.disconnect()
                    throw IllegalStateException("Bootstrap download HTTP $status")
                }
            }
        }
        throw IllegalStateException("Bootstrap redirect loop")
    }

    private fun copyTo(input: java.io.InputStream, target: File) {
        target.parentFile?.mkdirs()
        java.io.BufferedOutputStream(target.outputStream()).use { output -> input.copyTo(output, 64 * 1024) }
    }

    private fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) { val read = input.read(buffer); if (read < 0) break; digest.update(buffer, 0, read) }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun extract(zipFile: File, root: File, progress: (String, Int) -> Unit) {
        val rootCanonical = root.canonicalFile
        var entries = 0
        ZipFile(zipFile).use { zip ->
            val all = zip.entries()
            while (all.hasMoreElements()) {
                val entry = all.nextElement()
                require(++entries <= MAX_ZIP_ENTRIES) { "Bootstrap contains too many entries" }
                val target = File(root, entry.name)
                val canonical = target.canonicalFile
                require(canonical == rootCanonical || canonical.path.startsWith(rootCanonical.path + File.separator)) {
                    "Unsafe bootstrap path: ${entry.name}"
                }
                if (entry.isDirectory) { canonical.mkdirs(); continue }
                canonical.parentFile?.mkdirs()
                zip.getInputStream(entry).use { input -> copyTo(input, canonical) }
                if (isExecutablePath(entry.name)) canonical.setExecutable(true, true)
                if (entries % 500 == 0) progress("Extracting", (50 + (entries * 30 / MAX_ZIP_ENTRIES)).toInt().coerceAtMost(80))
            }
        }
        val links = File(root, "SYMLINKS.txt")
        if (links.isFile) {
            links.readLines(Charsets.UTF_8).forEach { raw ->
                val line = raw.trim()
                if (line.isBlank() || line.startsWith("#")) return@forEach
                val parts = line.split('←', limit = 2)
                require(parts.size == 2) { "Invalid SYMLINKS.txt entry: $line" }
                val linkTarget = parts[0].trim()
                val linkPath = parts[1].trim()
                val link = File(root, linkPath)
                val canonical = link.canonicalFile
                require(canonical == rootCanonical || canonical.path.startsWith(rootCanonical.path + File.separator)) {
                    "Unsafe symlink path: $linkPath"
                }
                link.parentFile?.mkdirs()
                if (link.exists() || java.nio.file.Files.isSymbolicLink(link.toPath())) link.delete()
                Os.symlink(linkTarget, link.absolutePath)
            }
        }
    }

    private fun isExecutablePath(name: String): Boolean {
        val n = name.removePrefix("./").trimStart('/')
        return n.startsWith("bin/") || n.startsWith("libexec") ||
            n == "lib/apt/apt-helper" || n.startsWith("lib/apt/methods/")
    }

    private fun deleteRecursively(file: File) {
        if (!file.exists()) return
        if (file.isDirectory && !java.nio.file.Files.isSymbolicLink(file.toPath())) {
            file.listFiles()?.forEach { deleteRecursively(it) }
        }
        require(file.delete()) { "Could not remove ${file.absolutePath}" }
    }
}
