/**
 * UWB (Universal Workspace Bridge) JavaScript Connector
 * Connects to the Android UWB bridge via WebSocket for file operations.
 * This allows remote AI agents to access Android files through the UWB protocol.
 */

const UWBConnector = (function() {
    'use strict';

    let ws = null;
    let wsUrl = '';
    let sessionToken = '';
    let clientId = 'web-client-' + Math.random().toString(36).slice(2, 10);
    let requestId = 0;
    const pendingRequests = new Map();
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    const maxReconnectAttempts = 10;
    const baseReconnectDelay = 1000;
    let onMessageCallback = null;
    let onOpenCallback = null;
    let onCloseCallback = null;
    let onErrorCallback = null;
    let isConnecting = false;
    let isIntentionalClose = false;
    let connectPromise = null;
    let connectTimer = null;
    let heartbeatTimer = null;
    let sessionRefreshTimer = null;
    let heartbeatPending = false;
    const heartbeatIntervalMs = 30 * 1000;
    const sessionRefreshIntervalMs = 50 * 60 * 1000;
    const connectTimeoutMs = 20000;
    const defaultRequestTimeoutMs = 60000;
    const streamRequestTimeoutMs = 10 * 60 * 1000;
    let rejectConnect = null;

    function safeCallback(callback, ...args) {
        if (typeof callback !== 'function') return;
        try { callback(...args); } catch (error) { console.error('UWB callback failed', error); }
    }

    function generateRequestId() {
        return 'req_' + (++requestId) + '_' + Date.now();
    }

    function cleanupPending(pending) {
        if (!pending) return;
        if (pending.timer) clearTimeout(pending.timer);
        pending.timer = null;
        if (pending.signal && pending.abortHandler) {
            pending.signal.removeEventListener('abort', pending.abortHandler);
        }
        pending.abortHandler = null;
    }

    function settlePending(id, error, result) {
        const pending = pendingRequests.get(id);
        if (!pending) return false;
        pendingRequests.delete(id);
        cleanupPending(pending);
        if (error) pending.reject(error);
        else pending.resolve(result);
        return true;
    }

    function rejectAllPending(error) {
        for (const id of Array.from(pendingRequests.keys())) settlePending(id, error);
    }

    function sendMessage(message, socket = ws) {
        if (socket && socket.readyState === WebSocket.OPEN) {
            try { socket.send(JSON.stringify(message)); return true; }
            catch (error) { safeCallback(onErrorCallback, error); }
        }
        return false;
    }

    function handleResponse(message) {
        if (message.error) {
            const error = new Error(message.error.message || 'UWB Error');
            error.code = message.error.code;
            error.data = message.error.data;
            settlePending(message.id, error);
        } else {
            settlePending(message.id, null, message.result);
        }
    }

    function handleNotification(message) {
        safeCallback(onMessageCallback, message.method, message.params);
    }

    function onWebSocketMessage(event) {
        try {
            const message = JSON.parse(event.data);
            if (message.id !== undefined) handleResponse(message);
            else if (message.method) handleNotification(message);
        } catch (error) {
            console.warn('UWB: Failed to parse message', error);
        }
    }

    function finishConnect(error) {
        const reject = rejectConnect;
        rejectConnect = null;
        const resolve = connectResolve;
        connectResolve = null;
        connectPromise = null;
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        isConnecting = false;
        if (error) { if (reject) reject(error); }
        else if (resolve) resolve();
    }
    let connectResolve = null;

    function onWebSocketOpen(socket) {
        if (ws !== socket) return;
        console.log('UWB: WebSocket connected');
        reconnectAttempts = 0;
        finishConnect(null);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (sessionRefreshTimer) clearInterval(sessionRefreshTimer);
        heartbeatPending = false;
        heartbeatTimer = setInterval(() => {
            if (!heartbeatPending && ws === socket && socket.readyState === WebSocket.OPEN) {
                heartbeatPending = true;
                call('ping', { t: Date.now() }).catch(() => {}).finally(() => { heartbeatPending = false; });
            }
        }, heartbeatIntervalMs);
        sessionRefreshTimer = setInterval(() => {
            if (ws === socket && socket.readyState === WebSocket.OPEN) {
                call('auth_refresh', {}).catch(error => {
                    console.warn('UWB: Session refresh failed', error);
                    try { socket.close(4001, 'Session refresh failed'); } catch (_) {}
                });
            }
        }, sessionRefreshIntervalMs);
        safeCallback(onOpenCallback);
    }

    function onWebSocketClose(event, socket) {
        const wasCurrentSocket = ws === socket;
        if (wasCurrentSocket) ws = null;
        if (!wasCurrentSocket) return;
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        if (sessionRefreshTimer) { clearInterval(sessionRefreshTimer); sessionRefreshTimer = null; }
        heartbeatPending = false;
        console.log('UWB: WebSocket closed', event && event.code, event && event.reason);
        if (connectPromise) finishConnect(new Error('UWB WebSocket closed before connecting'));
        rejectAllPending(new Error('UWB WebSocket closed'));
        safeCallback(onCloseCallback, event);
        if (!isIntentionalClose) scheduleReconnect();
    }

    function onWebSocketError(event, socket) {
        if (ws !== socket) return;
        console.error('UWB: WebSocket error', event);
        safeCallback(onErrorCallback, event);
        if (connectPromise) {
            finishConnect(new Error('UWB WebSocket connection failed'));
            try { socket.close(); } catch (_) {}
        }
    }

    function scheduleReconnect() {
        if (isIntentionalClose || reconnectTimer || reconnectAttempts >= maxReconnectAttempts) return;
        const delay = Math.min(baseReconnectDelay * Math.pow(2, reconnectAttempts), 30000);
        reconnectAttempts++;
        console.log(`UWB: Reconnecting in ${delay}ms (attempt ${reconnectAttempts})`);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect(wsUrl, sessionToken, clientId).catch(() => {});
        }, delay);
    }

    function connect(url, token, clientIdParam) {
        if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve();
        if (connectPromise) return connectPromise;
        if (typeof WebSocket === 'undefined') return Promise.reject(new Error('WebSocket is unavailable in this environment'));

        isIntentionalClose = false;
        isConnecting = true;
        wsUrl = url;
        sessionToken = token;
        clientId = clientIdParam || clientId;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        const separator = String(url).includes('?') ? '&' : '?';
        const fullUrl = `${url}${separator}token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`;

        const pendingConnectPromise = new Promise((resolve, reject) => {
            connectResolve = resolve;
            rejectConnect = reject;
        });
        connectPromise = pendingConnectPromise;
        connectTimer = setTimeout(() => {
            const socket = ws;
            finishConnect(new Error('UWB WebSocket connection timed out'));
            if (socket) { try { socket.close(1000, 'Connection timeout'); } catch (_) {} }
            scheduleReconnect();
        }, connectTimeoutMs);
        try {
            const socket = new WebSocket(fullUrl);
            ws = socket;
            socket.binaryType = 'arraybuffer';
            socket.onopen = () => onWebSocketOpen(socket);
            socket.onmessage = onWebSocketMessage;
            socket.onclose = event => onWebSocketClose(event, socket);
            socket.onerror = event => onWebSocketError(event, socket);
        } catch (error) {
            finishConnect(error);
            scheduleReconnect();
        }
        return pendingConnectPromise;
    }

    const defaultReadChunkBytes = 60 * 1024;

    async function readFile(path, options = {}) {
        const explicitLength = Object.prototype.hasOwnProperty.call(options, 'length') &&
            Number.isFinite(Number(options.length)) && Number(options.length) >= 0;
        const requestedLength = explicitLength ? Number(options.length) : Infinity;
        if (explicitLength && requestedLength <= defaultReadChunkBytes) {
            return call('read_file', { path, ...options });
        }

        const initialOffset = Math.max(0, Number(options.offset) || 0);
        let offset = initialOffset;
        let totalBytes = 0;
        let combinedContent = '';
        let firstResult = null;
        let lastResult = null;
        while (totalBytes < requestedLength) {
            const remainingRequested = requestedLength - totalBytes;
            const chunkLength = Math.min(defaultReadChunkBytes, remainingRequested);
            const chunk = await call('read_file', {
                path, ...options, offset, length: chunkLength
            });
            if (!firstResult) firstResult = chunk;
            lastResult = chunk;
            combinedContent += chunk.content || '';
            const chunkBytes = Math.max(0, Number(chunk.size) || 0);
            totalBytes += chunkBytes;
            const nextOffset = Number.isFinite(Number(chunk.nextOffset))
                ? Number(chunk.nextOffset) : offset + chunkBytes;
            offset = nextOffset;
            if (chunk.eof === true || chunk.truncated === false) break;
            if (chunkBytes <= 0 || nextOffset <= (offset - chunkBytes)) {
                throw new Error('UWB read_file returned an empty or non-advancing chunk');
            }
        }
        const eof = lastResult?.eof === true || lastResult?.truncated === false;
        return {
            ...(firstResult || {}),
            content: combinedContent,
            size: totalBytes,
            offset: initialOffset,
            nextOffset: offset,
            eof,
            truncated: !eof
        };
    }

    function disconnect() {
        isIntentionalClose = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        if (connectPromise) finishConnect(new Error('UWB connection cancelled'));
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        if (sessionRefreshTimer) { clearInterval(sessionRefreshTimer); sessionRefreshTimer = null; }
        heartbeatPending = false;
        rejectAllPending(new Error('UWB client disconnected'));
        const socket = ws;
        ws = null;
        if (socket) {
            try { socket.close(1000, 'Client disconnect'); } catch (_) {}
        }
        isConnecting = false;
    }

    function sendStreamCancel(streamId, socket = ws) {
        if (!streamId || !socket || socket.readyState !== WebSocket.OPEN) return false;
        const message = {
            jsonrpc: '2.0',
            id: generateRequestId(),
            method: 'stream_cancel',
            params: { streamId }
        };
        return sendMessage(message, socket);
    }

    function call(method, params = {}, signal = null) {
        if (signal && signal.aborted) return Promise.reject(new Error('UWB request aborted'));
        if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('UWB WebSocket not connected'));
        const id = generateRequestId();
        const message = { jsonrpc: '2.0', id, method, params };

        return new Promise((resolve, reject) => {
            const pending = { resolve, reject, timer: null, signal, abortHandler: null };
            pendingRequests.set(id, pending);
            const timeoutMs = method === 'stream_file' ? streamRequestTimeoutMs : defaultRequestTimeoutMs;
            pending.timer = setTimeout(() => {
                if (method === 'stream_file') sendStreamCancel(id);
                settlePending(id, new Error('Request timeout'));
            }, timeoutMs);
            if (signal) {
                pending.abortHandler = () => {
                    if (method === 'stream_file') sendStreamCancel(id);
                    settlePending(id, new Error('UWB request aborted'));
                };
                signal.addEventListener('abort', pending.abortHandler, { once: true });
                if (signal.aborted) { pending.abortHandler(); return; }
            }
            if (!sendMessage(message)) settlePending(id, new Error('Failed to send message'));
        });
    }

    const api = {
        connect,
        disconnect,
        call,
        listFiles: (path, options = {}) => call('list_files', { path, ...options }),
        readFile,
        readFileChunk: (path, options = {}) => call('read_file', {
            path, length: options.length ?? defaultReadChunkBytes, ...options
        }),
        writeFile: (path, content, options = {}) => call('write_file', { path, content, ...options }),
        createFile: (path, content, options = {}) => call('create_file', { path, content, ...options }),
        createDirectory: (path, options = {}) => call('create_directory', { path, ...options }),
        renameFile: (from, to, options = {}) => call('rename_file', { from, to, ...options }),
        deleteFile: (path, options = {}) => call('delete_file', { path, ...options }),
        searchFiles: (path, pattern, options = {}) => call('search_files', { path, pattern, ...options }),
        getFileMetadata: path => call('get_file_metadata', { path }),
        streamFile: (path, options = {}, signal = null) => call('stream_file', { path, ...options }, signal),
        cancelStream: streamId => call('stream_cancel', { streamId }),
        watchChanges: (path, options = {}) => call('watch_changes', { path, ...options }),
        unwatch: watcherId => call('unwatch', { watcherId }),
        batchOperations: (operations, options = {}) => call('batch_operations', { operations, ...options }),
        authRefresh: () => call('auth_refresh'),
        authRevoke: () => call('auth_revoke'),
        getBridgeInfo: () => call('bridge_info'),
        ping: t => call('ping', { t }),
        onMessage: callback => { onMessageCallback = callback; },
        onOpen: callback => { onOpenCallback = callback; },
        onClose: callback => { onCloseCallback = callback; },
        onError: callback => { onErrorCallback = callback; },
        isConnected: () => typeof WebSocket !== 'undefined' && !!(ws && ws.readyState === WebSocket.OPEN),
        getReadyState: () => ws ? ws.readyState : (typeof WebSocket !== 'undefined' ? WebSocket.CLOSED : 3)
    };

    return api;
})();

if (typeof window !== 'undefined') window.UWBConnector = UWBConnector;

// Export for module systems
if (typeof module !== 'undefined' && module.exports) {
    module.exports = UWBConnector;
}