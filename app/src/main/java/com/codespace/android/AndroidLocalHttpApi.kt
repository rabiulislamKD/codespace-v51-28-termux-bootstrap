package com.codespace.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocketFactory

/**
 * Android Local implementation of the shared HTTP/API tools.
 * Public HTTPS only, DNS-pinned, bounded, same-origin redirects, and native approval per request.
 * Collections are AES-GCM encrypted with an Android Keystore key and stored in app-private
 * no-backup storage with AtomicFile; response history is bounded and memory-only.
 */
internal class AndroidLocalHttpApi(
    context: Context,
    private val approve: (String, String) -> Boolean
) {
    private val collectionFile = File(context.noBackupFilesDir, "api-collection.json")
    private val collectionAtomic = AtomicFile(collectionFile)
    private val collectionLock = Any()
    private val responseLock = Any()
    private val recentResponses = mutableListOf<ResponseRecord>()
    private var responseSequence = 0L

    private data class ResponseRecord(
        val id: String,
        val method: String,
        val url: String,
        val status: Int,
        val durationMs: Long,
        val size: Int,
        val contentType: String,
        val headers: JSONObject,
        val requestHeaderNames: JSONArray,
        val body: String,
        val json: Any?
    )

    fun request(body: JSONObject): JSONObject = performRequest(body, "Send HTTP request")

    fun collection(body: JSONObject): JSONObject {
        val action = body.optString("action", "list").ifBlank { "list" }
        if (action == "run") {
            val id = body.optString("id", "")
            val name = body.optString("name", "")
            require(id.length <= MAX_COLLECTION_ID_CHARS && name.length <= MAX_COLLECTION_NAME_CHARS &&
                (id.isBlank() || COLLECTION_ID.matches(id))) { "Collection request id or name exceeds its supported format" }
            val item = synchronized(collectionLock) {
                val requests = loadCollection().optJSONArray("requests") ?: JSONArray()
                (0 until requests.length()).mapNotNull { requests.optJSONObject(it) }
                    .firstOrNull { (id.isBlank() || it.optString("id") == id) && (name.isBlank() || it.optString("name") == name) }
                    ?.let { JSONObject(it.toString()) }
            } ?: throw IllegalArgumentException("Collection item not found: ${id.ifBlank { name }}")
            body.optJSONObject("expect")?.let { item.put("expect", it) }
            if (body.has("timeout_seconds")) item.put("timeout_seconds", body.optInt("timeout_seconds"))
            // The collection lock is released before approval and network I/O.
            return performRequest(item, "Run saved API request")
        }
        when (action) {
            "save" -> {
                val name = body.optString("name", "").trim()
                require(name.isNotBlank() && name.length <= MAX_COLLECTION_NAME_CHARS) { "Collection request name must be 1–100 characters" }
                val method = normalizeMethod(body.optString("method", "GET"))
                val url = body.optString("url", "")
                require(url.length <= MAX_COLLECTION_URL_CHARS) { "Saved API URL exceeds 2000 characters" }
                val parsedUrl = validateUrl(url)
                val headers = body.optJSONObject("headers") ?: JSONObject()
                validateHeaders(headers)
                val headerNames = headers.keys().asSequence().take(40).joinToString(", ") { it.lowercase() }
                val rawBody = body.opt("body")
                val bodyBytes = if (rawBody == null || rawBody === JSONObject.NULL) 0 else rawBody.toString().toByteArray(StandardCharsets.UTF_8).size
                val details = "Name: $name\nRequest: $method ${displayUrl(parsedUrl)}\nHeader names: ${headerNames.ifBlank { "(none)" }}\nBody bytes: $bodyBytes\nCredentials and body values are encrypted in app-private collection storage."
                if (!approve("Save API request", details)) throw SecurityException("Saving the API request was denied")
            }
            "delete" -> {
                val id = body.optString("id", "")
                val name = body.optString("name", "")
                require(id.isNotBlank() || name.isNotBlank()) { "Specify a collection item id or name to delete" }
                require(id.length <= MAX_COLLECTION_ID_CHARS && name.length <= MAX_COLLECTION_NAME_CHARS &&
                    (id.isBlank() || COLLECTION_ID.matches(id))) { "Collection request id or name exceeds its supported format" }
                if (!approve("Delete API request", "Collection item: ${name.ifBlank { id }}")) throw SecurityException("Deleting the API request was denied")
            }
            "list" -> Unit
            else -> throw IllegalArgumentException("Unknown action '$action' (list, save, delete, run)")
        }
        return synchronized(collectionLock) {
            val data = loadCollection()
            val requests = data.optJSONArray("requests") ?: JSONArray()
            when (action) {
                "list" -> {
                    val rows = JSONArray()
                    for (i in 0 until requests.length()) {
                        val item = requests.optJSONObject(i) ?: continue
                        rows.put(JSONObject()
                            .put("id", item.optString("id"))
                            .put("name", item.optString("name"))
                            .put("method", item.optString("method"))
                            .put("url", redactUrl(item.optString("url")))
                            .put("updatedAt", item.optLong("updatedAt")))
                    }
                    JSONObject().put("requests", rows)
                }
                "save" -> {
                    val name = body.optString("name", "").trim()
                    require(name.isNotBlank() && name.length <= MAX_COLLECTION_NAME_CHARS) { "Collection request name must be 1–100 characters" }
                    val method = normalizeMethod(body.optString("method", "GET"))
                    val url = body.optString("url", "")
                    require(url.length <= MAX_COLLECTION_URL_CHARS) { "Saved API URL exceeds 2000 characters" }
                    validateUrl(url)
                    val headers = body.optJSONObject("headers") ?: JSONObject()
                    validateHeaders(headers)
                    val suppliedId = body.optString("id", "")
                    require(suppliedId.isBlank() || (suppliedId.length <= MAX_COLLECTION_ID_CHARS && COLLECTION_ID.matches(suppliedId))) {
                        "Collection request id must use 1–64 letters, numbers, underscores or hyphens"
                    }
                    val existingById = if (suppliedId.isBlank()) null else (0 until requests.length())
                        .mapNotNull { requests.optJSONObject(it) }.firstOrNull { it.optString("id") == suppliedId }
                    val existingByName = (0 until requests.length()).mapNotNull { requests.optJSONObject(it) }
                        .firstOrNull { it.optString("name") == name }
                    require(existingById == null || existingByName == null || existingById.optString("id") == existingByName.optString("id")) {
                        "The supplied API request id and name refer to different saved requests"
                    }
                    val replacementId = existingById?.optString("id") ?: existingByName?.optString("id")
                    val generatedId = "a" + UUID.randomUUID().toString().replace("-", "").take(12)
                    val itemId = suppliedId.ifBlank { existingByName?.optString("id").orEmpty().ifBlank { generatedId } }
                    val item = JSONObject()
                        .put("id", itemId)
                        .put("name", name)
                        .put("method", method)
                        .put("url", url)
                        .put("headers", headers)
                        .put("query", body.optJSONObject("query") ?: JSONObject())
                        .put("body", body.opt("body").takeUnless { it == null || it === JSONObject.NULL } ?: JSONObject.NULL)
                        .put("expect", body.optJSONObject("expect") ?: JSONObject.NULL)
                        .put("updatedAt", System.currentTimeMillis())
                    val next = JSONArray()
                    var replaced = false
                    for (i in 0 until requests.length()) {
                        val existing = requests.optJSONObject(i) ?: continue
                        if (replacementId != null && existing.optString("id") == replacementId) {
                            next.put(item); replaced = true
                        } else next.put(existing)
                    }
                    if (!replaced) next.put(item)
                    if (next.length() > MAX_COLLECTION_ITEMS) {
                        val trimmed = JSONArray()
                        for (i in next.length() - MAX_COLLECTION_ITEMS until next.length()) trimmed.put(next.get(i))
                        writeCollection(JSONObject().put("requests", trimmed))
                        JSONObject().put("saved", item.optString("id")).put("name", name).put("count", trimmed.length())
                    } else {
                        writeCollection(JSONObject().put("requests", next))
                        JSONObject().put("saved", item.optString("id")).put("name", name).put("count", next.length())
                    }
                }
                "delete" -> {
                    val id = body.optString("id", "")
                    val name = body.optString("name", "")
                    val next = JSONArray()
                    var deleted = 0
                    for (i in 0 until requests.length()) {
                        val item = requests.optJSONObject(i) ?: continue
                        if ((id.isBlank() || item.optString("id") == id) && (name.isBlank() || item.optString("name") == name)) deleted++
                        else next.put(item)
                    }
                    writeCollection(JSONObject().put("requests", next))
                    JSONObject().put("deleted", deleted)
                }
                else -> throw IllegalArgumentException("Unknown action '$action' (list, save, delete, run)")
            }
        }
    }

    fun inspect(body: JSONObject): JSONObject {
        val id = body.optString("response_id", "")
        val record = synchronized(responseLock) {
            if (id.isBlank()) recentResponses.firstOrNull() else recentResponses.firstOrNull { it.id == id }
        } ?: throw IllegalStateException(if (id.isBlank()) "No stored response yet — make an http_request first" else "No stored response with id $id")
        val out = JSONObject()
            .put("id", record.id).put("method", record.method).put("url", record.url)
            .put("status", record.status).put("durationMs", record.durationMs).put("size", record.size)
            .put("contentType", record.contentType).put("headers", record.headers)
            .put("requestHeaderNames", record.requestHeaderNames)
            .put("bodyPreview", record.body.take(20_000)).put("jsonValid", record.json != null)
        if (body.has("path") && !body.isNull("path")) {
            val path = body.optString("path", "")
            val found = jsonPath(record.json, path)
            out.put("path", path).put("found", found.first)
                .put("value", if (found.first) jsonSafe(found.second) else JSONObject.NULL)
        }
        val search = body.optString("search", "")
        if (search.isNotBlank()) {
            val bounded = search.take(200)
            val pos = record.body.indexOf(bounded)
            val result = JSONObject().put("term", bounded).put("found", pos >= 0)
            if (pos >= 0) result.put("position", pos).put("context", record.body.substring((pos - 120).coerceAtLeast(0), (pos + 240).coerceAtMost(record.body.length)))
            out.put("search", result)
        }
        return out
    }

    private fun performRequest(input: JSONObject, approvalAction: String): JSONObject {
        val method = normalizeMethod(input.optString("method", "GET"))
        val baseUrl = validateUrl(input.optString("url", ""))
        var url = appendQuery(baseUrl.toExternalForm(), input.optJSONObject("query"))
        val headers = input.optJSONObject("headers") ?: JSONObject()
        validateHeaders(headers)
        val requestBody = encodeBody(input, method)
        val requestedTimeout = input.optInt("timeout_seconds", 30)
        val timeout = (if (requestedTimeout <= 0) 30 else requestedTimeout.coerceIn(2, 120)) * 1000
        var currentUrl = validateUrl(url)
        val headerNames = JSONArray()
        val headerEntries = mutableListOf<Pair<String, String>>()
        val seen = mutableSetOf<String>()
        val iterator = headers.keys()
        while (iterator.hasNext() && headerEntries.size < 40) {
            val key = iterator.next()
            val value = headers.opt(key)
            val lower = key.lowercase()
            if (value !is String || !HEADER_NAME.matches(lower) || lower in FORBIDDEN_REQUEST_HEADERS || lower in seen || value.length > 8000 || value.any { it == '\r' || it == '\n' }) continue
            seen.add(lower)
            headerEntries.add(lower to value)
            headerNames.put(lower)
        }
        if (requestBody != null && headerEntries.none { it.first == "content-type" }) {
            val bodyValue = input.opt("body")
            val inferredType = when {
                bodyValue is String -> "text/plain; charset=utf-8"
                input.optJSONObject("form") != null -> "application/x-www-form-urlencoded"
                else -> "application/json"
            }
            headerEntries.add("content-type" to inferredType)
            headerNames.put("content-type")
        }
        val details = buildString {
            append(method).append(' ').append(displayUrl(currentUrl)).append('\n')
            append("Headers: ").append(if (headerEntries.isEmpty()) "(none)" else headerEntries.joinToString(", ") { it.first }).append('\n')
            append("Request body bytes: ").append(requestBody?.toByteArray(StandardCharsets.UTF_8)?.size ?: 0).append('\n')
            append("Only public HTTPS hosts are allowed; DNS addresses are pinned, redirects must remain same-origin, and response bodies are capped at 2 MB.")
        }
        if (!approve(approvalAction, details)) throw SecurityException("$approvalAction was denied")

        val started = System.currentTimeMillis()
        var finalConnection: HttpsURLConnection? = null
        var finalStatus = -1
        var finalMessage = ""
        var finalBody = ""
        var bodyTruncated = false
        var finalHeaders = JSONObject()
        var finalContentType = ""
        var finalJson: Any? = null
        var redirected = false
        try {
            var activeMethod = method
            var activeBody = requestBody
            var hops = 0
            while (true) {
                val pinned = AndroidNetworkGuard.requirePublicHost(currentUrl.host)
                val connection = (currentUrl.openConnection(Proxy.NO_PROXY) as HttpsURLConnection).apply {
                    connectTimeout = timeout
                    readTimeout = timeout
                    instanceFollowRedirects = false
                    requestMethod = activeMethod
                    sslSocketFactory = PinnedHostSocketFactory(currentUrl.host, pinned)
                    hostnameVerifier = HttpsURLConnection.getDefaultHostnameVerifier()
                    setRequestProperty("User-Agent", "CodeSpace-Android-API/51.28")
                    setRequestProperty("Accept-Encoding", "identity")
                    headerEntries.forEach { (key, value) -> setRequestProperty(key, value) }
                }
                finalConnection = connection
                if (activeBody != null && activeMethod !in setOf("GET", "HEAD")) {
                    connection.doOutput = true
                    val bodyToWrite = activeBody
                    connection.outputStream.use { stream -> stream.write(bodyToWrite.toByteArray(StandardCharsets.UTF_8)); stream.flush() }
                }
                val status = connection.responseCode
                if (status in REDIRECT_CODES && input.optBoolean("follow_redirects", true) && hops < MAX_REDIRECTS) {
                    val location = connection.getHeaderField("Location")
                    connection.disconnect()
                    finalConnection = null
                    require(!location.isNullOrBlank()) { "Redirect response did not include Location" }
                    val next = URL(currentUrl, location)
                    val validated = validateUrl(next.toExternalForm())
                    require(validated.host.equals(currentUrl.host, true) && validated.port == currentUrl.port) { "Cross-origin redirects are blocked on Android Local" }
                    if (status in setOf(301, 302, 303) && activeMethod !in setOf("GET", "HEAD")) {
                        activeMethod = "GET"; activeBody = null
                    }
                    currentUrl = validated; redirected = true; hops++
                    continue
                }
                finalStatus = status
                finalMessage = connection.responseMessage.orEmpty()
                finalContentType = connection.contentType.orEmpty().take(300)
                val headerMap = JSONObject()
                connection.headerFields.forEach { (key, values) ->
                    if (key != null && !key.equals("set-cookie", true) && !key.equals("set-cookie2", true) && !key.equals("www-authenticate", true)) {
                        headerMap.put(key.lowercase(), values.orEmpty().joinToString(", ").take(500))
                    }
                }
                finalHeaders = redactResponseHeaders(headerMap)
                val stream = if (status >= 400) connection.errorStream else connection.inputStream
                if (stream != null && activeMethod != "HEAD") {
                    val cap = MAX_RESPONSE_BYTES
                    val output = ByteArrayOutputStream(minOf(connection.contentLength.coerceAtLeast(0), cap).takeIf { it > 0 } ?: 8192)
                    stream.use { source ->
                        val buffer = ByteArray(8192)
                        var total = 0
                        while (true) {
                            val count = source.read(buffer)
                            if (count < 0) break
                            val remaining = cap - total
                            if (remaining <= 0) { bodyTruncated = true; break }
                            val kept = minOf(count, remaining)
                            output.write(buffer, 0, kept)
                            total += kept
                            if (kept < count) { bodyTruncated = true; break }
                        }
                    }
                    val bytes = output.toByteArray()
                    finalBody = String(bytes, StandardCharsets.UTF_8)
                    if (connection.contentLength > cap) bodyTruncated = true
                }
                finalJson = parseJson(finalBody)
                break
            }
        } catch (error: Exception) {
            throw IllegalStateException("HTTP request failed: ${(error.message ?: error.javaClass.simpleName).take(400)}", error)
        } finally {
            finalConnection?.disconnect()
        }
        val duration = (System.currentTimeMillis() - started).coerceAtLeast(0)
        val responseSize = finalBody.toByteArray(StandardCharsets.UTF_8).size
        val responseId = synchronized(responseLock) {
            responseSequence++
            val id = "r${System.currentTimeMillis()}-$responseSequence"
            recentResponses.add(0, ResponseRecord(id, method, redactUrl(currentUrl.toExternalForm()), finalStatus, duration, responseSize, finalContentType, finalHeaders, headerNames, finalBody.take(MAX_BODY_PREVIEW), finalJson))
            while (recentResponses.size > MAX_RECENT_RESPONSES ||
                recentResponses.sumOf { it.size.toLong() } > MAX_RECENT_RESPONSE_BYTES) {
                recentResponses.removeAt(recentResponses.lastIndex)
            }
            id
        }
        val result = JSONObject()
            .put("ok", finalStatus in 200..299).put("status", finalStatus).put("statusText", finalMessage)
            .put("url", redactUrl(currentUrl.toExternalForm())).put("redirected", redirected)
            .put("headers", finalHeaders).put("contentType", finalContentType)
            .put("durationMs", duration).put("size", finalBody.toByteArray(StandardCharsets.UTF_8).size)
            .put("body", finalBody.take(MAX_BODY_PREVIEW)).put("bodyTruncated", bodyTruncated || finalBody.length > MAX_BODY_PREVIEW)
            .put("json", jsonSafe(finalJson)).put("responseId", responseId)
        input.optJSONObject("expect")?.let { result.put("validation", validateResponse(result, it, finalBody, finalJson, duration)) }
        return result
    }

    private fun validateResponse(response: JSONObject, expect: JSONObject, body: String, parsed: Any?, duration: Long): JSONObject {
        val failures = JSONArray()
        if (expect.has("status")) {
            val wanted = expect.opt("status")
            val matched = if (wanted is JSONArray) (0 until wanted.length()).any { wanted.optInt(it, -1) == response.optInt("status") } else response.optInt("status") == (wanted as? Number)?.toInt()
            if (!matched) failures.put("expected status ${wanted}, got ${response.optInt("status")}")
        }
        if (expect.optBoolean("ok", false) && !response.optBoolean("ok")) failures.put("expected a 2xx response, got ${response.optInt("status")}")
        val contains = expect.optString("contains", "")
        if (expect.has("contains") && !body.contains(contains)) failures.put("body does not contain: ${contains.take(100)}")
        val notContains = expect.optString("not_contains", "")
        if (expect.has("not_contains") && body.contains(notContains)) failures.put("body must not contain: ${notContains.take(100)}")
        if (expect.has("json_path")) {
            val path = expect.optString("json_path", "")
            val actual = jsonPath(parsed, path)
            if (!actual.first) failures.put("json path not found: $path")
            else if (expect.has("equals") && !jsonEqual(actual.second, expect.opt("equals"))) failures.put("json path $path did not equal expected value")
        }
        if (expect.has("max_ms") && duration > expect.optLong("max_ms", Long.MAX_VALUE)) failures.put("took ${duration}ms (max ${expect.optLong("max_ms")}ms)")
        expect.optJSONObject("header")?.let { expectedHeaders ->
            val actual = response.optJSONObject("headers") ?: JSONObject()
            val it = expectedHeaders.keys()
            while (it.hasNext()) {
                val key = it.next(); val got = actual.optString(key.lowercase(), "")
                if (got != expectedHeaders.optString(key)) failures.put("header $key expected ${expectedHeaders.optString(key)}, got ${got.ifBlank { "(absent)" }.take(80)}")
            }
        }
        return JSONObject().put("passed", failures.length() == 0).put("failures", failures)
    }

    private fun loadCollection(): JSONObject {
        if (!collectionFile.exists()) return JSONObject().put("requests", JSONArray())
        val bytes = collectionAtomic.openRead().use { input ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                require(out.size() + n <= MAX_COLLECTION_FILE_BYTES) { "Saved API collection exceeds its size limit" }
                out.write(buffer, 0, n)
            }
            out.toByteArray()
        }
        val parsed = JSONObject(String(bytes, StandardCharsets.UTF_8))
        if (parsed.has("format")) {
            require(parsed.optString("format") == COLLECTION_ENVELOPE_FORMAT) { "Saved API collection uses an unsupported encrypted format" }
            val iv = Base64.decode(parsed.getString("iv"), Base64.NO_WRAP)
            val ciphertext = Base64.decode(parsed.getString("ciphertext"), Base64.NO_WRAP)
            require(iv.size == GCM_IV_BYTES && ciphertext.size in (GCM_TAG_BYTES / 8)..(MAX_COLLECTION_BYTES + GCM_TAG_BYTES / 8)) {
                "Saved API collection has an invalid encrypted payload"
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getCollectionKey(createIfMissing = false), GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(COLLECTION_AAD)
            val plaintext = cipher.doFinal(ciphertext)
            require(plaintext.size <= MAX_COLLECTION_BYTES) { "Decrypted API collection exceeds its size limit" }
            val data = JSONObject(String(plaintext, StandardCharsets.UTF_8))
            require(data.optJSONArray("requests") != null) { "Decrypted API collection is malformed" }
            return data
        }

        // One-time migration for Phase 27 plaintext collections. Keep the original AtomicFile
        // intact if encryption or the atomic replacement fails; never silently discard credentials.
        require(parsed.optJSONArray("requests") != null && bytes.size <= MAX_COLLECTION_BYTES) {
            "Saved API collection is malformed"
        }
        writeCollection(parsed)
        return parsed
    }

    private fun writeCollection(data: JSONObject) {
        val plaintext = data.toString().toByteArray(StandardCharsets.UTF_8)
        require(plaintext.size <= MAX_COLLECTION_BYTES) { "Saved API collection exceeds its size limit" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getCollectionKey())
        val iv = cipher.iv
        require(iv.size == GCM_IV_BYTES) { "Android Keystore returned an invalid AES-GCM IV" }
        cipher.updateAAD(COLLECTION_AAD)
        val encrypted = cipher.doFinal(plaintext)
        val envelope = JSONObject()
            .put("format", COLLECTION_ENVELOPE_FORMAT)
            .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .put("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
        val bytes = envelope.toString().toByteArray(StandardCharsets.UTF_8)
        require(bytes.size <= MAX_COLLECTION_FILE_BYTES) { "Encrypted API collection exceeds its storage limit" }
        var stream: java.io.FileOutputStream? = null
        try {
            stream = collectionAtomic.startWrite()
            stream.write(bytes)
            stream.fd.sync()
            collectionAtomic.finishWrite(stream)
        } catch (error: Exception) {
            if (stream != null) collectionAtomic.failWrite(stream)
            throw IllegalStateException("Could not persist the API collection: ${error.message}", error)
        }
    }

    private fun getCollectionKey(createIfMissing: Boolean = true): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(COLLECTION_KEY_ALIAS, null) as? SecretKey)?.let { return it }
        require(createIfMissing) {
            "The API collection encryption key is missing; encrypted requests were preserved and cannot be overwritten."
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            COLLECTION_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun redactResponseHeaders(headers: JSONObject): JSONObject {
        val sanitized = JSONObject()
        val keys = headers.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = headers.optString(key, "")
            if (SENSITIVE_RESPONSE_HEADER.containsMatchIn(key)) sanitized.put(key, "***")
            else sanitized.put(key, redactUrl(value).take(500))
        }
        return sanitized
    }

    private fun normalizeMethod(raw: String): String {
        val value = raw.trim().uppercase()
        require(value in HTTP_METHODS) { "Unsupported method: $value" }
        return value
    }

    private fun validateUrl(raw: String): URL {
        require(raw.length in 1..4000) { "Invalid URL length" }
        val url = URL(raw)
        require(url.protocol.equals("https", true) && url.host.isNotBlank() && !url.authority.orEmpty().contains('@') && url.port in listOf(-1, 443)) {
            "Android Local API requests require an HTTPS URL on the public default port (443)"
        }
        require(url.ref == null) { "URL fragments are not sent to the server and are not accepted" }
        return url
    }

    private fun displayUrl(url: URL): String = url.protocol + "://" + url.host + url.path

    private fun redactUrl(raw: String): String {
        val queryStart = raw.indexOf('?')
        if (queryStart < 0) return raw
        val fragmentStart = raw.indexOf('#', queryStart).let { if (it < 0) raw.length else it }
        val query = raw.substring(queryStart + 1, fragmentStart)
        val safeQuery = query.split('&').joinToString("&") { part ->
            if (part.isEmpty()) return@joinToString part
            val equalsAt = part.indexOf('=')
            val encodedName = if (equalsAt < 0) part else part.substring(0, equalsAt)
            val decodedName = runCatching { java.net.URLDecoder.decode(encodedName, "UTF-8") }.getOrDefault(encodedName)
            if (SENSITIVE_QUERY_PARAMETER.containsMatchIn(decodedName)) encodedName + "=***" else part
        }
        return raw.substring(0, queryStart + 1) + safeQuery + raw.substring(fragmentStart)
    }

    private fun validateHeaders(headers: JSONObject) {
        require(headers.length() <= 40) { "At most 40 request headers are allowed" }
        val seen = mutableSetOf<String>()
        val it = headers.keys()
        while (it.hasNext()) {
            val key = it.next(); val value = headers.opt(key); val normalized = key.lowercase()
            require(HEADER_NAME.matches(normalized) && normalized !in FORBIDDEN_REQUEST_HEADERS && seen.add(normalized) &&
                value is String && value.length <= 8000 &&
                value.none { (it.code < 0x20 && it != '\t') || it.code == 0x7f }) {
                "Invalid or unsupported request header: ${key.take(60)}"
            }
        }
    }

    private fun encodeBody(input: JSONObject, method: String): String? {
        if (method == "GET" || method == "HEAD") return null
        val raw = input.opt("body")
        val form = input.optJSONObject("form")
        val content = when {
            raw != null && raw !== JSONObject.NULL && raw is String -> raw
            form != null -> {
                require(form.length() <= MAX_QUERY_PARAMETERS) { "At most 40 form fields are allowed" }
                form.keys().asSequence().joinToString("&") { key ->
                    val value = form.optString(key)
                    require(key.isNotBlank() && key.length <= MAX_PARAMETER_KEY_CHARS && value.length <= MAX_FORM_VALUE_CHARS) {
                        "Form field name or value exceeds its size limit"
                    }
                    URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8")
                }
            }
            raw != null && raw !== JSONObject.NULL -> raw.toString()
            else -> null
        }
        if (content != null) require(content.toByteArray(StandardCharsets.UTF_8).size <= MAX_REQUEST_BYTES) { "Request body exceeds 1 MB" }
        return content
    }

    private fun appendQuery(raw: String, query: JSONObject?): String {
        if (query == null || query.length() == 0) return raw
        require(query.length() <= MAX_QUERY_PARAMETERS) { "At most 40 query parameters are allowed" }
        val entries = query.keys().asSequence().map { key ->
            require(key.isNotBlank() && key.length <= MAX_PARAMETER_KEY_CHARS && !query.isNull(key)) {
                "Query parameter name is empty, too long or has a null value"
            }
            val value = query.optString(key)
            require(value.length <= MAX_QUERY_VALUE_CHARS) { "Query parameter value exceeds 2000 characters" }
            key to (URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8"))
        }.toList()
        if (entries.isEmpty()) return raw
        val replacementNames = entries.map { it.first }.toSet()
        val base = URL(raw)
        val retained = base.query.orEmpty().split('&').filter { part ->
            if (part.isBlank()) return@filter false
            val encodedName = part.substringBefore('=')
            val decodedName = runCatching { java.net.URLDecoder.decode(encodedName, "UTF-8") }.getOrDefault(encodedName)
            decodedName !in replacementNames
        }
        val merged = (retained + entries.map { it.second }).joinToString("&")
        val file = base.path + (if (merged.isNotEmpty()) "?$merged" else "")
        return URL(base.protocol, base.host, base.port, file).toExternalForm()
    }

    private fun parseJson(text: String): Any? {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return null
        return try {
            val tokener = JSONTokener(trimmed)
            val value = tokener.nextValue()
            // nextValue() alone accepts a valid prefix followed by arbitrary trailing text.
            // Require end-of-input after optional whitespace so jsonValid is trustworthy.
            if (tokener.nextClean() == 0.toChar()) value else null
        } catch (_: JSONException) { null }
    }

    private fun jsonPath(root: Any?, rawPath: String): Pair<Boolean, Any?> {
        var current: Any = root ?: return false to null
        val parts = rawPath.split('.').filter { it.isNotEmpty() }
        for ((index, part) in parts.withIndex()) {
            val next: Any? = when (val node = current) {
                is JSONObject -> if (node.has(part)) node.opt(part) else return false to null
                is JSONArray -> {
                    val arrayIndex = part.toIntOrNull() ?: return false to null
                    if (arrayIndex in 0 until node.length()) node.opt(arrayIndex) else return false to null
                }
                else -> return false to null
            }
            current = next ?: return false to null
            if (current === JSONObject.NULL && index < parts.lastIndex) return false to null
        }
        return true to current
    }

    private fun jsonSafe(value: Any?): Any = when (value) { null -> JSONObject.NULL; else -> value }

    private fun jsonEqual(a: Any?, b: Any?): Boolean {
        if (a is JSONObject || a is JSONArray || b is JSONObject || b is JSONArray) return a?.toString() == b?.toString()
        return a == b
    }

    private class PinnedHostSocketFactory(
        private val expectedHost: String,
        private val pinnedAddresses: List<InetAddress>,
        private val delegate: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
    ) : SSLSocketFactory() {
        private fun connectRaw(port: Int): Socket {
            var lastError: Exception? = null
            for (address in pinnedAddresses) {
                val socket = Socket()
                try { socket.connect(java.net.InetSocketAddress(address, port), 12_000); return socket }
                catch (error: Exception) { lastError = error; runCatching { socket.close() } }
            }
            throw IOException("No validated HTTPS address could be reached", lastError)
        }
        private fun pinned(host: String, port: Int): Socket {
            require(host.equals(expectedHost, true) && port == 443) { "Unexpected host or port in HTTPS connection" }
            return delegate.createSocket(connectRaw(port), expectedHost, port, true)
        }
        override fun createSocket(host: String, port: Int): Socket = pinned(host, port)
        override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = pinned(host, port)
        override fun createSocket(host: InetAddress, port: Int): Socket {
            require(port == 443 && host in pinnedAddresses) { "HTTPS attempted an unvalidated address" }
            return pinned(expectedHost, port)
        }
        override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket {
            require(port == 443 && address in pinnedAddresses) { "HTTPS attempted an unvalidated address" }
            return pinned(expectedHost, port)
        }
        override fun createSocket(socket: Socket, host: String, port: Int, autoClose: Boolean): Socket {
            require(host.equals(expectedHost, true) && port == 443) { "Unexpected HTTPS tunnel target" }
            if (!socket.isConnected) { socket.close(); return pinned(host, port) }
            val remote = socket.remoteSocketAddress as? java.net.InetSocketAddress
            require(remote?.address in pinnedAddresses) { "HTTPS socket is not connected to a validated address" }
            return delegate.createSocket(socket, expectedHost, port, autoClose)
        }
        override fun createSocket(): Socket = throw UnsupportedOperationException("Unpinned HTTPS sockets are disabled")
        override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
        override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites
    }

    companion object {
        private val HTTP_METHODS = setOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
        private val HEADER_NAME = Regex("^[a-z0-9-]{1,60}$")
        private val FORBIDDEN_REQUEST_HEADERS = setOf("host", "connection", "content-length", "transfer-encoding", "expect", "upgrade", "proxy-authorization", "proxy-connection", "cookie", "cookie2", "accept-encoding")
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
        private const val MAX_REDIRECTS = 3
        private const val MAX_REQUEST_BYTES = 1_000_000
        private const val MAX_RESPONSE_BYTES = 2_000_000
        private const val MAX_BODY_PREVIEW = 100_000
        private const val MAX_COLLECTION_ITEMS = 100
        private const val MAX_COLLECTION_URL_CHARS = 2000
        private const val MAX_COLLECTION_ID_CHARS = 64
        private const val MAX_COLLECTION_NAME_CHARS = 100
        private val COLLECTION_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        private const val MAX_QUERY_PARAMETERS = 40
        private const val MAX_PARAMETER_KEY_CHARS = 100
        private const val MAX_QUERY_VALUE_CHARS = 2000
        private const val MAX_FORM_VALUE_CHARS = 10_000
        private const val MAX_COLLECTION_BYTES = 1_000_000
        private const val MAX_COLLECTION_FILE_BYTES = 1_400_000
        private const val MAX_RECENT_RESPONSES = 10
        private const val MAX_RECENT_RESPONSE_BYTES = 2_000_000L
        private const val COLLECTION_KEY_ALIAS = "codespace_api_collection_v1"
        private const val COLLECTION_ENVELOPE_FORMAT = "codespace-api-collection-aesgcm-v1"
        private val COLLECTION_AAD = "CodeSpace Android API collection v1".toByteArray(StandardCharsets.UTF_8)
        private val SENSITIVE_RESPONSE_HEADER = Regex("(?i)(authorization|authentication-info|proxy-authenticate|set-cookie|cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|client[-_]?secret|secret|password|credential|signature|session|jwt|bearer)")
        private val SENSITIVE_QUERY_PARAMETER = Regex("(?i)(token|secret|passw|pwd|api[-_]?key|access[-_]?key|private[-_]?key|awsaccesskeyid|^key$|auth|signature|^sig$|session|^sid$|jwt|credential|bearer|oauth|^code$)")
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private const val GCM_TAG_BYTES = 128
    }
}
