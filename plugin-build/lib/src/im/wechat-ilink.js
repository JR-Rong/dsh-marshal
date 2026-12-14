import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { renderSVG } from 'uqr';
import { isOpusRawV1Buffer, isSilkBuffer, WECHAT_SILK_SAMPLE_RATE } from './audio-codec.js';

export const FIXED_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';
export const APP_ID = 'bot';
export const DEFAULT_CHANNEL_VERSION = '2.4.10';
export const DEFAULT_BOT_TYPE = '3';
export const DEFAULT_BOT_AGENT = 'dsh-marshal/0.2.0';
export const STALE_TOKEN_ERRCODE = -14;
export const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

export const UploadMediaType = Object.freeze({
    IMAGE: 1,
    VIDEO: 2,
    FILE: 3,
    VOICE: 4,
});

export const MessageType = Object.freeze({
    NONE: 0,
    USER: 1,
    BOT: 2,
});

export const MessageItemType = Object.freeze({
    NONE: 0,
    TEXT: 1,
    IMAGE: 2,
    VOICE: 3,
    FILE: 4,
    VIDEO: 5,
});

export const MessageState = Object.freeze({
    NEW: 0,
    GENERATING: 1,
    FINISH: 2,
});

export function clientVersionOf(version = DEFAULT_CHANNEL_VERSION) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(version).trim());
    if (!match) throw new Error('invalid iLink channel version: ' + version);
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!parts.every(p => p >= 0 && p <= 0xff)) throw new Error('invalid iLink channel version: ' + version);
    return String(((parts[0] << 16) | (parts[1] << 8) | parts[2]) >>> 0);
}

export function resolveIlinkVersion(env = process.env) {
    const raw = String(env?.DSH_WECHAT_ILINK_VERSION || '').trim();
    try {
        if (raw) return { channelVersion: raw, clientVersion: clientVersionOf(raw) };
    } catch { /* fallback */ }
    return { channelVersion: DEFAULT_CHANNEL_VERSION, clientVersion: clientVersionOf(DEFAULT_CHANNEL_VERSION) };
}

export function parseWireJson(raw) {
    const text = String(raw ?? '');
    if (!text.trim()) {
        throw new Error('微信 iLink 返回了空响应体（HTTP 200 但服务端未返回 JSON）');
    }
    const rewritten = text.replace(/"(message_id|msg_id|svr_id)"\s*:\s*(-?\d{6,})/g, '"$1":"$2"');
    return JSON.parse(rewritten);
}

export function encryptAesEcb(plaintext, key) {
    if (!Buffer.isBuffer(key) || key.length !== 16) throw new Error('AES-128 requires 16-byte key');
    const cipher = createCipheriv('aes-128-ecb', key, null);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

export function decryptAesEcb(ciphertext, key) {
    if (!Buffer.isBuffer(key) || key.length !== 16) throw new Error('AES-128 requires 16-byte key');
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function aesEcbPaddedSize(plaintextSize) {
    return Math.ceil((plaintextSize + 1) / 16) * 16;
}

export function aesKeyToHex(key) {
    return key.toString('hex');
}

/** Outbound CDNMedia.aes_key must encode the 32-char hex string (44 base64 chars), NOT raw 16 bytes. */
export function aesKeyToBase64(key) {
    return Buffer.from(key.toString('hex'), 'utf8').toString('base64');
}

export function parseAesKey(value, label = 'media') {
    const trimmed = String(value || '').trim();
    if (!trimmed) throw new Error(label + ': 缺少 AES key');
    if (/^[0-9a-fA-F]{32}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 16) return decoded;
    if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) {
        return Buffer.from(decoded.toString('ascii'), 'hex');
    }
    throw new Error(label + ': 非法 AES key 长度 ' + decoded.length);
}

function randomWechatUin() {
    return Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

export function buildIlinkHeaders({ token, env = process.env } = {}) {
    const headers = {
        'Content-Type': 'application/json',
        'iLink-App-Id': APP_ID,
        'iLink-App-ClientVersion': resolveIlinkVersion(env).clientVersion,
        'X-WECHAT-UIN': randomWechatUin(),
    };
    const t = typeof token === 'string' ? token.trim() : '';
    if (t) {
        headers.AuthorizationType = 'ilink_bot_token';
        headers.Authorization = 'Bearer ' + t;
    }
    return headers;
}

function baseInfo(env = process.env) {
    return {
        channel_version: resolveIlinkVersion(env).channelVersion,
        bot_agent: DEFAULT_BOT_AGENT,
    };
}

function combineSignals(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    if (a.aborted || b.aborted) { ctrl.abort(); return ctrl.signal; }
    a.addEventListener('abort', abort, { once: true });
    b.addEventListener('abort', abort, { once: true });
    return ctrl.signal;
}

function sleep(ms, signal) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
        const t = setTimeout(resolve, ms);
        t.unref?.();
        signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
}

function formatCodeLabel(rawLabel) {
    const clean = String(rawLabel || '').trim();
    if (!clean) return '';
    if (clean.startsWith('`') && clean.endsWith('`')) return clean;
    return '`' + clean.replace(/`+/g, '') + '`';
}

/**
 * Sanitize outbound Markdown for WeChat ClawBot AI bubbles:
 * - Convert local/non-HTTP links ([a.js](file:///...), [a.js](<plugin-build/...>)) to `a.js`
 *   so WeChat iLink's link sanitizer never rejects the message with「请稍后再试。」;
 * - Unwrap CommonMark angle-bracket HTTP(S) destinations ([title](<https://...>)) -> [title](https://...);
 * - Strip unsupported Markdown image embeds (![alt](...));
 * - Downgrade H5/H6 headings and CJK single-asterisk italics per official openclaw-weixin filter;
 * - Keep fenced code blocks verbatim.
 */
export function sanitizeWechatOutboundText(input) {
    const raw = String(input ?? '');
    if (!raw.trim()) return '';
    const lines = raw.split('\n');
    const outLines = [];
    let inFence = false;

    for (const line of lines) {
        if (/^\s*```/.test(line)) {
            inFence = !inFence;
            outLines.push(line);
            continue;
        }
        if (inFence) {
            outLines.push(line);
            continue;
        }
        let s = line;
        // H5 / H6 -> H4
        s = s.replace(/^(#{5,6})\s+/, '#### ');
        // Markdown images ![alt](<target>) or ![alt](target)
        s = s.replace(/!\[([^\]]*)\]\(\s*(?:<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_m, alt) => {
            const cleanAlt = String(alt || '').trim();
            return cleanAlt ? ('[图片: ' + cleanAlt + ']') : '';
        });
        // Markdown links [label](<target>) or [label](target)
        s = s.replace(/\[([^\]\n]+)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))\s*\)/g, (_m, label, angled, plain) => {
            const target = String(angled || plain || '').trim();
            if (/^https?:\/\//i.test(target)) {
                return '[' + label + '](' + target + ')';
            }
            return formatCodeLabel(label);
        });
        // Bare <file:///...> or <conversation://...> URIs
        s = s.replace(/<(?:file|conversation|sidecar):\/\/([^>\s]+)>/gi, (_m, rest) => {
            const seg = decodeURIComponent(String(rest || '').split(/[?#]/)[0]).split('/').filter(Boolean).pop() || rest;
            return formatCodeLabel(seg);
        });
        // Bare file:///... URIs outside parentheses
        s = s.replace(/\bfile:\/\/\/[^\s)\]>]+/gi, (m) => {
            try {
                const seg = decodeURIComponent(m.split(/[?#]/)[0]).split('/').filter(Boolean).pop();
                return seg ? formatCodeLabel(seg) : '';
            } catch {
                return '';
            }
        });
        // Strip single-asterisk / triple-asterisk italics wrapping CJK (preserve **bold**)
        s = s.replace(/\*\*\*([^\n*]*?[\u4e00-\u9fff][^\n*]*?)\*\*\*/g, '**$1**');
        s = s.replace(/(?<!\*)\*([^\s*\n][^*\n]*?[\u4e00-\u9fff][^*\n]*?)\*(?!\*)/g, '$1');
        outLines.push(s);
    }
    return outLines.join('\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

export function splitWechatText(text, maxChars = 3200) {
    const clean = sanitizeWechatOutboundText(text);
    if (!clean) return [];
    if (clean.length <= maxChars) return [clean];
    const parts = [];
    let rest = clean;
    while (rest.length > maxChars) {
        let cut = rest.lastIndexOf('\n\n', maxChars);
        if (cut < maxChars * 0.4) cut = rest.lastIndexOf('\n', maxChars);
        if (cut < maxChars * 0.4) cut = maxChars;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
}

export function createWechatIlinkService({
    fetchImpl = globalThis.fetch,
    defaultBaseUrl = FIXED_BASE_URL,
    cdnBaseUrl = CDN_BASE_URL,
    onMessage,
    onSyncCursor,
    onContextToken,
    onAccountConfirmed,
    onStatusChange,
    logger = console,
} = {}) {
    let activeAbort = null;
    let currentAccount = null;
    let syncBuf = '';
    let loginAbort = null;
    let verifyCodeResolver = null;

    let runtimeStatus = {
        state: 'disconnected', // 'disconnected' | 'connecting' | 'online' | 'paused' | 'error'
        accountId: '',
        userId: '',
        baseUrl: '',
        lastPollAt: 0,
        lastMessageAt: 0,
        error: '',
    };

    let loginState = {
        phase: 'idle', // 'idle' | 'qr' | 'scanned' | 'verifycode' | 'confirmed' | 'error'
        qrUrl: '',
        qrSvg: '',
        qrcode: '',
        message: '',
        updatedAt: 0,
    };

    // Remember peer -> { contextToken, typingTicket, updatedAt, fromLiveInbound } for replies & proactive sends
    const peerContexts = new Map();
    const peerSendQueues = new Map();
    const seenMessageIds = new Set();

    const setStatus = patch => {
        runtimeStatus = { ...runtimeStatus, ...patch };
        onStatusChange?.(getStatus());
    };

    const setLogin = patch => {
        loginState = { ...loginState, ...patch, updatedAt: Date.now() };
        onStatusChange?.(getStatus());
    };

    const apiCall = async ({ baseUrl = defaultBaseUrl, endpoint, method = 'POST', body, token, timeoutMs = 15_000, signal }) => {
        const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
        const url = new URL(endpoint, base).toString();
        const timerCtrl = timeoutMs ? new AbortController() : null;
        const timer = timerCtrl ? setTimeout(() => timerCtrl.abort(), timeoutMs) : null;
        timer?.unref?.();
        const combined = combineSignals(timerCtrl?.signal, signal);
        try {
            const res = await fetchImpl(url, {
                method,
                headers: buildIlinkHeaders({ token }),
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
                ...(combined ? { signal: combined } : {}),
            });
            const raw = await res.text();
            if (!res.ok) throw new Error(`微信 iLink HTTP ${res.status}: ${raw.slice(0, 200)}`);
            return parseWireJson(raw);
        } finally {
            if (timer) clearTimeout(timer);
        }
    };

    const assertSendAccepted = resp => {
        const code = resp?.errcode ?? resp?.ret;
        if (code === undefined || code === 0) return;
        const detail = `errcode=${code} errmsg=${resp?.errmsg ?? ''}`;
        if (code === STALE_TOKEN_ERRCODE) {
            throw Object.assign(new Error('微信会话上下文已过期，请先在微信里给丞相发一条消息激活窗口。' + detail), { errcode: code });
        }
        throw Object.assign(new Error('微信拒绝发送：' + detail), { errcode: code });
    };

    const buildDownloadUrl = reference => {
        const full = reference?.full_url?.trim();
        if (full) return full;
        const param = reference?.encrypt_query_param?.trim();
        if (!param) throw new Error('微信媒体缺少下载参数');
        return `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(param)}`;
    };

    const fetchAndDecryptMedia = async (reference, key, label, signal) => {
        const url = buildDownloadUrl(reference);
        let lastErr;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            const res = await fetchImpl(url, signal ? { signal } : undefined);
            if (res.ok) {
                const cipher = Buffer.from(await res.arrayBuffer());
                return decryptAesEcb(cipher, key);
            }
            lastErr = new Error(`${label} CDN 下载 HTTP ${res.status}`);
            if (res.status >= 400 && res.status < 500 && res.status !== 404) throw lastErr;
            await sleep(400 * attempt, signal);
        }
        throw lastErr || new Error(label + ' CDN 下载失败');
    };

    const detectImageFormat = (buf) => {
        if (Buffer.isBuffer(buf) && buf.length >= 12) {
            if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
                return { ext: 'png', mime: 'image/png' };
            }
            if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
                return { ext: 'jpg', mime: 'image/jpeg' };
            }
            if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
                return { ext: 'gif', mime: 'image/gif' };
            }
            if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
                return { ext: 'webp', mime: 'image/webp' };
            }
        }
        return { ext: 'jpg', mime: 'image/jpeg' };
    };

    const downloadInboundItemMedia = async (item, signal) => {
        if (item.type === MessageItemType.IMAGE && item.image_item) {
            const img = item.image_item;
            const ref = img.media;
            if ((!ref?.full_url && !ref?.encrypt_query_param) || (!img.aeskey && !ref?.aes_key)) return null;
            const key = img.aeskey ? Buffer.from(img.aeskey, 'hex') : parseAesKey(ref.aes_key, '图片');
            const data = await fetchAndDecryptMedia(ref, key, '图片', signal);
            const fmt = detectImageFormat(data);
            return { kind: 'image', data, fileName: `wechat-${Date.now()}.${fmt.ext}`, mime: fmt.mime };
        }
        if (item.type === MessageItemType.FILE && item.file_item) {
            const f = item.file_item;
            const ref = f.media;
            if ((!ref?.full_url && !ref?.encrypt_query_param) || !ref?.aes_key) return null;
            const key = parseAesKey(ref.aes_key, '文件');
            const data = await fetchAndDecryptMedia(ref, key, '文件', signal);
            return { kind: 'file', data, fileName: f.file_name || `file-${Date.now()}.bin`, mime: 'application/octet-stream' };
        }
        if (item.type === MessageItemType.VOICE && item.voice_item) {
            const v = item.voice_item;
            const ref = v.media;
            let data = null;
            if ((ref?.full_url || ref?.encrypt_query_param) && ref?.aes_key) {
                try {
                    const key = parseAesKey(ref.aes_key, '语音');
                    data = await fetchAndDecryptMedia(ref, key, '语音', signal);
                } catch { /* keep server transcript if raw media fails */ }
            }
            return {
                kind: 'voice',
                data,
                transcript: typeof v.text === 'string' ? v.text.trim() : '',
                encodeType: v.encode_type,
                fileName: `voice-${Date.now()}.${isOpusRawV1Buffer(data) ? 'opus' : v.encode_type === 7 ? 'mp3' : v.encode_type === 5 ? 'amr' : 'silk'}`,
            };
        }
        if (item.type === MessageItemType.VIDEO && item.video_item) {
            const vid = item.video_item;
            const ref = vid.media;
            if ((!ref?.full_url && !ref?.encrypt_query_param) || !ref?.aes_key) return null;
            const key = parseAesKey(ref.aes_key, '视频');
            const data = await fetchAndDecryptMedia(ref, key, '视频', signal);
            return { kind: 'file', data, fileName: `video-${Date.now()}.mp4`, mime: 'video/mp4' };
        }
        return null;
    };

    const uploadMediaToCdn = async ({ toUserId, data, fileName, mediaType, signal }) => {
        if (!currentAccount?.token) throw new Error('微信通道未登录');
        if (!Buffer.isBuffer(data) || data.length === 0) throw new Error('不能发送空文件');
        if (data.length > MAX_MEDIA_BYTES) throw new Error('文件超过 100MB 限制');

        const rawSize = data.length;
        const rawMd5 = createHash('md5').update(data).digest('hex');
        const ciphertextSize = aesEcbPaddedSize(rawSize);
        const fileKey = randomBytes(16).toString('hex');
        const aesKey = randomBytes(16);

        const slot = await apiCall({
            baseUrl: currentAccount.baseUrl || defaultBaseUrl,
            endpoint: 'ilink/bot/getuploadurl',
            token: currentAccount.token,
            signal,
            body: {
                filekey: fileKey,
                media_type: mediaType,
                to_user_id: toUserId,
                rawsize: rawSize,
                rawfilemd5: rawMd5,
                filesize: ciphertextSize,
                no_need_thumb: true,
                aeskey: aesKeyToHex(aesKey),
                base_info: baseInfo(),
            },
        });
        assertSendAccepted(slot);

        const uploadUrl = slot?.upload_full_url?.trim()
            || (slot?.upload_param?.trim()
                ? `${cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(slot.upload_param.trim())}&filekey=${encodeURIComponent(fileKey)}`
                : '');
        if (!uploadUrl) throw new Error('微信未返回 CDN 上传地址');

        const ciphertext = encryptAesEcb(data, aesKey);
        const uploadRes = await fetchImpl(uploadUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: new Uint8Array(ciphertext),
            ...(signal ? { signal } : {}),
        });
        if (!uploadRes.ok) {
            const errMsg = uploadRes.headers.get('x-error-message') || await uploadRes.text();
            throw new Error(`微信 CDN 上传失败 HTTP ${uploadRes.status}: ${errMsg.slice(0, 160)}`);
        }
        const downloadParam = uploadRes.headers.get('x-encrypted-param');
        if (!downloadParam) throw new Error('微信 CDN 未返回 x-encrypted-param');

        return {
            media: {
                encrypt_query_param: downloadParam,
                aes_key: aesKeyToBase64(aesKey),
                encrypt_type: 1,
            },
            size: rawSize,
            ciphertextSize,
            fileName,
        };
    };

    const postSendMessageOnce = async ({ recipient, item, ctxToken, runId, signal }) => {
        if (!currentAccount?.token) throw new Error('微信通道未绑定');
        const clientId = 'dsh-marshal-wx-' + randomUUID();
        const resp = await apiCall({
            baseUrl: currentAccount.baseUrl || defaultBaseUrl,
            endpoint: 'ilink/bot/sendmessage',
            token: currentAccount.token,
            signal,
            body: {
                msg: {
                    from_user_id: '',
                    to_user_id: recipient,
                    client_id: clientId,
                    message_type: MessageType.BOT,
                    message_state: MessageState.FINISH,
                    item_list: [item],
                    ...(ctxToken ? { context_token: ctxToken } : {}),
                    ...(runId ? { run_id: runId } : {}),
                },
                base_info: baseInfo(),
            },
        });
        assertSendAccepted(resp);
        return { clientId, messageId: resp?.message_id, to: recipient };
    };

    const sendRawItem = async ({ to, item, contextToken, runId, signal }) => {
        if (!currentAccount?.token) throw new Error('微信通道未绑定');
        const recipient = to || currentAccount.userId || [...peerContexts.keys()][0];
        if (!recipient) throw new Error('尚无微信对话目标，请先用手机微信给机器人发一条消息');

        const prevSend = peerSendQueues.get(recipient) || Promise.resolve();
        let releaseSend;
        const sendGate = new Promise(r => { releaseSend = r; });
        peerSendQueues.set(recipient, prevSend.then(() => sendGate, () => sendGate));

        await prevSend.catch(() => {});
        try {
            const peerState = peerContexts.get(recipient);
            const liveToken = peerState?.fromLiveInbound ? peerState.contextToken : undefined;
            const primaryToken = liveToken || contextToken || peerState?.contextToken;
            const alternateToken = (contextToken && contextToken !== primaryToken)
                ? contextToken
                : (peerState?.contextToken && peerState.contextToken !== primaryToken ? peerState.contextToken : undefined);
            try {
                return await postSendMessageOnce({ recipient, item, ctxToken: primaryToken, runId, signal });
            } catch (err) {
                if (alternateToken && (err?.errcode === -2 || err?.errcode === STALE_TOKEN_ERRCODE)) {
                    return await postSendMessageOnce({ recipient, item, ctxToken: alternateToken, runId, signal });
                }
                throw err;
            }
        } finally {
            releaseSend();
        }
    };

    const sendText = async ({ to, text, contextToken, runId, signal }) => {
        const chunks = splitWechatText(text);
        let last = null;
        for (const chunk of chunks) {
            last = await sendRawItem({
                to,
                contextToken,
                runId,
                signal,
                item: { type: MessageItemType.TEXT, text_item: { text: chunk } },
            });
        }
        return last;
    };

    const sendImage = async ({ to, data, fileName = 'image.png', contextToken, runId, signal }) => {
        const recipient = to || currentAccount?.userId || [...peerContexts.keys()][0];
        if (!recipient) throw new Error('尚无微信收件人');
        const uploaded = await uploadMediaToCdn({
            toUserId: recipient,
            data,
            fileName,
            mediaType: UploadMediaType.IMAGE,
            signal,
        });
        return await sendRawItem({
            to: recipient,
            contextToken,
            runId,
            signal,
            item: {
                type: MessageItemType.IMAGE,
                image_item: { media: uploaded.media, mid_size: uploaded.ciphertextSize },
            },
        });
    };

    const sendFile = async ({ to, data, fileName = 'file.bin', contextToken, runId, signal }) => {
        const recipient = to || currentAccount?.userId || [...peerContexts.keys()][0];
        if (!recipient) throw new Error('尚无微信收件人');
        const uploaded = await uploadMediaToCdn({
            toUserId: recipient,
            data,
            fileName,
            mediaType: UploadMediaType.FILE,
            signal,
        });
        return await sendRawItem({
            to: recipient,
            contextToken,
            runId,
            signal,
            item: {
                type: MessageItemType.FILE,
                file_item: { media: uploaded.media, file_name: fileName, len: String(uploaded.size) },
            },
        });
    };

    const sendVoice = async ({
        to,
        silkData = null,
        durationMs = 2000,
        sampleRate = WECHAT_SILK_SAMPLE_RATE,
        bitsPerSample = 16,
        text = '',
        fallbackData = null,
        fallbackFileName = '语音回复.mp3',
        data = null,
        fileName = 'reply.silk',
        experimentalNativeVoiceItem = false,
        contextToken,
        runId,
        signal,
    }) => {
        const recipient = to || currentAccount?.userId || [...peerContexts.keys()][0];
        if (!recipient) throw new Error('尚无微信收件人');

        const voiceBytes = Buffer.isBuffer(silkData) && silkData.length > 0
            ? silkData
            : (Buffer.isBuffer(data) && isSilkBuffer(data) ? data : null);

        // Personal WeChat iLink Bot gateway silently drops outbound MessageItemType.VOICE (type=3)
        // while returning HTTP 200 {} (ret=0); official openclaw-weixin routes outbound audio via FILE (.mp3),
        // which delivers 100% reliably and plays inline inside WeChat's built-in audio player.
        if (experimentalNativeVoiceItem && voiceBytes) {
            try {
                const uploaded = await uploadMediaToCdn({
                    toUserId: recipient,
                    data: voiceBytes,
                    fileName: fileName.endsWith('.silk') ? fileName : 'reply.silk',
                    mediaType: UploadMediaType.VOICE,
                    signal,
                });
                const playtimeMs = Math.max(1000, Math.min(60_000, Math.round(durationMs || 2000)));
                return await sendRawItem({
                    to: recipient,
                    contextToken,
                    runId,
                    signal,
                    item: {
                        type: MessageItemType.VOICE,
                        voice_item: {
                            media: uploaded.media,
                            encode_type: 6,
                            bits_per_sample: bitsPerSample || 16,
                            sample_rate: sampleRate || WECHAT_SILK_SAMPLE_RATE,
                            playtime: playtimeMs,
                            ...(text ? { text: String(text).slice(0, 500) } : {}),
                        },
                    },
                });
            } catch (err) {
                logger.warn?.('[marshal-wechat] experimental SILK voice_item send failed, falling back to audio file: ' + (err?.message || err));
            }
        }

        const fb = Buffer.isBuffer(fallbackData) && fallbackData.length > 0
            ? fallbackData
            : (Buffer.isBuffer(data) && data.length > 0 && !isSilkBuffer(data) ? data : voiceBytes);
        if (!fb) throw new Error('语音数据为空，无法发送');
        return await sendFile({
            to: recipient,
            data: fb,
            fileName: fallbackFileName || '语音回复.mp3',
            contextToken,
            runId,
            signal,
        });
    };

    const setTyping = async (userId, active = true) => {
        if (!currentAccount?.token || !userId) return;
        try {
            let peer = peerContexts.get(userId);
            if (!peer?.typingTicket) {
                const cfg = await apiCall({
                    baseUrl: currentAccount.baseUrl || defaultBaseUrl,
                    endpoint: 'ilink/bot/getconfig',
                    token: currentAccount.token,
                    body: {
                        ilink_user_id: userId,
                        ...(peer?.contextToken ? { context_token: peer.contextToken } : {}),
                        base_info: baseInfo(),
                    },
                    timeoutMs: 6_000,
                });
                if (cfg?.typing_ticket) {
                    peer = { ...(peer || {}), typingTicket: cfg.typing_ticket };
                    peerContexts.set(userId, peer);
                }
            }
            if (peer?.typingTicket) {
                await apiCall({
                    baseUrl: currentAccount.baseUrl || defaultBaseUrl,
                    endpoint: 'ilink/bot/sendtyping',
                    token: currentAccount.token,
                    body: {
                        ilink_user_id: userId,
                        typing_ticket: peer.typingTicket,
                        status: active ? 1 : 2,
                        base_info: baseInfo(),
                    },
                    timeoutMs: 5_000,
                });
            }
        } catch { /* best effort */ }
    };

    const extractQuoteSummary = (refMsg) => {
        if (!refMsg || typeof refMsg !== 'object') return '';
        const quotedItemText = typeof refMsg.message_item?.text_item?.text === 'string'
            ? refMsg.message_item.text_item.text.trim()
            : '';
        const quotedVoiceText = typeof refMsg.message_item?.voice_item?.text === 'string'
            ? refMsg.message_item.voice_item.text.trim()
            : '';
        const quotedFile = typeof refMsg.message_item?.file_item?.file_name === 'string'
            ? ('[文件: ' + refMsg.message_item.file_item.file_name.trim() + ']')
            : '';
        const title = typeof refMsg.title === 'string' ? refMsg.title.trim() : '';
        return (quotedItemText || quotedVoiceText || quotedFile || title).slice(0, 600);
    };

    const handleInboundMessage = async (msg, signal) => {
        if (!msg || msg.message_type === MessageType.BOT) return;
        const rawMsgId = msg.message_id != null ? String(msg.message_id).trim() : '';
        if (rawMsgId) {
            if (seenMessageIds.has(rawMsgId)) return;
            seenMessageIds.add(rawMsgId);
            if (seenMessageIds.size > 500) {
                const oldest = seenMessageIds.values().next().value;
                if (oldest !== undefined) seenMessageIds.delete(oldest);
            }
        }
        const fromUserId = String(msg.from_user_id || currentAccount?.userId || '').trim();
        if (!fromUserId) return;
        if (msg.context_token) {
            const prev = peerContexts.get(fromUserId) || {};
            peerContexts.set(fromUserId, {
                ...prev,
                contextToken: msg.context_token,
                updatedAt: Date.now(),
                fromLiveInbound: true,
            });
            onContextToken?.(fromUserId, msg.context_token);
        }
        setStatus({ lastMessageAt: Date.now() });

        const texts = [];
        const attachments = [];
        const failedMedia = [];
        const topQuote = extractQuoteSummary(msg.ref_msg);
        if (topQuote) {
            texts.push('[引用消息：' + topQuote + ']');
        }
        for (const item of msg.item_list || []) {
            const itemQuote = !topQuote ? extractQuoteSummary(item?.ref_msg) : '';
            if (itemQuote) texts.push('[引用消息：' + itemQuote + ']');
            if (item.type === MessageItemType.TEXT && item.text_item?.text) {
                texts.push(String(item.text_item.text));
            } else if ([MessageItemType.IMAGE, MessageItemType.FILE, MessageItemType.VOICE, MessageItemType.VIDEO].includes(item.type)) {
                try {
                    const media = await downloadInboundItemMedia(item, signal);
                    if (media) attachments.push(media);
                } catch (err) {
                    const mediaName = item.type === MessageItemType.IMAGE ? '图片'
                        : item.type === MessageItemType.VOICE ? '语音'
                            : item.type === MessageItemType.VIDEO ? '视频' : '文件';
                    failedMedia.push(mediaName);
                    logger.warn?.('[marshal-wechat] media download failed: ' + (err?.message || err));
                }
            }
        }
        if (texts.length === 0 && attachments.length === 0 && failedMedia.length === 0) return;

        await onMessage?.({
            channel: 'wechat',
            messageId: String(rawMsgId || msg.client_id || randomUUID()),
            peerId: fromUserId,
            chatId: msg.group_id || fromUserId,
            isGroup: Boolean(msg.group_id),
            text: texts.join('\n').trim(),
            attachments,
            ...(failedMedia.length > 0 ? { mediaDownloadError: failedMedia.join('、') } : {}),
            contextToken: msg.context_token,
            createdAt: msg.create_time_ms || Date.now(),
        });
    };

    const startAccount = (account, initialSyncBuf = '', initialPeerTokens = null) => {
        stopAccount();
        if (!account?.token) return;
        currentAccount = {
            accountId: account.accountId || 'wechat-bot',
            token: account.token,
            baseUrl: account.baseUrl || defaultBaseUrl,
            userId: account.userId || '',
            boundAt: account.boundAt || new Date().toISOString(),
        };
        if (currentAccount.userId && account.lastContextToken) {
            peerContexts.set(currentAccount.userId, { contextToken: account.lastContextToken, updatedAt: Date.now(), fromLiveInbound: false });
        }
        if (initialPeerTokens && typeof initialPeerTokens === 'object') {
            for (const [peerId, tok] of Object.entries(initialPeerTokens)) {
                if (peerId && typeof tok === 'string' && tok) {
                    peerContexts.set(peerId, { ...(peerContexts.get(peerId) || {}), contextToken: tok, updatedAt: Date.now(), fromLiveInbound: false });
                }
            }
        }
        syncBuf = initialSyncBuf || '';
        const ctrl = new AbortController();
        activeAbort = ctrl;
        const signal = ctrl.signal;

        setStatus({
            state: 'online',
            accountId: currentAccount.accountId,
            userId: currentAccount.userId,
            baseUrl: currentAccount.baseUrl,
            error: '',
        });

        // Notify WeChat iLink gateway that this ClawBot provider is online (best-effort)
        void apiCall({
            baseUrl: currentAccount.baseUrl || defaultBaseUrl,
            endpoint: 'ilink/bot/msg/notifystart',
            token: currentAccount.token,
            timeoutMs: 8_000,
            signal,
            body: { base_info: baseInfo() },
        }).catch(() => {});

        void (async () => {
            let holdMs = 35_000;
            let failures = 0;
            while (!signal.aborted) {
                try {
                    const resp = await apiCall({
                        baseUrl: currentAccount.baseUrl || defaultBaseUrl,
                        endpoint: 'ilink/bot/getupdates',
                        token: currentAccount.token,
                        timeoutMs: holdMs + 6_000,
                        signal,
                        body: {
                            get_updates_buf: syncBuf,
                            base_info: baseInfo(),
                        },
                    });
                    if (signal.aborted) return;
                    const errcode = resp?.errcode ?? resp?.ret;
                    if (errcode === STALE_TOKEN_ERRCODE) {
                        setStatus({ state: 'paused', error: '微信登录凭证已过期，请重新扫码绑定（errcode=-14）' });
                        return;
                    }
                    if (errcode && errcode !== 0) {
                        throw new Error(`getupdates errcode=${errcode} ${resp?.errmsg || ''}`);
                    }
                    failures = 0;
                    if (runtimeStatus.state !== 'online') setStatus({ state: 'online', error: '' });
                    setStatus({ lastPollAt: Date.now() });
                    if (typeof resp?.longpolling_timeout_ms === 'number' && resp.longpolling_timeout_ms >= 5_000) {
                        holdMs = Math.min(60_000, resp.longpolling_timeout_ms);
                    }
                    if (typeof resp?.get_updates_buf === 'string' && resp.get_updates_buf !== syncBuf) {
                        syncBuf = resp.get_updates_buf;
                        onSyncCursor?.(syncBuf);
                    }
                    for (const msg of resp?.msgs || []) {
                        if (signal.aborted) return;
                        void handleInboundMessage(msg, signal).catch(err => {
                            logger.warn?.('[marshal-wechat] message handler error: ' + (err?.message || err));
                        });
                    }
                } catch (err) {
                    if (signal.aborted) return;
                    if (err?.name === 'AbortError') continue;
                    failures += 1;
                    setStatus({ error: err?.message || String(err) });
                    await sleep(failures >= 3 ? 15_000 : 2_000, signal);
                }
            }
        })();
    };

    const stopAccount = ({ notifyRemote = false } = {}) => {
        const snapshot = currentAccount;
        if (activeAbort) {
            activeAbort.abort();
            activeAbort = null;
        }
        currentAccount = null;
        if (notifyRemote && snapshot?.token) {
            void apiCall({
                baseUrl: snapshot.baseUrl || defaultBaseUrl,
                endpoint: 'ilink/bot/msg/notifystop',
                token: snapshot.token,
                timeoutMs: 5_000,
                body: { base_info: baseInfo() },
            }).catch(() => {});
        }
        setStatus({ state: 'disconnected', accountId: '', userId: '', error: '' });
    };

    const cancelQrLogin = () => {
        if (loginAbort) {
            loginAbort.abort();
            loginAbort = null;
        }
        verifyCodeResolver = null;
        if (loginState.phase !== 'confirmed') {
            setLogin({ phase: 'idle', qrUrl: '', qrSvg: '', qrcode: '', message: '' });
        }
    };

    const submitVerifyCode = code => {
        const clean = String(code || '').trim();
        if (!clean || !verifyCodeResolver) return false;
        const resolve = verifyCodeResolver;
        verifyCodeResolver = null;
        resolve(clean);
        return true;
    };

    const startQrLogin = async ({ existingTokens = [], agentName = '丞相' } = {}) => {
        cancelQrLogin();
        const ctrl = new AbortController();
        loginAbort = ctrl;
        const signal = ctrl.signal;
        let pollHost = defaultBaseUrl;
        const targetLabel = agentName ? ('「' + agentName + '」') : '智能体';

        const qr = await apiCall({
            baseUrl: pollHost,
            endpoint: `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(DEFAULT_BOT_TYPE)}`,
            method: 'POST',
            body: { local_token_list: [...existingTokens] },
            timeoutMs: 20_000,
            signal,
        });
        if (!qr?.qrcode || !qr?.qrcode_img_content) {
            throw new Error('未获取到微信官方 iLink 登录二维码');
        }
        let currentQr = qr;
        setLogin({
            phase: 'qr',
            qrUrl: qr.qrcode_img_content,
            qrSvg: renderSVG(qr.qrcode_img_content, { border: 1 }),
            qrcode: qr.qrcode,
            message: '请使用手机微信扫描二维码确认绑定' + targetLabel,
        });

        void (async () => {
            const deadline = Date.now() + 5 * 60_000;
            let verifyCode = undefined;
            let refreshCount = 0;
            while (!signal.aborted && Date.now() < deadline) {
                let status;
                try {
                    let ep = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(currentQr.qrcode)}`;
                    if (verifyCode) ep += `&verify_code=${encodeURIComponent(verifyCode)}`;
                    status = await apiCall({
                        baseUrl: pollHost,
                        endpoint: ep,
                        method: 'GET',
                        timeoutMs: 35_000,
                        signal,
                    });
                } catch (err) {
                    if (signal.aborted) return;
                    if (err?.name === 'AbortError') continue;
                    await sleep(1500, signal);
                    continue;
                }
                if (signal.aborted) return;

                switch (status?.status) {
                    case 'wait':
                        break;
                    case 'scaned':
                        verifyCode = undefined;
                        setLogin({ phase: 'scanned', message: '手机已扫码，请在微信上点击确认绑定…' });
                        break;
                    case 'scaned_but_redirect':
                        if (status.redirect_host) {
                            pollHost = `https://${status.redirect_host}`;
                        }
                        break;
                    case 'need_verifycode': {
                        setLogin({ phase: 'verifycode', message: '微信要求输入配对验证码，请在下方输入手机显示的验证码' });
                        verifyCode = await new Promise(resolve => {
                            verifyCodeResolver = resolve;
                            signal.addEventListener('abort', () => resolve(undefined), { once: true });
                        });
                        break;
                    }
                    case 'expired': {
                        refreshCount += 1;
                        if (refreshCount > 3) {
                            setLogin({ phase: 'error', message: '二维码已过期，请点击重新获取二维码' });
                            return;
                        }
                        const fresh = await apiCall({
                            baseUrl: pollHost,
                            endpoint: `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(DEFAULT_BOT_TYPE)}`,
                            method: 'POST',
                            body: { local_token_list: [...existingTokens] },
                            timeoutMs: 20_000,
                            signal,
                        });
                        currentQr = fresh;
                        setLogin({
                            phase: 'qr',
                            qrUrl: fresh.qrcode_img_content,
                            qrSvg: renderSVG(fresh.qrcode_img_content, { border: 1 }),
                            qrcode: fresh.qrcode,
                            message: '二维码已自动刷新，请用微信扫码',
                        });
                        break;
                    }
                    case 'binded_redirect': {
                        if (currentAccount?.token) {
                            setLogin({ phase: 'confirmed', qrSvg: '', message: '已复用现有微信绑定' });
                            return;
                        }
                        setLogin({ phase: 'error', message: '该微信号已绑定其他客户端，请先在旧端解绑或重新扫码' });
                        return;
                    }
                    case 'confirmed': {
                        if (!status.bot_token) {
                            setLogin({ phase: 'error', message: '微信确认成功但未返回 bot_token' });
                            return;
                        }
                        const account = {
                            accountId: status.ilink_bot_id || 'wechat-ilink-bot',
                            token: status.bot_token,
                            baseUrl: status.baseurl || pollHost,
                            userId: status.ilink_user_id || '',
                            boundAt: new Date().toISOString(),
                        };
                        setLogin({ phase: 'confirmed', qrSvg: '', qrUrl: '', message: '微信绑定成功！现在可直接在微信里与' + targetLabel + '对话' });
                        await onAccountConfirmed?.(account);
                        return;
                    }
                    default:
                        break;
                }
            }
            if (!signal.aborted && loginState.phase !== 'confirmed') {
                setLogin({ phase: 'error', message: '扫码等待超时，请重新点击扫码绑定' });
            }
        })().catch(err => {
            if (!signal.aborted) {
                setLogin({ phase: 'error', message: '扫码异常：' + (err?.message || err) });
            }
        });

        return { ...loginState };
    };

    const getStatus = () => ({
        ...runtimeStatus,
        bound: Boolean(currentAccount?.token),
        login: { ...loginState },
        knownPeers: [...peerContexts.keys()],
    });

    return {
        startQrLogin,
        submitVerifyCode,
        cancelQrLogin,
        startAccount,
        stopAccount,
        sendText,
        sendImage,
        sendFile,
        sendVoice,
        setTyping,
        getStatus,
    };
}
