package com.codespace.android

import android.util.Log
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.Semaphore
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Handles UWB protocol messages and routes to file operations.
 */
class UWBMessageHandler(
    private val fileOperations: UWBFileOperations,
    val authManager: UWBAuthManager
) {

    private val TAG = "UWBMessageHandler"
    private val requestCounter = AtomicLong(0)
    private val watchers = ConcurrentHashMap<String, Watcher>()
    private val watcherIdCounter = AtomicLong(0)

    /** Set by the service after the WebSocket server is created (used to push watch events). */
    @Volatile
    var server: UWBWebSocketServer? = null

    private val streamPermits = Semaphore(UWBProtocol.Limits.MAX_CONCURRENT_STREAMS)
    private data class ActiveStream(val connection: UWBWebSocketServer.WSConnection, val cancelled: AtomicBoolean)
    private val activeStreams = ConcurrentHashMap<String, ActiveStream>()
    // Serialize only the short active-stream/tombstone handoff; SAF I/O never holds this lock.
    private val streamLifecycleLock = Any()
    // Bounded tombstones cover the race where an AbortSignal arrives after the client sends
    // stream_file but before its worker begins registering the active stream.
    private val pendingStreamCancels = ConcurrentHashMap<String, Long>()
    private val maxPendingStreamCancels = 16
    private val pendingStreamCancelTtlMs = 30_000L
    private val maxWatchers = UWBProtocol.Limits.MAX_WATCHERS
    private val maxWatchEntries = 2_000
    private val maxWatchDepth = 16
    // Directory watchers are long-lived. Match the four-worker pool with a four-watcher
    // cap so every accepted watcher is serviced immediately and cannot build a task backlog.
    private val executor = ThreadPoolExecutor(
        4, 4, 0L, TimeUnit.MILLISECONDS,
        ArrayBlockingQueue<Runnable>(4),
        { task -> Thread(task, "codespace-saf-watcher").apply { isDaemon = true } },
        ThreadPoolExecutor.AbortPolicy()
    )

    /** Handle an incoming JSON-RPC request. */
    fun handleRequest(conn: UWBWebSocketServer.WSConnection, method: String, params: JSONObject, id: String): JSONObject {
        val startTime = System.currentTimeMillis()
        return try {
            // Every RPC is bound to the session authenticated during this socket's
            // handshake. Never trust a token supplied in a later RPC parameter.
            authManager.validateSessionToken(conn.sessionToken)
                ?: throw SecurityException("Session expired or revoked")
            val result = when (method) {
                UWBProtocol.Method.AUTH_REFRESH -> handleAuthRefresh(conn.sessionToken, id)
                UWBProtocol.Method.AUTH_REVOKE -> handleAuthRevoke(conn)
                UWBProtocol.Method.BRIDGE_INFO -> handleBridgeInfo()

                UWBProtocol.Method.LIST_FILES -> fileOperations.listFiles(params)
                UWBProtocol.Method.READ_FILE -> fileOperations.readFile(params)
                UWBProtocol.Method.WRITE_FILE -> fileOperations.writeFile(params)
                UWBProtocol.Method.CREATE_FILE -> fileOperations.createFile(params)
                UWBProtocol.Method.CREATE_DIRECTORY -> fileOperations.createDirectory(params)
                UWBProtocol.Method.RENAME_FILE -> fileOperations.renameFile(params)
                UWBProtocol.Method.DELETE_FILE -> fileOperations.deleteFile(params)
                UWBProtocol.Method.SEARCH_FILES -> fileOperations.searchFiles(params)
                UWBProtocol.Method.GET_FILE_METADATA -> fileOperations.getFileMetadata(params)
                UWBProtocol.Method.STREAM_FILE -> handleStreamFile(conn, params, id)
                UWBProtocol.Method.STREAM_CANCEL -> cancelStream(conn, params, id)

                UWBProtocol.Method.WATCH_CHANGES -> handleWatchChanges(conn, params)
                UWBProtocol.Method.UNWATCH -> handleUnwatch(params)
                UWBProtocol.Method.BATCH_OPERATIONS -> handleBatchOperations(params)
                UWBProtocol.Method.PING -> handlePing(params)

                else -> UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.METHOD_NOT_FOUND, "Method not found: $method")
            }
            // Operation methods return their data objects; JSON-RPC errors and the
            // cancel fast-path may already be envelopes. Normalize every success result
            // here so browser clients can resolve pending requests by id.
            if (result.optString("jsonrpc") == UWBProtocol.JSONRPC_VERSION &&
                (result.has("result") || result.has("error"))) result
            else UWBProtocol.createResponse(id, result)
        } catch (e: SecurityException) {
            Log.w(TAG, "Permission denied: ${e.message}")
            UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.PERMISSION_DENIED, e.message ?: "Permission denied")
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "Invalid argument: ${e.message}")
            UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.INVALID_PARAMS, e.message ?: "Invalid parameters")
        } catch (e: IllegalStateException) {
            Log.w(TAG, "Illegal state: ${e.message}")
            UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.BRIDGE_ERROR, e.message ?: "Bridge error")
        } catch (e: Exception) {
            Log.e(TAG, "Error handling $method", e)
            UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.INTERNAL_ERROR, "Internal error: ${e.message}")
        } finally {
            val duration = System.currentTimeMillis() - startTime
            if (duration > 1000) Log.w(TAG, "Slow request: $method took ${duration}ms")
        }
    }

    // ---- Auth ----

    private fun handleAuthRefresh(sessionToken: String, id: String): JSONObject {
        return authManager.refreshSessionToken(sessionToken)
            ?: UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.UNAUTHORIZED, "Invalid or expired session token")
    }

    private fun handleAuthRevoke(conn: UWBWebSocketServer.WSConnection): JSONObject {
        val revoked = authManager.revokeSessionToken(conn.sessionToken)
        if (revoked) {
            watchers.values.filter { it.connection === conn }.forEach { watcher ->
                watchers.remove(watcher.id)
                watcher.stop()
            }
        }
        return JSONObject().put("revoked", revoked)
    }

    /**
     * Non-blocking cancellation entry point used directly by the WebSocket selector.
     * It must remain constant-time so cancellation can reach streams even when all RPC
     * workers are waiting on a slow SAF provider.
     */
    fun cancelStream(conn: UWBWebSocketServer.WSConnection, params: JSONObject, id: String): JSONObject {
        if (authManager.validateSessionToken(conn.sessionToken) == null) {
            return UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.UNAUTHORIZED, "Invalid or expired session token")
        }
        val streamId = params.optString("streamId", "")
        if (streamId.isBlank() || streamId.length > 128) {
            return UWBProtocol.createErrorResponse(id, UWBProtocol.ErrorCode.INVALID_PARAMS, "Invalid streamId")
        }
        val key = streamKey(conn, streamId)
        var pending = false
        val accepted = synchronized(streamLifecycleLock) {
            val active = activeStreams[key]
            if (active != null && active.connection === conn) {
                active.cancelled.set(true)
                true
            } else {
                val now = System.currentTimeMillis()
                pendingStreamCancels.entries.removeIf { now - it.value > pendingStreamCancelTtlMs }
                val recorded = pendingStreamCancels.containsKey(key) ||
                    (pendingStreamCancels.size < maxPendingStreamCancels && pendingStreamCancels.putIfAbsent(key, now) == null)
                pending = recorded
                recorded
            }
        }
        return UWBProtocol.createResponse(id, JSONObject().put("cancelled", accepted).put("pending", pending))
    }

    private fun streamKey(conn: UWBWebSocketServer.WSConnection, streamId: String): String = "${conn.id}:$streamId"

    fun onConnectionClosed(conn: UWBWebSocketServer.WSConnection) {
        synchronized(streamLifecycleLock) {
            activeStreams.values.filter { it.connection === conn }.forEach { it.cancelled.set(true) }
            val prefix = "${conn.id}:"
            pendingStreamCancels.keys.filter { it.startsWith(prefix) }.forEach { pendingStreamCancels.remove(it) }
        }
        watchers.values.filter { it.connection === conn }.forEach { watcher ->
            watchers.remove(watcher.id)
            watcher.stop()
        }
    }

    // ---- Bridge info ----

    private fun handleBridgeInfo(): JSONObject {
        return JSONObject().apply {
            put("protocolVersion", UWBProtocol.VERSION)
            put("bridgeVersion", UWBProtocol.BRIDGE_VERSION)
            put("platform", "android")
            put("workspaceRoot", fileOperations.getWorkspacePath())
            put("workspaceLabel", fileOperations.getWorkspaceLabel())
            put("capabilities", JSONObject().apply {
                put(UWBProtocol.Capability.FS, true)
                put(UWBProtocol.Capability.WATCH, true)
                put(UWBProtocol.Capability.STREAM, true)
                put(UWBProtocol.Capability.BATCH, true)
                put(UWBProtocol.Capability.SEARCH, true)
                put(UWBProtocol.Capability.METADATA, true)
            })
            put("limits", JSONObject().apply {
                put("maxFileSize", UWBProtocol.Limits.MAX_FILE_SIZE)
                put("maxBatchOps", UWBProtocol.Limits.MAX_BATCH_OPS)
                put("maxWatchers", UWBProtocol.Limits.MAX_WATCHERS)
                put("maxConcurrentStreams", UWBProtocol.Limits.MAX_CONCURRENT_STREAMS)
            })
            put("permissions", JSONObject().apply {
                put(UWBProtocol.Permission.FS_EDIT, "allow")
                put(UWBProtocol.Permission.DESTRUCTIVE, "ask")
                put(UWBProtocol.Permission.OUTSIDE, "deny")
            })
        }
    }

    // ---- Watch ----

    private fun handleWatchChanges(conn: UWBWebSocketServer.WSConnection, params: JSONObject): JSONObject {
        val path = params.optString("path", ".")
        val events = params.optJSONArray("events")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }.toSet()
        } ?: setOf(
            UWBProtocol.WatchEvent.CREATE,
            UWBProtocol.WatchEvent.MODIFY,
            UWBProtocol.WatchEvent.DELETE,
            UWBProtocol.WatchEvent.RENAME
        )

        val watcherId = "watch_${watcherIdCounter.incrementAndGet()}"
        val watcher = Watcher(watcherId, path, events, conn)
        synchronized(watchers) {
            if (watchers.size >= maxWatchers) {
                throw IllegalStateException("Watcher limit reached ($maxWatchers); stop an unused watcher and retry")
            }
            watchers[watcherId] = watcher
        }
        try {
            startWatcher(watcher)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            watchers.remove(watcherId)
            watcher.stop()
            throw IllegalStateException("Watcher capacity is busy; stop an unused watcher and retry")
        }
        return JSONObject().put("watcherId", watcherId).put("path", path)
    }

    private fun handleUnwatch(params: JSONObject): JSONObject {
        val watcher = watchers.remove(params.optString("watcherId", ""))
        watcher?.stop()
        return JSONObject().put("stopped", watcher != null)
    }

    private fun startWatcher(watcher: Watcher) {
        executor.execute {
            var lastState = getDirectoryState(watcher.path)
            while (watchers.containsKey(watcher.id) && !watcher.stopped) {
                try {
                    Thread.sleep(2000)
                } catch (_: InterruptedException) {
                    break
                }
                if (watcher.stopped) break
                val currentState = getDirectoryState(watcher.path)
                detectChanges(watcher, lastState, currentState)
                lastState = currentState
            }
        }
    }

    private fun getDirectoryState(path: String): Map<String, FileState> {
        val result = mutableMapOf<String, FileState>()
        try {
            val dir: DocumentFile = fileOperations.resolvePath(path)
            if (dir.isDirectory) {
                fun walk(folder: DocumentFile, prefix: String, depth: Int) {
                    if (result.size >= maxWatchEntries || depth > maxWatchDepth) return
                    for (child in folder.listFiles() ?: emptyArray()) {
                        if (result.size >= maxWatchEntries) return
                        val name = child.name ?: continue
                        val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                        result[rel] = FileState(rel, child.isDirectory, child.length(), child.lastModified())
                        if (child.isDirectory && depth < maxWatchDepth && result.size < maxWatchEntries) {
                            walk(child, rel, depth + 1)
                        }
                    }
                }
                walk(dir, "", 0)
            }
        } catch (_: Exception) {
            // Ignore transient SAF errors
        }
        return result
    }

    private fun detectChanges(watcher: Watcher, old: Map<String, FileState>, new: Map<String, FileState>) {
        for ((path, nf) in new) {
            val of = old[path]
            when {
                of == null && UWBProtocol.WatchEvent.CREATE in watcher.events ->
                    sendEvent(watcher, UWBProtocol.WatchEvent.CREATE, path)
                of != null && (of.mtime != nf.mtime || of.size != nf.size) &&
                    UWBProtocol.WatchEvent.MODIFY in watcher.events ->
                    sendEvent(watcher, UWBProtocol.WatchEvent.MODIFY, path)
            }
        }
        for ((path) in old) {
            if (!new.containsKey(path) && UWBProtocol.WatchEvent.DELETE in watcher.events) {
                sendEvent(watcher, UWBProtocol.WatchEvent.DELETE, path)
            }
        }
    }

    private fun sendEvent(watcher: Watcher, event: String, path: String) {
        val notification = UWBProtocol.createNotification(UWBProtocol.Method.FILE_CHANGED, JSONObject().apply {
            put("watcherId", watcher.id)
            put("event", event)
            put("path", path)
            put("timestamp", System.currentTimeMillis())
        })
        server?.sendJson(watcher.connection, notification)
    }

    // ---- Streaming ----

    private fun handleStreamFile(conn: UWBWebSocketServer.WSConnection, params: JSONObject, id: String): JSONObject {
        require(id.isNotBlank() && id.length <= 128) { "Streaming requires a valid JSON-RPC request ID (max 128 characters)" }
        if (!streamPermits.tryAcquire()) {
            throw IllegalStateException("Maximum concurrent file streams reached")
        }
        val ws = server ?: run {
            streamPermits.release()
            throw IllegalStateException("WebSocket server is not ready")
        }
        val key = streamKey(conn, id)
        val cancellation = AtomicBoolean(false)
        val active = ActiveStream(conn, cancellation)
        val registered = synchronized(streamLifecycleLock) {
            if (activeStreams.putIfAbsent(key, active) != null) {
                false
            } else {
                val now = System.currentTimeMillis()
                pendingStreamCancels.entries.removeIf { now - it.value > pendingStreamCancelTtlMs }
                if (pendingStreamCancels.remove(key) != null) cancellation.set(true)
                true
            }
        }
        if (!registered) {
            streamPermits.release()
            throw IllegalArgumentException("A stream with this request ID is already active")
        }

        var chunkIndex = 0
        var totalBytes = 0L
        try {
            if (cancellation.get()) throw CancellationException("File stream cancelled")
            fileOperations.streamFile(
                params,
                onStart = { fileSize ->
                    val started = ws.sendJson(conn, UWBProtocol.createNotification(UWBProtocol.Method.STREAM_START, JSONObject().apply {
                        put("streamId", id)
                        val offset = params.optLong("offset", 0L).coerceIn(0L, fileSize)
                        val requestedLength = params.optLong("length", -1L)
                        val expectedBytes = if (requestedLength < 0L) fileSize - offset else requestedLength.coerceAtMost(fileSize - offset)
                        put("size", fileSize)
                        put("offset", offset)
                        put("expectedBytes", expectedBytes)
                    }))
                    if (!started) throw IllegalStateException("Unable to start file stream")
                },
                onChunk = { chunk ->
                    if (cancellation.get() || !conn.isOpen) throw CancellationException("File stream cancelled")
                    val sent = ws.sendJson(conn, UWBProtocol.createNotification(UWBProtocol.Method.STREAM_CHUNK, JSONObject().apply {
                        put("streamId", id)
                        put("index", chunkIndex++)
                        put("encoding", UWBProtocol.Encoding.BASE64)
                        put("data", android.util.Base64.encodeToString(chunk, android.util.Base64.NO_WRAP))
                    }))
                    if (!sent) throw IllegalStateException("File stream connection closed or outbound queue is full")
                    totalBytes += chunk.size
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
                    while (conn.isOpen && !cancellation.get() && conn.queuedBytes.get() > 512L * 1024L && System.nanoTime() < deadline) {
                        Thread.sleep(5)
                    }
                    if (cancellation.get() || !conn.isOpen) throw CancellationException("File stream cancelled")
                    if (conn.queuedBytes.get() > 512L * 1024L) {
                        throw IllegalStateException("File stream backpressure timeout")
                    }
                },
                onEnd = { checksum ->
                    if (!ws.sendJson(conn, UWBProtocol.createNotification(UWBProtocol.Method.STREAM_END, JSONObject().apply {
                        put("streamId", id)
                        put("bytes", totalBytes)
                        put("checksum", checksum)
                        put("complete", true)
                    }))) throw IllegalStateException("Unable to finish file stream")
                },
                shouldCancel = { cancellation.get() || !conn.isOpen }
            )
            return JSONObject().put("streamId", id).put("bytes", totalBytes).put("complete", true)
        } catch (e: Exception) {
            val cancelled = e is CancellationException || cancellation.get() || !conn.isOpen
            ws.sendJson(conn, UWBProtocol.createNotification(UWBProtocol.Method.STREAM_END, JSONObject().apply {
                put("streamId", id)
                put("bytes", totalBytes)
                put("complete", false)
                if (cancelled) put("cancelled", true)
                else put("error", e.message ?: "Stream failed")
            }))
            if (cancelled) return JSONObject().put("streamId", id).put("bytes", totalBytes).put("complete", false).put("cancelled", true)
            throw e
        } finally {
            synchronized(streamLifecycleLock) { activeStreams.remove(key, active) }
            streamPermits.release()
        }
    }

    // ---- Batch ----

    private fun handleBatchOperations(params: JSONObject): JSONObject {
        val operations = params.optJSONArray("operations") ?: JSONArray()
        require(operations.length() <= UWBProtocol.Limits.MAX_BATCH_OPS) {
            "Too many batch operations: ${operations.length()} (max ${UWBProtocol.Limits.MAX_BATCH_OPS})"
        }
        val stopOnError = params.optBoolean("stopOnError", true)
        val results = JSONArray()
        var completed = 0
        var failed = 0

        for (i in 0 until operations.length()) {
            val op = operations.optJSONObject(i) ?: continue
            val method = op.optString("method", "")
            val opParams = op.optJSONObject("params") ?: JSONObject()
            requestCounter.incrementAndGet()
            try {
                val result = when (method) {
                    UWBProtocol.Method.CREATE_DIRECTORY -> fileOperations.createDirectory(opParams)
                    UWBProtocol.Method.WRITE_FILE -> fileOperations.writeFile(opParams)
                    UWBProtocol.Method.CREATE_FILE -> fileOperations.createFile(opParams)
                    UWBProtocol.Method.RENAME_FILE -> fileOperations.renameFile(opParams)
                    UWBProtocol.Method.DELETE_FILE -> fileOperations.deleteFile(opParams)
                    else -> throw IllegalArgumentException("Unsupported batch operation: $method")
                }
                results.put(JSONObject().put("success", true).put("result", result))
                completed++
            } catch (e: Exception) {
                results.put(JSONObject().put("success", false).put("error", e.message))
                failed++
                if (stopOnError) break
            }
        }
        return JSONObject().put("results", results).put("completed", completed).put("failed", failed)
    }

    private fun handlePing(params: JSONObject): JSONObject =
        JSONObject().put("t", params.optLong("t", 0L)).put("serverTime", System.currentTimeMillis())

    fun shutdown() {
        synchronized(streamLifecycleLock) {
            activeStreams.values.forEach { it.cancelled.set(true) }
            pendingStreamCancels.clear()
        }
        watchers.values.forEach { it.stop() }
        watchers.clear()
        executor.shutdownNow()
    }

    private data class FileState(
        val path: String,
        val isDir: Boolean,
        val size: Long,
        val mtime: Long
    )

    private class Watcher(
        val id: String,
        val path: String,
        val events: Set<String>,
        val connection: UWBWebSocketServer.WSConnection
    ) {
        @Volatile var stopped = false
        fun stop() { stopped = true }
    }
}
