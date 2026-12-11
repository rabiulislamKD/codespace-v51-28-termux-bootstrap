package com.codespace.android

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocketFactory

/**
 * Android Local's conservative VS Code Web-extension package manager.
 *
 * Only fixed Open VSX and GitHub HTTPS origins are contacted. Release VSIX packages and
 * pinned GitHub source snapshots are validated before extraction; extension code is never
 * executed by this class.
 * Web Worker activation is performed by the WebView after a separate permission prompt.
 * Node-only extensions are deliberately not advertised by this Android-local backend.
 */
internal object AndroidVscodeExtensionManager {
    private const val API_BASE = "https://open-vsx.org/api"
    private const val API_VERSION = "1.90.0"
    private const val MAX_RESPONSE_BYTES = 2 * 1024 * 1024
    private const val MAX_VSIX_BYTES = 20 * 1024 * 1024
    private const val MAX_GITHUB_SOURCE_ZIP_BYTES = 20 * 1024 * 1024
    private const val GITHUB_API_BASE = "https://api.github.com"
    private val GITHUB_DOWNLOAD_HOSTS = setOf(
        "api.github.com", "github.com", "codeload.github.com",
        "release-assets.githubusercontent.com", "objects.githubusercontent.com"
    )
    private const val MAX_FILES = 5000
    private const val MAX_TOTAL_UNCOMPRESSED = 80L * 1024L * 1024L
    private const val MAX_ENTRY_UNCOMPRESSED = 20L * 1024L * 1024L
    private const val MAX_BROWSER_ENTRY = 8L * 1024L * 1024L
    private const val MAX_CACHED_CANDIDATES = 24
    private const val MAX_CACHED_CANDIDATE_BYTES = 120L * 1024L * 1024L
    private const val MAX_INSTALLED_EXTENSIONS = 24
    private const val MAX_INSTALLED_BYTES = 256L * 1024L * 1024L
    private const val CANDIDATE_TTL_MS = 7L * 24L * 60L * 60L * 1000L

    private data class Candidate(
        val id: String,
        val namespace: String,
        val name: String,
        val version: String,
        val displayName: String,
        val description: String,
        val icon: String,
        val downloads: Long,
        val rating: Double,
        val ratingCount: Long,
        val verified: Boolean,
        val downloadUrl: String,
        val sha256Url: String
    )

    private data class Inspection(
        val packageJson: JSONObject,
        val browserPath: String,
        val commands: JSONArray,
        val engines: String,
        val checksumVerified: Boolean,
        val checksum: String,
        val browserSha256: String
    )

    @Synchronized
    fun search(filesDir: File, body: JSONObject): JSONObject {
        val query = body.optString("query", "").trim().take(120)
        val recommended = query.isEmpty() && body.optBoolean("recommended", false)
        require(query.isNotEmpty() || recommended) { "Type a name to search compatible VS Code extensions" }
        val requestedSize = body.optInt("size", 4).coerceIn(1, 4)
        val params = buildString {
            append("size=40&sortBy=downloadCount&sortOrder=desc")
            if (query.isNotEmpty()) append("&query=").append(URLEncoder.encode(query, "UTF-8"))
        }
        val searchJson = JSONObject(String(request("$API_BASE/-/search?$params", MAX_RESPONSE_BYTES), Charsets.UTF_8))
        val raw = searchJson.optJSONArray("extensions") ?: searchJson.optJSONArray("results") ?: JSONArray()
        val cacheRoot = candidatesRoot(filesDir)
        cacheRoot.mkdirs()
        pruneCandidateCache(cacheRoot)
        val results = JSONArray()
        var inspected = 0
        var rejected = 0
        // Bounded probing keeps marketplace discovery usable on memory-constrained Android devices.
        val probeLimit = minOf(raw.length(), 8)
        for (index in 0 until probeLimit) {
            if (results.length() >= requestedSize) break
            val row = raw.optJSONObject(index) ?: continue
            inspected++
            val candidate = normalize(row)
            if (candidate == null) { rejected++; continue }
            // Catalog rows are shown even when the conservative Android Web compatibility
            // inspection rejects them. The AI Clone with AI action can still hand the exact
            // selected extension to the approval-gated manager; manual Install stays disabled.
            val catalogRow = JSONObject()
                .put("id", candidate.id)
                .put("namespace", candidate.namespace)
                .put("name", candidate.name)
                .put("displayName", candidate.displayName)
                .put("publisher", candidate.namespace)
                .put("version", candidate.version)
                .put("description", candidate.description)
                .put("icon", candidate.icon)
                .put("downloads", candidate.downloads)
                .put("rating", candidate.rating)
                .put("ratingCount", candidate.ratingCount)
                .put("namespaceVerified", candidate.verified)
                .put("publisherSignatureVerified", false)
                .put("hostType", "web")
                .put("runtime", "CodeSpace Android Web Extension Host")
                .put("compatibilityLabel", "Catalog entry · compatibility not verified")
                .put("apiVersion", API_VERSION)
                .put("integrityStatus", "not-inspected")
                .put("integrityNote", "Registry listing only. Clone with AI requests an approval-gated verified install.")
                .put("installable", false)
                .put("compatible", false)
            try {
                val candidateKey = extensionKey(candidate.id, candidate.version)
                val vsix = File(cacheRoot, "$candidateKey.vsix")
                val meta = File(cacheRoot, "$candidateKey.json")
                val inspection = if (vsix.isFile && vsix.length() in 1..MAX_VSIX_BYTES.toLong() &&
                    System.currentTimeMillis() - vsix.lastModified() < CANDIDATE_TTL_MS && meta.isFile) {
                    val cachedMeta = runCatching { JSONObject(meta.readText()) }.getOrNull()
                    if (cachedMeta != null && cachedMeta.optString("id") == candidate.id &&
                        cachedMeta.optString("version") == candidate.version && cachedMeta.optBoolean("checksumVerified") &&
                        cachedMeta.optString("checksum").matches(Regex("(?i)^[a-f0-9]{64}$")) &&
                        sha256(vsix.readBytes()).equals(cachedMeta.optString("checksum"), true)) {
                        inspectVsix(vsix, candidate, true, cachedMeta.optString("checksum"))
                    } else null
                } else null
                val valid = inspection ?: downloadAndInspect(candidate, vsix, meta)
                if (valid == null) { rejected++; results.put(catalogRow); continue }
                results.put(JSONObject()
                    .put("id", candidate.id)
                    .put("namespace", candidate.namespace)
                    .put("name", candidate.name)
                    .put("displayName", valid.packageJson.optString("displayName", candidate.displayName).ifBlank { candidate.displayName })
                    .put("publisher", candidate.namespace)
                    .put("version", candidate.version)
                    .put("description", valid.packageJson.optString("description", candidate.description).take(500))
                    .put("license", valid.packageJson.optString("license", "").take(120))
                    .put("icon", candidate.icon)
                    .put("downloads", candidate.downloads)
                    .put("rating", candidate.rating)
                    .put("ratingCount", candidate.ratingCount)
                    .put("namespaceVerified", candidate.verified)
                    .put("publisherSignatureVerified", false)
                    .put("hostType", "web")
                    .put("runtime", "CodeSpace Android Web Extension Host")
                    .put("compatibilityLabel", "Android Web-compatible")
                    .put("apiVersion", API_VERSION)
                    .put("engines", valid.engines)
                    .put("commands", valid.commands)
                    .put("candidateKey", candidateKey)
                    .put("checksum", valid.checksum)
                    .put("checksumVerified", valid.checksumVerified)
                    .put("integrityStatus", if (valid.checksumVerified) "sha256-verified" else "registry-checksum-not-provided")
                    .put("integrityNote", if (valid.checksumVerified) "Open VSX registry SHA-256 digest matched the VSIX; publisher signature is not verified." else "No external checksum was verified.")
                    .put("installable", true)
                    .put("compatible", true))
            } catch (_: Exception) {
                rejected++
                results.put(catalogRow)
            }
        }
        return JSONObject()
            .put("query", query)
            .put("recommended", recommended)
            .put("source", "Open VSX")
            .put("resultLimit", requestedSize)
            .put("compatibilityFilter", "CodeSpace Android Web Extension Host only; registry SHA-256 required")
            .put("inspected", inspected)
            .put("filteredOut", rejected)
            .put("items", results)
    }

    /**
     * Fallback for a user/agent-confirmed GitHub repository. Release VSIX assets are accepted
     * only with the SHA-256 digest returned by GitHub's release-assets API. If no usable VSIX
     * exists, a source snapshot is pinned to the commit resolved from the release tag and is
     * explicitly marked as lacking an independent publisher checksum/signature.
     */
    @Synchronized
    fun searchGithub(filesDir: File, body: JSONObject): JSONObject {
        val id = body.optString("id", "").trim()
        val version = body.optString("version", "").trim()
        require(ID_PATTERN.matches(id)) { "GitHub fallback requires the exact publisher.extension identity" }
        require(VERSION_PATTERN.matches(version)) { "GitHub fallback requires the exact extension version" }
        val repo = parseGithubRepository(body.optString("repositoryUrl", ""))
        val requestedTag = body.optString("tag", "").trim().take(120)
        require(requestedTag.isBlank() || GITHUB_TAG_PATTERN.matches(requestedTag)) { "GitHub release tag contains unsupported characters" }
        val releasePath = if (requestedTag.isBlank()) {
            "/repos/${segment(repo.owner)}/${segment(repo.name)}/releases/latest"
        } else {
            "/repos/${segment(repo.owner)}/${segment(repo.name)}/releases/tags/${segment(requestedTag)}"
        }
        val release = JSONObject(String(requestTrustedGithub("$GITHUB_API_BASE$releasePath", MAX_RESPONSE_BYTES), Charsets.UTF_8))
        require(!release.optBoolean("draft")) { "GitHub draft releases cannot be used as extension packages" }
        require(!release.optBoolean("prerelease")) { "GitHub prereleases are not accepted by the Android extension fallback" }
        val releaseTag = release.optString("tag_name", "").trim()
        require(GITHUB_TAG_PATTERN.matches(releaseTag)) { "GitHub release did not provide a supported tag name" }
        if (requestedTag.isNotBlank()) require(releaseTag == requestedTag) { "GitHub returned a different release tag" }
        val candidate = Candidate(
            id = id, namespace = id.substringBefore('.'), name = id.substringAfter('.'), version = version,
            displayName = id.substringAfter('.'), description = "GitHub release/source fallback",
            icon = "", downloads = 0L, rating = 0.0, ratingCount = 0L, verified = false,
            downloadUrl = "", sha256Url = ""
        )
        val assets = release.optJSONArray("assets") ?: JSONArray()
        val requestedAsset = body.optString("assetName", "").trim().take(180)
        val vsixAssets = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
            .filter { it.optString("name").lowercase().endsWith(".vsix") &&
                (requestedAsset.isBlank() || it.optString("name") == requestedAsset) }
            .take(4)
        var vsixFailure = "No GitHub Release VSIX asset was found"
        for (asset in vsixAssets) {
            val assetName = asset.optString("name", "").take(180)
            val assetUrl = asset.optString("browser_download_url", "")
            val expectedDigest = Regex("(?i)^sha256:([a-f0-9]{64})$").matchEntire(asset.optString("digest", ""))?.groupValues?.get(1)?.lowercase().orEmpty()
            val size = asset.optLong("size", -1L)
            if (expectedDigest.isBlank() || size !in 1..MAX_VSIX_BYTES.toLong()) {
                vsixFailure = "GitHub release VSIX lacks a SHA-256 digest or exceeds the 20 MB size limit"
                continue
            }
            try {
                require(isGithubReleaseAssetUrl(assetUrl, repo, releaseTag, assetName)) { "GitHub release asset URL did not match the confirmed repository" }
                val bytes = requestTrustedGithub(assetUrl, MAX_VSIX_BYTES)
                require(bytes.size.toLong() == size) { "GitHub release asset size did not match its API metadata" }
                val actual = sha256(bytes)
                require(actual.equals(expectedDigest, true)) { "GitHub release asset SHA-256 digest does not match GitHub metadata" }
                val temp = File.createTempFile("codespace-ext-", ".vsix", candidatesRoot(filesDir).apply { mkdirs() })
                try {
                    temp.writeBytes(bytes)
                    val inspected = inspectVsix(temp, candidate, true, expectedDigest)
                        ?: throw IllegalArgumentException("GitHub VSIX identity, version or Android Web compatibility check failed")
                    val cacheKey = extensionKey("$id#github-release:${repo.owner}/${repo.name}:$releaseTag:$assetName", version)
                    saveCandidate(filesDir, cacheKey, ".vsix", bytes, JSONObject()
                        .put("id", id).put("version", version).put("displayName", inspected.packageJson.optString("displayName", candidate.displayName))
                        .put("description", inspected.packageJson.optString("description", candidate.description).take(500))
                        .put("icon", "").put("downloads", 0).put("rating", 0).put("ratingCount", 0)
                        .put("namespaceVerified", false).put("publisherSignatureVerified", false)
                        .put("source", "GitHub Release VSIX").put("packageType", "vsix")
                        .put("repositoryUrl", repo.url).put("releaseTag", releaseTag).put("assetName", assetName)
                        .put("checksumVerified", true).put("checksumScope", "github-release-asset").put("checksum", expectedDigest)
                        .put("integrityNote", "GitHub Release API SHA-256 digest matched the downloaded VSIX; publisher signature is not verified."))
                    val item = githubCandidateResult(candidate, inspected, cacheKey, "GitHub Release VSIX", true,
                        "GitHub's release API SHA-256 digest matched the downloaded VSIX; publisher signature is not verified.")
                    return JSONObject().put("query", id).put("source", "GitHub Release")
                        .put("items", JSONArray().put(item))
                } finally { temp.delete() }
            } catch (error: Exception) {
                vsixFailure = error.message ?: "GitHub release VSIX could not be validated"
            }
        }
        if (requestedAsset.isNotBlank() && vsixAssets.isEmpty()) throw IllegalArgumentException("The requested GitHub VSIX asset '$requestedAsset' was not found")
        // Resolve a tag to a full commit before requesting the source snapshot. Do not fetch a moving branch.
        val commitJson = JSONObject(String(requestTrustedGithub(
            "$GITHUB_API_BASE/repos/${segment(repo.owner)}/${segment(repo.name)}/commits/${segment(releaseTag)}", MAX_RESPONSE_BYTES), Charsets.UTF_8))
        val commitSha = commitJson.optString("sha", "").lowercase()
        require(GIT_COMMIT_PATTERN.matches(commitSha)) { "GitHub did not resolve the release tag to a full commit SHA" }
        val archiveUrl = "$GITHUB_API_BASE/repos/${segment(repo.owner)}/${segment(repo.name)}/zipball/$commitSha"
        val sourceBytes = requestTrustedGithub(archiveUrl, MAX_GITHUB_SOURCE_ZIP_BYTES)
        require(sourceBytes.size in 1..MAX_GITHUB_SOURCE_ZIP_BYTES) { "GitHub source snapshot is empty or exceeds the 20 MB limit" }
        val localDigest = sha256(sourceBytes)
        val sourceTemp = File.createTempFile("codespace-source-", ".zip", candidatesRoot(filesDir).apply { mkdirs() })
        try {
            sourceTemp.writeBytes(sourceBytes)
            val inspected = inspectGithubSourceArchive(sourceTemp, candidate, commitSha, localDigest)
                ?: throw IllegalArgumentException("GitHub source archive does not contain a matching, Android Web-compatible extension package. $vsixFailure")
            val cacheKey = extensionKey("$id#github-source:${repo.owner}/${repo.name}:$commitSha", version)
            saveCandidate(filesDir, cacheKey, ".zip", sourceBytes, JSONObject()
                .put("id", id).put("version", version).put("displayName", inspected.packageJson.optString("displayName", candidate.displayName))
                .put("description", inspected.packageJson.optString("description", candidate.description).take(500))
                .put("icon", "").put("downloads", 0).put("rating", 0).put("ratingCount", 0)
                .put("namespaceVerified", false).put("publisherSignatureVerified", false)
                .put("source", "GitHub Source Snapshot").put("packageType", "github-source-zip")
                .put("repositoryUrl", repo.url).put("releaseTag", releaseTag).put("sourceCommitSha", commitSha)
                .put("checksumVerified", false).put("checksumScope", "local-cache-only").put("checksum", localDigest)
                .put("integrityNote", "No independent source checksum or publisher signature was available. TLS pins the release commit; SHA-256 protects only the local cache."))
            val item = githubCandidateResult(candidate, inspected, cacheKey, "GitHub Source Snapshot", false,
                "Pinned GitHub commit $commitSha over TLS. SHA-256 protects the local cache only; no independent source checksum or publisher signature was available. $vsixFailure")
            return JSONObject().put("query", id).put("source", "GitHub Source Snapshot")
                .put("items", JSONArray().put(item))
        } finally { sourceTemp.delete() }
    }

    @Synchronized
    fun candidateSummary(filesDir: File, body: JSONObject): JSONObject {
        val id = body.optString("id", "").trim()
        val version = body.optString("version", "").trim()
        val key = body.optString("candidateKey", extensionKey(id, version)).trim()
        require(KEY_PATTERN.matches(key)) { "Invalid extension candidate key" }
        val file = File(candidatesRoot(filesDir), "$key.json")
        require(file.isFile) { "Extension candidate metadata was not found" }
        val meta = JSONObject(file.readText())
        require(meta.optString("id") == id && meta.optString("version") == version) { "Extension candidate identity mismatch" }
        val checksum = meta.optString("checksum")
        val expectedChecksum = body.optString("expectedChecksum", "").trim().lowercase()
        require(expectedChecksum.matches(Regex("(?i)^[a-f0-9]{64}$")) && checksum.equals(expectedChecksum, true)) {
            "The selected extension package changed after search; search again before approving installation."
        }
        val candidates = candidatesRoot(filesDir).canonicalFile
        val packageType = meta.optString("packageType", "vsix")
        require(packageType == "vsix" || packageType == "github-source-zip") { "Unsupported extension package type" }
        val payload = File(candidates, "$key.${if (packageType == "vsix") "vsix" else "zip"}").canonicalFile
        val maxPayloadBytes = if (packageType == "vsix") MAX_VSIX_BYTES.toLong() else MAX_GITHUB_SOURCE_ZIP_BYTES.toLong()
        require(payload.parentFile == candidates && payload.isFile && payload.length() in 1..maxPayloadBytes &&
            System.currentTimeMillis() - payload.lastModified() <= CANDIDATE_TTL_MS &&
            sha256(payload.readBytes()).equals(checksum, true)) {
            "The selected extension package is missing, expired or changed; search again before approving installation."
        }
        val source = meta.optString("source", "Open VSX")
        val checksumVerified = meta.optBoolean("checksumVerified")
        val integrityStatus = when {
            checksumVerified && meta.optString("checksumScope") == "github-release-asset" -> "github-release-sha256-verified"
            checksumVerified -> "sha256-verified"
            else -> "github-source-tls+local-sha256"
        }
        val integrityNote = meta.optString("integrityNote").ifBlank {
            when (integrityStatus) {
                "github-release-sha256-verified" -> "GitHub Release API SHA-256 digest matched the VSIX; publisher signature is not verified."
                "sha256-verified" -> "Open VSX registry SHA-256 digest matched the VSIX; publisher signature is not verified."
                else -> "No independent source checksum or publisher signature; SHA-256 protects only the local cache."
            }
        }
        return JSONObject().put("source", source)
            .put("repositoryUrl", meta.optString("repositoryUrl")).put("releaseTag", meta.optString("releaseTag"))
            .put("assetName", meta.optString("assetName")).put("sourceCommitSha", meta.optString("sourceCommitSha"))
            .put("checksum", checksum)
            .put("checksumVerified", checksumVerified)
            .put("integrityStatus", integrityStatus).put("integrityNote", integrityNote)
    }

    @Synchronized
    fun install(filesDir: File, body: JSONObject): JSONObject {
        val id = body.optString("id", "").trim()
        val version = body.optString("version", "").trim()
        require(ID_PATTERN.matches(id)) { "Invalid extension identity" }
        require(VERSION_PATTERN.matches(version)) { "Invalid extension version" }
        val key = extensionKey(id, version)
        val candidateKey = body.optString("candidateKey", key).trim()
        require(KEY_PATTERN.matches(candidateKey)) { "Invalid extension candidate key" }
        val candidates = candidatesRoot(filesDir).canonicalFile
        val metadataFile = File(candidates, "$candidateKey.json").canonicalFile
        require(metadataFile.parentFile == candidates && metadataFile.isFile) { "Cached Marketplace metadata is missing or damaged" }
        val cached = runCatching { JSONObject(metadataFile.readText()) }.getOrNull()
            ?: throw IllegalArgumentException("Cached Marketplace metadata is missing or damaged")
        require(cached.optString("id") == id && cached.optString("version") == version) {
            "Cached Marketplace metadata does not match the selected extension"
        }
        val expectedChecksum = body.optString("expectedChecksum", "").trim()
        require(expectedChecksum.matches(Regex("(?i)^[a-f0-9]{64}$")) &&
            cached.optString("checksum").equals(expectedChecksum, true)) {
            "The approved extension package changed before installation; search and approve the candidate again."
        }
        val packageType = cached.optString("packageType", "vsix")
        require(packageType == "vsix" || packageType == "github-source-zip") { "Unsupported extension package type" }
        val payload = File(candidates, "$candidateKey.${if (packageType == "vsix") "vsix" else "zip"}").canonicalFile
        require(payload.parentFile == candidates && payload.isFile) {
            "This extension candidate is missing or expired. Search the marketplace again before installing."
        }
        val maxPayloadBytes = if (packageType == "vsix") MAX_VSIX_BYTES.toLong() else MAX_GITHUB_SOURCE_ZIP_BYTES.toLong()
        require(payload.length() in 1..maxPayloadBytes) { "Extension package is empty or exceeds the 20 MB Android install limit" }
        require(System.currentTimeMillis() - payload.lastModified() <= CANDIDATE_TTL_MS) {
            "This extension candidate expired. Search the marketplace again before installing."
        }
        val checksum = cached.optString("checksum")
        require(checksum.matches(Regex("(?i)^[a-f0-9]{64}$"))) { "Cached package SHA-256 metadata is invalid" }
        val actualChecksum = sha256(payload.readBytes())
        require(actualChecksum.equals(checksum, true)) { "Cached extension package changed after Marketplace validation" }
        val checksumVerified = cached.optBoolean("checksumVerified")
        if (packageType == "vsix") {
            require(checksumVerified && cached.optString("checksumScope") == "github-release-asset" ||
                checksumVerified && cached.optString("checksumScope").isBlank() && cached.optString("source", "Open VSX") == "Open VSX") {
                "This VSIX has no matching registry or GitHub Release SHA-256 digest and cannot be installed on Android"
            }
        } else {
            require(cached.optString("source") == "GitHub Source Snapshot" &&
                cached.optString("repositoryUrl").isNotBlank() &&
                cached.optString("sourceCommitSha").matches(Regex("(?i)^[a-f0-9]{40}$")) &&
                cached.optString("checksumScope") == "local-cache-only" && !checksumVerified) {
                "GitHub source snapshot provenance is incomplete; refusing installation"
            }
        }
        val integrityStatus = when {
            checksumVerified && cached.optString("checksumScope") == "github-release-asset" -> "github-release-sha256-verified"
            checksumVerified -> "sha256-verified"
            else -> "github-source-tls+local-sha256"
        }
        val integrityNote = cached.optString("integrityNote").ifBlank {
            when (integrityStatus) {
                "github-release-sha256-verified" -> "GitHub Release API SHA-256 digest matched the VSIX; publisher signature is not verified."
                "sha256-verified" -> "Open VSX registry SHA-256 digest matched the VSIX; publisher signature is not verified."
                else -> "No independent source checksum or publisher signature; SHA-256 protects only the local cache."
            }
        }
        val candidate = Candidate(
            id = id,
            namespace = id.substringBefore('.'),
            name = id.substringAfter('.', ""),
            version = version,
            displayName = cached.optString("displayName", id),
            description = cached.optString("description", ""),
            icon = cached.optString("icon", ""),
            downloads = cached.optLong("downloads", 0),
            rating = cached.optDouble("rating", 0.0),
            ratingCount = cached.optLong("ratingCount", 0),
            verified = cached.optBoolean("verified", false),
            downloadUrl = cached.optString("downloadUrl", ""),
            sha256Url = cached.optString("sha256Url", "")
        )
        val inspection = if (packageType == "vsix") {
            inspectVsix(payload, candidate, checksumVerified, checksum)
        } else {
            inspectGithubSourceArchive(payload, candidate, cached.optString("sourceCommitSha"), checksum)
        } ?: throw IllegalArgumentException("Package failed the Android Web Extension Host compatibility checks")
        val installedRoot = installedRoot(filesDir).canonicalFile
        installedRoot.mkdirs()
        // Remove abandoned staging directories from a process death before enforcing quotas.
        installedRoot.listFiles()?.filter { it.isDirectory && INSTALLING_KEY_PATTERN.matches(it.name) }?.forEach { stale ->
            if (!stale.deleteRecursively()) throw IllegalStateException("Could not clean an incomplete extension installation")
        }
        val otherInstalled = installedRoot.listFiles()?.filter { it.isDirectory && KEY_PATTERN.matches(it.name) && it.name != key }.orEmpty()
        val usedInstalledBytes = otherInstalled.sumOf { directorySize(it, MAX_INSTALLED_BYTES) }
        val target = File(installedRoot, key).canonicalFile
        require(target.parentFile == installedRoot) { "Invalid extension install destination" }
        if (target.isDirectory) {
            val stateFile = File(target, "codespace-install.json")
            val existing = if (stateFile.isFile) runCatching { JSONObject(stateFile.readText()) }.getOrNull() else null
            val browserPath = existing?.optString("browserPath", "").orEmpty()
            val browserFile = if (browserPath.isNotBlank() && safeRelativePath(browserPath)) File(target, browserPath).canonicalFile else null
            val existingIsValid = existing != null && existing.optString("id") == id &&
                existing.optString("version") == version && existing.optString("key") == key &&
                existing.optString("source", "Open VSX") == cached.optString("source", "Open VSX") &&
                existing.optString("checksum") == checksum &&
                existing.optString("hostType") == "web" &&
                (existing.optBoolean("checksumVerified") || (existing.optString("integrityStatus") == "github-source-tls+local-sha256" && existing.optString("sourceCommitSha").matches(Regex("(?i)^[a-f0-9]{40}$")))) &&
                browserFile != null && browserFile.path.startsWith(target.path + File.separator) && browserFile.isFile &&
                browserFile.length() in 1..MAX_BROWSER_ENTRY &&
                existing.optString("browserSha256").matches(Regex("(?i)^[a-f0-9]{64}$")) &&
                sha256(browserFile.readBytes()).equals(existing.optString("browserSha256"), true)
            if (existingIsValid) {
                return JSONObject().put("ok", true).put("alreadyInstalled", true).put("id", id).put("version", version).put("key", key)
                    .put("hostType", "web").put("runtime", "CodeSpace Android Web Extension Host")
                    .put("checksumVerified", existing!!.optBoolean("checksumVerified"))
                    .put("integrityStatus", existing.optString("integrityStatus"))
                    .put("integrityNote", existing.optString("integrityNote", "Publisher signature is not verified."))
                    .put("source", existing.optString("source"))
                    .put("activation", "not-started")
            }
            if (!target.deleteRecursively()) throw IllegalStateException("A damaged installed extension cannot be safely replaced")
        }
        require(otherInstalled.size < MAX_INSTALLED_EXTENSIONS) { "Android extension storage reached its ${MAX_INSTALLED_EXTENSIONS}-extension limit" }
        require(usedInstalledBytes < MAX_INSTALLED_BYTES) { "Android extension storage reached its 256 MB limit" }
        val staging = File(installedRoot, "$key.installing")
        if (staging.exists()) staging.deleteRecursively()
        if (!staging.mkdirs()) throw IllegalStateException("Could not create the temporary extension install directory")
        try {
            if (packageType == "vsix") extractPayload(payload, staging)
            else extractGithubSourcePayload(payload, staging)
            val verifiedAgain = inspectExtracted(staging, candidate, inspection.checksumVerified, inspection.checksum)
                ?: throw IllegalArgumentException("Extracted extension failed its second manifest/entry-point review")
            val stagedBytes = directorySize(staging, MAX_INSTALLED_BYTES)
            require(usedInstalledBytes + stagedBytes <= MAX_INSTALLED_BYTES) { "Installing this package would exceed the 256 MB Android extension-storage limit" }
            val installState = JSONObject()
                .put("id", id)
                .put("key", key)
                .put("version", version)
                .put("installedAt", System.currentTimeMillis())
                .put("source", cached.optString("source", "Open VSX"))
                .put("packageType", packageType)
                .put("repositoryUrl", cached.optString("repositoryUrl"))
                .put("releaseTag", cached.optString("releaseTag"))
                .put("sourceCommitSha", cached.optString("sourceCommitSha"))
                .put("integrityStatus", integrityStatus)
                .put("integrityNote", integrityNote)
                .put("publisherSignatureVerified", false)
                .put("hostType", "web")
                .put("runtime", "CodeSpace Android Web Extension Host")
                .put("apiVersion", API_VERSION)
                .put("browserPath", verifiedAgain.browserPath)
                .put("browserSha256", verifiedAgain.browserSha256)
                .put("engines", verifiedAgain.engines)
                .put("commands", verifiedAgain.commands)
                .put("checksumVerified", verifiedAgain.checksumVerified)
                .put("checksum", verifiedAgain.checksum)
            File(staging, "codespace-install.json").writeText(installState.toString(2), Charsets.UTF_8)
            if (target.exists() && !target.deleteRecursively()) throw IllegalStateException("Could not replace a stale extension directory")
            if (!staging.renameTo(target)) throw IllegalStateException("Could not atomically publish the validated extension package")
        } catch (error: Throwable) {
            staging.deleteRecursively()
            throw error
        }
        return JSONObject()
            .put("ok", true)
            .put("id", id)
            .put("version", version)
            .put("key", key)
            .put("hostType", "web")
            .put("runtime", "CodeSpace Android Web Extension Host")
            .put("browserPath", inspection.browserPath)
            .put("commands", inspection.commands)
            .put("checksumVerified", inspection.checksumVerified)
            .put("integrityStatus", integrityStatus)
            .put("integrityNote", integrityNote)
            .put("source", cached.optString("source", "Open VSX"))
            .put("sourceCommitSha", cached.optString("sourceCommitSha"))
            .put("publisherSignatureVerified", false)
            .put("activation", "not-started")
            .put("note", "Package installed. Extension code has not run; activate it after the explicit run permission prompt.")
    }

    fun installed(filesDir: File): JSONObject {
        val root = installedRoot(filesDir)
        root.mkdirs()
        val items = JSONArray()
        root.listFiles()?.filter { it.isDirectory && KEY_PATTERN.matches(it.name) }?.forEach { dir ->
            try {
                val stateFile = File(dir, "codespace-install.json")
                val manifestFile = File(dir, "package.json")
                if (!stateFile.isFile || !manifestFile.isFile) return@forEach
                val state = JSONObject(stateFile.readText())
                val pkg = JSONObject(manifestFile.readText())
                val installedId = state.optString("id")
                if (state.optString("key") != dir.name || state.optString("hostType") != "web" ||
                    !ID_PATTERN.matches(installedId) || !pkg.optString("publisher").equals(installedId.substringBefore('.'), true) ||
                    !pkg.optString("name").equals(installedId.substringAfter('.'), true) ||
                    pkg.optString("version") != state.optString("version") ||
                    !(state.optBoolean("checksumVerified") || (state.optString("integrityStatus") == "github-source-tls+local-sha256" && state.optString("sourceCommitSha").matches(Regex("(?i)^[a-f0-9]{40}$"))))) return@forEach
                items.put(JSONObject()
                    .put("key", dir.name)
                    .put("id", state.optString("id"))
                    .put("version", state.optString("version"))
                    .put("displayName", pkg.optString("displayName", pkg.optString("name", state.optString("id"))))
                    .put("publisher", pkg.optString("publisher", state.optString("id").substringBefore('.')))
                    .put("description", pkg.optString("description", "").take(300))
                    .put("license", pkg.optString("license", "").take(120))
                    .put("runtime", state.optString("runtime", "CodeSpace Android Web Extension Host"))
                    .put("hostType", "web")
                    .put("apiVersion", state.optString("apiVersion", API_VERSION))
                    .put("browserPath", state.optString("browserPath"))
                    .put("engines", state.optString("engines"))
                    .put("commands", state.optJSONArray("commands") ?: JSONArray())
                    .put("checksumVerified", state.optBoolean("checksumVerified"))
                    .put("integrityStatus", state.optString("integrityStatus", if (state.optBoolean("checksumVerified")) "sha256-verified" else "unknown"))
                    .put("integrityNote", state.optString("integrityNote", "Publisher signature is not verified."))
                    .put("source", state.optString("source", "Open VSX"))
                    .put("repositoryUrl", state.optString("repositoryUrl"))
                    .put("releaseTag", state.optString("releaseTag"))
                    .put("sourceCommitSha", state.optString("sourceCommitSha"))
                    .put("publisherSignatureVerified", false)
                    .put("enabled", true)
                    .put("installedAt", state.optLong("installedAt", 0)))
            } catch (_: Exception) {
                // A damaged registry entry is omitted instead of being exposed as installed.
            }
        }
        return JSONObject().put("items", items).put("runtime", "CodeSpace Android Web Extension Host").put("apiVersion", API_VERSION)
    }

    @Synchronized
    fun uninstall(filesDir: File, body: JSONObject): JSONObject {
        val key = body.optString("key", "")
        require(KEY_PATTERN.matches(key)) { "Invalid installed extension key" }
        val root = installedRoot(filesDir).canonicalFile
        val target = File(root, key).canonicalFile
        require(target.parentFile == root) { "Invalid extension uninstall path" }
        if (target.exists() && !target.deleteRecursively()) throw IllegalStateException("Could not remove the installed extension files")
        return JSONObject().put("ok", true).put("key", key).put("removed", true)
    }

    /** Returns only the validated browser entry point, never an arbitrary filesystem path. */
    fun browserAsset(filesDir: File, body: JSONObject): JSONObject {
        val key = body.optString("key", "")
        require(KEY_PATTERN.matches(key)) { "Invalid installed extension key" }
        val root = installedRoot(filesDir).canonicalFile
        val dir = File(root, key).canonicalFile
        require(dir.parentFile == root && dir.isDirectory) { "Installed extension was not found" }
        val stateFile = File(dir, "codespace-install.json")
        require(stateFile.isFile) { "Installed extension metadata is missing" }
        val state = JSONObject(stateFile.readText())
        require(state.optString("key") == key && state.optString("hostType") == "web") { "This package is not installed for the Android Web Extension Host" }
        val expectedPath = state.optString("browserPath")
        val requestedPath = body.optString("path", expectedPath)
        require(requestedPath == expectedPath && safeRelativePath(requestedPath)) { "Only the registered browser entry point can be served" }
        val asset = File(dir, requestedPath).canonicalFile
        require(asset.path.startsWith(dir.path + File.separator) && asset.isFile) { "Extension browser entry point was not found" }
        require(asset.length() in 1..MAX_BROWSER_ENTRY) { "Extension browser entry point exceeds the 8 MB limit" }
        val bytes = asset.readBytes()
        val digest = sha256(bytes)
        require(state.optString("browserSha256").matches(Regex("(?i)^[a-f0-9]{64}$")) &&
            digest.equals(state.optString("browserSha256"), true)) { "Installed extension entry changed after package validation" }
        return JSONObject()
            .put("source", String(bytes, Charsets.UTF_8))
            .put("bytes", bytes.size)
            .put("sha256", sha256(bytes))
            .put("key", key)
    }

    private fun downloadAndInspect(candidate: Candidate, vsix: File, metadataFile: File): Inspection? {
        var downloadUrl = candidate.downloadUrl
        var sha256Url = candidate.sha256Url
        if (downloadUrl.isBlank() || sha256Url.isBlank()) {
            val detailUrl = "$API_BASE/${segment(candidate.namespace)}/${segment(candidate.name)}/${segment(candidate.version)}"
            val detail = JSONObject(String(request(detailUrl, MAX_RESPONSE_BYTES), Charsets.UTF_8))
            val files = detail.optJSONObject("files") ?: detail.optJSONObject("extension")?.optJSONObject("files")
            if (downloadUrl.isBlank()) downloadUrl = files?.optString("download", "") ?: ""
            if (sha256Url.isBlank()) sha256Url = files?.optString("sha256", "") ?: ""
        }
        if (downloadUrl.isBlank() || sha256Url.isBlank()) return null
        val bytes = requestTrustedOpenVsx(downloadUrl, MAX_VSIX_BYTES)
        if (bytes.size < 4 || bytes[0] != 0x50.toByte() || bytes[1] != 0x4b.toByte()) return null
        var checksumVerified = false
        var checksum = ""
        if (sha256Url.isNotBlank()) {
            val checksumRaw = if (sha256Url.matches(Regex("(?i)^[a-f0-9]{64}$"))) sha256Url
                else String(requestTrustedOpenVsx(sha256Url, 4096), Charsets.UTF_8)
            checksum = Regex("(?i)\\b[a-f0-9]{64}\\b").find(checksumRaw)?.value?.lowercase().orEmpty()
            require(checksum.isNotBlank()) { "Registry published a SHA-256 resource, but it did not contain a valid digest" }
            require(sha256(bytes).equals(checksum, true)) { "VSIX SHA-256 checksum does not match the Open VSX registry" }
            checksumVerified = true
        }
        vsix.parentFile?.mkdirs()
        val temp = File(vsix.parentFile, vsix.name + ".download")
        try {
            FileOutputStream(temp).use { it.write(bytes) }
            val inspected = inspectVsix(temp, candidate, checksumVerified, checksum) ?: return null
            if (vsix.exists() && !vsix.delete()) throw IllegalStateException("Could not replace cached Marketplace candidate")
            if (!temp.renameTo(vsix)) throw IllegalStateException("Could not store validated Marketplace candidate")
            metadataFile.writeText(JSONObject()
                .put("id", candidate.id).put("version", candidate.version)
                .put("displayName", candidate.displayName).put("description", candidate.description)
                .put("icon", candidate.icon).put("downloads", candidate.downloads)
                .put("rating", candidate.rating).put("ratingCount", candidate.ratingCount)
                .put("namespaceVerified", candidate.verified)
                    .put("publisherSignatureVerified", false).put("downloadUrl", downloadUrl)
                .put("sha256Url", sha256Url).put("checksumVerified", checksumVerified)
                .put("checksum", checksum).toString(), Charsets.UTF_8)
            vsix.parentFile?.let { pruneCandidateCache(it, vsix.nameWithoutExtension) }
            return inspected
        } finally {
            if (temp.exists()) temp.delete()
        }
    }

    private fun normalize(row: JSONObject): Candidate? {
        val nested = row.optJSONObject("extension")
        val namespace = row.optString("namespace", nested?.optString("namespace", "") ?: "").trim()
        val name = row.optString("name", nested?.optString("name", "") ?: "").trim()
        val version = row.optString("version", nested?.optString("version", "") ?: "").trim()
        if (!NAMESPACE_PATTERN.matches(namespace) || !NAME_PATTERN.matches(name) || !VERSION_PATTERN.matches(version)) return null
        val files = row.optJSONObject("files") ?: nested?.optJSONObject("files") ?: JSONObject()
        val id = "$namespace.$name"
        return Candidate(
            id = id, namespace = namespace, name = name, version = version,
            displayName = row.optString("displayName", nested?.optString("displayName", name) ?: name).take(120),
            description = row.optString("description", nested?.optString("description", "") ?: "").take(500),
            icon = files.optString("icon", row.optString("icon", "")),
            downloads = row.optLong("downloadCount", row.optLong("downloads", 0)),
            rating = row.optDouble("averageRating", row.optDouble("rating", 0.0)),
            ratingCount = row.optLong("reviewCount", row.optLong("ratingCount", 0)),
            verified = row.optBoolean("verified", row.optString("namespaceAccess") == "verified"),
            downloadUrl = files.optString("download", row.optString("downloadUrl", "")),
            sha256Url = files.optString("sha256", "")
        )
    }

    private data class GithubRepo(val owner: String, val name: String, val url: String)

    private fun parseGithubRepository(raw: String): GithubRepo {
        val uri = runCatching { java.net.URI(raw.trim()) }.getOrNull()
            ?: throw IllegalArgumentException("Provide a valid public GitHub repository URL")
        require(uri.scheme.equals("https", true) && uri.host.equals("github.com", true) &&
            (uri.port == -1 || uri.port == 443) && uri.userInfo == null && uri.query == null && uri.fragment == null) {
            "Only public https://github.com/OWNER/REPOSITORY URLs are accepted"
        }
        val parts = uri.path.trim('/').split('/').filter { it.isNotBlank() }
        require(parts.size == 2) { "GitHub URL must point directly to one repository" }
        val owner = parts[0]
        val name = parts[1].removeSuffix(".git")
        require(owner != "." && owner != ".." && name != "." && name != ".." &&
            GITHUB_OWNER_PATTERN.matches(owner) && GITHUB_REPO_PATTERN.matches(name)) { "GitHub repository owner or name is invalid" }
        return GithubRepo(owner, name, "https://github.com/$owner/$name")
    }

    private fun isGithubReleaseAssetUrl(raw: String, repo: GithubRepo, releaseTag: String, assetName: String): Boolean {
        val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return false
        val expectedPrefix = "/${repo.owner}/${repo.name}/releases/download/"
        if (!uri.scheme.equals("https", true) || !uri.host.equals("github.com", true) ||
            (uri.port != -1 && uri.port != 443) || uri.userInfo != null || uri.query != null || uri.fragment != null ||
            !uri.path.regionMatches(0, expectedPrefix, 0, expectedPrefix.length, ignoreCase = true) ||
            uri.path.length <= expectedPrefix.length) return false
        val parts = uri.path.substring(expectedPrefix.length).split('/', limit = 2)
        return parts.size == 2 && parts[0] == releaseTag && parts[1] == assetName &&
            assetName.isNotBlank() && !assetName.contains('/') && !assetName.contains('\\')
    }

    private fun githubCandidateResult(
        candidate: Candidate, inspection: Inspection, cacheKey: String, source: String,
        checksumVerified: Boolean, integrityNote: String
    ): JSONObject = JSONObject()
        .put("id", candidate.id).put("namespace", candidate.namespace).put("name", candidate.name)
        .put("publisher", candidate.namespace)
        .put("displayName", inspection.packageJson.optString("displayName", candidate.displayName).ifBlank { candidate.displayName })
        .put("version", candidate.version).put("description", inspection.packageJson.optString("description", candidate.description).take(500))
        .put("license", inspection.packageJson.optString("license", "").take(120))
        .put("downloads", 0).put("rating", 0).put("ratingCount", 0)
        .put("namespaceVerified", false).put("publisherSignatureVerified", false)
        .put("hostType", "web").put("runtime", "CodeSpace Android Web Extension Host")
        .put("compatibilityLabel", "Android Web-compatible").put("apiVersion", API_VERSION)
        .put("engines", inspection.engines).put("commands", inspection.commands)
        .put("candidateKey", cacheKey).put("source", source)
        .put("checksum", inspection.checksum)
        .put("checksumVerified", checksumVerified)
        .put("integrityStatus", if (checksumVerified) "github-release-sha256-verified" else "github-source-tls+local-sha256")
        .put("integrityNote", integrityNote).put("installable", true).put("compatible", true)

    private fun saveCandidate(filesDir: File, key: String, extension: String, bytes: ByteArray, metadata: JSONObject) {
        require(KEY_PATTERN.matches(key) && (extension == ".vsix" || extension == ".zip")) { "Invalid cached extension candidate" }
        val root = candidatesRoot(filesDir).canonicalFile
        if (!root.exists() && !root.mkdirs()) throw IllegalStateException("Could not create extension candidate cache")
        val destination = File(root, "$key$extension").canonicalFile
        val alternate = File(root, "$key${if (extension == ".vsix") ".zip" else ".vsix"}").canonicalFile
        val metadataFile = File(root, "$key.json").canonicalFile
        require(destination.parentFile == root && alternate.parentFile == root && metadataFile.parentFile == root) { "Extension candidate path escaped its cache" }
        val temp = File(root, "$key$extension.download")
        try {
            if (alternate.exists() && !alternate.delete()) throw IllegalStateException("Could not replace old extension candidate format")
            FileOutputStream(temp).use { it.write(bytes) }
            if (destination.exists() && !destination.delete()) throw IllegalStateException("Could not replace cached extension package")
            if (!temp.renameTo(destination)) throw IllegalStateException("Could not publish cached extension package")
            val metaTemp = File(root, "$key.json.download")
            metaTemp.writeText(metadata.toString(), Charsets.UTF_8)
            if (metadataFile.exists() && !metadataFile.delete()) throw IllegalStateException("Could not replace cached extension metadata")
            if (!metaTemp.renameTo(metadataFile)) throw IllegalStateException("Could not publish cached extension metadata")
            pruneCandidateCache(root, key)
        } finally {
            temp.delete()
            File(root, "$key.json.download").delete()
        }
    }

    private fun inspectGithubSourceArchive(file: File, candidate: Candidate, commitSha: String, checksum: String): Inspection? {
        if (!GIT_COMMIT_PATTERN.matches(commitSha) || !checksum.matches(Regex("(?i)^[a-f0-9]{64}$"))) return null
        val inspectDir = File(file.parentFile, file.nameWithoutExtension + ".inspect")
        if (inspectDir.exists()) inspectDir.deleteRecursively()
        if (!inspectDir.mkdirs()) return null
        return try {
            extractGithubSourcePayload(file, inspectDir)
            inspectExtracted(inspectDir, candidate, false, checksum)
        } catch (_: Exception) {
            null
        } finally {
            inspectDir.deleteRecursively()
        }
    }

    private fun extractGithubSourcePayload(sourceZip: File, destination: File) {
        val archive = ZipFile(sourceZip)
        archive.use { zip ->
            val entries = validateArchive(zip) ?: throw IllegalArgumentException("GitHub source ZIP failed archive safety validation")
            val roots = entries.keys.map { it.substringBefore('/') }.distinct()
            require(roots.size == 1 && GITHUB_ARCHIVE_ROOT_PATTERN.matches(roots.single())) {
                "GitHub source archive must contain exactly one safe repository root directory"
            }
            val prefix = roots.single()
            require(entries.keys.all { it == prefix || it.startsWith("$prefix/") }) { "GitHub source archive contains entries outside its repository root" }
            var extracted = 0
            entries.values.forEach { entry ->
                val raw = entry.name.removeSuffix("/")
                if (raw == prefix) return@forEach
                val relative = raw.removePrefix("$prefix/")
                val normalized = normalizeEntryPath(relative) ?: throw IllegalArgumentException("Unsafe path in GitHub source archive")
                val target = File(destination, normalized).canonicalFile
                require(target.path.startsWith(destination.canonicalPath + File.separator)) { "GitHub source path escapes its install directory" }
                if (entry.isDirectory) {
                    if (!target.exists() && !target.mkdirs()) throw IllegalStateException("Could not create GitHub source directory")
                } else {
                    target.parentFile?.let { if (!it.exists() && !it.mkdirs()) throw IllegalStateException("Could not create GitHub source parent directory") }
                    require(!target.exists()) { "GitHub source archive contains duplicate extraction paths" }
                    val data = readEntry(zip, entry, MAX_ENTRY_UNCOMPRESSED.toInt())
                    FileOutputStream(target).use { it.write(data) }
                    extracted++
                }
            }
            require(extracted > 0 && File(destination, "package.json").isFile) {
                "GitHub source archive must have package.json at the repository root"
            }
        }
    }

    private fun requestTrustedGithub(rawUrl: String, maxBytes: Int): ByteArray {
        var current = URL(rawUrl)
        repeat(4) { redirectCount ->
            require(current.protocol.equals("https", true) && current.host.lowercase() in GITHUB_DOWNLOAD_HOSTS &&
                (current.port == -1 || current.port == 443) && current.userInfo == null) {
                "GitHub request blocked: host is outside the fixed GitHub HTTPS allowlist"
            }
            val approvedAddresses = AndroidNetworkGuard.requirePublicHost(current.host)
            require(approvedAddresses.isNotEmpty()) { "GitHub host did not resolve to a public address" }
            val connection = current.openConnection(Proxy.NO_PROXY) as HttpsURLConnection
            connection.sslSocketFactory = PinnedHostSocketFactory(current.host, approvedAddresses)
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 12000
            connection.readTimeout = 20000
            connection.requestMethod = "GET"
            connection.setRequestProperty("Accept", "application/vnd.github+json, application/octet-stream, application/zip, text/plain")
            connection.setRequestProperty("User-Agent", "CodeSpace-Android-ExtensionManager/51.28")
            connection.setRequestProperty("X-GitHub-Api-Version", "2026-03-10")
            try {
                val status = connection.responseCode
                if (status in 300..399) {
                    val location = connection.getHeaderField("Location") ?: throw IllegalArgumentException("GitHub returned a redirect without a location")
                    require(redirectCount < 3) { "GitHub redirected too many times" }
                    current = URL(current, location)
                    require(current.protocol.equals("https", true) && current.host.lowercase() in GITHUB_DOWNLOAD_HOSTS &&
                        (current.port == -1 || current.port == 443) && current.userInfo == null) {
                        "GitHub download redirect left the trusted host allowlist"
                    }
                    return@repeat
                }
                require(status == HttpURLConnection.HTTP_OK) {
                    val detail = if (status == 403) " (rate limit or repository access restriction)" else ""
                    "GitHub returned HTTP $status$detail"
                }
                val length = connection.contentLengthLong
                require(length <= maxBytes.toLong()) { "GitHub response exceeds the ${maxBytes / (1024 * 1024)} MB size limit" }
                val output = ByteArrayOutputStream(if (length > 0) length.toInt() else 8192)
                connection.inputStream.use { input ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        require(total <= maxBytes) { "GitHub response exceeds the ${maxBytes / (1024 * 1024)} MB size limit" }
                        output.write(buffer, 0, read)
                    }
                }
                return output.toByteArray()
            } finally { connection.disconnect() }
        }
        throw IllegalStateException("GitHub did not return a package after redirects")
    }

    private fun inspectVsix(file: File, candidate: Candidate, checksumVerified: Boolean, checksum: String): Inspection? {
        val zip = runCatching { ZipFile(file) }.getOrNull() ?: return null
        zip.use { archive ->
            val entries = validateArchive(archive) ?: return null
            val manifestEntry = entries["extension/package.json"] ?: return null
            if (manifestEntry.size !in 1..(2L * 1024L * 1024L)) return null
            val packageJson = runCatching { JSONObject(String(readEntry(archive, manifestEntry, 2 * 1024 * 1024), Charsets.UTF_8)) }.getOrNull() ?: return null
            if (!packageJson.optString("publisher").equals(candidate.namespace, true) ||
                !packageJson.optString("name").equals(candidate.name, true) || packageJson.optString("version") != candidate.version) return null
            val engines = packageJson.optJSONObject("engines")?.optString("vscode", "") ?: ""
            if (!engineCompatible(engines)) return null
            if ((packageJson.optJSONArray("extensionDependencies")?.length() ?: 0) > 0 ||
                packageJson.optJSONObject("dependencies")?.keys()?.hasNext() == true) return null
            val browserRaw = packageJson.optString("browser", "").trim()
            if (browserRaw.isBlank()) return null
            val browserPath = normalizeEntryPath(browserRaw) ?: return null
            if (!browserPath.endsWith(".js", true)) return null
            val entry = entries["extension/$browserPath"] ?: return null
            if (entry.isDirectory || entry.size !in 1..MAX_BROWSER_ENTRY) return null
            val entryBytes = readEntry(archive, entry, MAX_BROWSER_ENTRY.toInt())
            val code = String(entryBytes, Charsets.UTF_8)
            if (!webCodeLooksCompatible(code)) return null
            val contributes = packageJson.optJSONObject("contributes") ?: JSONObject()
            val unsupported = contributes.keys().asSequence().filter { it !in SUPPORTED_CONTRIBUTIONS }.take(5).toList()
            if (unsupported.isNotEmpty()) return null
            val rawCommands = contributes.optJSONArray("commands") ?: JSONArray()
            val commands = JSONArray()
            for (i in 0 until rawCommands.length()) {
                val command = rawCommands.optJSONObject(i) ?: continue
                val id = command.optString("command", "")
                val title = command.optString("title", "").trim()
                if (COMMAND_PATTERN.matches(id) && title.isNotBlank()) {
                    commands.put(JSONObject().put("command", id).put("title", title.take(100)).put("category", command.optString("category", "").take(80)))
                }
            }
            if (commands.length() == 0) return null
            return Inspection(packageJson, browserPath, commands, engines, checksumVerified, checksum, sha256(entryBytes))
        }
    }

    private fun inspectExtracted(directory: File, candidate: Candidate, checksumVerified: Boolean, checksum: String): Inspection? {
        val manifestFile = File(directory, "package.json")
        if (!manifestFile.isFile || manifestFile.length() !in 1..(2L * 1024L * 1024L)) return null
        val pkg = runCatching { JSONObject(manifestFile.readText()) }.getOrNull() ?: return null
        if (!pkg.optString("publisher").equals(candidate.namespace, true) || !pkg.optString("name").equals(candidate.name, true) || pkg.optString("version") != candidate.version) return null
        val engines = pkg.optJSONObject("engines")?.optString("vscode", "") ?: ""
        if (!engineCompatible(engines)) return null
        if ((pkg.optJSONArray("extensionDependencies")?.length() ?: 0) > 0 ||
            pkg.optJSONObject("dependencies")?.keys()?.hasNext() == true) return null
        val browser = normalizeEntryPath(pkg.optString("browser", "")) ?: return null
        if (!browser.endsWith(".js", true)) return null
        val entry = File(directory, browser).canonicalFile
        if (!entry.path.startsWith(directory.canonicalPath + File.separator) || !entry.isFile || entry.length() !in 1..MAX_BROWSER_ENTRY) return null
        val entryBytes = entry.readBytes()
        val code = String(entryBytes, Charsets.UTF_8)
        if (!webCodeLooksCompatible(code)) return null
        val contributes = pkg.optJSONObject("contributes") ?: JSONObject()
        if (contributes.keys().asSequence().any { it !in SUPPORTED_CONTRIBUTIONS }) return null
        val rawCommands = contributes.optJSONArray("commands") ?: JSONArray()
        val commands = JSONArray()
        for (i in 0 until rawCommands.length()) {
            val item = rawCommands.optJSONObject(i) ?: continue
            val command = item.optString("command", "")
            val title = item.optString("title", "").trim()
            if (COMMAND_PATTERN.matches(command) && title.isNotBlank()) commands.put(JSONObject().put("command", command).put("title", title.take(100)).put("category", item.optString("category", "").take(80)))
        }
        if (commands.length() == 0) return null
        return Inspection(pkg, browser, commands, engines, checksumVerified, checksum, sha256(entryBytes))
    }

    private fun validateArchive(zip: ZipFile): Map<String, ZipEntry>? {
        val entries = LinkedHashMap<String, ZipEntry>()
        val enumeration = zip.entries()
        var count = 0
        var total = 0L
        while (enumeration.hasMoreElements()) {
            val entry = enumeration.nextElement()
            count++
            if (count > MAX_FILES) return null
            val raw = entry.name
            if (raw.isBlank() || raw.contains('\\') || raw.startsWith('/') || Regex("^[A-Za-z]:").containsMatchIn(raw)) return null
            val clean = raw.removeSuffix("/")
            if (clean.isBlank() || clean.split('/').any { it.isBlank() || it == "." || it == ".." }) return null
            if (entry.size < 0 || entry.compressedSize < 0 || entry.size > MAX_ENTRY_UNCOMPRESSED) return null
            if (entry.size > 0 && (entry.compressedSize == 0L || entry.size > entry.compressedSize * 150L)) return null
            total += entry.size
            if (total > MAX_TOTAL_UNCOMPRESSED) return null
            if (entries.put(raw.removeSuffix("/"), entry) != null) return null
        }
        return entries
    }

    private fun extractPayload(vsix: File, destination: File) {
        val zip = ZipFile(vsix)
        zip.use { archive ->
            val entries = validateArchive(archive) ?: throw IllegalArgumentException("VSIX ZIP structure failed safety validation")
            var extracted = 0
            entries.values.forEach { entry ->
                val raw = entry.name
                if (!raw.startsWith("extension/")) return@forEach
                val relative = raw.removePrefix("extension/").removeSuffix("/")
                if (relative.isBlank()) return@forEach
                val normalized = normalizeEntryPath(relative) ?: throw IllegalArgumentException("Unsafe VSIX entry path")
                val target = File(destination, normalized).canonicalFile
                if (!target.path.startsWith(destination.canonicalPath + File.separator)) throw IllegalArgumentException("VSIX path escapes the extension directory")
                if (entry.isDirectory) {
                    if (!target.exists() && !target.mkdirs()) throw IllegalStateException("Could not create an extension directory")
                } else {
                    target.parentFile?.let { if (!it.exists() && !it.mkdirs()) throw IllegalStateException("Could not create an extension parent directory") }
                    if (target.exists()) throw IllegalArgumentException("VSIX contains duplicate extraction paths")
                    val data = readEntry(archive, entry, MAX_ENTRY_UNCOMPRESSED.toInt())
                    FileOutputStream(target).use { it.write(data) }
                    extracted++
                }
            }
            if (extracted == 0 || !File(destination, "package.json").isFile) throw IllegalArgumentException("VSIX does not contain extension/package.json")
        }
    }

    private fun readEntry(zip: ZipFile, entry: ZipEntry, maxBytes: Int): ByteArray {
        require(entry.size in 0..maxBytes.toLong()) { "VSIX entry exceeds its read limit" }
        val output = ByteArrayOutputStream(minOf(entry.size.toInt(), 64 * 1024))
        val crc = CRC32()
        var total = 0
        zip.getInputStream(entry).use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                total += read
                if (total > maxBytes || total.toLong() > entry.size) throw IllegalArgumentException("VSIX entry expanded beyond its declared size")
                output.write(buffer, 0, read)
                crc.update(buffer, 0, read)
            }
        }
        require(total.toLong() == entry.size) { "VSIX entry size mismatch" }
        if (entry.crc >= 0) require(crc.value == entry.crc) { "VSIX entry CRC checksum mismatch" }
        return output.toByteArray()
    }

    private fun pruneCandidateCache(root: File, keepKey: String? = null) {
        val files = root.listFiles()?.filter { it.isFile && (it.name.endsWith(".vsix") || it.name.endsWith(".zip")) }.orEmpty()
        val now = System.currentTimeMillis()
        files.filter { now - it.lastModified() > CANDIDATE_TTL_MS && it.nameWithoutExtension != keepKey }.forEach { file ->
            file.delete()
            File(root, file.nameWithoutExtension + ".json").delete()
        }
        val remaining = root.listFiles()?.filter { it.isFile && (it.name.endsWith(".vsix") || it.name.endsWith(".zip")) }.orEmpty()
            .sortedBy { it.lastModified() }
        var totalBytes = remaining.sumOf { it.length() }
        var count = remaining.size
        for (file in remaining) {
            if (count <= MAX_CACHED_CANDIDATES && totalBytes <= MAX_CACHED_CANDIDATE_BYTES) break
            if (file.nameWithoutExtension == keepKey) continue
            val removedBytes = file.length()
            if (file.delete()) {
                totalBytes -= removedBytes
                count--
                File(root, file.nameWithoutExtension + ".json").delete()
            }
        }
        root.listFiles()?.filter { it.isFile && it.name.endsWith(".json") }?.forEach { meta ->
            val vsix = File(root, meta.nameWithoutExtension + ".vsix")
            val sourceZip = File(root, meta.nameWithoutExtension + ".zip")
            if (!vsix.isFile && !sourceZip.isFile) meta.delete()
        }
    }

    private fun directorySize(root: File, limit: Long): Long {
        if (!root.exists()) return 0L
        val pending = java.util.ArrayDeque<File>()
        pending.add(root)
        var total = 0L
        while (pending.isNotEmpty()) {
            val current = pending.removeLast()
            if (current.isDirectory) current.listFiles()?.forEach { pending.add(it) }
            else if (current.isFile) {
                total += current.length()
                if (total > limit) return total
            }
        }
        return total
    }

    private fun request(rawUrl: String, maxBytes: Int): ByteArray = requestTrustedOpenVsx(rawUrl, maxBytes)

    private fun requestTrustedOpenVsx(rawUrl: String, maxBytes: Int): ByteArray {
        var current = URL(rawUrl)
        repeat(4) { redirectCount ->
            require(current.protocol.equals("https", true) && current.host.equals("open-vsx.org", true) &&
                (current.port == -1 || current.port == 443) && current.userInfo == null) {
                "Marketplace request blocked: only the official Open VSX HTTPS host is allowed"
            }
            // Fixed-origin requests only, no caller-controlled host, and redirects are revalidated.
            val approvedAddresses = AndroidNetworkGuard.requirePublicHost(current.host)
            require(approvedAddresses.isNotEmpty()) { "Open VSX did not resolve to a public address" }
            // Pin the actual TCP connection to an address validated above. The TLS layer still
            // receives the original DNS hostname for SNI and certificate hostname verification.
            val connection = current.openConnection(Proxy.NO_PROXY) as HttpsURLConnection
            connection.sslSocketFactory = PinnedHostSocketFactory(current.host, approvedAddresses)
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 12000
            connection.readTimeout = 20000
            connection.requestMethod = "GET"
            connection.setRequestProperty("Accept", "application/json, application/octet-stream, text/plain")
            connection.setRequestProperty("User-Agent", "CodeSpace-Android-ExtensionManager/51.28")
            try {
                val status = connection.responseCode
                if (status in 300..399) {
                    val location = connection.getHeaderField("Location") ?: throw IllegalArgumentException("Open VSX returned a redirect without a location")
                    require(redirectCount < 3) { "Open VSX redirected too many times" }
                    current = URL(current, location)
                    require(current.host.equals("open-vsx.org", true) && current.protocol.equals("https", true)) {
                        "Open VSX download redirect left the trusted registry host"
                    }
                    return@repeat
                }
                require(status == HttpURLConnection.HTTP_OK) { "Open VSX returned HTTP $status" }
                val length = connection.contentLengthLong
                require(length <= maxBytes.toLong()) { "Open VSX response exceeds the ${maxBytes / (1024 * 1024)} MB size limit" }
                val output = ByteArrayOutputStream(if (length > 0) length.toInt() else 8192)
                connection.inputStream.use { input ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        require(total <= maxBytes) { "Open VSX response exceeds the ${maxBytes / (1024 * 1024)} MB size limit" }
                        output.write(buffer, 0, read)
                    }
                }
                return output.toByteArray()
            } finally {
                connection.disconnect()
            }
        }
        throw IllegalStateException("Open VSX did not return a package after redirects")
    }

    private class PinnedHostSocketFactory(
        private val expectedHost: String,
        private val pinnedAddresses: List<InetAddress>,
        private val delegate: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
    ) : SSLSocketFactory() {
        private fun connectRaw(port: Int, localAddress: InetAddress? = null, localPort: Int = 0): Socket {
            var lastError: Exception? = null
            for (address in pinnedAddresses) {
                val raw = Socket()
                try {
                    if (localAddress != null) raw.bind(InetSocketAddress(localAddress, localPort))
                    raw.connect(InetSocketAddress(address, port), 12_000)
                    return raw
                } catch (error: Exception) {
                    lastError = error
                    runCatching { raw.close() }
                }
            }
            throw java.io.IOException("No address validated for the HTTPS host could be reached", lastError)
        }

        private fun openPinned(host: String, port: Int, localAddress: InetAddress? = null, localPort: Int = 0): Socket {
            require(host.equals(expectedHost, true) && port == 443) { "Unexpected host or port for pinned HTTPS TLS connection" }
            return delegate.createSocket(connectRaw(port, localAddress, localPort), expectedHost, port, true)
        }

        override fun createSocket(host: String, port: Int): Socket = openPinned(host, port)
        override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
            openPinned(host, port, localHost, localPort)
        override fun createSocket(host: InetAddress, port: Int): Socket {
            require(port == 443 && host in pinnedAddresses) { "HTTPS request attempted to use an unvalidated address" }
            return openPinned(expectedHost, port)
        }
        override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket {
            require(port == 443 && address in pinnedAddresses) { "HTTPS request attempted to use an unvalidated address" }
            return openPinned(expectedHost, port, localAddress, localPort)
        }
        override fun createSocket(socket: Socket, host: String, port: Int, autoClose: Boolean): Socket {
            require(host.equals(expectedHost, true) && port == 443) { "Unexpected host or port for pinned HTTPS TLS connection" }
            if (!socket.isConnected) {
                val raw = connectRaw(port)
                socket.close()
                return delegate.createSocket(raw, expectedHost, port, true)
            }
            val remote = socket.remoteSocketAddress as? InetSocketAddress
            require(remote?.address in pinnedAddresses) { "HTTPS socket did not connect to a validated address" }
            return delegate.createSocket(socket, expectedHost, port, autoClose)
        }
        override fun createSocket(): Socket = throw UnsupportedOperationException("Unpinned Open VSX sockets are disabled")
        override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
        override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites
    }

    private fun engineCompatible(range: String): Boolean {
        val value = range.trim()
        if (value.isBlank()) return false
        return value.split(Regex("\\s*\\|\\|\\s*")).any { clause ->
            val normalized = clause.trim().replace(Regex("(\\^|~|>=|<=|>|<|=)\\s+(?=v?\\d)")) { it.groupValues[1] }
            if (normalized.isBlank() || normalized == "*" || normalized.equals("latest", true)) return@any true
            normalized.split(Regex("\\s+")).filter { it.isNotBlank() }.all { token ->
                val match = Regex("^(\\^|~|>=|>|<=|<|=)?v?(\\d+(?:\\.\\d+){0,2}|\\d+(?:\\.\\d+)?\\.x|\\*)$", RegexOption.IGNORE_CASE).matchEntire(token) ?: return@all false
                val operator = match.groupValues[1].ifBlank { "=" }
                val wanted = match.groupValues[2]
                if (wanted == "*") return@all true
                if (wanted.endsWith(".x", true)) {
                    val prefix = wanted.substringBeforeLast('.').split('.')
                    return@all prefix.indices.all { (versionParts(API_VERSION).getOrElse(it) { 0 }).toString() == prefix[it] }
                }
                val comparison = compareVersions(API_VERSION, wanted)
                val target = versionParts(API_VERSION)
                val minimum = versionParts(wanted)
                when (operator) {
                    ">=" -> comparison >= 0
                    ">" -> comparison > 0
                    "<=" -> comparison <= 0
                    "<" -> comparison < 0
                    "^" -> comparison >= 0 && when {
                        minimum[0] > 0 -> target[0] == minimum[0]
                        minimum.getOrElse(1) { 0 } > 0 -> target[0] == 0 && target[1] == minimum[1]
                        else -> target[0] == 0 && target[1] == 0 && target[2] == minimum[2]
                    }
                    "~" -> comparison >= 0 && target[0] == minimum[0] && target[1] == minimum.getOrElse(1) { 0 }
                    else -> comparison == 0
                }
            }
        }
    }

    private fun webCodeLooksCompatible(code: String): Boolean {
        if (code.isBlank()) return false
        val codeForChecks = code.replace(Regex("\\bvscode\\.window\\b"), "vscodeWindow")
        val blocked = Regex("\\b(?:document|window|process|Buffer|__dirname|__filename|globalThis|self|navigator|location|indexedDB|caches|BroadcastChannel|Worker|SharedWorker|WebTransport|RTCPeerConnection|postMessage)\\b|require\\s*\\(\\s*['\"](?!vscode['\"])[^'\"]+['\"]\\s*\\)|\\b(?:importScripts|XMLHttpRequest|WebSocket|EventSource)\\b|\\bfetch\\s*\\(|\\b(?:eval|Function)\\s*\\(")
        if (blocked.containsMatchIn(codeForChecks)) return false
        if (Regex("\\b(?:import|export)\\s+(?:[^'\";]*?\\s+from\\s*)?['\"]|\\bimport\\s*\\(").containsMatchIn(codeForChecks)) return false
        val allow = setOf(
            "commands.registerCommand", "commands.getCommands", "window.registerTreeDataProvider", "window.createTreeView",
            "TreeItem", "TreeItemCollapsibleState", "ThemeIcon", "EventEmitter", "window.showInformationMessage",
            "window.showWarningMessage", "window.showErrorMessage", "window.createOutputChannel", "workspace.getConfiguration",
            "env.appName", "env.language", "env.uiKind", "version", "Uri.parse", "Uri.file", "ExtensionMode.Production",
            "ExtensionMode.Development", "Disposable"
        )
        val references = Regex("\\bvscode(?:\\.([A-Za-z_$][\\w$]*))(?:\\.([A-Za-z_$][\\w$]*))?").findAll(code)
            .map { it.groupValues[1] + if (it.groupValues[2].isNotBlank()) "." + it.groupValues[2] else "" }.toSet()
        if (references.any { ref -> ref !in allow && allow.none { it.startsWith("$ref.") } }) return false
        if (!Regex("\\b(?:const|let|var)\\s+vscode\\s*=\\s*require\\s*\\(\\s*['\"]vscode['\"]\\s*\\)").containsMatchIn(code)) return false
        if (!code.contains("vscode.commands.registerCommand")) return false
        return true
    }

    private fun normalizeEntryPath(raw: String): String? {
        val clean = raw.removePrefix("./")
        if (!safeRelativePath(clean)) return null
        return clean
    }

    private fun safeRelativePath(value: String): Boolean {
        if (value.isBlank() || value.startsWith('/') || value.contains('\\') || Regex("^[A-Za-z]:").containsMatchIn(value)) return false
        val segments = value.split('/')
        return segments.all { it.isNotBlank() && it != "." && it != ".." && it.none { c -> c.code < 0x20 } }
    }

    private fun versionParts(value: String): List<Int> = Regex("\\d+").findAll(value).take(3).map { it.value.toIntOrNull() ?: 0 }.toList()
    private fun compareVersions(left: String, right: String): Int {
        val a = versionParts(left); val b = versionParts(right)
        for (i in 0..2) {
            val difference = a.getOrElse(i) { 0 } - b.getOrElse(i) { 0 }
            if (difference != 0) return difference.compareTo(0)
        }
        return 0
    }

    private fun extensionKey(id: String, version: String): String = sha256("$id@$version".toByteArray(Charsets.UTF_8)).take(24)
    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private fun segment(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
    private fun candidatesRoot(filesDir: File) = File(filesDir, "vscode-extensions/candidates")
    private fun installedRoot(filesDir: File) = File(filesDir, "vscode-extensions/codespace-installed")

    private val ID_PATTERN = Regex("^[A-Za-z0-9_-]+\\.[A-Za-z0-9._-]+$")
    private val NAMESPACE_PATTERN = Regex("^[A-Za-z0-9_-]+$")
    private val NAME_PATTERN = Regex("^[A-Za-z0-9._-]+$")
    private val VERSION_PATTERN = Regex("^[A-Za-z0-9._+-]+$")
    private val KEY_PATTERN = Regex("^[a-f0-9]{24}$")
    private val INSTALLING_KEY_PATTERN = Regex("^[a-f0-9]{24}\\.installing$")
    private val GITHUB_OWNER_PATTERN = Regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")
    private val GITHUB_REPO_PATTERN = Regex("^[A-Za-z0-9._-]{1,100}$")
    private val GITHUB_TAG_PATTERN = Regex("^[A-Za-z0-9._+-]{1,120}$")
    private val GIT_COMMIT_PATTERN = Regex("(?i)^[a-f0-9]{40}$")
    private val GITHUB_ARCHIVE_ROOT_PATTERN = Regex("^[A-Za-z0-9._-]{1,160}$")
    private val COMMAND_PATTERN = Regex("^[\\w.-]{2,160}$")
    private val SUPPORTED_CONTRIBUTIONS = setOf("commands", "configuration", "views", "viewsContainers")
}
