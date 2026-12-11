package com.codespace.android

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture

/**
 * File operations for the Universal Workspace Bridge.
 * Works in both MainActivity (with UI approval) and Service (headless) contexts.
 */
class UWBFileOperations(
    private val context: Context,
    private val contentResolver: ContentResolver,
    private val workspaceRootUri: Uri,
    private val approvalCallback: ApprovalCallback? = null,
    private val historyCallback: HistoryCallback? = null
) {

    private val maxDirectoryDepth = 16

    private val safRoot: DocumentFile by lazy {
        DocumentFile.fromTreeUri(context, workspaceRootUri)
            ?: throw IllegalStateException("Cannot open workspace root: $workspaceRootUri")
    }

    private val uiHandler = Handler(Looper.getMainLooper())

    // Callbacks for MainActivity integration (optional)
    interface ApprovalCallback {
        fun requestApproval(title: String, message: String): CompletableFuture<Boolean>
    }

    interface HistoryCallback {
        fun pushHistory(path: String, existed: Boolean, previousContent: String?)
    }

    // ============================================================
    // Public API - UWP Operations
    // ============================================================

    /**
     * List directory contents
     */
    fun listFiles(params: JSONObject): JSONObject {
        val path = params.optString("path", ".")
        val recursive = params.optBoolean("recursive", false)
        val maxDepth = params.optInt("maxDepth", 3).coerceIn(0, maxDirectoryDepth)
        val includeHidden = params.optBoolean("includeHidden", false)
        val filter = params.optString("filter", null)

        val dir = resolvePath(path)
        require(dir.isDirectory) { "Not a directory: $path" }

        val entries = JSONArray()
        var count = 0
        val maxEntries = 1000

        fun walk(folder: DocumentFile, prefix: String, depth: Int) {
            if (count >= maxEntries) return
            if (depth > maxDepth) return

            folder.listFiles()?.sortedBy { (it.name ?: "").lowercase() }?.forEach { child ->
                if (count >= maxEntries) return
                val name = child.name ?: return@forEach
                if (!includeHidden && name.startsWith(".")) return@forEach
                if (filter != null && !name.matches(Regex(filter.replace(".", "\\.").replace("*", ".*")))) return@forEach

                val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                entries.put(JSONObject().apply {
                    put("name", name)
                    put("type", UWBProtocol.getEntryType(child))
                    put("size", child.length())
                    put("mtime", child.lastModified())
                    put("mode", UWBProtocol.getFileMode(child))
                })
                count++

                if (recursive && child.isDirectory && depth < maxDepth) {
                    walk(child, rel, depth + 1)
                }
            }
        }

        walk(dir, "", 0)

        return JSONObject().apply {
            put("entries", entries)
            put("truncated", count >= maxEntries)
            put("totalCount", count)
        }
    }

    /**
     * Read file content
     */
    fun readFile(params: JSONObject): JSONObject {
        val path = params.optString("path", "")
        val offset = params.optLong("offset", 0)
        val requestedLength = params.optLong("length", -1)
        val encoding = params.optString("encoding", UWBProtocol.Encoding.UTF8)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        val doc = resolvePath(path)
        require(doc.isFile) { "Not a file: $path" }

        val fileSize = doc.length()
        require(fileSize <= UWBProtocol.Limits.MAX_FILE_SIZE) {
            "File too large: ${fileSize} bytes (max ${UWBProtocol.Limits.MAX_FILE_SIZE})"
        }
        require(offset >= 0 && offset <= fileSize) { "Invalid offset: $offset" }
        require(requestedLength >= -1) { "Invalid length: $requestedLength" }

        val remaining = fileSize - offset
        val requested = if (requestedLength < 0) remaining else requestedLength.coerceAtMost(remaining)
        val readLength = requested.coerceAtMost(UWBProtocol.Limits.MAX_READ_CHUNK_BYTES.toLong()).toInt()
        if (readLength == 0) {
            return JSONObject().apply {
                put("content", "")
                put("encoding", encoding)
                put("size", 0)
                put("offset", offset)
                put("nextOffset", offset)
                put("eof", true)
                put("truncated", false)
                put("mtime", doc.lastModified())
            }
        }

        val inputStream = contentResolver.openInputStream(doc.uri)
            ?: throw IllegalStateException("Could not open file for reading: $path")

        try {
            var skipped = 0L
            val discard = ByteArray(8192)
            while (skipped < offset) {
                val step = inputStream.skip(offset - skipped)
                if (step > 0) {
                    skipped += step
                } else {
                    val n = inputStream.read(discard, 0, minOf(discard.size.toLong(), offset - skipped).toInt())
                    if (n <= 0) throw IllegalStateException("Unable to seek to requested file offset")
                    skipped += n
                }
            }

            val buffer = ByteArray(readLength)
            var totalRead = 0
            while (totalRead < readLength) {
                val n = inputStream.read(buffer, totalRead, readLength - totalRead)
                if (n <= 0) break
                totalRead += n
            }

            // Do not split a valid UTF-8 code point across chunks. The next request
            // starts at nextOffset, so any incomplete tail is safely reread.
            var contentBytes = totalRead
            if (encoding != UWBProtocol.Encoding.BASE64 && encoding != UWBProtocol.Encoding.HEX &&
                offset + totalRead < fileSize && contentBytes > 0) {
                var lead = contentBytes - 1
                while (lead >= 0 && (buffer[lead].toInt() and 0xC0) == 0x80) lead--
                if (lead >= 0) {
                    val first = buffer[lead].toInt() and 0xFF
                    val expected = when {
                        first in 0xC2..0xDF -> 2
                        first in 0xE0..0xEF -> 3
                        first in 0xF0..0xF4 -> 4
                        else -> 1
                    }
                    val available = contentBytes - lead
                    var validContinuation = true
                    for (i in lead + 1 until contentBytes) {
                        if ((buffer[i].toInt() and 0xC0) != 0x80) validContinuation = false
                    }
                    if (validContinuation && expected > available) contentBytes = lead
                }
            }
            val content = when (encoding) {
                UWBProtocol.Encoding.BASE64 -> android.util.Base64.encodeToString(buffer.copyOf(contentBytes), android.util.Base64.NO_WRAP)
                UWBProtocol.Encoding.HEX -> buffer.copyOf(contentBytes).joinToString("") { "%02x".format(it) }
                else -> String(buffer, 0, contentBytes, StandardCharsets.UTF_8)
            }
            val nextOffset = offset + contentBytes
            val eof = nextOffset >= fileSize || (totalRead < readLength && contentBytes == totalRead)

            return JSONObject().apply {
                put("content", content)
                put("encoding", encoding)
                put("size", contentBytes)
                put("offset", offset)
                put("nextOffset", nextOffset)
                put("eof", eof)
                put("truncated", !eof)
                put("mtime", doc.lastModified())
            }
        } finally {
            inputStream.close()
        }
    }

    /**
     * Write file content (create or overwrite)
     */
    fun writeFile(params: JSONObject): JSONObject {
        val path = params.optString("path", "")
        val content = params.optString("content", "")
        val encoding = params.optString("encoding", UWBProtocol.Encoding.UTF8)
        val createDirs = params.optBoolean("createDirs", true)
        val atomic = params.optBoolean("atomic", true)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        val bytes = when (encoding) {
            UWBProtocol.Encoding.BASE64 -> android.util.Base64.decode(content, android.util.Base64.NO_WRAP)
            UWBProtocol.Encoding.HEX -> content.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            else -> content.toByteArray(StandardCharsets.UTF_8)
        }

        require(bytes.size <= UWBProtocol.Limits.MAX_FILE_SIZE) {
            "File too large: ${bytes.size} bytes (max ${UWBProtocol.Limits.MAX_FILE_SIZE})"
        }

        // Request approval if callback available (for MainActivity context)
        if (approvalCallback != null) {
            val approved = requestApprovalSync("Write ${if (encoding != UWBProtocol.Encoding.UTF8) "binary" else "text"} file",
                "$path (${bytes.size} bytes)")
            if (!approved) throw SecurityException("Write permission denied")
        }

        val (parent, name) = getParentAndName(path, createDirs)
        val existing = parent.findFile(name)

        // Backup for potential undo
        var previousContent: String? = null
        if (existing != null && existing.isFile && existing.length() <= 400_000L) {
            previousContent = contentResolver.openInputStream(existing.uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        }

        val target = if (atomic && existing != null) {
            val tempName = ".$name.tmp.${System.currentTimeMillis()}"
            val tempFile = parent.createFile("application/octet-stream", tempName)
                ?: throw IllegalStateException("Could not create temp file")
            writeBytes(tempFile, bytes)
            require(tempFile.renameTo(name)) { "Could not rename temp file to $name" }
            tempFile
        } else {
            val file = existing ?: parent.createFile("application/octet-stream", name)
                ?: throw IllegalStateException("Could not create file: $name")
            writeBytes(file, bytes)
            file
        }

        // Record in history for undo
        historyCallback?.pushHistory(path, existing != null, previousContent)

        return JSONObject().apply {
            put("bytesWritten", bytes.size)
            put("path", path)
            put("mtime", target.lastModified())
        }
    }

    /**
     * Create new file (fails if exists)
     */
    fun createFile(params: JSONObject): JSONObject {
        val path = params.optString("path", "")
        val content = params.optString("content", "")
        val encoding = params.optString("encoding", UWBProtocol.Encoding.UTF8)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }
        val (parent, name) = getParentAndName(path, false)
        require(parent.findFile(name) == null) { "File already exists: $path" }

        val bytes = when (encoding) {
            UWBProtocol.Encoding.BASE64 -> android.util.Base64.decode(content, android.util.Base64.NO_WRAP)
            UWBProtocol.Encoding.HEX -> content.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            else -> content.toByteArray(StandardCharsets.UTF_8)
        }
        require(bytes.size <= UWBProtocol.Limits.MAX_FILE_SIZE) { "File too large: ${bytes.size} bytes" }
        if (!requestApprovalSync("Create file", "$path (${bytes.size} bytes)", requireInteractive = true)) {
            throw SecurityException("Create file requires interactive native approval")
        }
        require(parent.findFile(name) == null) { "File appeared while creation was being approved: $path" }

        val file = parent.createFile("application/octet-stream", name)
            ?: throw IllegalStateException("Could not create file: $name")
        try {
            require(file.isFile) { "Provider did not create a regular file" }
            val matches = parent.listFiles()?.filter { it.name == name }.orEmpty()
            require(matches.size == 1 && matches[0].uri == file.uri) { "Provider reported an ambiguous duplicate-name creation; refusing to write" }
            writeBytes(file, bytes)
            require(file.length() == bytes.size.toLong()) { "Created file size verification failed" }
        } catch (error: Throwable) {
            runCatching { file.delete() }
            throw error
        }
        historyCallback?.pushHistory(path, false, null)
        return JSONObject().apply { put("created", true); put("path", path); put("bytes", bytes.size) }
    }

    /**
     * Create directory (mkdir -p)
     */
    fun createDirectory(params: JSONObject): JSONObject {
        val path = params.optString("path", "")
        val recursive = params.optBoolean("recursive", true)
        val exclusive = params.optBoolean("exclusive", false)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        if (!requestApprovalSync("Create folder", path, requireInteractive = true)) {
            throw SecurityException("Create folder requires interactive native approval")
        }

        var current = safRoot
        val normalized = UWBProtocol.normalizePath(path)
        val relative = SafWorkspacePath.relativePath(normalized)
        if (relative.isEmpty()) {
            return JSONObject().put("created", true).put("path", path)
        }
        require(UWBProtocol.isSafePath(normalized, "")) { "Unsafe path: $path" }
        val parts = relative.split('/')

        for ((index, part) in parts.withIndex()) {
            val next = current.findFile(part)
            if (next != null) {
                require(next.isDirectory) { "Path component is not a directory: $part" }
                if (exclusive && index == parts.lastIndex) throw IllegalArgumentException("Directory already exists: $path")
                current = next
            } else {
                if (!recursive && index != parts.lastIndex) throw IllegalArgumentException("Parent folder not found before: $part")
                val created = current.createDirectory(part)
                    ?: throw IllegalStateException("Could not create directory: $part")
                current = created
            }
        }

        return JSONObject().apply {
            put("created", true)
            put("path", path)
        }
    }

    /**
     * Rename or move file/directory
     */
    fun renameFile(params: JSONObject): JSONObject {
        val from = params.optString("from", "")
        val to = params.optString("to", "")
        val overwrite = params.optBoolean("overwrite", false)
        val fileOnly = params.optBoolean("fileOnly", false)

        require(from.isNotBlank() && to.isNotBlank()) { "Missing from/to parameters" }
        require(UWBProtocol.isSafePath(from, "") && UWBProtocol.isSafePath(to, "")) { "Unsafe path" }

        val source = resolvePath(from)
        require(source.uri != safRoot.uri) { "Cannot rename workspace root" }
        if (fileOnly) require(source.isFile) { "rename_file only accepts regular files" }

        val (parent, name) = getParentAndName(to, true)
        require(source.parentFile?.uri == parent.uri) {
            "Moving between folders not supported by this document provider"
        }
        require(!fileOnly || !overwrite) { "rename_file never overwrites an existing destination" }
        require(overwrite || parent.findFile(name) == null) { "Destination already exists: $to" }

        if (!requestApprovalSync("Move or rename", "$from → $to", requireInteractive = true)) {
            throw SecurityException("Rename requires interactive native approval; the headless UWB bridge denies it")
        }
        require(parent.findFile(name) == null) { "Destination appeared while rename was being approved: $to" }
        require(resolvePath(from).uri == source.uri) { "Rename source changed while approval was pending: $from" }

        val success = source.renameTo(name)
        require(success) { "Provider does not support rename for this item" }

        return JSONObject().apply {
            put("renamed", true)
            put("from", from)
            put("to", to)
        }
    }

    /**
     * Delete file or directory
     */
    fun deleteFile(params: JSONObject): JSONObject {
        val path = params.optString("path", "")
        val recursive = params.optBoolean("recursive", false)
        val fileOnly = params.optBoolean("fileOnly", false)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        val doc = resolvePath(path)
        require(doc.uri != safRoot.uri) { "Cannot delete workspace root" }
        if (fileOnly) require(doc.isFile) { "delete_file only accepts regular files" }

        if (doc.isDirectory && !recursive) {
            require(doc.listFiles().isEmpty()) { "Directory not empty: $path (use recursive: true)" }
        }

        if (!requestApprovalSync("Delete ${if (doc.isDirectory) "folder" else "file"}", path, requireInteractive = true)) {
            throw SecurityException("Delete requires interactive native approval; the headless UWB bridge denies it")
        }

        // Backup for undo
        if (doc.isFile && doc.length() <= 400_000L) {
            val content = contentResolver.openInputStream(doc.uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
            if (content != null) historyCallback?.pushHistory(path, true, content)
        }

        val success = doc.delete()
        require(success) { "Could not delete: $path" }

        return JSONObject().apply {
            put("deleted", true)
            put("path", path)
        }
    }

    /**
     * Search files
     */
    fun searchFiles(params: JSONObject): JSONObject {
        val path = params.optString("path", ".")
        val rawQuery = params.optString("pattern", "").trim()
        val caseSensitive = params.optBoolean("caseSensitive", false)
        val requestedResults = params.optInt("maxResults", 60).coerceIn(1, 200)
        val fileType = params.optString("fileType", null)?.takeIf { it.isNotBlank() }
        val includeBinary = params.optBoolean("includeBinary", false)

        require(rawQuery.isNotEmpty() && rawQuery.length <= 200) { "Invalid search query" }

        val dir = resolvePath(path)
        require(dir.isDirectory) { "Not a directory: $path" }

        val result = WorkspaceContentSearch.search(
            root = SafWorkspaceSearchNode.fromDocument(contentResolver, workspaceRootUri, dir),
            rawQuery = rawQuery,
            options = WorkspaceSearchOptions(
                caseSensitive = caseSensitive,
                maxResults = requestedResults,
                fileType = fileType,
                includeBinary = includeBinary
            )
        )

        return JSONObject().apply {
            put("matches", JSONArray().apply { result.matches.forEach { put(it) } })
            put("truncated", result.truncated)
            put("filesScanned", result.filesScanned)
            put("bytesScanned", result.bytesScanned)
            put("directoriesScanned", result.directoriesScanned)
            put("entriesVisited", result.entriesVisited)
        }
    }

    /**
     * Get file metadata
     */
    fun getFileMetadata(params: JSONObject): JSONObject {
        val path = params.optString("path", "")

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        val doc = resolvePath(path)

        val mimeType = when {
            doc.isDirectory -> "inode/directory"
            doc.name?.endsWith(".kt") == true -> "text/x-kotlin"
            doc.name?.endsWith(".java") == true -> "text/x-java"
            doc.name?.endsWith(".js") == true -> "text/javascript"
            doc.name?.endsWith(".ts") == true -> "text/typescript"
            doc.name?.endsWith(".py") == true -> "text/x-python"
            doc.name?.endsWith(".json") == true -> "application/json"
            doc.name?.endsWith(".xml") == true -> "application/xml"
            doc.name?.endsWith(".html") == true -> "text/html"
            doc.name?.endsWith(".css") == true -> "text/css"
            doc.name?.endsWith(".md") == true -> "text/markdown"
            else -> contentResolver.getType(doc.uri) ?: "application/octet-stream"
        }

        return JSONObject().apply {
            put("path", path)
            put("size", doc.length())
            put("mtime", doc.lastModified())
            put("ctime", doc.lastModified())
            put("mode", UWBProtocol.getFileMode(doc))
            put("isFile", doc.isFile)
            put("isDirectory", doc.isDirectory)
            put("isSymlink", false)
            put("mimeType", mimeType)
        }
    }

    /**
     * Stream file in chunks (for large files)
     */
    fun streamFile(
        params: JSONObject,
        onChunk: (ByteArray) -> Unit,
        onStart: (Long) -> Unit,
        onEnd: (String) -> Unit,
        shouldCancel: () -> Boolean = { false }
    ) {
        fun checkCancelled() {
            if (shouldCancel()) throw java.util.concurrent.CancellationException("File stream cancelled")
        }
        checkCancelled()
        val path = params.optString("path", "")
        val chunkSize = params.optInt("chunkSize", UWBProtocol.Limits.DEFAULT_CHUNK_SIZE)
            .coerceIn(4 * 1024, 64 * 1024)
        val offset = params.optLong("offset", 0)
        val requestedLength = params.optLong("length", -1)

        require(path.isNotBlank()) { "Missing path parameter" }
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe path: $path" }

        val doc = resolvePath(path)
        require(doc.isFile) { "Not a file: $path" }

        val fileSize = doc.length()
        require(fileSize <= UWBProtocol.Limits.MAX_FILE_SIZE) {
            "File too large: $fileSize bytes (max ${UWBProtocol.Limits.MAX_FILE_SIZE})"
        }
        require(offset >= 0 && offset <= fileSize) { "Invalid offset: $offset" }
        require(requestedLength >= -1) { "Invalid length: $requestedLength" }
        val readLength = if (requestedLength < 0) fileSize - offset else requestedLength.coerceAtMost(fileSize - offset)

        val digest = MessageDigest.getInstance("SHA-256")
        checkCancelled()
        if (readLength == 0L) {
            onStart(fileSize)
            onEnd("sha256:" + digest.digest().joinToString("") { "%02x".format(it) })
            return
        }

        val inputStream = contentResolver.openInputStream(doc.uri)
            ?: throw IllegalStateException("Could not open file for streaming: $path")
        try {
            onStart(fileSize)
            var skipped = 0L
            val discard = ByteArray(8192)
            while (skipped < offset) {
                checkCancelled()
                val step = inputStream.skip(offset - skipped)
                if (step > 0) skipped += step else {
                    val n = inputStream.read(discard, 0, minOf(discard.size.toLong(), offset - skipped).toInt())
                    if (n <= 0) throw IllegalStateException("Unable to seek to requested stream offset")
                    skipped += n
                }
                checkCancelled()
            }

            val buffer = ByteArray(chunkSize)
            var totalRead = 0L
            while (totalRead < readLength) {
                checkCancelled()
                val toRead = (readLength - totalRead).coerceAtMost(chunkSize.toLong()).toInt()
                val n = inputStream.read(buffer, 0, toRead)
                checkCancelled()
                if (n <= 0) break
                val chunk = buffer.copyOf(n)
                digest.update(chunk)
                onChunk(chunk)
                totalRead += n
            }
            require(totalRead == readLength) { "File changed or ended during stream: expected $readLength bytes, received $totalRead" }
            onEnd("sha256:" + digest.digest().joinToString("") { "%02x".format(it) })
        } finally {
            inputStream.close()
        }
    }

    // ============================================================
    // Internal Helpers
    // ============================================================

    fun resolvePath(path: String): DocumentFile {
        if (path.isEmpty() || path == ".") return safRoot
        require(UWBProtocol.isSafePath(path, "")) { "Unsafe workspace path" }
        val normalized = UWBProtocol.normalizePath(path)
        if (normalized.isEmpty() || normalized == "." || SafWorkspacePath.isWorkspaceRoot(normalized)) {
            return safRoot
        }
        val rel = SafWorkspacePath.relativePath(normalized)
        val parts = rel.split('/')
        require(parts.size <= 64 && parts.all { it.isNotBlank() && it != "." && it != ".." && !it.contains('\\') && it.length <= 255 }) {
            "Invalid workspace path"
        }

        var node = safRoot
        for (part in parts) {
            node = node.findFile(part) ?: throw IllegalArgumentException("Path not found: $path")
        }
        return node
    }

    private fun getParentAndName(path: String, createDirs: Boolean): Pair<DocumentFile, String> {
        require(UWBProtocol.isSafePath(path, "")) { "Invalid or unsafe file path: $path" }
        val normalized = UWBProtocol.normalizePath(path)
        require(UWBProtocol.isSafePath(normalized, "") && !SafWorkspacePath.isWorkspaceRoot(normalized)) {
            "Invalid or unsafe file path: $path"
        }
        val rel = SafWorkspacePath.relativePath(normalized)
        val parts = rel.split('/')
        require(parts.isNotEmpty() && parts.all { it.isNotBlank() && it != "." && it != ".." && it.length <= 255 }) {
            "Invalid path: $path"
        }

        val name = parts.last()
        val parentParts = parts.dropLast(1)

        var parent = safRoot
        for (part in parentParts) {
            val next = parent.findFile(part)
            if (next != null) {
                require(next.isDirectory) { "Path component is not a directory: $part" }
                parent = next
            } else if (createDirs) {
                parent = parent.createDirectory(part) ?: throw IllegalStateException("Could not create directory: $part")
            } else {
                throw IllegalArgumentException("Parent folder not found: ${parentParts.joinToString("/")}")
            }
        }

        return parent to name
    }

    private fun writeBytes(doc: DocumentFile, bytes: ByteArray) {
        val outputStream = contentResolver.openOutputStream(doc.uri, "wt")
            ?: throw IllegalStateException("Could not open file for writing: ${doc.name}")
        try {
            outputStream.write(bytes)
            outputStream.flush()
        } finally {
            outputStream.close()
        }
    }

    /**
     * Request approval synchronously (blocks until user responds or timeout)
     * Runs the dialog on UI thread via Handler.
     */
    private fun requestApprovalSync(title: String, message: String, requireInteractive: Boolean = false): Boolean {
        val callback = approvalCallback ?: return !requireInteractive

        val future = CompletableFuture<Boolean>()
        uiHandler.post {
            callback.requestApproval(title, message).whenComplete { result, error ->
                if (error != null) future.complete(false) else future.complete(result)
            }
        }
        try {
            return future.get(30, java.util.concurrent.TimeUnit.SECONDS)
        } catch (e: Exception) {
            return false
        }
    }

    /**
     * Check if we have valid SAF permission for the workspace
     */
    fun checkPermission(): Boolean {
        return try {
            contentResolver.persistedUriPermissions.any { it.uri == workspaceRootUri && it.isReadPermission && it.isWritePermission }
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Get workspace root display name
     */
    fun getWorkspaceLabel(): String {
        return safRoot.name ?: "Selected Android folder"
    }

    /**
     * Get workspace root virtual path
     */
    fun getWorkspacePath(): String {
        return "saf://workspace"
    }
}

