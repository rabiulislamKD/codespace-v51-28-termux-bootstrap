package com.codespace.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONObject

/**
 * Foreground service that runs the UWB WebSocket bridge server.
 * This service survives browser/WebView closure and maintains SAF permissions.
 */
class UWBBridgeService : Service() {

    companion object {
        const val ACTION_START = "com.codespace.android.UWB_START"
        const val ACTION_STOP = "com.codespace.android.UWB_STOP"
        const val ACTION_STATUS = "com.codespace.android.UWB_STATUS"
        const val EXTRA_WORKSPACE_URI = "workspace_uri"
        const val EXTRA_PORT = "port"

        private const val CHANNEL_ID = "uwb_bridge"
        private const val NOTIFICATION_ID = 31830
        private const val PREFS_NAME = "uwb_service"
        private const val PREFS_WORKSPACE_URI = "workspace_uri"
        private const val PREFS_PORT = "port"
    }

    private val TAG = "UWBBridgeService"
    private var webSocketServer: UWBWebSocketServer? = null
    private var messageHandler: UWBMessageHandler? = null
    private var fileOperations: UWBFileOperations? = null
    private var authManager: UWBAuthManager? = null
    private var workspaceUri: Uri? = null
    private var port = 8080
    private var notificationManager: NotificationManager? = null

    private val binder = UWBBinder()

    inner class UWBBinder : Binder() {
        fun getService(): UWBBridgeService = this@UWBBridgeService
    }

    override fun onCreate() {
        super.onCreate()
        notificationManager = getSystemService(NotificationManager::class.java)
        createNotificationChannel()
        authManager = runCatching { UWBAuthManager(this) }.getOrNull()
        Log.i(TAG, "UWB Bridge Service created")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                startBridge(intent)
                return if (webSocketServer?.isRunning() == true) START_STICKY else START_NOT_STICKY
            }
            ACTION_STOP -> {
                stopBridge()
                return START_NOT_STICKY
            }
            ACTION_STATUS -> {
                sendStatusBroadcast()
                // A status probe must not silently disable sticky recovery for a running bridge.
                return if (webSocketServer?.isRunning() == true) START_STICKY else START_NOT_STICKY
            }
            null -> {
                // START_STICKY can recreate this service with a null intent after process death.
                // Restore the previously user-selected workspace instead of remaining idle.
                val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val savedUri = prefs.getString(PREFS_WORKSPACE_URI, null)
                if (savedUri.isNullOrBlank()) {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                val restoreIntent = Intent(this, UWBBridgeService::class.java).apply {
                    action = ACTION_START
                    putExtra(EXTRA_WORKSPACE_URI, savedUri)
                    putExtra(EXTRA_PORT, prefs.getInt(PREFS_PORT, 8080))
                }
                startBridge(restoreIntent)
                return if (webSocketServer?.isRunning() == true) START_STICKY else START_NOT_STICKY
            }
        }
        // Unknown/no-op service commands must preserve recovery while the bridge is active.
        return if (webSocketServer?.isRunning() == true) START_STICKY else START_NOT_STICKY
    }

    private fun startBridge(intent: Intent) {
        if (webSocketServer?.isRunning() == true) {
            Log.w(TAG, "Bridge already running")
            return
        }
        // Discard any stale, failed-start instance before creating a fresh selector/channel.
        webSocketServer?.stop()
        webSocketServer = null
        messageHandler?.shutdown()
        messageHandler = null
        fileOperations = null

        if (!enterForeground("Starting")) {
            failBridgeStart("Foreground service could not be started")
            return
        }
        val manager = authManager
        if (manager == null) {
            failBridgeStart("Auth manager unavailable (Keystore error)")
            return
        }

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val uriString = intent.getStringExtra(EXTRA_WORKSPACE_URI) ?: prefs.getString(PREFS_WORKSPACE_URI, null)
        if (uriString.isNullOrBlank()) {
            failBridgeStart("No workspace URI provided")
            return
        }
        val requestedPort = intent.getIntExtra(EXTRA_PORT, prefs.getInt(PREFS_PORT, 8080))
        if (requestedPort !in 1..65535) {
            failBridgeStart("Invalid UWB bridge port: $requestedPort")
            return
        }

        val selectedUri = Uri.parse(uriString)
        val ops = UWBFileOperations(this, contentResolver, selectedUri)
        if (!ops.checkPermission()) {
            failBridgeStart("SAF permission not granted for workspace")
            return
        }

        val handler = UWBMessageHandler(ops, manager)
        val server = UWBWebSocketServer("0.0.0.0", requestedPort, handler)
        handler.server = server
        if (!server.start()) {
            server.stop()
            handler.shutdown()
            failBridgeStart("Could not bind UWB WebSocket server to port $requestedPort")
            return
        }

        workspaceUri = selectedUri
        port = requestedPort
        fileOperations = ops
        messageHandler = handler
        webSocketServer = server
        prefs.edit().putString(PREFS_WORKSPACE_URI, uriString).putInt(PREFS_PORT, port).apply()
        notificationManager?.notify(NOTIFICATION_ID, buildNotification("Running"))
        sendStatusBroadcast()
        Log.i(TAG, "UWB Bridge started on port $port for workspace: $workspaceUri")
    }

    private fun enterForeground(status: String): Boolean {
        return try {
            val notification = buildNotification(status)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (t: Throwable) {
            Log.e(TAG, "startForeground failed: ${t.message}", t)
            false
        }
    }

    private fun failBridgeStart(reason: String) {
        Log.e(TAG, "UWB bridge start failed: $reason")
        webSocketServer?.stop()
        webSocketServer = null
        messageHandler?.shutdown()
        messageHandler = null
        fileOperations = null
        workspaceUri = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        sendStatusBroadcast()
        stopSelf()
    }

    private fun stopBridge() {
        webSocketServer?.stop()
        webSocketServer = null
        messageHandler?.shutdown()
        messageHandler = null
        fileOperations = null
        workspaceUri = null

        stopForeground(STOP_FOREGROUND_REMOVE)
        sendStatusBroadcast()
        stopSelf()
        Log.i(TAG, "UWB Bridge stopped")
    }

    private fun sendStatusBroadcast() {
        val status = JSONObject().apply {
            put("running", webSocketServer?.isRunning() == true)
            put("port", port)
            put("workspaceUri", workspaceUri?.toString() ?: "")
        }
        sendBroadcast(
            Intent("com.codespace.android.UWB_STATUS_CHANGED")
                .setPackage(packageName)
                .putExtra("status", status.toString())
        )
    }

    // ---- Public API for MainActivity ----

    fun getDeviceToken(): String = authManager?.getDeviceToken() ?: ""

    fun getStatus(): JSONObject = JSONObject().apply {
        put("running", webSocketServer?.isRunning() == true)
        put("port", port)
        put("workspaceUri", workspaceUri?.toString() ?: "")
        put("workspaceLabel", fileOperations?.getWorkspaceLabel() ?: "")
        put("hasPermission", fileOperations?.checkPermission() ?: false)
    }

    fun createSessionToken(clientId: String): JSONObject? {
        val token = getDeviceToken()
        return if (token.isNotBlank()) authManager?.createSessionToken(clientId, token) else null
    }

    fun isRunning(): Boolean = webSocketServer?.isRunning() == true

    fun getPort(): Int = port

    fun getWorkspaceUri(): Uri? = workspaceUri

    // ---- Notification ----

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "CodeSpace UWB Bridge",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Universal Workspace Bridge - connects remote AI agents to Android files"
                setShowBadge(false)
            }
            notificationManager?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(status: String): Notification {
        val label = fileOperations?.getWorkspaceLabel() ?: "No workspace"
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("CodeSpace UWB Bridge")
            .setContentText("$status: $label")
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOnlyAlertOnce(true)
            .build()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        stopBridge()
        super.onDestroy()
        Log.i(TAG, "UWB Bridge Service destroyed")
    }
}
