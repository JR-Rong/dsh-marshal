import { request as httpRequest } from 'node:http';
import { WebSocket as DefaultWebSocket } from 'ws';

const CHUNK_SLICE_BYTES = 48 * 1024;

export function hubVoiceUplinkUrl(hubUrl) {
    if (typeof hubUrl !== 'string' || !hubUrl.trim()) return '';
    try {
        const u = new URL(hubUrl.trim());
        u.protocol = u.protocol === 'https:' ? 'wss:' : u.protocol === 'http:' ? 'ws:' : u.protocol;
        u.pathname = u.pathname.replace(/\/uplink\/?$/, '/voice-uplink');
        if (!u.pathname.endsWith('/voice-uplink')) {
            u.pathname = '/marshal/voice-uplink';
        }
        u.search = '';
        return u.toString();
    } catch {
        return '';
    }
}

export function startHubVoiceTunnel({
    hubUrl,
    token,
    deviceId,
    ca,
    getLocalPort,
    WebSocketImpl = DefaultWebSocket,
    logger = console,
    onStateChange,
} = {}) {
    const wsUrl = hubVoiceUplinkUrl(hubUrl);
    if (!wsUrl || !token || !deviceId || typeof getLocalPort !== 'function') {
        return null;
    }

    let disposed = false;
    let ws = null;
    let reconnectTimer = null;
    let backoffMs = 1000;
    let connected = false;
    const activeLocalReqs = new Map(); // reqId -> ClientRequest
    const cachedTickets = new Map(); // ticket -> expiresAt

    const setConnected = next => {
        if (connected !== next) {
            connected = next;
            onStateChange?.(connected);
        }
    };

    const sendJson = payload => {
        if (!ws || ws.readyState !== 1 /* OPEN */) return false;
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch {
            return false;
        }
    };

    const abortAllLocal = () => {
        for (const [, req] of activeLocalReqs) {
            try { req.destroy(); } catch { /* ignore */ }
        }
        activeLocalReqs.clear();
    };

    const handleProxyRequest = msg => {
        const reqId = msg?.reqId;
        if (typeof reqId !== 'string' || !reqId) return;
        const port = Number(getLocalPort?.() || 0);
        if (!port) {
            sendJson({ type: 'voice.http.end', reqId, error: '本地实时语音端口尚未就绪' });
            return;
        }

        const bodyBuf = typeof msg.body === 'string' && msg.body ? Buffer.from(msg.body, 'base64') : Buffer.alloc(0);
        const reqHeaders = {
            ...(msg.headers || {}),
            host: '127.0.0.1:' + port,
            ...(bodyBuf.length > 0 ? { 'content-length': String(bodyBuf.length) } : {}),
        };

        const localReq = httpRequest({
            hostname: '127.0.0.1',
            port,
            method: msg.method || 'GET',
            path: msg.url || '/marshal/voice/ping',
            headers: reqHeaders,
        }, localRes => {
            const safeHeaders = {};
            for (const [k, v] of Object.entries(localRes.headers || {})) {
                if (typeof v === 'string') safeHeaders[k] = v;
                else if (Array.isArray(v) && v.length > 0) safeHeaders[k] = v.join(', ');
            }
            sendJson({
                type: 'voice.http.head',
                reqId,
                status: localRes.statusCode || 200,
                headers: safeHeaders,
            });

            localRes.on('data', chunk => {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                for (let off = 0; off < buf.length; off += CHUNK_SLICE_BYTES) {
                    sendJson({
                        type: 'voice.http.chunk',
                        reqId,
                        data: buf.subarray(off, off + CHUNK_SLICE_BYTES).toString('base64'),
                    });
                }
            });

            localRes.on('end', () => {
                activeLocalReqs.delete(reqId);
                sendJson({ type: 'voice.http.end', reqId });
            });

            localRes.on('error', err => {
                activeLocalReqs.delete(reqId);
                sendJson({ type: 'voice.http.end', reqId, error: err?.message || 'local-stream-error' });
            });
        });

        activeLocalReqs.set(reqId, localReq);

        localReq.on('error', err => {
            if (activeLocalReqs.delete(reqId)) {
                sendJson({ type: 'voice.http.end', reqId, error: err?.message || 'local-connect-error' });
            }
        });

        if (bodyBuf.length > 0) localReq.write(bodyBuf);
        localReq.end();
    };

    const scheduleReconnect = () => {
        if (disposed || reconnectTimer) return;
        const delay = backoffMs;
        backoffMs = Math.min(10_000, Math.round(backoffMs * 1.8));
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, delay);
        reconnectTimer.unref?.();
    };

    const connect = () => {
        if (disposed) return;
        let sock;
        try {
            sock = new WebSocketImpl(wsUrl, {
                headers: {
                    Authorization: 'Bearer ' + token,
                    'X-Marshal-Device-Id': deviceId,
                },
                ...(ca ? { ca } : {}),
            });
        } catch (err) {
            logger.warn?.('[marshal-voice-tunnel] WebSocket init failed: ' + (err?.message || err));
            scheduleReconnect();
            return;
        }
        ws = sock;

        sock.on('open', () => {
            if (disposed || ws !== sock) {
                try { sock.close(); } catch { /* ignore */ }
                return;
            }
            backoffMs = 1000;
            setConnected(true);
            const now = Date.now();
            for (const [ticket, expiresAt] of cachedTickets) {
                if (expiresAt <= now) cachedTickets.delete(ticket);
                else sendJson({ type: 'ticket.register', ticket, expiresAt });
            }
        });

        sock.on('message', raw => {
            if (disposed || ws !== sock) return;
            let msg;
            try {
                msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
            } catch {
                return;
            }
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'voice.http.req') {
                handleProxyRequest(msg);
            } else if (msg.type === 'voice.http.abort' && typeof msg.reqId === 'string') {
                const req = activeLocalReqs.get(msg.reqId);
                if (req) {
                    activeLocalReqs.delete(msg.reqId);
                    try { req.destroy(); } catch { /* ignore */ }
                }
            }
        });

        const handleClose = () => {
            if (ws === sock) {
                ws = null;
                setConnected(false);
                abortAllLocal();
                scheduleReconnect();
            }
        };
        sock.on('close', handleClose);
        sock.on('error', () => {
            try { sock.terminate?.(); } catch { /* ignore */ }
            handleClose();
        });
    };

    connect();

    return {
        wsUrl,
        isConnected: () => connected,
        registerTicket(ticket, expiresAt) {
            if (!ticket) return;
            cachedTickets.set(ticket, expiresAt || (Date.now() + 30 * 60_000));
            sendJson({ type: 'ticket.register', ticket, expiresAt });
        },
        dispose() {
            disposed = true;
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
            abortAllLocal();
            const cur = ws;
            ws = null;
            setConnected(false);
            if (cur) {
                try { cur.close(1000, 'dispose'); } catch { /* ignore */ }
            }
        },
    };
}
