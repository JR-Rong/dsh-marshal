import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_CALL_HTTP_PORT = 51088;
export const DEFAULT_CALL_HTTPS_PORT = 51089;

const VIRTUAL_IFACE_RE = /^(lo|utun|tun|tap|bridge|vmnet|vboxnet|docker|veth|awdl|llw|anpi|ap|gif|stf|XHC)/i;

const ALLOWED_VOICE_PATHS = new Set([
    '/marshal/voice/call',
    '/marshal/voice/events',
    '/marshal/voice/capabilities',
    '/marshal/voice/prepare',
    '/marshal/voice/warmup',
    '/marshal/voice/transcribe',
    '/marshal/voice/turn',
    '/marshal/voice/tts',
]);

export function detectLanIps() {
    const preferred = [];
    const secondary = [];
    try {
        const nets = networkInterfaces();
        for (const [iface, list] of Object.entries(nets || {})) {
            const isVirtual = VIRTUAL_IFACE_RE.test(iface);
            for (const item of list || []) {
                if (!item || item.family !== 'IPv4' || item.internal) continue;
                const addr = String(item.address || '').trim();
                if (!addr || addr.startsWith('169.254.') || addr.startsWith('198.18.') || addr.startsWith('198.19.')) {
                    continue;
                }
                if (isVirtual) continue;
                if (/^(en0|en1|eth0|wlan0)$/i.test(iface)) preferred.push(addr);
                else secondary.push(addr);
            }
        }
    } catch { /* ignore */ }
    return [...new Set([...preferred, ...secondary])];
}

export function detectLanIp() {
    return detectLanIps()[0] || '';
}

function findOpenssl() {
    for (const candidate of ['/usr/bin/openssl', '/opt/homebrew/bin/openssl', '/usr/local/bin/openssl', 'openssl']) {
        if (candidate === 'openssl' || existsSync(candidate)) return candidate;
    }
    return null;
}

export function ensureCallTlsMaterial({ tlsDir, lanIps = [] } = {}) {
    if (!tlsDir) return null;
    const openssl = findOpenssl();
    if (!openssl) return null;

    try {
        mkdirSync(tlsDir, { recursive: true });
        const caCertPath = join(tlsDir, 'call-ca.pem');
        const caKeyPath = join(tlsDir, 'call-ca-key.pem');
        const serverCertPath = join(tlsDir, 'server-cert.pem');
        const serverKeyPath = join(tlsDir, 'server-key.pem');
        const csrPath = join(tlsDir, 'server.csr');
        const extPath = join(tlsDir, 'server-ext.cnf');
        const sanMetaPath = join(tlsDir, 'san.json');

        // Reuse existing Marshal local CA if present on this host so previously trusted phones need zero extra setup
        if (!existsSync(caCertPath) || !existsSync(caKeyPath)) {
            const legacyDir = join(homedir(), '.dsh-marshal', 'install-20261031');
            const legacyCa = join(legacyDir, 'hub-ca.pem');
            const legacyKey = join(legacyDir, 'ca-key.pem');
            if (existsSync(legacyCa) && existsSync(legacyKey)) {
                copyFileSync(legacyCa, caCertPath);
                copyFileSync(legacyKey, caKeyPath);
                try { chmodSync(caKeyPath, 0o600); } catch { /* ignore */ }
            } else {
                execFileSync(openssl, [
                    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                    '-keyout', caKeyPath,
                    '-out', caCertPath,
                    '-days', '3650',
                    '-sha256',
                    '-subj', '/CN=DSH Marshal Local Voice CA/O=DeepSeek Marshal',
                ], { stdio: 'ignore', timeout: 10_000 });
                try { chmodSync(caKeyPath, 0o600); } catch { /* ignore */ }
            }
        }

        const uniqueIps = [...new Set(['127.0.0.1', ...lanIps.filter(Boolean)])].sort();
        const wantedSans = ['DNS:localhost', ...uniqueIps.map(ip => 'IP:' + ip)];
        const wantedKey = JSON.stringify(wantedSans);

        let needsLeaf = !existsSync(serverCertPath) || !existsSync(serverKeyPath);
        if (!needsLeaf && existsSync(sanMetaPath)) {
            try {
                const prev = JSON.parse(readFileSync(sanMetaPath, 'utf8'));
                if (JSON.stringify(prev?.sans) !== wantedKey || (prev?.createdAt && Date.now() - prev.createdAt > 300 * 86400_000)) {
                    needsLeaf = true;
                }
            } catch {
                needsLeaf = true;
            }
        } else {
            needsLeaf = true;
        }

        if (needsLeaf) {
            const cn = lanIps[0] || 'localhost';
            execFileSync(openssl, [
                'req', '-new', '-newkey', 'rsa:2048', '-nodes',
                '-keyout', serverKeyPath,
                '-out', csrPath,
                '-subj', '/CN=' + cn + '/O=DeepSeek Marshal Voice',
            ], { stdio: 'ignore', timeout: 10_000 });

            const extContent = [
                'basicConstraints = CA:FALSE',
                'keyUsage = digitalSignature, keyEncipherment',
                'extendedKeyUsage = serverAuth',
                'subjectAltName = ' + wantedSans.join(','),
            ].join('\n') + '\n';
            writeFileSync(extPath, extContent, { mode: 0o600 });

            // Apple iOS requires TLS leaf validity <= 825 days (397 days is universally accepted)
            execFileSync(openssl, [
                'x509', '-req',
                '-in', csrPath,
                '-CA', caCertPath,
                '-CAkey', caKeyPath,
                '-CAcreateserial',
                '-out', serverCertPath,
                '-days', '397',
                '-sha256',
                '-extfile', extPath,
            ], { stdio: 'ignore', timeout: 10_000 });

            try { chmodSync(serverKeyPath, 0o600); } catch { /* ignore */ }
            writeFileSync(sanMetaPath, JSON.stringify({ sans: wantedSans, createdAt: Date.now() }, null, 2));
        }

        return {
            caCert: readFileSync(caCertPath),
            cert: readFileSync(serverCertPath),
            key: readFileSync(serverKeyPath),
        };
    } catch {
        return null;
    }
}

function setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Marshal-Call-Ticket, X-Marshal-Device-Id');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function extractTicket(req) {
    const hdr = req?.headers?.['x-marshal-call-ticket'];
    if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
    try {
        return new URL(req?.url || '/', 'http://marshal.local').searchParams.get('ticket') || '';
    } catch {
        return '';
    }
}

function listenWithFallback(server, preferredPort, host = '0.0.0.0') {
    return new Promise((resolve, reject) => {
        const tryListen = (port, allowFallback) => {
            const onError = err => {
                server.off('listening', onListening);
                if (allowFallback && port !== 0 && (err?.code === 'EADDRINUSE' || err?.code === 'EACCES')) {
                    tryListen(0, false);
                    return;
                }
                reject(err);
            };
            const onListening = () => {
                server.off('error', onError);
                const addr = server.address();
                resolve(typeof addr === 'object' && addr ? addr.port : port);
            };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(port, host);
        };
        tryListen(preferredPort, true);
    });
}

/**
 * Dedicated 0.0.0.0 HTTP + HTTPS Call Bridge Server.
 * Exposes ONLY ticket-authenticated /marshal/voice/* call routes to LAN/mobile devices
 * while keeping DSH's main IDE server safely bound to 127.0.0.1.
 */
export async function createVoiceCallServer({
    routes = [],
    verifyCallTicket,
    tlsDir,
    httpPort = DEFAULT_CALL_HTTP_PORT,
    httpsPort = DEFAULT_CALL_HTTPS_PORT,
    host = '0.0.0.0',
    enableHttps = true,
    logger = console,
} = {}) {
    const routeMap = new Map();
    for (const r of routes) {
        if (r?.path && typeof r?.handler === 'function' && ALLOWED_VOICE_PATHS.has(r.path)) {
            const key = r.method ? (r.method.toUpperCase() + ' ' + r.path) : r.path;
            routeMap.set(key, r.handler);
        }
    }

    const lanIps = detectLanIps();
    const tlsMaterial = enableHttps ? ensureCallTlsMaterial({ tlsDir, lanIps }) : null;
    const sockets = new Set();

    const handleRequest = async (req, res) => {
        setCorsHeaders(res);
        const method = String(req.method || 'GET').toUpperCase();
        let pathname = '/';
        try {
            pathname = new URL(req.url || '/', 'http://marshal.local').pathname;
        } catch { /* ignore */ }

        if (method === 'OPTIONS' && pathname.startsWith('/marshal/voice/')) {
            res.writeHead(204);
            res.end();
            return;
        }

        if (method === 'GET' && pathname === '/marshal/voice/ping') {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ ok: true, local: true }));
            return;
        }

        if (method === 'GET' && (pathname === '/marshal/voice/ca.cer' || pathname === '/marshal/voice/ca.pem')) {
            const ticket = extractTicket(req);
            const verified = typeof verifyCallTicket === 'function' ? verifyCallTicket(ticket) : null;
            if (!verified || !tlsMaterial?.caCert) {
                res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('通话凭证无效或未启用本地证书。');
                return;
            }
            res.writeHead(200, {
                'content-type': 'application/x-x509-ca-cert',
                'content-disposition': 'inline; filename="dsh-marshal-voice-ca.cer"',
                'cache-control': 'no-store',
            });
            res.end(tlsMaterial.caCert);
            return;
        }

        if (!ALLOWED_VOICE_PATHS.has(pathname)) {
            res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, code: 'not-found' }));
            return;
        }

        const ticket = extractTicket(req);
        const verified = typeof verifyCallTicket === 'function' ? verifyCallTicket(ticket) : null;
        if (!verified) {
            if (pathname === '/marshal/voice/call') {
                res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('通话链接无效或已过期，请在微信或飞书中重新发送 /call（或“打个电话”）获取最新通话链接。');
            } else {
                res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, code: 'invalid-call-ticket' }));
            }
            return;
        }

        const handler = routeMap.get(method + ' ' + pathname) || routeMap.get(pathname);
        if (!handler) {
            res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, code: 'route-not-mounted' }));
            return;
        }

        try {
            await handler(req, res);
        } catch (err) {
            if (!res.headersSent) {
                res.writeHead(err?.status || 500, { 'content-type': 'application/json; charset=utf-8' });
            }
            if (!res.writableEnded) {
                res.end(JSON.stringify({ ok: false, code: err?.code || 'internal-error', message: err?.message || 'Internal error' }));
            }
        }
    };

    const trackSockets = srv => {
        srv.on('connection', sock => {
            sockets.add(sock);
            sock.on('close', () => sockets.delete(sock));
        });
        srv.unref?.();
    };

    const httpServer = createHttpServer((req, res) => { void handleRequest(req, res); });
    trackSockets(httpServer);
    const boundHttpPort = await listenWithFallback(httpServer, httpPort, host);

    let httpsServer = null;
    let boundHttpsPort = 0;
    if (tlsMaterial?.cert && tlsMaterial?.key) {
        try {
            httpsServer = createHttpsServer({ key: tlsMaterial.key, cert: tlsMaterial.cert }, (req, res) => {
                void handleRequest(req, res);
            });
            trackSockets(httpsServer);
            boundHttpsPort = await listenWithFallback(httpsServer, httpsPort, host);
        } catch (err) {
            logger.warn?.('[marshal-call-server] HTTPS listener unavailable: ' + (err?.message || err));
            httpsServer = null;
            boundHttpsPort = 0;
        }
    }

    const getEndpoints = () => {
        const lan = detectLanIp();
        const ip = lan || '127.0.0.1';
        return {
            lanIp: lan,
            httpPort: boundHttpPort,
            httpsPort: boundHttpsPort,
            httpBaseUrl: 'http://' + ip + ':' + boundHttpPort,
            httpsBaseUrl: boundHttpsPort ? ('https://' + ip + ':' + boundHttpsPort) : '',
            localHttpBaseUrl: 'http://127.0.0.1:' + boundHttpPort,
            hasCaCert: Boolean(tlsMaterial?.caCert),
        };
    };

    const close = () => {
        for (const sock of sockets) {
            try { sock.destroy(); } catch { /* ignore */ }
        }
        sockets.clear();
        try { httpServer.close(); } catch { /* ignore */ }
        try { httpsServer?.close(); } catch { /* ignore */ }
    };

    return {
        httpPort: boundHttpPort,
        httpsPort: boundHttpsPort,
        getEndpoints,
        close,
    };
}
