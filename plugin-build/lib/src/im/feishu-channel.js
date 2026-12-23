import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { renderSVG } from 'uqr';
import WebSocket from 'ws';

export const FEISHU_OPEN_BASE = 'https://open.feishu.cn';
export const LARK_OPEN_BASE = 'https://open.larksuite.com';
export const FEISHU_ACCOUNTS_BASE = 'https://accounts.feishu.cn';
export const LARK_ACCOUNTS_BASE = 'https://accounts.larksuite.com';

export const FEISHU_PROVISION_SCOPES = [
    'im:message.p2p_msg:readonly',
    'im:message.group_at_msg:readonly',
    'im:message.group_msg',
    'im:message:send_as_bot',
    'im:message.reaction',
    'application:application:patch',
];

export function openBaseOf(domain = 'feishu') {
    if (typeof domain === 'string' && domain.startsWith('http')) return domain.replace(/\/+$/, '');
    return domain === 'lark' ? LARK_OPEN_BASE : FEISHU_OPEN_BASE;
}

export function accountsBaseOf(domain = 'feishu') {
    if (typeof domain === 'string' && domain.startsWith('http')) return domain.replace(/\/+$/, '');
    return domain === 'lark' ? LARK_ACCOUNTS_BASE : FEISHU_ACCOUNTS_BASE;
}

export function encodeFeishuAddons(addons) {
    const json = JSON.stringify(addons);
    return gzipSync(Buffer.from(json, 'utf8'))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

/* ---------------- Minimal Protobuf Codec for Lark WS pbbp2.Frame ---------------- */

function writeVarint(chunks, value) {
    let v = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt(value >>> 0);
    const bytes = [];
    while (v >= 0x80n) {
        bytes.push(Number((v & 0x7fn) | 0x80n));
        v >>= 7n;
    }
    bytes.push(Number(v));
    chunks.push(Buffer.from(bytes));
}

function writeBytesField(chunks, fieldNo, buf) {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    writeVarint(chunks, (fieldNo << 3) | 2);
    writeVarint(chunks, data.length);
    chunks.push(data);
}

function writeStringField(chunks, fieldNo, str) {
    writeBytesField(chunks, fieldNo, Buffer.from(String(str), 'utf8'));
}

export function encodePbbpFrame(frame) {
    const chunks = [];
    writeVarint(chunks, (1 << 3) | 0);
    writeVarint(chunks, BigInt(frame.SeqID ?? 0));
    writeVarint(chunks, (2 << 3) | 0);
    writeVarint(chunks, BigInt(frame.LogID ?? 0));
    writeVarint(chunks, (3 << 3) | 0);
    writeVarint(chunks, BigInt(frame.service ?? 0));
    writeVarint(chunks, (4 << 3) | 0);
    writeVarint(chunks, BigInt(frame.method ?? 0));
    if (Array.isArray(frame.headers)) {
        for (const h of frame.headers) {
            if (!h) continue;
            const hChunks = [];
            writeStringField(hChunks, 1, h.key ?? '');
            writeStringField(hChunks, 2, h.value ?? '');
            writeBytesField(chunks, 5, Buffer.concat(hChunks));
        }
    }
    if (frame.payloadEncoding != null && frame.payloadEncoding !== '') {
        writeStringField(chunks, 6, frame.payloadEncoding);
    }
    if (frame.payloadType != null && frame.payloadType !== '') {
        writeStringField(chunks, 7, frame.payloadType);
    }
    if (frame.payload != null) {
        const bytes = Buffer.isBuffer(frame.payload)
            ? frame.payload
            : frame.payload instanceof Uint8Array
                ? Buffer.from(frame.payload)
                : Buffer.from(String(frame.payload), 'utf8');
        if (bytes.length > 0) writeBytesField(chunks, 8, bytes);
    }
    if (frame.LogIDNew != null && frame.LogIDNew !== '') {
        writeStringField(chunks, 9, frame.LogIDNew);
    }
    return Buffer.concat(chunks);
}

function readVarint(buf, offset) {
    let result = 0n;
    let shift = 0n;
    let pos = offset;
    while (pos < buf.length) {
        const byte = buf[pos++];
        result |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) return { value: result, next: pos };
        shift += 7n;
        if (shift > 70n) throw new Error('protobuf varint overflow');
    }
    throw new Error('truncated protobuf varint');
}

function decodePbbpHeader(buf) {
    let pos = 0;
    let key = '';
    let value = '';
    while (pos < buf.length) {
        const tag = readVarint(buf, pos);
        pos = tag.next;
        const fieldNo = Number(tag.value >> 3n);
        const wireType = Number(tag.value & 7n);
        if (wireType === 2) {
            const len = readVarint(buf, pos);
            const end = len.next + Number(len.value);
            const slice = buf.subarray(len.next, end);
            pos = end;
            if (fieldNo === 1) key = slice.toString('utf8');
            else if (fieldNo === 2) value = slice.toString('utf8');
        } else if (wireType === 0) {
            pos = readVarint(buf, pos).next;
        } else {
            throw new Error('unsupported header wireType ' + wireType);
        }
    }
    return { key, value };
}

export function decodePbbpFrame(rawBuf) {
    const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
    let pos = 0;
    const out = {
        SeqID: 0n,
        LogID: 0n,
        service: 0,
        method: 0,
        headers: [],
        payloadEncoding: '',
        payloadType: '',
        payload: Buffer.alloc(0),
        LogIDNew: '',
    };
    while (pos < buf.length) {
        const tag = readVarint(buf, pos);
        pos = tag.next;
        const fieldNo = Number(tag.value >> 3n);
        const wireType = Number(tag.value & 7n);
        if (wireType === 0) {
            const v = readVarint(buf, pos);
            pos = v.next;
            if (fieldNo === 1) out.SeqID = v.value;
            else if (fieldNo === 2) out.LogID = v.value;
            else if (fieldNo === 3) out.service = Number(BigInt.asIntN(32, v.value));
            else if (fieldNo === 4) out.method = Number(BigInt.asIntN(32, v.value));
        } else if (wireType === 2) {
            const len = readVarint(buf, pos);
            const end = len.next + Number(len.value);
            const slice = buf.subarray(len.next, end);
            pos = end;
            if (fieldNo === 5) out.headers.push(decodePbbpHeader(slice));
            else if (fieldNo === 6) out.payloadEncoding = slice.toString('utf8');
            else if (fieldNo === 7) out.payloadType = slice.toString('utf8');
            else if (fieldNo === 8) out.payload = Buffer.from(slice);
            else if (fieldNo === 9) out.LogIDNew = slice.toString('utf8');
        } else if (wireType === 5) {
            pos += 4;
        } else if (wireType === 1) {
            pos += 8;
        } else {
            throw new Error('unsupported pbbp2 wireType ' + wireType);
        }
    }
    return out;
}

function inferFeishuFileType(fileName = '') {
    const lower = String(fileName).toLowerCase();
    if (lower.endsWith('.opus')) return 'opus';
    if (lower.endsWith('.mp4')) return 'mp4';
    if (lower.endsWith('.pdf')) return 'pdf';
    if (lower.endsWith('.doc') || lower.endsWith('.docx')) return 'doc';
    if (lower.endsWith('.xls') || lower.endsWith('.xlsx')) return 'xls';
    if (lower.endsWith('.ppt') || lower.endsWith('.pptx')) return 'ppt';
    return 'stream';
}

function buildInteractiveCard({ title, statusTag = '', markdown, callUrl, callLabel = '📞 实时语音通话', color = 'blue' }) {
    const elements = [
        {
            tag: 'markdown',
            content: String(markdown || '…').slice(0, 26_000),
        },
    ];
    if (callUrl) {
        elements.push({
            tag: 'action',
            actions: [
                {
                    tag: 'button',
                    text: { tag: 'plain_text', content: callLabel },
                    type: 'primary',
                    url: callUrl,
                },
            ],
        });
    }
    return {
        config: { wide_screen_mode: true, update_multi: true },
        header: {
            template: color,
            title: {
                tag: 'plain_text',
                content: statusTag ? `${title} · ${statusTag}` : title,
            },
        },
        elements,
    };
}

function parsePostContent(parsed) {
    const root = parsed?.zh_cn || parsed?.en_us || parsed?.ja_jp || parsed;
    const blocks = Array.isArray(root?.content) ? root.content : (Array.isArray(parsed?.content) ? parsed.content : []);
    const texts = [];
    const imageKeys = [];
    if (typeof root?.title === 'string' && root.title.trim()) texts.push(root.title.trim());
    for (const para of blocks) {
        if (!Array.isArray(para)) continue;
        const lineParts = [];
        for (const node of para) {
            if (!node) continue;
            if ((node.tag === 'text' || node.tag === 'a') && typeof node.text === 'string') {
                lineParts.push(node.text);
            } else if (node.tag === 'at' && node.user_name) {
                lineParts.push('@' + node.user_name);
            } else if (node.tag === 'img' && node.image_key) {
                imageKeys.push(node.image_key);
            }
        }
        if (lineParts.length) texts.push(lineParts.join(''));
    }
    return { text: texts.join('\n').trim(), imageKeys };
}

export function createFeishuBotClient({
    botConfig,
    fetchImpl = globalThis.fetch,
    WebSocketImpl = WebSocket,
    onMessage,
    onStatusChange,
    logger = console,
}) {
    let tokenCache = { token: '', expiresAt: 0 };
    let ws = null;
    let pingTimer = null;
    let reconnectTimer = null;
    let stopped = true;
    let serviceId = 0;
    let pingIntervalMs = 90_000;
    let botIdentity = { openId: '', name: botConfig.name || '' };

    const fragmentBuckets = new Map();
    const seenMessages = new Map(); // messageId -> ts
    const knownChats = new Map(); // chatId -> ts

    let status = {
        id: botConfig.id,
        appId: botConfig.appId,
        domain: botConfig.domain || 'feishu',
        agentKey: botConfig.agentKey || '',
        state: 'disconnected', // 'disconnected' | 'connecting' | 'online' | 'reconnecting' | 'error'
        botName: botConfig.name || '',
        botOpenId: '',
        lastEventAt: 0,
        error: '',
    };

    const emitStatus = patch => {
        status = { ...status, ...patch };
        onStatusChange?.({ ...status });
    };

    const baseUrl = () => openBaseOf(botConfig.domain);

    const getTenantToken = async () => {
        if (tokenCache.token && Date.now() < tokenCache.expiresAt - 90_000) {
            return tokenCache.token;
        }
        const res = await fetchImpl(`${baseUrl()}/open-apis/auth/v3/tenant_access_token/internal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app_id: botConfig.appId, app_secret: botConfig.appSecret }),
        });
        const data = await res.json();
        if (!res.ok || data?.code !== 0 || !data?.tenant_access_token) {
            throw new Error(`飞书鉴权失败 (${data?.code ?? res.status}): ${data?.msg || '请检查 App ID 与 App Secret'}`);
        }
        tokenCache = {
            token: data.tenant_access_token,
            expiresAt: Date.now() + Number(data.expire || 7200) * 1000,
        };
        return tokenCache.token;
    };

    const apiJson = async (path, { method = 'GET', body, headers = {} } = {}) => {
        const token = await getTenantToken();
        const res = await fetchImpl(`${baseUrl()}${path}`, {
            method,
            headers: {
                Authorization: 'Bearer ' + token,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...headers,
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || (data?.code !== undefined && data.code !== 0)) {
            throw Object.assign(
                new Error(`飞书 API ${path} 失败 (${data?.code ?? res.status}): ${data?.msg || ''}`),
                { code: data?.code ?? res.status },
            );
        }
        return data;
    };

    const fetchBotInfo = async () => {
        try {
            const info = await apiJson('/open-apis/bot/v3/info');
            const bot = info?.bot || info?.data?.bot;
            if (bot?.open_id || bot?.app_name) {
                botIdentity = {
                    openId: bot.open_id || botIdentity.openId,
                    name: bot.app_name || botIdentity.name,
                };
                emitStatus({ botOpenId: botIdentity.openId, botName: botIdentity.name });
            }
        } catch { /* non-fatal if bot/v3/info permission omitted */ }
    };

    const downloadMessageResource = async (messageId, fileKey, type = 'file') => {
        const token = await getTenantToken();
        const url = `${baseUrl()}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${encodeURIComponent(type)}`;
        const res = await fetchImpl(url, {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + token },
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`飞书媒体下载失败 HTTP ${res.status}: ${errText.slice(0, 160)}`);
        }
        return Buffer.from(await res.arrayBuffer());
    };

    const sendRawMessage = async ({ receiveId, receiveIdType = 'chat_id', msgType, contentObj, replyToMessageId }) => {
        const content = JSON.stringify(contentObj);
        if (replyToMessageId) {
            try {
                const rep = await apiJson(`/open-apis/im/v1/messages/${encodeURIComponent(replyToMessageId)}/reply`, {
                    method: 'POST',
                    body: { msg_type: msgType, content },
                });
                return { messageId: rep?.data?.message_id };
            } catch {
                // Target revoked or unsupported -> fallback to direct chat message
            }
        }
        const sent = await apiJson(`/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`, {
            method: 'POST',
            body: { receive_id: receiveId, msg_type: msgType, content },
        });
        return { messageId: sent?.data?.message_id };
    };

    const sendText = async ({ chatId, text, replyToMessageId }) => {
        const target = chatId || [...knownChats.keys()][0];
        if (!target) throw new Error('尚无飞书会话目标，请先在飞书里给机器人发一条消息');
        return await sendRawMessage({
            receiveId: target,
            msgType: 'text',
            contentObj: { text: String(text || '') },
            replyToMessageId,
        });
    };

    const sendCard = async ({ chatId, title, statusTag, markdown, callUrl, callLabel, color = 'blue', replyToMessageId }) => {
        const target = chatId || [...knownChats.keys()][0];
        if (!target) throw new Error('尚无飞书会话目标');
        const card = buildInteractiveCard({ title, statusTag, markdown, callUrl, callLabel, color });
        try {
            return await sendRawMessage({
                receiveId: target,
                msgType: 'interactive',
                contentObj: card,
                replyToMessageId,
            });
        } catch {
            const plain = callUrl ? `${markdown}\n\n${callLabel || '实时语音通话'}：${callUrl}` : markdown;
            return await sendText({ chatId: target, text: plain, replyToMessageId });
        }
    };

    const updateCard = async ({ messageId, title, statusTag, markdown, callUrl, callLabel, color = 'blue' }) => {
        if (!messageId) return false;
        const card = buildInteractiveCard({ title, statusTag, markdown, callUrl, callLabel, color });
        try {
            await apiJson(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
                method: 'PATCH',
                body: { content: JSON.stringify(card) },
            });
            return true;
        } catch {
            return false;
        }
    };

    const sendImage = async ({ chatId, data, fileName = 'image.png', mime = 'image/png', replyToMessageId }) => {
        const target = chatId || [...knownChats.keys()][0];
        if (!target) throw new Error('尚无飞书会话目标');
        const token = await getTenantToken();
        const form = new FormData();
        form.append('image_type', 'message');
        form.append('image', new Blob([data], { type: mime }), fileName);
        const upRes = await fetchImpl(`${baseUrl()}/open-apis/im/v1/images`, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token },
            body: form,
        });
        const upData = await upRes.json().catch(() => ({}));
        const imageKey = upData?.data?.image_key;
        if (!upRes.ok || upData?.code !== 0 || !imageKey) {
            throw new Error(`飞书图片上传失败: ${upData?.msg || upRes.status}`);
        }
        return await sendRawMessage({
            receiveId: target,
            msgType: 'image',
            contentObj: { image_key: imageKey },
            replyToMessageId,
        });
    };

    const uploadImFile = async ({ data, fileName, fileType, durationMs }) => {
        const token = await getTenantToken();
        const form = new FormData();
        form.append('file_type', fileType || inferFeishuFileType(fileName));
        form.append('file_name', fileName);
        if (typeof durationMs === 'number' && durationMs > 0) {
            form.append('duration', String(Math.round(durationMs)));
        }
        form.append('file', new Blob([data]), fileName);
        const upRes = await fetchImpl(`${baseUrl()}/open-apis/im/v1/files`, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token },
            body: form,
        });
        const upData = await upRes.json().catch(() => ({}));
        const fileKey = upData?.data?.file_key;
        if (!upRes.ok || upData?.code !== 0 || !fileKey) {
            throw new Error(`飞书文件上传失败: ${upData?.msg || upRes.status}`);
        }
        return fileKey;
    };

    const sendFile = async ({ chatId, data, fileName = 'file.bin', replyToMessageId }) => {
        const target = chatId || [...knownChats.keys()][0];
        if (!target) throw new Error('尚无飞书会话目标');
        const fileKey = await uploadImFile({ data, fileName, fileType: inferFeishuFileType(fileName) });
        return await sendRawMessage({
            receiveId: target,
            msgType: 'file',
            contentObj: { file_key: fileKey },
            replyToMessageId,
        });
    };

    const sendVoiceOpus = async ({ chatId, opusData, durationMs = 2000, fallbackData, fallbackFileName = 'reply.mp3', replyToMessageId }) => {
        const target = chatId || [...knownChats.keys()][0];
        if (!target) throw new Error('尚无飞书会话目标');
        if (Buffer.isBuffer(opusData) && opusData.length > 0) {
            try {
                const fileKey = await uploadImFile({
                    data: opusData,
                    fileName: 'voice.opus',
                    fileType: 'opus',
                    durationMs,
                });
                return await sendRawMessage({
                    receiveId: target,
                    msgType: 'audio',
                    contentObj: { file_key: fileKey, duration: Math.round(durationMs) },
                    replyToMessageId,
                });
            } catch (err) {
                logger.warn?.('[marshal-feishu] native audio bubble fallback to file: ' + (err?.message || err));
            }
        }
        if (Buffer.isBuffer(fallbackData) && fallbackData.length > 0) {
            return await sendFile({ chatId: target, data: fallbackData, fileName: fallbackFileName, replyToMessageId });
        }
        return null;
    };

    const mergeFragments = ({ messageId, sum, seq, payload }) => {
        if (!sum || sum <= 1) return payload;
        const now = Date.now();
        for (const [k, b] of fragmentBuckets) {
            if (now - b.createdAt > 30_000) fragmentBuckets.delete(k);
        }
        let bucket = fragmentBuckets.get(messageId);
        if (!bucket) {
            bucket = { parts: new Array(sum).fill(null), got: 0, createdAt: now };
            fragmentBuckets.set(messageId, bucket);
        }
        if (seq >= 0 && seq < sum && !bucket.parts[seq]) {
            bucket.parts[seq] = payload;
            bucket.got += 1;
        }
        if (bucket.got < sum) return null;
        fragmentBuckets.delete(messageId);
        return Buffer.concat(bucket.parts);
    };

    const handleImReceiveEvent = async (eventBody) => {
        const msg = eventBody?.message;
        const sender = eventBody?.sender;
        if (!msg || sender?.sender_type === 'app') return;

        const messageId = String(msg.message_id || '');
        if (!messageId) return;
        const now = Date.now();
        for (const [id, ts] of seenMessages) {
            if (now - ts > 10 * 60_000) seenMessages.delete(id);
        }
        if (seenMessages.has(messageId)) return;
        seenMessages.set(messageId, now);

        const chatId = String(msg.chat_id || '');
        if (chatId) knownChats.set(chatId, now);
        const isGroup = msg.chat_type === 'group';
        const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];

        const mentionedBot = mentions.some(m =>
            (botIdentity.openId && m?.id?.open_id === botIdentity.openId)
            || (botIdentity.name && m?.name === botIdentity.name),
        );

        if (isGroup && botConfig.groupRequireMention !== false && !mentionedBot) {
            // Allow through only when botIdentity.openId could not be fetched yet and message carries an @mention
            if (botIdentity.openId || mentions.length === 0) return;
        }

        let parsed = {};
        try { parsed = JSON.parse(msg.content || '{}'); } catch { parsed = {}; }

        let text = '';
        const attachments = [];
        const msgType = msg.message_type;

        if (msgType === 'text') {
            text = String(parsed.text || '');
        } else if (msgType === 'post') {
            const post = parsePostContent(parsed);
            text = post.text;
            for (const imgKey of post.imageKeys) {
                try {
                    const data = await downloadMessageResource(messageId, imgKey, 'image');
                    attachments.push({ kind: 'image', data, fileName: `feishu-${imgKey}.png`, mime: 'image/png' });
                } catch (err) {
                    logger.warn?.('[marshal-feishu] post image download failed: ' + (err?.message || err));
                }
            }
        } else if (msgType === 'image' && parsed.image_key) {
            const data = await downloadMessageResource(messageId, parsed.image_key, 'image');
            attachments.push({ kind: 'image', data, fileName: `feishu-${parsed.image_key}.png`, mime: 'image/png' });
        } else if (msgType === 'file' && parsed.file_key) {
            const data = await downloadMessageResource(messageId, parsed.file_key, 'file');
            attachments.push({ kind: 'file', data, fileName: parsed.file_name || `feishu-${parsed.file_key}.bin`, mime: 'application/octet-stream' });
        } else if (msgType === 'audio' && parsed.file_key) {
            const data = await downloadMessageResource(messageId, parsed.file_key, 'file');
            attachments.push({
                kind: 'voice',
                data,
                durationMs: Number(parsed.duration) || 0,
                fileName: `feishu-${parsed.file_key}.opus`,
                mime: 'audio/ogg',
            });
        } else if ((msgType === 'media' || msgType === 'video') && parsed.file_key) {
            const data = await downloadMessageResource(messageId, parsed.file_key, 'file');
            attachments.push({ kind: 'file', data, fileName: parsed.file_name || `feishu-${parsed.file_key}.mp4`, mime: 'video/mp4' });
        }

        // Replace Feishu placeholder keys (@_user_1) with actual mention names (stripping the bot itself!)
        for (const m of mentions) {
            if (!m?.key) continue;
            const isSelf = (botIdentity.openId && m?.id?.open_id === botIdentity.openId)
                || (botIdentity.name && m?.name === botIdentity.name);
            text = text.split(m.key).join(isSelf ? '' : ('@' + (m.name || '')));
        }
        text = text.replace(/^\s+/, '').trim();
        if (!text && attachments.length === 0) return;

        emitStatus({ lastEventAt: now });
        await onMessage?.({
            channel: 'feishu',
            botId: botConfig.id,
            pinnedAgentKey: botConfig.agentKey || '',
            voiceReplyMode: botConfig.voiceReplyMode || 'auto',
            messageId,
            chatId,
            peerId: sender?.sender_id?.open_id || sender?.sender_id?.user_id || chatId,
            isGroup,
            mentionedBot,
            mentions: mentions.map(m => ({ name: m?.name || '', openId: m?.id?.open_id || '' })),
            text,
            attachments,
            createdAt: Number(msg.create_time) || now,
        });
    };

    const sendPingFrame = () => {
        if (!ws || ws.readyState !== WebSocketImpl.OPEN) return;
        const frame = encodePbbpFrame({
            SeqID: 0n,
            LogID: 0n,
            service: serviceId,
            method: 0,
            headers: [{ key: 'type', value: 'ping' }],
        });
        try { ws.send(frame); } catch { /* socket closing */ }
    };

    const schedulePing = () => {
        if (pingTimer) clearTimeout(pingTimer);
        if (stopped) return;
        pingTimer = setTimeout(() => {
            sendPingFrame();
            schedulePing();
        }, pingIntervalMs);
        pingTimer.unref?.();
    };

    const scheduleReconnect = (delayMs = 3_000) => {
        if (stopped) return;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        emitStatus({ state: 'reconnecting' });
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!stopped) void connectOnce();
        }, delayMs);
        reconnectTimer.unref?.();
    };

    const handleWsFrame = rawData => {
        const frame = decodePbbpFrame(rawData);
        const headerMap = {};
        for (const h of frame.headers) headerMap[h.key] = h.value;

        if (frame.method === 0) {
            if (headerMap.type === 'pong' && frame.payload?.length > 0) {
                try {
                    const pong = JSON.parse(frame.payload.toString('utf8'));
                    if (typeof pong?.PingInterval === 'number' && pong.PingInterval >= 5) {
                        pingIntervalMs = pong.PingInterval * 1000;
                    }
                } catch { /* ignore malformed pong */ }
            }
            return;
        }

        if (frame.method === 1) {
            const merged = mergeFragments({
                messageId: headerMap.message_id || randomUUID(),
                sum: Number(headerMap.sum || 1),
                seq: Number(headerMap.seq || 0),
                payload: frame.payload,
            });
            if (!merged) return;

            const started = Date.now();
            // Immediately ACK within <5ms so Feishu never times out or redelivers long LLM turns!
            const ackFrame = encodePbbpFrame({
                ...frame,
                headers: [...frame.headers, { key: 'biz_rt', value: String(Date.now() - started) }],
                payload: Buffer.from(JSON.stringify({ code: 200 }), 'utf8'),
            });
            if (ws && ws.readyState === WebSocketImpl.OPEN) {
                try { ws.send(ackFrame); } catch { /* ignore */ }
            }

            if (headerMap.type === 'event') {
                let parsed;
                try { parsed = JSON.parse(merged.toString('utf8')); } catch { return; }
                const eventType = parsed?.header?.event_type || parsed?.type;
                const eventData = parsed?.event || parsed;
                if (eventType === 'im.message.receive_v1') {
                    void handleImReceiveEvent(eventData).catch(err => {
                        logger.warn?.('[marshal-feishu] event handler error: ' + (err?.message || err));
                    });
                }
            }
        }
    };

    const connectOnce = async () => {
        if (stopped) return;
        emitStatus({ state: status.state === 'reconnecting' ? 'reconnecting' : 'connecting', error: '' });
        try {
            await fetchBotInfo();
            const epRes = await fetchImpl(`${baseUrl()}/callback/ws/endpoint`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', locale: 'zh' },
                body: JSON.stringify({ AppID: botConfig.appId, AppSecret: botConfig.appSecret }),
            });
            const epJson = await epRes.json().catch(() => ({}));
            const wsUrl = epJson?.data?.URL;
            if (!epRes.ok || epJson?.code !== 0 || !wsUrl) {
                throw new Error(`飞书长连接握手失败 (${epJson?.code ?? epRes.status}): ${epJson?.msg || '请确认已在飞书后台启用机器人与长连接事件'}`);
            }
            if (typeof epJson?.data?.ClientConfig?.PingInterval === 'number' && epJson.data.ClientConfig.PingInterval >= 5) {
                pingIntervalMs = epJson.data.ClientConfig.PingInterval * 1000;
            }
            try {
                const parsedUrl = new URL(wsUrl);
                serviceId = Number(parsedUrl.searchParams.get('service_id') || 0) || 0;
            } catch { serviceId = 0; }

            if (stopped) return;
            const socket = new WebSocketImpl(wsUrl);
            ws = socket;

            socket.on('open', () => {
                if (stopped || ws !== socket) {
                    try { socket.terminate?.(); } catch {}
                    return;
                }
                emitStatus({ state: 'online', error: '' });
                schedulePing();
            });

            socket.on('message', data => {
                if (stopped || ws !== socket) return;
                try {
                    handleWsFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
                } catch (err) {
                    logger.warn?.('[marshal-feishu] invalid ws frame: ' + (err?.message || err));
                }
            });

            socket.on('error', err => {
                if (stopped || ws !== socket) return;
                emitStatus({ error: err?.message || '飞书 WebSocket 异常' });
            });

            socket.on('close', () => {
                if (ws === socket) ws = null;
                if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
                if (!stopped) scheduleReconnect(3_500);
            });
        } catch (err) {
            if (stopped) return;
            emitStatus({ state: 'error', error: err?.message || String(err) });
            scheduleReconnect(10_000);
        }
    };

    const start = () => {
        stop();
        if (!botConfig?.appId || !botConfig?.appSecret || botConfig.enabled === false) return;
        stopped = false;
        void connectOnce();
    };

    const stop = () => {
        stopped = true;
        if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        if (ws) {
            const old = ws;
            ws = null;
            try { old.terminate ? old.terminate() : old.close(); } catch {}
        }
        emitStatus({ state: 'disconnected' });
    };

    const getStatus = () => ({ ...status, knownChats: [...knownChats.keys()] });

    return {
        id: botConfig.id,
        config: botConfig,
        start,
        stop,
        sendText,
        sendCard,
        updateCard,
        sendImage,
        sendFile,
        sendVoiceOpus,
        getStatus,
    };
}

/**
 * Official Feishu / Lark Scan-to-Create Bot flow (RFC 8628 /oauth/v1/app/registration).
 */
export async function startFeishuQrProvision({
    domain = 'feishu',
    agentName = '丞相',
    agentKey = '',
    fetchImpl = globalThis.fetch,
    signal,
    onState,
    onCompleted,
}) {
    let accountsBase = accountsBaseOf(domain);
    const larkAccountsBase = accountsBaseOf('lark');

    const postForm = async (base, params) => {
        const res = await fetchImpl(`${base}/oauth/v1/app/registration`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(params).toString(),
            ...(signal ? { signal } : {}),
        });
        return await res.json().catch(() => ({}));
    };

    const beginRes = await postForm(accountsBase, {
        action: 'begin',
        archetype: 'PersonalAgent',
        auth_method: 'client_secret',
        request_user_info: 'open_id',
    });

    if (!beginRes?.verification_uri_complete || !beginRes?.device_code) {
        throw new Error(beginRes?.error_description || '未从飞书开放平台获取到扫码建应用地址');
    }

    const qrUrl = new URL(beginRes.verification_uri_complete);
    qrUrl.searchParams.set('from', 'sdk');
    qrUrl.searchParams.set('source', 'node-sdk/dsh-marshal');
    qrUrl.searchParams.set('tp', 'sdk');
    qrUrl.searchParams.set('name', `调度官 · ${agentName}`);
    qrUrl.searchParams.set('desc', `DeepSeek Harness 调度官智能体（${agentName}）直连通道`);
    qrUrl.searchParams.set('addons', encodeFeishuAddons({
        scopes: { tenant: FEISHU_PROVISION_SCOPES },
        events: { items: { tenant: ['im.message.receive_v1'] } },
    }));

    const finalQrUrl = qrUrl.toString();
    const initialState = {
        phase: 'waiting',
        qrUrl: finalQrUrl,
        qrSvg: renderSVG(finalQrUrl, { border: 1 }),
        expireIn: Number(beginRes.expires_in) || 600,
        agentKey,
        agentName,
        domain,
        message: `请使用飞书 App 扫码一键创建并授权「调度官 · ${agentName}」机器人`,
    };
    onState?.(initialState);

    void (async () => {
        let intervalMs = Math.max(40, Math.round(Number(beginRes.interval || 5) * 1000));
        const deadline = Date.now() + Number(beginRes.expires_in || 600) * 1000;
        let currentDomain = domain;
        let domainSwitched = false;

        while (!signal?.aborted && Date.now() < deadline) {
            await new Promise(resolve => {
                const t = setTimeout(resolve, intervalMs);
                t.unref?.();
                signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
            if (signal?.aborted) return;

            const pollRes = await postForm(accountsBase, {
                action: 'poll',
                device_code: beginRes.device_code,
            });
            if (signal?.aborted) return;

            if (pollRes?.user_info?.tenant_brand === 'lark' && !domainSwitched) {
                accountsBase = larkAccountsBase;
                currentDomain = 'lark';
                domainSwitched = true;
                continue;
            }

            if (pollRes?.client_id && pollRes?.client_secret) {
                onState?.({
                    phase: 'configuring',
                    qrUrl: '',
                    qrSvg: '',
                    agentKey,
                    agentName,
                    domain: currentDomain,
                    message: '扫码成功！正在自动启用飞书 WebSocket 长连接与机器人事件…',
                });

                // Best-effort auto-enable WebSocket subscription & card callback via application v7 API
                try {
                    const openBase = openBaseOf(currentDomain);
                    const tokRes = await fetchImpl(`${openBase}/open-apis/auth/v3/tenant_access_token/internal`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ app_id: pollRes.client_id, app_secret: pollRes.client_secret }),
                    });
                    const tokJson = await tokRes.json().catch(() => ({}));
                    if (tokJson?.tenant_access_token) {
                        const authHdr = {
                            Authorization: 'Bearer ' + tokJson.tenant_access_token,
                            'Content-Type': 'application/json',
                        };
                        await fetchImpl(`${openBase}/open-apis/application/v7/applications/${encodeURIComponent(pollRes.client_id)}/config`, {
                            method: 'PATCH',
                            headers: authHdr,
                            body: JSON.stringify({
                                event: {
                                    subscription_type: 'websocket',
                                    add_events: ['im.message.receive_v1'],
                                },
                            }),
                        }).catch(() => {});
                        await fetchImpl(`${openBase}/open-apis/application/v7/applications/${encodeURIComponent(pollRes.client_id)}/ability`, {
                            method: 'PATCH',
                            headers: authHdr,
                            body: JSON.stringify({ card_action_callback: { enable: true } }),
                        }).catch(() => {});
                    }
                } catch { /* non-fatal: user app may already have WS enabled */ }

                const result = {
                    appId: pollRes.client_id,
                    appSecret: pollRes.client_secret,
                    domain: currentDomain,
                    agentKey,
                    name: `调度官 · ${agentName}`,
                };
                onState?.({
                    phase: 'done',
                    qrUrl: '',
                    qrSvg: '',
                    agentKey,
                    agentName,
                    domain: currentDomain,
                    message: `飞书机器人「调度官 · ${agentName}」创建并连接成功！`,
                });
                await onCompleted?.(result);
                return;
            }

            if (pollRes?.error === 'slow_down') {
                intervalMs += 3_000;
            } else if (pollRes?.error === 'access_denied' || pollRes?.error === 'expired_token') {
                onState?.({
                    phase: 'error',
                    qrUrl: '',
                    qrSvg: '',
                    message: '飞书扫码已取消或过期：' + (pollRes.error_description || pollRes.error),
                });
                return;
            }
        }
        if (!signal?.aborted) {
            onState?.({ phase: 'error', qrUrl: '', qrSvg: '', message: '飞书扫码超时，请重新点击扫码配置' });
        }
    })().catch(err => {
        if (!signal?.aborted) {
            onState?.({ phase: 'error', qrUrl: '', qrSvg: '', message: '飞书扫码异常：' + (err?.message || err) });
        }
    });

    return initialState;
}
