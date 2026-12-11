package com.codespace.android

import android.net.Uri
import android.util.Log
import org.json.JSONObject
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.SelectionKey
import java.nio.channels.Selector
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Lightweight WebSocket server for UWB Bridge.
 * Runs on a background thread, handles multiple client connections,
 * and speaks JSON-RPC 2.0 text frames.
 */
class UWBWebSocketServer(
    private val host: String = "0.0.0.0",
    private val port: Int = 8080,
    private val messageHandler: UWBMessageHandler
) {

    private val TAG = "UWBWebSocketServer"
    private val selector: Selector = Selector.open()
    private val serverChannel: ServerSocketChannel = ServerSocketChannel.open().apply { configureBlocking(false) }
    private val workerThread = Thread(this::runSelector, "UWB-WS-Server").apply { isDaemon = true }
    private val running = AtomicBoolean(false)
    private val connections = ConcurrentHashMap<SocketChannel, WSConnection>()
    private val connectionIdCounter = AtomicLong(0)

    @Synchronized
    fun start(): Boolean {
        if (running.get()) return true
        return try {
            require(port in 1..65535) { "Invalid WebSocket port: $port" }
            serverChannel.socket().bind(InetSocketAddress(host, port))
            serverChannel.register(selector, SelectionKey.OP_ACCEPT)
            running.set(true)
            workerThread.start()
            Log.i(TAG, "UWB WebSocket server started on $host:$port")
            true
        } catch (e: Exception) {
            running.set(false)
            Log.e(TAG, "Failed to start UWB WebSocket server on $host:$port", e)
            runCatching { serverChannel.close() }
            runCatching { selector.close() }
            false
        }
    }

    @Synchronized
    fun stop() {
        running.set(false)
        runCatching { selector.wakeup() }
        try { if (workerThread.isAlive) workerThread.join(2000) }
        catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        connections.values.toList().forEach { conn ->
            messageHandler.onConnectionClosed(conn)
            conn.close()
        }
        connections.clear()
        runCatching { serverChannel.close() }
        runCatching { selector.close() }
        Log.i(TAG, "UWB WebSocket server stopped")
    }

    fun isRunning(): Boolean = running.get()

    private fun runSelector() {
        while (running.get()) {
            try {
                selector.select(1000)
                expireConnections()
                val keys = selector.selectedKeys().iterator()
                while (keys.hasNext()) {
                    val key = keys.next()
                    keys.remove()
                    if (!key.isValid) continue
                    try {
                        when {
                            key.isAcceptable -> accept(key)
                            key.isReadable -> read(key)
                            key.isWritable -> write(key)
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "Selector key error", e)
                        (key.channel() as? SocketChannel)?.let { closeConnection(it) }
                    }
                }
            } catch (e: IOException) {
                if (running.get()) Log.e(TAG, "Selector loop error", e)
            } catch (e: Exception) {
                if (running.get()) Log.w(TAG, "Selector loop error", e)
            }
        }
    }

    private fun accept(key: SelectionKey) {
        val client = (key.channel() as ServerSocketChannel).accept() ?: return
        if (connections.size >= MAX_CONNECTIONS) {
            runCatching { client.close() }
            return
        }
        client.configureBlocking(false)
        client.register(selector, SelectionKey.OP_READ)
        connections[client] = WSConnection(client, connectionIdCounter.incrementAndGet(), System.currentTimeMillis())
        Log.d(TAG, "New connection: ${client.remoteAddress}")
    }

    private fun read(key: SelectionKey) {
        val channel = key.channel() as SocketChannel
        val conn = connections[channel] ?: return
        val buffer = ByteBuffer.allocate(8192)
        val bytesRead = try { channel.read(buffer) } catch (_: IOException) { -1 }
        if (bytesRead > 0) {
            conn.lastActivityAt = System.currentTimeMillis()
            buffer.flip()
            if (buffer.remaining() > conn.receiveBuffer.remaining()) {
                closeConnection(channel)
                return
            }
            conn.receiveBuffer.put(buffer)
            processReceivedData(conn)
        } else if (bytesRead < 0) {
            closeConnection(channel)
        }
    }

    private fun processReceivedData(conn: WSConnection) {
        if (!conn.handshakeComplete) {
            val data = conn.receiveBuffer.array().copyOfRange(0, conn.receiveBuffer.position())
            if (data.size > MAX_HANDSHAKE_BYTES) { closeConnection(conn.channel); return }
            val request = String(data, StandardCharsets.ISO_8859_1)
            if (!request.contains("\r\n\r\n")) return
            handleHandshake(conn, request)
            return
        }

        conn.receiveBuffer.flip()
        try {
            while (true) {
                val frame = try { UWBWebSocketFrameCodec.decode(conn.receiveBuffer) }
                    catch (e: IllegalArgumentException) { closeConnection(conn.channel); return }
                    ?: break
                when (frame.opcode) {
                    OPCODE_TEXT -> handleTextFrame(conn, frame.payload)
                    OPCODE_BINARY -> closeConnection(conn.channel)
                    OPCODE_PING -> sendFrame(conn, OPCODE_PONG, frame.payload)
                    OPCODE_PONG -> Unit
                    OPCODE_CLOSE -> { closeConnection(conn.channel); return }
                    else -> { closeConnection(conn.channel); return }
                }
            }
        } finally {
            conn.receiveBuffer.compact()
        }
    }

    private fun handleHandshake(conn: WSConnection, request: String) {
        val lines = request.lineSequence().toList()
        val requestLine = lines.firstOrNull() ?: return
        val parts = requestLine.split(" ")
        if (parts.size < 2) return

        val uri = Uri.parse("http://localhost${parts[1]}")
        if (!requestLine.startsWith("GET ") || parts[1].length > 2048) {
            sendHttpError(conn.channel, 400, "Invalid WebSocket request")
            closeConnection(conn.channel)
            return
        }
        val token = uri.getQueryParameter(UWBProtocol.QueryParam.TOKEN) ?: ""
        val clientId = uri.getQueryParameter(UWBProtocol.QueryParam.CLIENT_ID)?.take(128) ?: "unknown"
        val session = messageHandler.authManager.validateSessionToken(token)

        if (session == null || session.optString("clientId") != clientId) {
            sendHttpError(conn.channel, 401, "Invalid or expired session token")
            closeConnection(conn.channel)
            return
        }

        val headers = lines.drop(1).mapNotNull { line ->
            val split = line.indexOf(':')
            if (split <= 0) null else line.substring(0, split).trim().lowercase() to line.substring(split + 1).trim()
        }.toMap()
        val wsKey = headers["sec-websocket-key"]
        val upgradeValid = headers["upgrade"]?.equals("websocket", ignoreCase = true) == true
        val connectionValid = headers["connection"]?.split(',')?.any { it.trim().equals("upgrade", ignoreCase = true) } == true
        val versionValid = headers["sec-websocket-version"] == "13"
        val keyValid = runCatching { wsKey != null && android.util.Base64.decode(wsKey, android.util.Base64.DEFAULT).size == 16 }.getOrDefault(false)
        if (wsKey == null || !upgradeValid || !connectionValid || !versionValid || !keyValid) {
            sendHttpError(conn.channel, 400, "Invalid WebSocket upgrade headers")
            closeConnection(conn.channel)
            return
        }

        val response = String.format(HTTP_UPGRADE_RESPONSE, computeAcceptKey(wsKey))
        writeFully(conn.channel, response.toByteArray(StandardCharsets.UTF_8))
        if (!conn.isOpen) return

        conn.handshakeComplete = true
        conn.clientId = clientId
        conn.sessionToken = token
        val handshakeBytes = conn.receiveBuffer.array().copyOfRange(0, conn.receiveBuffer.position())
        val headerEnd = request.indexOf("\r\n\r\n") + 4
        val trailing = handshakeBytes.copyOfRange(headerEnd.coerceAtMost(handshakeBytes.size), handshakeBytes.size)
        conn.receiveBuffer.clear()
        if (trailing.isNotEmpty()) conn.receiveBuffer.put(trailing)

        sendJson(conn, UWBProtocol.createNotification("connected", JSONObject().apply {
            put("clientId", clientId)
            put("protocolVersion", UWBProtocol.VERSION)
        }))
        if (trailing.isNotEmpty()) processReceivedData(conn)
    }

    private fun handleTextFrame(conn: WSConnection, payload: ByteArray) {
        try {
            val request = JSONObject(String(payload, StandardCharsets.UTF_8))
            val id = request.optString("id", "")
            val method = request.optString("method", "")
            val params = request.optJSONObject("params") ?: JSONObject()

            // Stream cancellation only flips a bounded in-memory flag. Handle it on the
            // selector thread so it cannot sit behind workers blocked in SAF provider reads.
            if (method == UWBProtocol.Method.STREAM_CANCEL) {
                val cancelResponse = messageHandler.cancelStream(conn, params, id)
                if (!sendJson(conn, cancelResponse)) closeConnection(conn.channel)
                return
            }

            try {
                requestExecutor.execute {
                    try {
                        if (!conn.isOpen || messageHandler.authManager.validateSessionToken(conn.sessionToken) == null) {
                            closeConnection(conn.channel)
                            return@execute
                        }
                        val response = messageHandler.handleRequest(conn, method, params, id)
                        val closeAfterWrite = method == UWBProtocol.Method.AUTH_REVOKE &&
                            response.optJSONObject("result")?.optBoolean("revoked", false) == true
                        if (!sendJson(conn, response, closeAfterWrite)) {
                            sendJson(conn, UWBProtocol.createErrorResponse(
                                id, UWBProtocol.ErrorCode.BRIDGE_ERROR,
                                "Response exceeded the WebSocket output limit or the client is not keeping up"
                            ))
                        }
                    } catch (e: Exception) {
                        sendJson(conn, UWBProtocol.createErrorResponse(
                            id, UWBProtocol.ErrorCode.INTERNAL_ERROR, e.message ?: "Internal error"
                        ))
                    }
                }
            } catch (_: java.util.concurrent.RejectedExecutionException) {
                sendJson(conn, UWBProtocol.createErrorResponse(
                    id, UWBProtocol.ErrorCode.BRIDGE_ERROR, "Bridge is busy; retry this request"
                ))
            }
        } catch (e: Exception) {
            Log.w(TAG, "Invalid JSON-RPC request", e)
        }
    }

    /** Public so the message handler can push watch notifications. */
    fun sendJson(conn: WSConnection, json: JSONObject, closeAfterWrite: Boolean = false): Boolean {
        return sendFrame(conn, OPCODE_TEXT, json.toString().toByteArray(StandardCharsets.UTF_8), closeAfterWrite)
    }

    private fun sendFrame(conn: WSConnection, opcode: Int, payload: ByteArray, closeAfterWrite: Boolean = false): Boolean {
        if (!conn.isOpen || payload.size > UWBWebSocketFrameCodec.MAX_PAYLOAD_BYTES) return false
        val header = when {
            payload.size < 126 -> byteArrayOf((0x80 or opcode).toByte(), payload.size.toByte())
            payload.size < 65536 -> byteArrayOf(
                (0x80 or opcode).toByte(), 126.toByte(),
                (payload.size ushr 8).toByte(), payload.size.toByte()
            )
            else -> ByteBuffer.allocate(10).apply {
                put((0x80 or opcode).toByte())
                put(127.toByte())
                putLong(payload.size.toLong())
            }.array()
        }
        val frame = ByteBuffer.allocate(header.size + payload.size)
        frame.put(header).put(payload)
        frame.flip()
        val frameBytes = frame.remaining().toLong()
        val accepted = synchronized(conn) {
            if (!conn.isOpen || conn.queuedBytes.get() + frameBytes > MAX_OUTBOUND_QUEUE_BYTES) {
                false
            } else {
                // Queue mutation and OP_WRITE registration share the same monitor as the
                // writer's empty-queue/OP_WRITE removal transition; this prevents a lost wakeup.
                if (closeAfterWrite) conn.closeAfterWrite = true
                conn.queuedBytes.addAndGet(frameBytes)
                conn.writeQueue.add(frame)
                conn.channel.keyFor(selector)?.let { key ->
                    if (key.isValid) key.interestOps(SelectionKey.OP_READ or SelectionKey.OP_WRITE)
                }
                true
            }
        }
        if (!accepted) {
            closeConnection(conn.channel)
            return false
        }
        selector.wakeup()
        return true
    }

    private fun write(key: SelectionKey) {
        val conn = connections[key.channel() as SocketChannel] ?: return
        var closeAfterFlush = false
        var writeFailed = false
        synchronized(conn) {
            while (true) {
                val buffer = conn.writeQueue.peek() ?: break
                val written = try { conn.channel.write(buffer) } catch (_: IOException) {
                    writeFailed = true
                    break
                }
                if (written > 0) conn.queuedBytes.updateAndGet { current -> (current - written.toLong()).coerceAtLeast(0L) }
                if (buffer.hasRemaining()) break
                conn.writeQueue.poll()
            }
            if (!writeFailed && conn.writeQueue.isEmpty()) {
                closeAfterFlush = conn.closeAfterWrite
                if (!closeAfterFlush && key.isValid) key.interestOps(SelectionKey.OP_READ)
            }
        }
        if (writeFailed || closeAfterFlush) closeConnection(conn.channel)
    }

    private fun closeConnection(channel: SocketChannel) {
        val conn = connections.remove(channel) ?: return
        messageHandler.onConnectionClosed(conn)
        conn.close()
        Log.d(TAG, "Connection closed: ${conn.clientId}")
    }

    private fun writeFully(channel: SocketChannel, bytes: ByteArray) {
        val buffer = ByteBuffer.wrap(bytes)
        var zeroWrites = 0
        while (buffer.hasRemaining() && zeroWrites < 8) {
            val written = try { channel.write(buffer) } catch (_: IOException) { -1 }
            if (written < 0) break
            if (written == 0) {
                zeroWrites++
                Thread.yield()
            } else zeroWrites = 0
        }
        if (buffer.hasRemaining()) closeConnection(channel)
    }

    private fun sendHttpError(channel: SocketChannel, code: Int, message: String) {
        val response = "HTTP/1.1 $code $message\r\nContent-Type: text/plain\r\nContent-Length: ${message.length}\r\n\r\n$message"
        writeFully(channel, response.toByteArray(StandardCharsets.UTF_8))
    }

    private fun computeAcceptKey(key: String): String {
        val sha1 = MessageDigest.getInstance("SHA-1")
        sha1.update((key + WS_GUID).toByteArray(StandardCharsets.UTF_8))
        return android.util.Base64.encodeToString(sha1.digest(), android.util.Base64.NO_WRAP)
    }

    private fun expireConnections() {
        val now = System.currentTimeMillis()
        connections.values.forEach { conn ->
            val limit = if (conn.handshakeComplete) IDLE_TIMEOUT_MS else HANDSHAKE_TIMEOUT_MS
            if ((conn.handshakeComplete && !conn.closeAfterWrite && messageHandler.authManager.validateSessionToken(conn.sessionToken) == null) ||
                now - conn.lastActivityAt > limit) closeConnection(conn.channel)
        }
    }

    /** Public so the message handler can type references in method signatures. */
    class WSConnection(val channel: SocketChannel, val id: Long, val acceptedAt: Long) {
        @Volatile var handshakeComplete = false
        @Volatile var clientId = ""
        @Volatile var sessionToken = ""
        @Volatile var lastActivityAt: Long = acceptedAt
        @Volatile var isOpen = true
        @Volatile var closeAfterWrite = false
        val receiveBuffer: ByteBuffer = ByteBuffer.allocate(UWBWebSocketFrameCodec.MAX_PAYLOAD_BYTES + 14 + 8192)
        val writeQueue = ConcurrentLinkedQueue<ByteBuffer>()
        val queuedBytes = AtomicLong(0)
        @Synchronized fun close() {
            isOpen = false
            writeQueue.clear()
            queuedBytes.set(0)
            runCatching { channel.close() }
        }
    }

    companion object {
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val OPCODE_TEXT = 0x1
        private const val OPCODE_BINARY = 0x2
        private const val OPCODE_CLOSE = 0x8
        private const val OPCODE_PING = 0x9
        private const val OPCODE_PONG = 0xA
        private const val MAX_CONNECTIONS = 8
        private const val MAX_HANDSHAKE_BYTES = 16 * 1024
        private const val MAX_OUTBOUND_QUEUE_BYTES = 1024L * 1024L
        private const val HANDSHAKE_TIMEOUT_MS = 10_000L
        private const val IDLE_TIMEOUT_MS = 5 * 60_000L

        private const val HTTP_UPGRADE_RESPONSE =
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Accept: %s\r\n" +
            "\r\n"

        // Shared across server instances, but bounded so a slow SAF provider cannot retain
        // an unlimited number of WebSocket request closures and JSON payloads.
        private val requestExecutor = ThreadPoolExecutor(
            2, 4, 30L, TimeUnit.SECONDS,
            ArrayBlockingQueue<Runnable>(64),
            { task -> Thread(task, "codespace-uwb-request").apply { isDaemon = true } },
            ThreadPoolExecutor.AbortPolicy()
        )
    }
}
