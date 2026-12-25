import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { sha256Hex } from './devices.js';

export const VOICE_UPLINK_PATH = '/marshal/voice-uplink';

const MAX_VOICE_REQ_BODY_BYTES = 10 * 1024 * 1024;
const MAX_VOICE_WS_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_TICKET_OWNERS = 512;
const TICKET_OWNER_TTL_MS = 2 * 3600_000;
const WS_PING_INTERVAL_MS = 20_000;

const ALLOWED_VOICE_PATHS = new Set([
    '/marshal/voice/call',
    '/marshal/voice/ping',
    '/marshal/voice/events',
    '/marshal/voice/capabilities',
    '/marshal/voice/prepare',
    '/marshal/voice/warmup',
    '/marshal/voice/transcribe',
    '/marshal/voice/turn',
    '/marshal/voice/tts',
]);

const SAFE_RESP_HEADERS = new Set([
    'content-type',
    'cache-control',
    'content-disposition',
    'x-accel-buffering',
]);

function bearerToken(req) {
    const header = req.headers?.authorization ?? '';
    if (header.startsWith('Bearer mnd1.')) return header.slice(12).trim();
    if (header.startsWith('Bearer ')) return header.slice(7).trim();
    return '';
}

function setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Marshal-Call-Ticket, X-Marshal-Device-Id');
}

function extractTicket(req, urlObj) {
    const hdr = req?.headers?.['x-marshal-call-ticket'];
    if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
    return urlObj.searchParams.get('ticket') || '';
}

function extractDeviceId(req, urlObj) {
    const hdr = req?.headers?.['x-marshal-device-id'];
    if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
    return urlObj.searchParams.get('deviceId') || '';
}

function endSocketHttp(socket, status) {
    if (socket?.writable) {
        socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } else {
        socket?.destroy();
    }
}

export function createHubVoiceRelay({ deviceStore, logger = console } = {}) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_VOICE_WS_FRAME_BYTES });
    const nodes = new Map(); // deviceId -> { ws, inflight: Map<reqId, Inflight>, alive: boolean }
    const ticketOwners = new Map(); // ticket -> { deviceId, expiresAt }
    let disposed = false;

    const rememberTicket = (ticket, deviceId, expiresAt = Date.now() + TICKET_OWNER_TTL_MS) => {
        if (!ticket || !deviceId) return;
        const now = Date.now();
        for (const [k, v] of ticketOwners) {
            if (v.expiresAt <= now) ticketOwners.delete(k);
        }
        while (ticketOwners.size >= MAX_TICKET_OWNERS) {
            const oldest = ticketOwners.keys().next().value;
            if (!oldest) break;
            ticketOwners.delete(oldest);
        }
        ticketOwners.set(ticket, { deviceId, expiresAt });
    };

    const failNodeInflight = (entry, message = '本机语音通道连接已断开') => {
        for (const [, pending] of entry.inflight) {
            pending.cleanup();
            if (!pending.res.writableEnded) {
                if (!pending.res.headersSent) {
                    pending.res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
                    pending.res.end(JSON.stringify({ ok: false, code: 'voice-uplink-closed', message }));
                } else {
                    pending.res.end();
                }
            }
        }
        entry.inflight.clear();
    };

    const pingTimer = setInterval(() => {
        if (disposed) return;
        for (const [deviceId, entry] of nodes) {
            if (entry.ws.readyState !== WebSocket.OPEN) continue;
            if (!entry.alive) {
                try { entry.ws.terminate(); } catch { /* ignore */ }
                nodes.delete(deviceId);
                failNodeInflight(entry);
                continue;
            }
            entry.alive = false;
            try { entry.ws.ping(); } catch { /* ignore */ }
        }
    }, WS_PING_INTERVAL_MS);
    pingTimer.unref?.();

    const handleUpgrade = (req, socket, head) => {
        if (disposed) {
            socket.destroy();
            return;
        }
        let pathname = '';
        try {
            pathname = new URL(req.url ?? '', 'https://marshal.invalid').pathname;
        } catch {
            endSocketHttp(socket, '400 Bad Request');
            return;
        }
        if (pathname !== VOICE_UPLINK_PATH) {
            endSocketHttp(socket, '404 Not Found');
            return;
        }
        const token = bearerToken(req);
        const record = token ? deviceStore?.findByTokenDigest?.(sha256Hex(token)) : undefined;
        if (!record || record.revoked || record.role === 'phone') {
            endSocketHttp(socket, '401 Unauthorized');
            return;
        }
        const deviceId = record.id;

        wss.handleUpgrade(req, socket, head, ws => {
            const prev = nodes.get(deviceId);
            if (prev && prev.ws !== ws) {
                nodes.delete(deviceId);
                failNodeInflight(prev, '本机语音通道已重新握手');
                try { prev.ws.close(1000, 'replaced'); } catch { /* ignore */ }
            }
            const entry = { ws, inflight: new Map(), alive: true };
            nodes.set(deviceId, entry);

            ws.on('pong', () => { entry.alive = true; });
            ws.on('message', raw => {
                entry.alive = true;
                let msg;
                try {
                    msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
                } catch {
                    return;
                }
                if (!msg || typeof msg !== 'object') return;
                if (msg.type === 'ticket.register' && typeof msg.ticket === 'string') {
                    rememberTicket(msg.ticket, deviceId, Number(msg.expiresAt) || undefined);
                    return;
                }
                const pending = typeof msg.reqId === 'string' ? entry.inflight.get(msg.reqId) : undefined;
                if (!pending) return;

                if (msg.type === 'voice.http.head') {
                    if (pending.res.headersSent || pending.res.writableEnded) return;
                    const outHeaders = { 'cache-control': 'no-store' };
                    for (const [hk, hv] of Object.entries(msg.headers || {})) {
                        const lk = hk.toLowerCase();
                        if (SAFE_RESP_HEADERS.has(lk) && typeof hv === 'string') {
                            outHeaders[lk] = hv;
                        }
                    }
                    if (String(outHeaders['content-type'] || '').includes('text/event-stream')) {
                        outHeaders['cache-control'] = 'no-cache, no-transform';
                        outHeaders['x-accel-buffering'] = 'no';
                        outHeaders['connection'] = 'keep-alive';
                    }
                    pending.res.writeHead(Number(msg.status) || 200, outHeaders);
                } else if (msg.type === 'voice.http.chunk') {
                    if (pending.res.writableEnded || typeof msg.data !== 'string') return;
                    try {
                        pending.res.write(Buffer.from(msg.data, 'base64'));
                    } catch { /* ignore client write race */ }
                } else if (msg.type === 'voice.http.end') {
                    entry.inflight.delete(msg.reqId);
                    pending.cleanup();
                    if (!pending.res.writableEnded) {
                        if (!pending.res.headersSent) {
                            pending.res.writeHead(msg.error ? 502 : 200, { 'content-type': 'application/json; charset=utf-8' });
                            pending.res.end(msg.error ? JSON.stringify({ ok: false, message: String(msg.error) }) : '');
                        } else {
                            pending.res.end();
                        }
                    }
                }
            });

            const onDisconnect = () => {
                if (nodes.get(deviceId) === entry) {
                    nodes.delete(deviceId);
                }
                failNodeInflight(entry);
            };
            ws.on('close', onDisconnect);
            ws.on('error', () => {
                onDisconnect();
                try { ws.terminate(); } catch { /* ignore */ }
            });
        });
    };

    const resolveTargetDevice = (req, urlObj, ticket) => {
        const explicit = extractDeviceId(req, urlObj);
        if (explicit) return explicit;
        const mapped = ticket ? ticketOwners.get(ticket) : undefined;
        if (mapped && mapped.expiresAt > Date.now()) return mapped.deviceId;
        if (nodes.size === 1) return [...nodes.keys()][0];
        return '';
    };

    const handleHttp = async (req, res) => {
        setCorsHeaders(res);
        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }
        let urlObj;
        try {
            urlObj = new URL(req.url ?? '/', 'https://marshal.invalid');
        } catch {
            res.writeHead(400).end();
            return;
        }
        const pathname = urlObj.pathname;
        if (!ALLOWED_VOICE_PATHS.has(pathname)) {
            res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, code: 'not-found' }));
            return;
        }
        if (pathname === '/marshal/voice/ping') {
            const dev = resolveTargetDevice(req, urlObj, '');
            const online = dev ? Boolean(nodes.get(dev)?.ws?.readyState === WebSocket.OPEN) : nodes.size > 0;
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ ok: true, hub: true, online }));
            return;
        }

        const ticket = extractTicket(req, urlObj);
        if (!ticket || !ticket.startsWith('mcall_')) {
            const isHtmlPage = pathname === '/marshal/voice/call';
            res.writeHead(403, {
                'content-type': isHtmlPage ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
                'cache-control': 'no-store',
            });
            res.end(
                isHtmlPage
                    ? '通话链接无效或缺少票据，请在微信或飞书中发送 /call 获取最新通话链接。'
                    : JSON.stringify({ ok: false, code: 'invalid-call-ticket', message: '通话票据无效或已过期' }),
            );
            return;
        }

        const deviceId = resolveTargetDevice(req, urlObj, ticket);
        const entry = deviceId ? nodes.get(deviceId) : undefined;
        if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
            const isHtmlPage = pathname === '/marshal/voice/call';
            res.writeHead(503, {
                'content-type': isHtmlPage ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
                'cache-control': 'no-store',
            });
            res.end(
                isHtmlPage
                    ? '本机 DeepSeek Harness 当前未在线（或正在重连公网 Hub），请确认电脑端已打开后重试。'
                    : JSON.stringify({ ok: false, code: 'device-offline', message: '本机语音服务未在线，请确认电脑端 DeepSeek Harness 已启动' }),
            );
            return;
        }

        rememberTicket(ticket, deviceId);

        const chunks = [];
        let total = 0;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            for await (const chunk of req) {
                total += chunk.length;
                if (total > MAX_VOICE_REQ_BODY_BYTES) {
                    res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ ok: false, code: 'body-too-large', message: '语音数据超过 10MB 限制' }));
                    return;
                }
                chunks.push(chunk);
            }
        }
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);

        req.socket?.setTimeout?.(0);
        res.socket?.setTimeout?.(0);

        const reqId = randomUUID();
        let settled = false;
        const onClientClose = () => {
            if (settled) return;
            settled = true;
            if (entry.inflight.delete(reqId) && entry.ws.readyState === WebSocket.OPEN) {
                try {
                    entry.ws.send(JSON.stringify({ type: 'voice.http.abort', reqId }));
                } catch { /* ignore */ }
            }
        };
        req.on('aborted', onClientClose);
        res.on('close', onClientClose);

        const cleanup = () => {
            settled = true;
            req.off('aborted', onClientClose);
            res.off('close', onClientClose);
        };

        entry.inflight.set(reqId, { res, cleanup });

        const forwardedHeaders = {};
        for (const hName of ['content-type', 'accept', 'user-agent', 'x-marshal-call-ticket', 'x-marshal-device-id']) {
            const val = req.headers?.[hName];
            if (typeof val === 'string' && val) forwardedHeaders[hName] = val;
        }
        forwardedHeaders['x-marshal-call-ticket'] = ticket;
        forwardedHeaders['x-marshal-device-id'] = deviceId;

        try {
            entry.ws.send(JSON.stringify({
                type: 'voice.http.req',
                reqId,
                method: req.method || 'GET',
                url: urlObj.pathname + urlObj.search,
                headers: forwardedHeaders,
                body: bodyBuf.length > 0 ? bodyBuf.toString('base64') : '',
            }));
        } catch (err) {
            entry.inflight.delete(reqId);
            cleanup();
            logger.warn?.('[marshal-hub-voice] failed to forward voice request: ' + (err?.message || err));
            if (!res.headersSent) {
                res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, code: 'uplink-send-failed' }));
            }
        }
    };

    const dispose = () => {
        disposed = true;
        clearInterval(pingTimer);
        for (const [, entry] of nodes) {
            failNodeInflight(entry);
            try { entry.ws.close(1001, 'hub-shutdown'); } catch { /* ignore */ }
        }
        nodes.clear();
        ticketOwners.clear();
        try { wss.close(); } catch { /* ignore */ }
    };

    return {
        handleUpgrade,
        handleHttp,
        isDeviceConnected: id => Boolean(nodes.get(id)?.ws?.readyState === WebSocket.OPEN),
        dispose,
    };
}
