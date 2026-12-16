import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { basename, extname, join } from 'node:path';
import { stripForSpeech } from '../groups/voice-engine.js';
import { transcodeToMp3, transcodeToOpus, transcodeToSilk, transcodeToWav16k } from './audio-codec.js';
import { detectLanIp } from './call-server.js';
import { createFeishuBotClient, startFeishuQrProvision } from './feishu-channel.js';
import { modelEffortsOf, normalizeEffort, parseSlashCommand, resolveModelChoice } from './slash-commands.js';
import { createWechatIlinkService } from './wechat-ilink.js';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

function safeFileName(raw = 'file.bin') {
    const clean = basename(String(raw || 'file.bin')).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
    return clean.slice(0, 120) || 'file.bin';
}

function guessMimeByExt(fileName = '') {
    const ext = extname(String(fileName)).toLowerCase();
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    if (ext === '.pdf') return 'application/pdf';
    if (ext === '.mp3') return 'audio/mpeg';
    if (ext === '.wav') return 'audio/wav';
    if (ext === '.opus' || ext === '.ogg') return 'audio/ogg';
    if (ext === '.mp4') return 'video/mp4';
    if (ext === '.txt' || ext === '.md' || ext === '.log') return 'text/plain';
    if (ext === '.json') return 'application/json';
    return 'application/octet-stream';
}

const VOICE_INTENT_RE = /回.{0,6}语音|发.{0,6}语音|语音(回复|回我|回答|播报|说)|用语音(回|说|讲)|说(句|段)话听|听.{0,6}声音|开口说/;

function defaultImConfig() {
    return {
        publicBaseUrl: '',
        wechat: {
            enabled: true,
            defaultAgentKey: '',
            voiceReplyMode: 'auto',
            bots: [],
            account: null,
            syncBuf: '',
            peerAgents: {},
            peerContextTokens: {},
            lastPeerId: '',
            lastTarget: null,
        },
        // 按 peer 记住 /model 与 /effort 的选择，重启后继续生效。
        peerPrefs: {},
        feishu: {
            bots: [],
            peerAgents: {},
            lastTarget: null,
        },
    };
}

function normalizeWechatBotRecord(raw, idx = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ('wechat-bot-' + (idx + 1));
    return {
        id,
        name: typeof raw.name === 'string' ? raw.name.trim() : '',
        agentKey: typeof raw.agentKey === 'string' ? raw.agentKey.trim() : '',
        enabled: raw.enabled !== false,
        voiceReplyMode: ['auto', 'always', 'off'].includes(raw.voiceReplyMode) ? raw.voiceReplyMode : 'auto',
        account: raw.account && typeof raw.account === 'object' ? { ...raw.account } : null,
        syncBuf: typeof raw.syncBuf === 'string' ? raw.syncBuf : '',
        peerContextTokens: raw.peerContextTokens && typeof raw.peerContextTokens === 'object' ? { ...raw.peerContextTokens } : {},
        lastPeerId: typeof raw.lastPeerId === 'string' ? raw.lastPeerId : (raw.account?.userId || ''),
    };
}

export function createImConfigStore(rootDir) {
    const imDir = rootDir ? join(rootDir, 'im') : null;
    const filePath = imDir ? join(imDir, 'config.json') : null;
    let state = defaultImConfig();

    if (filePath && existsSync(filePath)) {
        try {
            const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
            const parsedWxBots = Array.isArray(parsed?.wechat?.bots)
                ? parsed.wechat.bots.map((b, i) => normalizeWechatBotRecord(b, i)).filter(Boolean)
                : [];
            if (parsedWxBots.length === 0 && parsed?.wechat?.account?.token) {
                parsedWxBots.push({
                    id: 'wechat-primary',
                    name: '',
                    agentKey: typeof parsed.wechat.defaultAgentKey === 'string' ? parsed.wechat.defaultAgentKey.trim() : '',
                    enabled: parsed.wechat.enabled !== false,
                    voiceReplyMode: ['auto', 'always', 'off'].includes(parsed.wechat.voiceReplyMode) ? parsed.wechat.voiceReplyMode : 'auto',
                    account: { ...parsed.wechat.account },
                    syncBuf: typeof parsed.wechat.syncBuf === 'string' ? parsed.wechat.syncBuf : '',
                    peerContextTokens: { ...(parsed?.wechat?.peerContextTokens || {}) },
                    lastPeerId: typeof parsed.wechat.lastPeerId === 'string' && parsed.wechat.lastPeerId
                        ? parsed.wechat.lastPeerId
                        : (parsed.wechat.account?.userId || ''),
                });
            }
            state = {
                ...defaultImConfig(),
                ...(parsed && typeof parsed === 'object' ? parsed : {}),
                wechat: {
                    ...defaultImConfig().wechat,
                    ...(parsed?.wechat || {}),
                    bots: parsedWxBots,
                    peerAgents: { ...(parsed?.wechat?.peerAgents || {}) },
                    peerContextTokens: { ...(parsed?.wechat?.peerContextTokens || {}) },
                },
                peerPrefs: { ...(parsed?.peerPrefs && typeof parsed.peerPrefs === 'object' ? parsed.peerPrefs : {}) },
                feishu: {
                    ...defaultImConfig().feishu,
                    ...(parsed?.feishu || {}),
                    bots: Array.isArray(parsed?.feishu?.bots) ? parsed.feishu.bots : [],
                },
            };
        } catch { /* keep clean defaults */ }
    }

    const persist = () => {
        if (!filePath || !imDir) return;
        mkdirSync(imDir, { recursive: true });
        writeFileSync(filePath, JSON.stringify(state, null, 2), { mode: 0o600 });
        try { chmodSync(filePath, 0o600); } catch { /* ignore */ }
    };

    return {
        imDir,
        read: () => state,
        update(mutator) {
            mutator(state);
            persist();
            return state;
        },
    };
}

export function createMarshalImGateway({
    rootDir,
    listAgents,
    lookupMember,
    ensureAgentSession,
    dshSurface,
    sessionController,
    localDirectAdapter,
    voiceEngine,
    describeTool,
    webOrigin,
    hubBaseUrl = '',
    deviceId = '',
    isSystemPromptMounted = () => false,
    eventBus,
    fetchImpl = globalThis.fetch,
    WebSocketImpl,
    wechatBaseUrl,
    wechatCdnBaseUrl,
    wechatAcctwebBaseUrl,
    wechatRealnamePollIntervalMs,
    wechatQrPollIntervalMs,
    turnInactivityTimeoutMs = 300_000,
    turnMaxWallTimeoutMs = 30 * 60_000,
    typingRefreshIntervalMs = 15_000,
    logger = console,
}) {
    const normalizedHubBaseUrl = typeof hubBaseUrl === 'string' && /^https?:\/\//i.test(hubBaseUrl.trim())
        ? hubBaseUrl.trim().replace(/\/+$/, '')
        : '';
    const store = createImConfigStore(rootDir);
    const inboxRoot = store.imDir ? join(store.imDir, 'inbox') : null;
    const wechatClients = new Map();
    const feishuClients = new Map();
    const sessionQueues = new Map();
    const activeTurnAborts = new Map();
    const stoppedTurnControllers = new WeakSet();
    const activeSessionPrompts = new Map();
    const activeImTurnTargets = new Map();
    const sessionToAgentKey = new Map();
    let lastKnownAgents = [];
    const callTickets = new Map();
    const recentActivity = [];

    const lastProactiveVoiceAt = new Map();
    const lastProactiveSendInfo = new Map();
    let attachedCallServer = null;
    let attachedHubVoiceTunnel = null;
    let wechatProvisionTarget = { agentKey: '', agentName: '', botId: '', name: '', bindOwnerMode: 'self' };
    let feishuProvisionAbort = null;
    let feishuProvisionState = { phase: 'idle', qrUrl: '', qrSvg: '', message: '', agentKey: '', agentName: '', botId: '' };
    let disposed = false;

    const emitChanged = () => {
        if (!disposed) eventBus?.emit?.('im.changed', {});
    };

    const recordActivity = entry => {
        recentActivity.unshift({ id: randomUUID(), at: Date.now(), ...entry });
        if (recentActivity.length > 30) recentActivity.length = 30;
        emitChanged();
    };

    const resolveCallBaseUrl = () => {
        const cfg = store.read();
        if (cfg.publicBaseUrl && /^https?:\/\//i.test(cfg.publicBaseUrl.trim())) {
            return cfg.publicBaseUrl.trim().replace(/\/+$/, '');
        }
        if (normalizedHubBaseUrl) {
            return normalizedHubBaseUrl;
        }
        if (attachedCallServer?.getEndpoints) {
            const ep = attachedCallServer.getEndpoints();
            if (ep?.httpBaseUrl) return ep.httpBaseUrl;
        }
        const rawOrigin = typeof webOrigin === 'function' ? webOrigin() : '';
        if (typeof rawOrigin === 'string' && rawOrigin) {
            try {
                const u = new URL(rawOrigin);
                if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
                    const lan = detectLanIp();
                    if (lan) u.hostname = lan;
                }
                return u.origin;
            } catch { /* ignore */ }
        }
        const lan = detectLanIp();
        return lan ? ('http://' + lan + ':51088') : 'http://127.0.0.1:51088';
    };

    const resolveCallUrls = (agentKey, ticket) => {
        const cfg = store.read();
        const customPublic = cfg.publicBaseUrl && /^https?:\/\//i.test(cfg.publicBaseUrl.trim())
            ? cfg.publicBaseUrl.trim().replace(/\/+$/, '')
            : '';
        const publicOrHub = customPublic || normalizedHubBaseUrl;
        const ep = attachedCallServer?.getEndpoints ? attachedCallServer.getEndpoints() : null;
        const primaryBase = publicOrHub || ep?.httpBaseUrl || resolveCallBaseUrl();
        const useHubQuery = Boolean(normalizedHubBaseUrl && !customPublic && deviceId);
        const qs = new URLSearchParams({
            ...(useHubQuery ? { deviceId } : {}),
            agentKey: agentKey || '',
            ticket: ticket || '',
        }).toString();
        const url = primaryBase + '/marshal/voice/call?' + qs;
        const primaryIsHttps = primaryBase.startsWith('https://');
        const httpsCallUrl = (!publicOrHub && ep?.httpsBaseUrl)
            ? (ep.httpsBaseUrl + '/marshal/voice/call?' + qs)
            : (primaryIsHttps ? url : '');
        const localCallUrl = (!primaryIsHttps && ep?.localHttpBaseUrl)
            ? (ep.localHttpBaseUrl + '/marshal/voice/call?' + new URLSearchParams({ agentKey: agentKey || '', ticket: ticket || '' }).toString())
            : '';
        const localPingUrl = (!primaryIsHttps && ep?.localHttpBaseUrl)
            ? (ep.localHttpBaseUrl + '/marshal/voice/ping')
            : '';
        const caCertUrl = (!publicOrHub && ep?.hasCaCert && ep?.httpBaseUrl && ticket)
            ? (ep.httpBaseUrl + '/marshal/voice/ca.cer?' + new URLSearchParams({ ticket }).toString())
            : '';
        return { url, httpsCallUrl, localCallUrl, localPingUrl, caCertUrl };
    };

    const mintCallTicket = (agentKey, ttlMs = 30 * 60_000) => {
        const now = Date.now();
        for (const [k, v] of callTickets) {
            if (v.expiresAt <= now) callTickets.delete(k);
        }
        const ticket = 'mcall_' + randomBytes(18).toString('base64url');
        const expiresAt = now + ttlMs;
        callTickets.set(ticket, { agentKey, expiresAt });
        attachedHubVoiceTunnel?.registerTicket?.(ticket, expiresAt);
        const urls = resolveCallUrls(agentKey, ticket);
        return {
            ticket,
            url: urls.url,
            ...(urls.httpsCallUrl ? { httpsUrl: urls.httpsCallUrl } : {}),
            expiresAt,
        };
    };

    const verifyCallTicket = (ticket, requestedAgentKey = '') => {
        if (typeof ticket !== 'string' || !ticket.startsWith('mcall_')) return null;
        const entry = callTickets.get(ticket);
        if (!entry) return null;
        if (Date.now() > entry.expiresAt) {
            callTickets.delete(ticket);
            return null;
        }
        if (requestedAgentKey && entry.agentKey && entry.agentKey !== requestedAgentKey) {
            return null;
        }
        return entry;
    };

    const resolveAgentByQuery = (agents, query) => {
        if (!query) return null;
        const q = String(query).trim();
        if (!q) return null;
        const num = Number(q);
        if (Number.isInteger(num) && num >= 1 && num <= agents.length) {
            return agents[num - 1];
        }
        return agents.find(a =>
            a.agentKey === q || a.agentId === q || a.name === q || a.name?.toLowerCase() === q.toLowerCase(),
        ) || agents.find(a => a.name && a.name.includes(q)) || null;
    };

    const pickDefaultAgent = (agents, preferredKey = '') => {
        if (preferredKey) {
            const found = agents.find(a => a.agentKey === preferredKey || a.agentId === preferredKey);
            if (found) return found;
        }
        return agents.find(a => a.isPrimary) || agents[0] || null;
    };

    const extractInlineAgentMention = (text, agents) => {
        const trimmed = String(text || '').trim();
        if (!trimmed.startsWith('@')) return null;
        const sorted = [...agents].filter(a => a?.name).sort((a, b) => b.name.length - a.name.length);
        for (const candidate of sorted) {
            const prefix = '@' + candidate.name;
            if (trimmed === prefix) {
                return { agent: candidate, restText: '', switchOnly: true };
            }
            if (trimmed.startsWith(prefix) && /^[\s,，:：]/.test(trimmed.slice(prefix.length))) {
                return {
                    agent: candidate,
                    restText: trimmed.slice(prefix.length).replace(/^[\s,，:：]+/, '').trim(),
                    switchOnly: false,
                };
            }
        }
        return null;
    };

    const saveInboxFile = (data, fileName) => {
        if (!inboxRoot || !Buffer.isBuffer(data)) return null;
        const day = new Date().toISOString().slice(0, 10);
        const dir = join(inboxRoot, day);
        mkdirSync(dir, { recursive: true });
        const target = join(dir, Date.now().toString(36) + '-' + randomUUID().slice(0, 6) + '-' + safeFileName(fileName));
        writeFileSync(target, data);
        return target;
    };

    const truncateSpokenCleanly = (input, maxChars = 360) => {
        const clean = String(input || '').trim();
        if (clean.length <= maxChars) return clean;
        const head = clean.slice(0, maxChars);
        let cut = -1;
        for (const sep of ['。', '！', '？', '；', '\n', '，']) {
            const idx = head.lastIndexOf(sep);
            if (idx >= Math.floor(maxChars * 0.55) && idx > cut) cut = idx + 1;
        }
        return (cut > 0 ? head.slice(0, cut) : head).trim();
    };

    const synthesizeAgentVoice = async (targetAgent, rawText) => {
        if (!voiceEngine?.synthesizeTts) return null;
        const spoken = truncateSpokenCleanly(
            stripForSpeech(String(rawText || '')).replace(/【[^】]{1,20}】/g, ''),
            360,
        );
        if (!spoken) return null;
        const profile = voiceEngine.resolveVoiceParams
            ? voiceEngine.resolveVoiceParams(targetAgent)
            : {};
        try {
            const out = await voiceEngine.synthesizeTts({
                text: spoken,
                provider: profile.provider,
                voice: profile.voice,
                rate: profile.rate,
                pitch: profile.pitch,
            });
            return out ? { ...out, spoken } : null;
        } catch (err) {
            logger.warn?.('[marshal-im] TTS synthesis failed: ' + (err?.message || err));
            return null;
        }
    };

    const proactiveKeyOf = (channel, botId, targetId) => (
        channel + ':' + (botId || 'default') + ':' + (targetId || '')
    );

    const botMatchesAgent = (bot, wantedKey, agentsList = lastKnownAgents) => {
        if (!bot || !wantedKey) return false;
        if (bot.agentKey && bot.agentKey === wantedKey) return true;
        if (Array.isArray(agentsList) && agentsList.length > 0) {
            const bound = pickDefaultAgent(agentsList, bot.agentKey);
            const wanted = agentsList.find(a =>
                a.agentKey === wantedKey || a.agentId === wantedKey || a.name === wantedKey,
            );
            if (bound && wanted && bound.agentKey === wanted.agentKey) return true;
            if (bound && bound.agentKey === wantedKey) return true;
        }
        return false;
    };

    const syncLegacyWechatFields = s => {
        const bots = Array.isArray(s.wechat.bots) ? s.wechat.bots : [];
        const primary = bots.find(b => b.enabled !== false && b.account?.token)
            || bots.find(b => b.account?.token)
            || bots[0]
            || null;
        if (primary) {
            s.wechat.account = primary.account ? { ...primary.account } : null;
            s.wechat.syncBuf = primary.syncBuf || '';
            if (primary.lastPeerId) s.wechat.lastPeerId = primary.lastPeerId;
            if (primary.agentKey && !s.wechat.defaultAgentKey) s.wechat.defaultAgentKey = primary.agentKey;
            if (primary.voiceReplyMode) s.wechat.voiceReplyMode = primary.voiceReplyMode;
        } else {
            s.wechat.account = null;
            s.wechat.syncBuf = '';
        }
    };

    const findWechatBot = ({ botId = '', agentKey = '', strictAgent = false, agents = lastKnownAgents } = {}) => {
        const cfg = store.read();
        const bots = Array.isArray(cfg.wechat.bots) ? cfg.wechat.bots : [];
        if (botId) {
            const byId = bots.find(b => b.id === botId || b.account?.accountId === botId);
            if (byId) return byId;
        }
        if (agentKey) {
            const byAgentBound = bots.find(b => b.enabled !== false && b.account?.token && botMatchesAgent(b, agentKey, agents));
            if (byAgentBound) return byAgentBound;
            const byAgentAny = bots.find(b => botMatchesAgent(b, agentKey, agents));
            if (byAgentAny || strictAgent) return byAgentAny || null;
        }
        if (strictAgent) return null;
        if (cfg.wechat.lastTarget?.botId) {
            const byLast = bots.find(b => b.id === cfg.wechat.lastTarget.botId && b.enabled !== false && b.account?.token);
            if (byLast) return byLast;
        }
        return bots.find(b => b.enabled !== false && b.account?.token) || bots[0] || null;
    };

    const resolveWechatClient = ({ botId = '', agentKey = '', strictAgent = false, agents = lastKnownAgents } = {}) => {
        const bot = findWechatBot({ botId, agentKey, strictAgent, agents });
        const client = bot ? (wechatClients.get(bot.id)?.client || null) : null;
        return { bot, client };
    };

    const findFeishuBot = ({ botId = '', agentKey = '', strictAgent = false, agents = lastKnownAgents } = {}) => {
        const cfg = store.read();
        const bots = Array.isArray(cfg.feishu.bots) ? cfg.feishu.bots : [];
        if (botId) {
            const byId = bots.find(b => b.id === botId || b.appId === botId);
            if (byId) return byId;
        }
        if (agentKey) {
            const byAgentEnabled = bots.find(b => b.enabled !== false && botMatchesAgent(b, agentKey, agents));
            if (byAgentEnabled) return byAgentEnabled;
            const byAgentAny = bots.find(b => botMatchesAgent(b, agentKey, agents));
            if (byAgentAny || strictAgent) return byAgentAny || null;
        }
        if (strictAgent) return null;
        if (cfg.feishu.lastTarget?.botId) {
            const byLast = bots.find(b => b.id === cfg.feishu.lastTarget.botId && b.enabled !== false);
            if (byLast) return byLast;
        }
        return bots.find(b => b.enabled !== false) || bots[0] || null;
    };

    const resolveBotVoiceMode = (cfgObj, msg) => {
        if (msg.channel === 'feishu') {
            return cfgObj.feishu.bots.find(b => b.id === msg.botId)?.voiceReplyMode || msg.voiceReplyMode || 'auto';
        }
        return cfgObj.wechat.bots?.find(b => b.id === msg.botId)?.voiceReplyMode
            || msg.voiceReplyMode
            || cfgObj.wechat.voiceReplyMode
            || 'auto';
    };

    const deliverFileToChannel = async ({ channel, botId, agentKey, chatId, peerId, contextToken, filePath, replyToMessageId }) => {
        if (!filePath || !existsSync(filePath)) throw new Error('文件不存在: ' + filePath);
        const st = statSync(filePath);
        if (!st.isFile()) throw new Error('目标不是普通文件: ' + filePath);
        const data = readFileSync(filePath);
        const fileName = basename(filePath);
        const ext = extname(fileName).toLowerCase();
        const isImg = IMAGE_EXTS.has(ext);
        const mime = guessMimeByExt(fileName);

        if (channel === 'wechat') {
            const { bot, client } = resolveWechatClient({ botId, agentKey });
            if (!client) throw new Error('微信机器人未连接');
            const effectivePeerId = peerId || bot?.lastPeerId || bot?.account?.userId || store.read().wechat.lastPeerId;
            const effectiveCtx = contextToken
                || bot?.peerContextTokens?.[effectivePeerId]
                || bot?.account?.lastContextToken
                || store.read().wechat.peerContextTokens?.[effectivePeerId]
                || store.read().wechat.account?.lastContextToken;
            if (isImg) return await client.sendImage({ to: effectivePeerId, data, fileName, contextToken: effectiveCtx });
            return await client.sendFile({ to: effectivePeerId, data, fileName, contextToken: effectiveCtx });
        }
        if (channel === 'feishu') {
            const fsBot = findFeishuBot({ botId, agentKey });
            const client = (fsBot ? feishuClients.get(fsBot.id) : null) || (botId ? feishuClients.get(botId) : [...feishuClients.values()][0]);
            if (!client) throw new Error('飞书机器人未连接');
            if (isImg) return await client.sendImage({ chatId, data, fileName, mime, replyToMessageId });
            return await client.sendFile({ chatId, data, fileName, replyToMessageId });
        }
        throw new Error('未知 IM 渠道: ' + channel);
    };

    const deliverVoiceReply = async ({ channel, botId, agentKey, chatId, peerId, contextToken, replyToMessageId, targetAgent, text }) => {
        const tts = await synthesizeAgentVoice(targetAgent, text);
        if (!tts?.audio) return false;
        if (channel === 'feishu') {
            const fsBot = findFeishuBot({ botId, agentKey: agentKey || targetAgent?.agentKey });
            const client = (fsBot ? feishuClients.get(fsBot.id) : null) || (botId ? feishuClients.get(botId) : [...feishuClients.values()][0]);
            if (!client) return false;
            const opus = await transcodeToOpus(tts.audio, tts.mime);
            await client.sendVoiceOpus({
                chatId,
                opusData: opus?.opus || null,
                durationMs: opus?.durationMs || 2500,
                fallbackData: tts.audio,
                fallbackFileName: 'reply.mp3',
                replyToMessageId,
            });
            return true;
        }
        if (channel === 'wechat') {
            const cfgNow = store.read();
            const { bot, client } = resolveWechatClient({ botId, agentKey: agentKey || targetAgent?.agentKey });
            if (!client) return false;
            const effectivePeerId = peerId || bot?.lastPeerId || bot?.account?.userId || cfgNow.wechat.lastPeerId;
            const effectiveCtxToken = contextToken
                || bot?.peerContextTokens?.[effectivePeerId]
                || bot?.account?.lastContextToken
                || cfgNow.wechat.peerContextTokens?.[effectivePeerId]
                || cfgNow.wechat.account?.lastContextToken;
            const mp3 = await transcodeToMp3(tts.audio, tts.mime);
            const mp3Bytes = mp3?.mp3 || tts.audio;
            const estSeconds = Math.max(1, Math.min(99, Math.round(
                mp3?.mp3 ? (mp3Bytes.length / 6000) : ((tts.spoken?.length || 12) / 4.5),
            )));
            const voiceFileName = safeFileName((targetAgent?.name || '丞相') + '语音_' + estSeconds + '秒.mp3');
            await client.sendVoice({
                to: effectivePeerId,
                fallbackData: mp3Bytes,
                fallbackFileName: voiceFileName,
                text: tts.spoken || '',
                contextToken: effectiveCtxToken,
            });
            return true;
        }
        return false;
    };

    const sendPlainReply = async ({ channel, botId, agentKey, chatId, peerId, contextToken, replyToMessageId, title, text, callUrl }) => {
        if (channel === 'wechat') {
            const { bot, client } = resolveWechatClient({ botId, agentKey });
            if (!client) throw new Error('微信机器人未连接');
            const effectivePeerId = peerId || bot?.lastPeerId || bot?.account?.userId || store.read().wechat.lastPeerId;
            const effectiveCtx = contextToken
                || bot?.peerContextTokens?.[effectivePeerId]
                || bot?.account?.lastContextToken
                || store.read().wechat.peerContextTokens?.[effectivePeerId]
                || store.read().wechat.account?.lastContextToken;
            const full = callUrl ? (text + '\n\n📞 实时语音通话：' + callUrl) : text;
            return await client.sendText({ to: effectivePeerId, text: full, contextToken: effectiveCtx });
        }
        const fsBot = findFeishuBot({ botId, agentKey });
        const client = (fsBot ? feishuClients.get(fsBot.id) : null) || (botId ? feishuClients.get(botId) : [...feishuClients.values()][0]);
        if (!client) throw new Error('飞书机器人未连接');
        return await client.sendCard({
            chatId,
            title: title || '调度官',
            markdown: text,
            ...(callUrl ? { callUrl, callLabel: '📞 立即开启实时语音通话' } : {}),
            replyToMessageId,
        });
    };

    // ── /model、/effort：按 peer 记住模型与思考强度 ─────────────────────────
    // 选择走宿主既有通路：dshSurface.controls() 读目录，sessionController.selectModel() 落选择。
    // 不发明新 API；宿主缺这两样能力时如实回报「不支持」。
    const appliedPeerPrefs = new Map();

    const ensureTrackedAgentSession = async (agent, opts) => {
        const sid = await ensureAgentSession(agent, opts);
        if (sid && agent?.agentKey) sessionToAgentKey.set(sid, agent.agentKey);
        return sid;
    };

    const readPeerPrefs = (peerKey, legacyKey = '') => {
        const all = store.read().peerPrefs;
        const prefs = all?.[peerKey] || (legacyKey ? all?.[legacyKey] : null);
        return prefs && typeof prefs === 'object' ? prefs : {};
    };

    const writePeerPrefs = (peerKey, patch) => {
        store.update(s => {
            if (!s.peerPrefs || typeof s.peerPrefs !== 'object') s.peerPrefs = {};
            const prev = s.peerPrefs[peerKey] && typeof s.peerPrefs[peerKey] === 'object' ? s.peerPrefs[peerKey] : {};
            s.peerPrefs[peerKey] = { ...prev, ...patch };
        });
        appliedPeerPrefs.delete(peerKey);
    };

    const readModelControls = async sessionId => {
        if (typeof dshSurface?.controls !== 'function') return null;
        try {
            return await dshSurface.controls(sessionId, AbortSignal.timeout(5_000));
        } catch (err) {
            logger.warn?.('[marshal-im] 读取模型目录失败: ' + (err?.message || err));
            return null;
        }
    };

    const splitModelRoute = modelId => {
        const raw = String(modelId || '').trim();
        const slash = raw.indexOf('/');
        return slash > 0
            ? { provider: raw.slice(0, slash), model: raw.slice(slash + 1) }
            : { provider: undefined, model: raw };
    };

    const selectSessionModel = async ({ sessionId, modelId, effort }) => {
        if (!sessionId) throw new Error('当前对话还没有可用会话');
        const route = splitModelRoute(modelId);
        if (!route.model) throw new Error('缺少模型标识');
        if (typeof sessionController?.selectModel !== 'function') throw new Error('宿主未开放模型切换接口');
        await sessionController.selectModel({
            sessionId,
            ...(route.provider ? { provider: route.provider } : {}),
            model: route.model,
            ...(effort ? { reasoningEffort: effort } : {}),
        });
    };

    // 重启或换会话后，在回合开始前补一次选择；同一 peer + 会话只做一次，不产生 agent turn。
    const applyPeerModelPrefs = async ({ peerKey, legacyPeerKey = '', sessionId }) => {
        const prefs = readPeerPrefs(peerKey, legacyPeerKey);
        if (!prefs.model || typeof sessionController?.selectModel !== 'function') return;
        const signature = sessionId + '\u0000' + prefs.model + '\u0000' + (prefs.effort || '');
        if (appliedPeerPrefs.get(peerKey) === signature) return;
        try {
            await selectSessionModel({ sessionId, modelId: prefs.model, effort: prefs.effort });
            appliedPeerPrefs.set(peerKey, signature);
        } catch (err) {
            logger.warn?.('[marshal-im] 应用 peer 模型偏好失败: ' + (err?.message || err));
        }
    };

    const cancelHostTurn = async (sid) => {
        if (!sid) return;
        try {
            const active = await dshSurface?.activeTurn?.(sid);
            if (active && typeof dshSurface?.cancelTurn === 'function') {
                await dshSurface.cancelTurn({ sessionId: sid, turnId: active.turnId, runtimeEpoch: active.runtimeEpoch });
                return;
            }
        } catch { /* fall through to sessionController.cancel */ }
        try {
            if (typeof sessionController?.cancel === 'function') {
                await sessionController.cancel({ sessionId: sid });
            }
        } catch { /* best effort */ }
    };

    const runAgentTurn = async ({ sessionId, promptText, systemContext = '', files, images, savedImageFiles, onProgress, onPresentedFile }) => {
        const prev = sessionQueues.get(sessionId) || Promise.resolve();
        let releaseQueue;
        const gate = new Promise(r => { releaseQueue = r; });
        sessionQueues.set(sessionId, prev.then(() => gate, () => gate));

        await prev.catch(() => {});
        const requestId = 'marshal-im-' + randomUUID();
        const turnCtrl = new AbortController();
        activeTurnAborts.set(sessionId, turnCtrl);

        let turnTimedOut = false;
        let inactivityTimer = null;
        const triggerTimeout = () => {
            if (turnCtrl.signal.aborted) return;
            turnTimedOut = true;
            turnCtrl.abort();
            void cancelHostTurn(sessionId);
        };
        const touchActivity = () => {
            if (inactivityTimer) clearTimeout(inactivityTimer);
            if (turnCtrl.signal.aborted) return;
            inactivityTimer = setTimeout(triggerTimeout, Math.max(5_000, turnInactivityTimeoutMs));
            inactivityTimer.unref?.();
        };
        touchActivity();
        const wallTimer = setTimeout(triggerTimeout, Math.max(10_000, turnMaxWallTimeoutMs));
        wallTimer.unref?.();

        let fullText = '';
        let postToolText = '';
        let rawDurableText = '';
        let rawPostToolText = '';
        let rawStreamText = '';
        let rawStreamPostToolText = '';
        let sawTool = false;
        let rawSawTool = false;
        let toolCount = 0;
        let rawToolCount = 0;
        let turnFailed = false;
        let turnBlocked = false;
        let sawOurTurnEnd = false;
        let promptDispatched = false;
        const presentedPaths = new Set();
        const pendingDeliveries = [];

        const rawFollowCtrl = new AbortController();
        const adapterFollowCtrl = new AbortController();
        const stopStreams = () => {
            rawFollowCtrl.abort();
            adapterFollowCtrl.abort();
        };
        turnCtrl.signal.addEventListener('abort', stopStreams, { once: true });

        const hasRawFollow = typeof sessionController?.follow === 'function';
        let markRawReady;
        const rawReady = hasRawFollow
            ? new Promise(r => { markRawReady = r; setTimeout(r, 5_000).unref?.(); })
            : Promise.resolve();

        const rawFollowDone = hasRawFollow
            ? (async () => {
                let baselineSeq = 0;
                let candidateTurnId = null;
                let confirmedTurnId = null;

                const resetTurnBuffers = () => {
                    rawDurableText = '';
                    rawPostToolText = '';
                    rawStreamText = '';
                    rawStreamPostToolText = '';
                    rawSawTool = false;
                    rawToolCount = 0;
                };

                const isOurTurn = (evTurn) => {
                    if (confirmedTurnId !== null) {
                        return evTurn == null || confirmedTurnId === '__matched__' || String(evTurn) === String(confirmedTurnId);
                    }
                    if (candidateTurnId !== null) {
                        return evTurn == null || String(evTurn) === String(candidateTurnId);
                    }
                    return false;
                };

                const processRawEvent = (ev) => {
                    if (!ev || typeof ev !== 'object') return false;
                    const evTurn = ev.data?.turn;

                    if (ev.type === 'turn/start') {
                        if (confirmedTurnId === null && (promptDispatched || (Number.isSafeInteger(ev.seq) && ev.seq > baselineSeq))) {
                            candidateTurnId = evTurn != null ? String(evTurn) : '__started__';
                            resetTurnBuffers();
                            touchActivity();
                        }
                        return false;
                    }

                    if (ev.type === 'user/message') {
                        const rpcId = ev.data?.source?.rpcId;
                        if (rpcId === requestId) {
                            confirmedTurnId = candidateTurnId ?? (evTurn != null ? String(evTurn) : '__matched__');
                            touchActivity();
                        } else if (typeof rpcId === 'string' && rpcId !== '' && confirmedTurnId === null) {
                            // Another caller's turn started ahead of ours; discard candidate and wait for our requestId.
                            candidateTurnId = null;
                            resetTurnBuffers();
                        }
                        return false;
                    }

                    if (!isOurTurn(evTurn)) return false;
                    touchActivity();

                    if (ev.type === 'tool/call') {
                        rawSawTool = true;
                        rawToolCount += 1;
                        rawPostToolText = '';
                        rawStreamPostToolText = '';
                    } else if (ev.type === 'tool/result') {
                        rawStreamPostToolText = '';
                    } else if (ev.type === 'assistant/message') {
                        const blocks = Array.isArray(ev.data?.message?.content) ? ev.data.message.content : [];
                        const msgText = blocks
                            .filter(b => b?.type === 'text' && typeof b.text === 'string')
                            .map(b => b.text)
                            .join('\n')
                            .trim();
                        if (msgText) {
                            rawDurableText = msgText;
                            if (rawSawTool) rawPostToolText = msgText;
                        }
                    } else if (ev.type === 'deliverables/presented') {
                        for (const f of ev.data?.files || []) {
                            if (typeof f?.path === 'string' && f.path && !presentedPaths.has(f.path)) {
                                presentedPaths.add(f.path);
                                pendingDeliveries.push(Promise.resolve(onPresentedFile?.(f.path)).catch(err => {
                                    logger.warn?.('[marshal-im] deliverable forward failed: ' + (err?.message || err));
                                }));
                            }
                        }
                    } else if (ev.type === 'turn/end') {
                        const endReason = String(ev.data?.reason || '');
                        turnFailed = ['failed', 'error'].includes(endReason);
                        turnBlocked = endReason === 'blocked';
                        sawOurTurnEnd = true;
                        adapterFollowCtrl.abort();
                        return true;
                    }
                    return false;
                };

                let followRetries = 0;
                try {
                    while (!rawFollowCtrl.signal.aborted && !sawOurTurnEnd && followRetries < 15) {
                        try {
                            for await (const pkt of sessionController.follow({ address: { kind: 'session', sessionId }, maxMessages: 16, assistantStream: true }, rawFollowCtrl.signal)) {
                                if (pkt?.type === 'snapshot') {
                                    if (!promptDispatched) {
                                        baselineSeq = Number.isSafeInteger(pkt.cursor) ? pkt.cursor : 0;
                                    }
                                    markRawReady?.();
                                    if (promptDispatched && Array.isArray(pkt.records)) {
                                        const events = pkt.records.map(r => r?.event).filter(Boolean);
                                        const myIdx = events.findIndex(e => e.type === 'user/message' && e.data?.source?.rpcId === requestId);
                                        if (myIdx >= 0) {
                                            let startIdx = myIdx;
                                            while (startIdx > 0 && events[startIdx].type !== 'turn/start') startIdx -= 1;
                                            for (let i = startIdx; i < events.length; i += 1) {
                                                if (processRawEvent(events[i])) return;
                                            }
                                        }
                                    }
                                    continue;
                                }
                                markRawReady?.();
                                if (rawFollowCtrl.signal.aborted) break;

                                if (pkt?.type === 'assistant-stream') {
                                    if (confirmedTurnId !== null || candidateTurnId !== null) {
                                        touchActivity();
                                        const chunk = pkt.frame?.type === 'chunk' ? pkt.frame.chunk : null;
                                        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
                                            rawStreamText += chunk.text;
                                            if (rawSawTool) rawStreamPostToolText += chunk.text;
                                        }
                                    }
                                    continue;
                                }

                                const ev = pkt?.event;
                                if (!ev) continue;
                                if (processRawEvent(ev)) return;
                            }
                        } catch {
                            // Cold unmigrated sessions throw session/projections-unavailable until prompt() resumes & migrates them; unblock prompt() and reconnect!
                            markRawReady?.();
                        }
                        if (sawOurTurnEnd || rawFollowCtrl.signal.aborted) break;
                        followRetries += 1;
                        await new Promise(r => {
                            const t = setTimeout(r, Math.min(800, 120 * followRetries));
                            t.unref?.();
                            rawFollowCtrl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
                        });
                    }
                } finally { markRawReady?.(); }
            })()
            : Promise.resolve();

        const adapterFollowDone = (async () => {
            if (!localDirectAdapter?.follow) return;
            let sawAdapterTurnStart = false;
            let adapterRetries = 0;
            while (!adapterFollowCtrl.signal.aborted && !sawOurTurnEnd && adapterRetries < 12) {
                try {
                    for await (const frame of localDirectAdapter.follow(sessionId, adapterFollowCtrl.signal)) {
                        if (adapterFollowCtrl.signal.aborted) break;
                        const kind = frame?.kind;
                        const p = frame?.payload ?? {};
                        if (kind === 'turn.started') {
                            if (!promptDispatched) continue;
                            sawAdapterTurnStart = true;
                            touchActivity();
                            onProgress?.('正在思考…', toolCount, '');
                        } else if (!sawAdapterTurnStart) {
                            continue;
                        } else if (kind === 'tool.started') {
                            touchActivity();
                            sawTool = true;
                            postToolText = '';
                            toolCount += 1;
                            const label = describeTool ? describeTool(p.tool) : (p.tool || '工具');
                            onProgress?.('正在执行：' + label + '（第 ' + toolCount + ' 步）', toolCount, fullText);
                        } else if (kind === 'tool.completed') {
                            touchActivity();
                            postToolText = '';
                            onProgress?.('已完成第 ' + toolCount + ' 步，正在整理结论…', toolCount, fullText);
                        } else if (kind === 'message.delta' && typeof p.text === 'string') {
                            touchActivity();
                            fullText += p.text;
                            if (sawTool) postToolText += p.text;
                        } else if (kind === 'message.completed' && typeof p.text === 'string' && !p.chunkIndex) {
                            touchActivity();
                            fullText = p.text;
                            if (sawTool) postToolText = p.text;
                        } else if (kind === 'turn.completed') {
                            sawOurTurnEnd = true;
                            if (!hasRawFollow) turnFailed = p.state === 'failed';
                            return;
                        }
                    }
                } catch { /* retry if cold session not yet migrated */ }
                if (sawOurTurnEnd || adapterFollowCtrl.signal.aborted) break;
                adapterRetries += 1;
                await new Promise(r => {
                    const t = setTimeout(r, Math.min(800, 120 * adapterRetries));
                    t.unref?.();
                    adapterFollowCtrl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
                });
            }
        })();

        if (systemContext) activeSessionPrompts.set(sessionId, systemContext);
        try {
            if (!dshSurface?.prompt) throw new Error('宿主 DSH 会话驱动不可用');
            await rawReady;
            promptDispatched = true;
            touchActivity();
            try {
                await dshSurface.prompt({
                    sessionId,
                    text: promptText,
                    requestId,
                    ...(files?.length ? { files } : {}),
                    ...(images?.length ? { images } : {}),
                });
            } catch (promptErr) {
                const errText = String(promptErr?.message || promptErr || '');
                const hasImageInput = (images?.length > 0) || (files?.some(f => String(f.mime || '').startsWith('image/')));
                if (hasImageInput && /does not support image|attachment-invalid|MODEL_DOES_NOT_SUPPORT_IMAGES|image input|Declared image type|unsupported image|AttachmentError/i.test(errText)) {
                    const fallbackFiles = [
                        ...(files || []).map(f => ({ ...f, mime: String(f.mime || '').startsWith('image/') ? 'application/octet-stream' : f.mime })),
                        ...(savedImageFiles || []).map(f => ({ name: f.name, mime: 'application/octet-stream', path: f.path })),
                    ];
                    const savedPaths = (savedImageFiles || []).map(f => f.path).filter(Boolean);
                    const note = savedPaths.length > 0
                        ? ('\n\n[系统注：当前主模型不支持直传多模态图片块，已将用户发来的图片保存至本地路径：' + savedPaths.join(' , ') + ' ；如需看图请调用支持视觉的子智能体或本机识图/OCR工具处理]')
                        : '\n\n[系统注：当前主模型不支持直传图片多模态输入]';
                    await dshSurface.prompt({
                        sessionId,
                        text: promptText + note,
                        requestId,
                        ...(fallbackFiles.length ? { files: fallbackFiles } : {}),
                    });
                } else {
                    throw promptErr;
                }
            }
            await Promise.all([adapterFollowDone, rawFollowDone]);
            if (pendingDeliveries.length > 0) await Promise.allSettled(pendingDeliveries);
        } finally {
            if (systemContext && activeSessionPrompts.get(sessionId) === systemContext) {
                activeSessionPrompts.delete(sessionId);
            }
            if (inactivityTimer) clearTimeout(inactivityTimer);
            clearTimeout(wallTimer);
            stopStreams();
            turnCtrl.signal.removeEventListener('abort', stopStreams);
            turnCtrl.abort();
            if (activeTurnAborts.get(sessionId) === turnCtrl) activeTurnAborts.delete(sessionId);
            releaseQueue();
        }

        const cancelledByUser = stoppedTurnControllers.has(turnCtrl);
        const effectiveToolCount = Math.max(toolCount, rawToolCount);
        const usedTools = sawTool || rawSawTool;
        let rawAnswer = (usedTools ? (rawPostToolText.trim() || postToolText.trim() || rawStreamPostToolText.trim()) : '')
            || rawDurableText.trim()
            || fullText.trim()
            || rawStreamText.trim();

        // Strictly requestId-scoped snapshot fallback (never touches historical messages from earlier turns!)
        if (!rawAnswer && !turnFailed && !turnTimedOut && !cancelledByUser) {
            if (hasRawFollow) {
                try {
                    const iter = sessionController.follow({ address: { kind: 'session', sessionId }, maxMessages: 40 }, AbortSignal.timeout(5_000))[Symbol.asyncIterator]();
                    try {
                        const first = await iter.next();
                        const snap = first?.value;
                        if (snap?.type === 'snapshot' && Array.isArray(snap.records)) {
                            const evs = snap.records.map(r => r?.event).filter(Boolean);
                            const myIdx = evs.findIndex(e => e.type === 'user/message' && e.data?.source?.rpcId === requestId);
                            if (myIdx >= 0) {
                                const afterMine = evs.slice(myIdx + 1).filter(e => e.type === 'assistant/message');
                                for (let i = afterMine.length - 1; i >= 0; i -= 1) {
                                    const blocks = Array.isArray(afterMine[i].data?.message?.content) ? afterMine[i].data.message.content : [];
                                    const txt = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n').trim();
                                    if (txt) {
                                        rawAnswer = txt;
                                        break;
                                    }
                                }
                            }
                        }
                    } finally {
                        await iter.return?.();
                    }
                } catch { /* ignore */ }
            } else if (sawOurTurnEnd && localDirectAdapter?.history) {
                try {
                    const page = await localDirectAdapter.history({ sessionId, limit: 60 }, AbortSignal.timeout(5_000));
                    const frames = page?.items ?? page?.frames ?? [];
                    let lastUserIdx = -1;
                    for (let i = frames.length - 1; i >= 0; i -= 1) {
                        if (frames[i]?.kind === 'user.message') {
                            lastUserIdx = i;
                            break;
                        }
                    }
                    const candidateFrames = lastUserIdx >= 0 ? frames.slice(lastUserIdx + 1) : [];
                    const msgs = candidateFrames.filter(f => f?.kind === 'message.completed' && typeof f.payload?.text === 'string' && f.payload.text.trim());
                    if (msgs.length > 0) rawAnswer = msgs[msgs.length - 1].payload.text.trim();
                } catch { /* ignore */ }
            }
        }

        const missingAnswer = turnTimedOut
            ? ('任务执行超时（长时间无新响应' + (effectiveToolCount > 0 ? '，已调用工具 ' + effectiveToolCount + ' 次' : '') + '），已自动中止本轮任务，请重发或将任务拆小后再试。')
            : ('答复未取到，请重发（'
                + (turnFailed ? '本轮执行失败' : '本轮已结束但没有取到文本')
                + (effectiveToolCount > 0 ? '，工具调用 ' + effectiveToolCount + ' 次' : '')
                + '）');

        return {
            answer: rawAnswer || missingAnswer,
            rawAnswer,
            toolCount: effectiveToolCount,
            timedOut: turnTimedOut,
            blocked: turnBlocked,
            cancelledByUser,
            failed: turnFailed || turnBlocked || turnTimedOut || (!rawAnswer && !cancelledByUser),
        };
    };

    const handleInboundImMessage = async (msg) => {
        const agents = (await listAgents()) || [];
        lastKnownAgents = agents;
        for (const a of agents) {
            if (a?.sessionId && a?.agentKey) sessionToAgentKey.set(a.sessionId, a.agentKey);
        }
        if (agents.length === 0) {
            await sendPlainReply({
                ...msg,
                replyToMessageId: msg.messageId,
                title: '调度官',
                text: '当前本机尚未初始化任何调度官智能体，请先在 DSH 调度官面板唤醒主智能体。',
            });
            return;
        }

        const wxBotRecord = msg.channel === 'wechat' ? findWechatBot({ botId: msg.botId, agents }) : null;
        const fsBotRecord = msg.channel === 'feishu' ? findFeishuBot({ botId: msg.botId, agents }) : null;
        const effectiveBotId = msg.botId || wxBotRecord?.id || fsBotRecord?.id || '';
        msg = { ...msg, botId: effectiveBotId };

        if (msg.channel === 'wechat' && msg.peerId) {
            store.update(s => {
                s.wechat.lastPeerId = msg.peerId;
                s.wechat.lastTarget = { botId: effectiveBotId, peerId: msg.peerId };
                const bot = s.wechat.bots?.find(b => b.id === effectiveBotId);
                if (bot) bot.lastPeerId = msg.peerId;
                syncLegacyWechatFields(s);
            });
        } else if (msg.channel === 'feishu' && msg.chatId) {
            store.update(s => { s.feishu.lastTarget = { botId: effectiveBotId, chatId: msg.chatId }; });
        }

        const cfg = store.read();
        const peerKey = msg.channel === 'wechat'
            ? (effectiveBotId ? (effectiveBotId + ':' + msg.peerId) : msg.peerId)
            : (effectiveBotId + ':' + msg.chatId);
        const legacyPeerKey = (msg.channel === 'wechat' && (!effectiveBotId || effectiveBotId === 'wechat-primary'))
            ? msg.peerId
            : '';
        const peerMap = msg.channel === 'wechat' ? cfg.wechat.peerAgents : cfg.feishu.peerAgents;
        const botBoundKey = msg.channel === 'feishu'
            ? (fsBotRecord?.agentKey || msg.pinnedAgentKey || '')
            : (wxBotRecord?.agentKey || msg.pinnedAgentKey || (!effectiveBotId || effectiveBotId === 'wechat-primary' ? cfg.wechat.defaultAgentKey : '') || '');
        const botOwnerAgent = pickDefaultAgent(agents, botBoundKey);
        const preferredKey = peerMap?.[peerKey]
            || (legacyPeerKey ? peerMap?.[legacyPeerKey] : '')
            || botBoundKey;

        let targetAgent = pickDefaultAgent(agents, preferredKey);
        let rawText = String(msg.text || '').trim();
        let inlineRouted = false;

        let inboundHadVoice = false;
        const inboundImages = [];
        const inboundFiles = [];

        for (const att of msg.attachments || []) {
            if (att.kind === 'voice') {
                inboundHadVoice = true;
                let transcript = typeof att.transcript === 'string' ? att.transcript.trim() : '';
                if (!transcript && Buffer.isBuffer(att.data) && att.data.length > 0 && voiceEngine?.transcribe) {
                    const ext = extname(att.fileName || '.opus') || '.opus';
                    const wavOut = await transcodeToWav16k(att.data, ext);
                    if (wavOut?.wav) {
                        try {
                            const caps = voiceEngine.capabilities?.();
                            if (caps?.stt?.available && !caps?.stt?.ready && voiceEngine.prepareStt) {
                                await voiceEngine.prepareStt();
                            }
                            const sttRes = await voiceEngine.transcribe({ audioBase64: wavOut.wav.toString('base64') });
                            transcript = String(sttRes?.text || '').trim();
                        } catch (err) {
                            logger.warn?.('[marshal-im] SenseVoice STT failed: ' + (err?.message || err));
                        }
                    }
                }
                if (transcript) {
                    rawText = [rawText, transcript].filter(Boolean).join('\n');
                } else if (Buffer.isBuffer(att.data)) {
                    const saved = saveInboxFile(att.data, att.fileName || 'voice.opus');
                    if (saved) inboundFiles.push({ name: basename(saved), mime: att.mime || 'audio/ogg', path: saved });
                }
            } else if (att.kind === 'image' && Buffer.isBuffer(att.data)) {
                const saved = saveInboxFile(att.data, att.fileName || 'image.png');
                const mime = att.mime || guessMimeByExt(att.fileName || 'image.png');
                inboundImages.push({
                    mediaType: mime.startsWith('image/') ? mime : 'image/jpeg',
                    name: att.fileName || 'image.png',
                    data: att.data.toString('base64'),
                });
                if (saved) inboundFiles.push({ name: att.fileName || basename(saved), mime, path: saved });
            } else if (att.kind === 'file' && Buffer.isBuffer(att.data)) {
                const saved = saveInboxFile(att.data, att.fileName || 'file.bin');
                if (saved) {
                    inboundFiles.push({
                        name: att.fileName || basename(saved),
                        mime: att.mime || guessMimeByExt(att.fileName),
                        path: saved,
                    });
                }
            }
        }

        const mentionMatch = extractInlineAgentMention(rawText, agents);
        if (mentionMatch) {
            if (mentionMatch.switchOnly) {
                store.update(s => {
                    const map = msg.channel === 'wechat' ? s.wechat.peerAgents : s.feishu.peerAgents;
                    map[peerKey] = mentionMatch.agent.agentKey;
                });
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: mentionMatch.agent.name,
                    text: '已切换当前对话至「' + mentionMatch.agent.name + '」（' + (mentionMatch.agent.isPrimary ? '驻机主智能体' : '专职智能体') + '）。\n现在直接发消息、图片、文件或语音即可与它本尊对话；发 `/agent 丞相` 可切回主智能体。',
                });
                emitChanged();
                return;
            }
            targetAgent = mentionMatch.agent;
            rawText = mentionMatch.restText;
            inlineRouted = true;
        }

        const slashCmd = parseSlashCommand(rawText);
        const cleanIntentText = rawText.replace(/[？?！!。，,\s]+$/g, '');
        const naturalCall = !slashCmd && cleanIntentText.length <= 24 && (
            /^(给.+)?打(个)?电话$|^开启?语音通话$|^语音通话$|^通(个)?电话$/.test(cleanIntentText)
            || /(可以|能|想|来|咱们|我们).{0,6}(通|打)(个)?(电话|语音)/.test(cleanIntentText)
        );

        if (naturalCall || (slashCmd && ['call', '电话', '通话'].includes(slashCmd.name))) {
            const { url } = mintCallTicket(targetAgent.agentKey);
            await sendPlainReply({
                ...msg,
                replyToMessageId: msg.messageId,
                title: targetAgent.name + ' · 实时语音通话',
                text: '已为您接通「' + targetAgent.name + '」的专属实时语音通话专线（30 分钟内有效，支持免提双向对话、随时打断与后台办差主动回禀）：',
                callUrl: url,
            });
            return;
        }

        if (slashCmd) {
            const cmd = slashCmd.name;
            const arg = slashCmd.arg;

            if (['help', '帮助'].includes(cmd)) {
                const voiceMode = msg.channel === 'feishu' ? (msg.voiceReplyMode || 'auto') : (cfg.wechat.voiceReplyMode || 'auto');
                const helpLines = [
                    '当前直连智能体：**' + targetAgent.name + '**（' + (targetAgent.isPrimary ? '驻机主智能体' : '专职智能体') + '）',
                    '语音气泡回复：**' + (voiceMode === 'always' ? '始终开启' : voiceMode === 'off' ? '已关闭' : '智能跟随（发语音即回语音）') + '**',
                    '',
                    '常用指令：',
                    '- `/agents`（或 `/名册`）：查看本机丞相与众尚书名册',
                    '- `/agent <名字或编号>`：切换当前对话绑定的智能体',
                    '- `@尚书名 <任务>`：单次点名某位尚书作答',
                    '- `/new`：为当前智能体开启一段全新 1:1 会话（保留人设与记忆）',
                    '- `/voice auto|on|off`：切换原生语音条回复模式',
                    '- `/call`（或直接说“打个电话”）：一键拉起实时免提语音电话',
                    '- `/model`：查看当前模型与可选模型，`/model <provider/model>` 切换',
                    '- `/effort`：查看思考强度，`/effort off|low|high|max` 切换',
                    '- `/status`（或 `/状态`）：查看当前会话、模型、语音与运行状态',
                    '- `/think on|off`：思维链显示（当前宿主不支持，会如实提示）',
                    '- `/stop`：中止正在执行的任务',
                ];
                await sendPlainReply({ ...msg, replyToMessageId: msg.messageId, title: targetAgent.name + ' · 调度官指令', text: helpLines.join('\n') });
                return;
            }

            if (['status', '状态'].includes(cmd)) {
                const sid = await ensureTrackedAgentSession(targetAgent, { forceNew: false }).catch(() => '');
                const controls = sid ? await readModelControls(sid) : null;
                const prefs = readPeerPrefs(peerKey, legacyPeerKey);
                const curModel = prefs.model || controls?.current?.model || '默认';
                const curEffort = prefs.effort || controls?.current?.reasoning || '宿主默认';
                const voiceMode = resolveBotVoiceMode(store.read(), { ...msg, botId: effectiveBotId });
                const isBusy = Boolean(sid && activeTurnAborts.has(sid));
                const tunnelOk = Boolean(attachedHubVoiceTunnel?.isConnected?.());
                const statusLines = [
                    '当前智能体：**' + targetAgent.name + '**（' + (targetAgent.isPrimary ? '驻机主智能体' : '专职智能体') + '）',
                    ...(botOwnerAgent ? ['机器人归属：**' + botOwnerAgent.name + '** 专属' + (msg.channel === 'wechat' ? '微信' : '飞书') + '机器人'] : []),
                    '绑定会话：`' + (sid ? sid.slice(-12) : '未创建') + '`（' + (isBusy ? '⏳ 正在执行任务' : '✅ 空闲就绪') + '）',
                    '当前模型：`' + curModel + '`（思考强度：' + curEffort + '）',
                    '语音回复：' + (voiceMode === 'always' ? '始终开启' : voiceMode === 'off' ? '仅文字' : '智能跟随'),
                    '公网语音专线：' + (tunnelOk ? ('已连通（' + (normalizedHubBaseUrl || resolveCallBaseUrl()) + '）') : '本地直连就绪'),
                ];
                await sendPlainReply({ ...msg, botId: effectiveBotId, agentKey: targetAgent.agentKey, replyToMessageId: msg.messageId, title: targetAgent.name + ' · 运行状态', text: statusLines.join('\n') });
                return;
            }

            if (['agents', 'list', '名册'].includes(cmd)) {
                const rows = agents.map((a, i) => {
                    const active = a.agentKey === targetAgent.agentKey ? ' ⬅ 当前绑定' : '';
                    const badge = a.isPrimary ? '👑 驻机主智能体' : '专职智能体';
                    return (i + 1) + '. **' + a.name + '**（' + badge + '）' + active;
                });
                rows.push('', '发送 `/agent <编号或名字>` 即可切换，或直接发 `@名字 内容` 单次点名。');
                await sendPlainReply({ ...msg, replyToMessageId: msg.messageId, title: '调度官智能体名册', text: rows.join('\n') });
                return;
            }

            if (['agent', 'switch', '切换'].includes(cmd)) {
                const picked = resolveAgentByQuery(agents, arg);
                if (!picked) {
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: '未找到该智能体',
                        text: '未找到「' + (arg || '空') + '」。请发送 `/agents` 查看名册编号或全名。',
                    });
                    return;
                }
                store.update(s => {
                    const map = msg.channel === 'wechat' ? s.wechat.peerAgents : s.feishu.peerAgents;
                    map[peerKey] = picked.agentKey;
                });
                emitChanged();
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: picked.name,
                    text: '已切换当前对话至「' + picked.name + '」（' + (picked.isPrimary ? '驻机主智能体' : '专职智能体') + '），接下来的消息将直连该智能体本尊。',
                });
                return;
            }

            if (['new', '新对话'].includes(cmd)) {
                const freshSid = await ensureTrackedAgentSession(targetAgent, { forceNew: true });
                await sendPlainReply({
                    ...msg,
                    botId: effectiveBotId,
                    agentKey: targetAgent.agentKey,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name,
                    text: '已为「' + targetAgent.name + '」开启新的 1:1 直连会话（`' + freshSid.slice(-8) + '`），人设简报与长期记忆已自动就位。',
                });
                return;
            }

            if (['voice', '语音'].includes(cmd)) {
                const nextMode = ['on', 'always', '开启'].includes(arg.toLowerCase())
                    ? 'always'
                    : ['off', '关闭'].includes(arg.toLowerCase())
                        ? 'off'
                        : 'auto';
                store.update(s => {
                    if (msg.channel === 'wechat') {
                        const bot = s.wechat.bots?.find(b => b.id === effectiveBotId) || s.wechat.bots?.[0];
                        if (bot) bot.voiceReplyMode = nextMode;
                        if (!bot || bot.id === s.wechat.bots?.[0]?.id) s.wechat.voiceReplyMode = nextMode;
                    } else {
                        const bot = s.feishu.bots.find(b => b.id === effectiveBotId);
                        if (bot) bot.voiceReplyMode = nextMode;
                    }
                });
                emitChanged();
                const label = nextMode === 'always' ? '始终附带原生语音气泡' : nextMode === 'off' ? '仅文字回复' : '智能跟随（您发语音我即回语音）';
                await sendPlainReply({ ...msg, botId: effectiveBotId, agentKey: targetAgent.agentKey, replyToMessageId: msg.messageId, title: targetAgent.name, text: '语音回复模式已设为：**' + label + '**' });
                return;
            }

            if (['model', '模型'].includes(cmd)) {
                const sid = await ensureTrackedAgentSession(targetAgent, { forceNew: false });
                const controls = await readModelControls(sid);
                const models = Array.isArray(controls?.models) ? controls.models : [];
                const prefs = readPeerPrefs(peerKey, legacyPeerKey);
                const currentModel = prefs.model || controls?.current?.model || '';
                if (!arg) {
                    if (models.length === 0) {
                        await sendPlainReply({
                            ...msg,
                            replyToMessageId: msg.messageId,
                            title: targetAgent.name + ' · 模型',
                            text: '宿主没有提供可选模型目录，无法列出可选模型。'
                                + (currentModel ? '\n当前模型：`' + currentModel + '`' : '')
                                + '\n可直接发 `/model <provider/model>` 尝试切换。',
                        });
                        return;
                    }
                    const currentEffort = prefs.effort || controls?.current?.reasoning || '';
                    const rows = models.slice(0, 20).map(model => '- `' + model.id + '`');
                    if (models.length > 20) rows.push('- …共 ' + models.length + ' 个，请发 `/model <provider/model>` 精确切换');
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: targetAgent.name + ' · 模型',
                        text: [
                            '当前模型：`' + (currentModel || '未识别') + '`' + (currentEffort ? '（思考强度：' + currentEffort + '）' : ''),
                            '',
                            '可选模型（' + models.length + ' 个）：',
                            ...rows,
                            '',
                            '用法：`/model <provider/model>` 或 `/model <model>`；切换对当前会话立即生效，重启后保留。',
                        ].join('\n'),
                    });
                    return;
                }
                if (models.length === 0) {
                    try {
                        await selectSessionModel({ sessionId: sid, modelId: arg });
                    } catch (err) {
                        await sendPlainReply({
                            ...msg,
                            replyToMessageId: msg.messageId,
                            title: targetAgent.name + ' · 模型',
                            text: '切换失败：' + (err?.message || err) + '。宿主没有提供模型目录，请确认 `/model` 的写法。',
                        });
                        return;
                    }
                    writePeerPrefs(peerKey, { model: arg, effort: '' });
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: targetAgent.name + ' · 模型',
                        text: '已切换模型：`' + arg + '`（宿主没有提供模型目录，未校验思考档位）。',
                    });
                    return;
                }
                const picked = resolveModelChoice(models, arg);
                if (!picked.ok) {
                    const detail = picked.reason === 'ambiguous'
                        ? '「' + arg + '」对应多个模型，请带上 provider：\n' + picked.candidates.map(id => '- `' + id + '`').join('\n')
                        : '未找到模型「' + arg + '」。发 `/model` 查看可选模型。';
                    await sendPlainReply({ ...msg, replyToMessageId: msg.messageId, title: targetAgent.name + ' · 模型', text: detail });
                    return;
                }
                const nextModel = picked.model;
                const allowedEfforts = modelEffortsOf(nextModel);
                const keptEffort = prefs.effort && allowedEfforts.includes(String(prefs.effort).toLowerCase())
                    ? String(prefs.effort).toLowerCase()
                    : '';
                try {
                    await selectSessionModel({ sessionId: sid, modelId: nextModel.id, effort: keptEffort });
                } catch (err) {
                    await sendPlainReply({ ...msg, replyToMessageId: msg.messageId, title: targetAgent.name + ' · 模型', text: '切换失败：' + (err?.message || err) });
                    return;
                }
                writePeerPrefs(peerKey, { model: nextModel.id, effort: keptEffort });
                const dropped = prefs.effort && !keptEffort
                    ? '\n原思考强度 ' + prefs.effort + ' 不在该模型支持范围，已回退默认。'
                    : '';
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name + ' · 模型',
                    text: '已切换模型：`' + nextModel.id + '`'
                        + (keptEffort ? '（思考强度：' + keptEffort + '）' : '')
                        + dropped + '\n直接发消息即可。',
                });
                return;
            }

            if (['effort', '强度'].includes(cmd)) {
                const sid = await ensureTrackedAgentSession(targetAgent, { forceNew: false });
                const controls = await readModelControls(sid);
                const prefs = readPeerPrefs(peerKey, legacyPeerKey);
                const currentModel = prefs.model || controls?.current?.model || '';
                const currentEffort = prefs.effort || controls?.current?.reasoning || '';
                const modelEntry = (Array.isArray(controls?.models) ? controls.models : []).find(model => model.id === currentModel);
                const allowed = modelEffortsOf(modelEntry);
                if (!arg) {
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: targetAgent.name + ' · 思考强度',
                        text: [
                            '当前模型：`' + (currentModel || '未识别') + '`',
                            '当前思考强度：' + (currentEffort || '未显式设置（宿主默认）'),
                            '可选档位：' + allowed.join(' / '),
                            '',
                            '用法：`/effort <' + allowed.join('|') + '>`（`off` 表示关闭思考）。',
                        ].join('\n'),
                    });
                    return;
                }
                const normalized = normalizeEffort(arg, allowed);
                if (!normalized.ok) {
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: targetAgent.name + ' · 思考强度',
                        text: '档位「' + arg + '」不可用。' + (currentModel ? '模型 `' + currentModel + '`' : '当前模型') + ' 支持：' + normalized.allowed.join(' / ') + '。',
                    });
                    return;
                }
                if (!currentModel) {
                    await sendPlainReply({
                        ...msg,
                        replyToMessageId: msg.messageId,
                        title: targetAgent.name + ' · 思考强度',
                        text: '还没有确定当前模型，请先发 `/model` 选择模型，再调 `/effort`。',
                    });
                    return;
                }
                try {
                    await selectSessionModel({ sessionId: sid, modelId: currentModel, effort: normalized.effort });
                } catch (err) {
                    await sendPlainReply({ ...msg, replyToMessageId: msg.messageId, title: targetAgent.name + ' · 思考强度', text: '设置失败：' + (err?.message || err) });
                    return;
                }
                writePeerPrefs(peerKey, { model: currentModel, effort: normalized.effort });
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name + ' · 思考强度',
                    text: '思考强度已设为：**' + normalized.effort + '**（模型 `' + currentModel + '`）。',
                });
                return;
            }

            if (['think', 'thinking', '思维链'].includes(cmd)) {
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name,
                    text: '不支持：当前宿主 DSH 没有开放「思维链显示」开关（dshSurface 只提供模型目录与会话跟进，没有思维链显示控制），/think 无法真正生效，因此不做假实现。模型与思考强度仍可用 `/model`、`/effort` 调整。',
                });
                return;
            }

            if (['stop', 'cancel', '停止'].includes(cmd)) {
                const sid = await ensureTrackedAgentSession(targetAgent, { forceNew: false });
                const runningCtrl = activeTurnAborts.get(sid);
                if (runningCtrl) {
                    stoppedTurnControllers.add(runningCtrl);
                    runningCtrl.abort();
                }
                await cancelHostTurn(sid);
                if (msg.channel === 'wechat') {
                    const { client: wxCli } = resolveWechatClient({ botId: effectiveBotId, agentKey: botBoundKey, agents });
                    void wxCli?.setTyping(msg.peerId, false);
                }
                await sendPlainReply({ ...msg, botId: effectiveBotId, agentKey: targetAgent.agentKey, replyToMessageId: msg.messageId, title: targetAgent.name, text: '已向「' + targetAgent.name + '」发送中止指令。' });
                return;
            }

            // 未知斜杠命令不再当普通文本丢给智能体（那会白跑一轮并消耗额度）。
            await sendPlainReply({
                ...msg,
                replyToMessageId: msg.messageId,
                title: targetAgent.name,
                text: '未知命令，发 /help 看看',
            });
            return;
        }

        if (!rawText && inboundFiles.length === 0 && inboundImages.length === 0) {
            if (msg.mediaDownloadError) {
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name,
                    text: '刚才您发来的' + msg.mediaDownloadError + '从微信服务器下载失败，请重新发送一次。',
                });
                return;
            }
            if (inboundHadVoice) {
                await sendPlainReply({
                    ...msg,
                    replyToMessageId: msg.messageId,
                    title: targetAgent.name,
                    text: '未听清刚才那段语音（或本地 SenseVoice 语音识别模型尚未就绪），请重说一遍或改发文字。',
                });
            }
            return;
        }
        const sessionId = await ensureTrackedAgentSession(targetAgent, { forceNew: false });
        // 让 /model、/effort 的偏好对新建/重启后的会话生效；只做一次选择，不产生 agent turn。
        await applyPeerModelPrefs({ peerKey, legacyPeerKey, sessionId });
        const channelLabel = msg.channel === 'wechat' ? '微信' : '飞书';
        const effectiveUserText = rawText || '请查看我发来的图片/文件。';
        const preVoiceMode = resolveBotVoiceMode(cfg, msg);
        const userAskedForVoice = VOICE_INTENT_RE.test(effectiveUserText);
        const willAutoVoice = preVoiceMode === 'always' || (preVoiceMode === 'auto' && (inboundHadVoice || userAskedForVoice));
        const turnStartAt = Date.now();
        const voiceKindLabel = msg.channel === 'wechat' ? '微信可内嵌播放的 MP3 专属语音音频' : '飞书原生语音气泡';
        const imSystemContext = [
            '[当前轮次渠道上下文：来自' + channelLabel + (inboundHadVoice ? '语音消息' : '对话') + ' · 直连智能体：' + targetAgent.name + ']'
            ,
            willAutoVoice
                ? '系统提示：本轮网关会自动用你的专属音色把你的回复合成为' + voiceKindLabel + '发给用户（与文字一并送达），请直接自然作答，无需再额外调 marshal_im 重复发语音，也切勿声称自己无法发语音。'
                : '系统提示：如需主动发专属音色语音，可调 marshal_im(action="send", text="要说的话", voice=true)；发图片/文件可调 present 或 marshal_im(filePath="...")；发公网实时语音通话链接可调 marshal_im(action="call_link")。'
                    + (msg.channel === 'wechat' ? ' 微信气泡不支持点击本地 file:// 链接，引用本地文件时请直接用代码反引号写文件名。' : ''),
        ].join('\n');
        const useHiddenSystemPrompt = Boolean(isSystemPromptMounted?.());
        const promptForSession = useHiddenSystemPrompt
            ? effectiveUserText
            : (imSystemContext + '\n\n' + effectiveUserText);

        let feishuProgressMsgId = '';
        let lastPatchAt = 0;
        const feishuClient = msg.channel === 'feishu' ? feishuClients.get(effectiveBotId) : null;
        const wechatClient = msg.channel === 'wechat'
            ? resolveWechatClient({ botId: effectiveBotId, agentKey: botBoundKey, agents }).client
            : null;

        if (msg.channel === 'wechat' && wechatClient) {
            void wechatClient.setTyping(msg.peerId, true);
        } else if (feishuClient) {
            const cardSent = await feishuClient.sendCard({
                chatId: msg.chatId,
                title: targetAgent.name,
                statusTag: '正在思考…',
                markdown: inboundHadVoice ? ('🎙️ *「' + effectiveUserText + '」*\n\n⏳ 正在思考…') : '⏳ 正在思考…',
                replyToMessageId: msg.messageId,
                color: 'wathet',
            }).catch(() => null);
            feishuProgressMsgId = cardSent?.messageId || '';
        }

        recordActivity({
            channel: msg.channel,
            botId: effectiveBotId,
            direction: 'in',
            agentKey: targetAgent.agentKey,
            agentName: targetAgent.name,
            preview: effectiveUserText.slice(0, 120),
            hasMedia: inboundImages.length > 0 || inboundFiles.length > 0 || inboundHadVoice,
        });

        let typingTimer = null;
        if (msg.channel === 'wechat' && wechatClient && typingRefreshIntervalMs > 0) {
            typingTimer = setInterval(() => {
                void wechatClient.setTyping(msg.peerId, true);
            }, Math.max(5_000, typingRefreshIntervalMs));
            typingTimer.unref?.();
        }

        const executeTurnOnSession = async (sid) => {
            activeImTurnTargets.set(sid, {
                channel: msg.channel,
                botId: effectiveBotId,
                agentKey: targetAgent.agentKey,
                peerId: msg.peerId || '',
                chatId: msg.chatId || '',
                contextToken: msg.contextToken || '',
                messageId: msg.messageId || '',
            });
            try {
                return await runAgentTurn({
                    sessionId: sid,
                    promptText: promptForSession,
                    systemContext: useHiddenSystemPrompt ? imSystemContext : '',
                    files: inboundFiles.filter(f => !String(f.mime || '').startsWith('image/')),
                    images: inboundImages,
                    savedImageFiles: inboundFiles.filter(f => String(f.mime || '').startsWith('image/')),
                    onProgress(stepLabel, _count, partialText) {
                        if (!feishuClient || !feishuProgressMsgId) return;
                        const now = Date.now();
                        if (now - lastPatchAt < 1200) return;
                        lastPatchAt = now;
                        const body = [
                            inboundHadVoice ? ('🎙️ *「' + effectiveUserText + '」*\n') : '',
                            '⏳ **' + stepLabel + '**',
                            partialText ? ('\n\n' + partialText.slice(-1500)) : '',
                        ].filter(Boolean).join('\n');
                        void feishuClient.updateCard({
                            messageId: feishuProgressMsgId,
                            title: targetAgent.name,
                            statusTag: '办差中',
                            markdown: body,
                            color: 'wathet',
                        });
                    },
                    async onPresentedFile(filePath) {
                        await deliverFileToChannel({
                            channel: msg.channel,
                            botId: effectiveBotId,
                            agentKey: targetAgent.agentKey,
                            chatId: msg.chatId,
                            peerId: msg.peerId,
                            contextToken: msg.contextToken,
                            filePath,
                            replyToMessageId: msg.messageId,
                        });
                    },
                });
            } finally {
                activeImTurnTargets.delete(sid);
            }
        };

        let turnOut;
        try {
            try {
                turnOut = await executeTurnOnSession(sessionId);
            } catch (firstErr) {
                const msgErr = String(firstErr?.message || firstErr || '');
                if (/not-found|archived|disposed/i.test(msgErr)) {
                    const freshSid = await ensureTrackedAgentSession(targetAgent, { forceNew: true });
                    await applyPeerModelPrefs({ peerKey, legacyPeerKey, sessionId: freshSid });
                    turnOut = await executeTurnOnSession(freshSid);
                } else {
                    throw firstErr;
                }
            }
            // Self-heal archived or broken-cwd sessions that abort at pre-step (0 tools, no text, <2.5s)
            const diedAtPreStep = !turnOut?.rawAnswer
                && !turnOut?.cancelledByUser
                && !turnOut?.timedOut
                && (turnOut?.blocked || (turnOut?.toolCount === 0 && (Date.now() - turnStartAt) < 2_500));
            if (diedAtPreStep) {
                const freshSid = await ensureTrackedAgentSession(targetAgent, { forceNew: true }).catch(() => '');
                if (freshSid && freshSid !== sessionId) {
                    await applyPeerModelPrefs({ peerKey, legacyPeerKey, sessionId: freshSid });
                    turnOut = await executeTurnOnSession(freshSid);
                }
            }
        } finally {
            if (typingTimer) clearInterval(typingTimer);
            if (msg.channel === 'wechat' && wechatClient) void wechatClient.setTyping(msg.peerId, false);
        }

        if (turnOut.cancelledByUser) {
            return;
        }

        const proactiveKey = proactiveKeyOf(msg.channel, effectiveBotId, msg.channel === 'wechat' ? msg.peerId : msg.chatId);
        const legacyProactiveKey = msg.channel === 'wechat' ? ('wechat:' + msg.peerId) : ('feishu:' + msg.chatId);
        const proactiveEntry = lastProactiveSendInfo.get(proactiveKey) || lastProactiveSendInfo.get(legacyProactiveKey);
        const hadProactiveSendThisTurn = Boolean(proactiveEntry && proactiveEntry.at >= turnStartAt);
        // If the turn completed without crash/timeout and no extra final text because the agent already delivered via marshal_im(send), do not emit a false "答复未取到" error!
        if (!turnOut.rawAnswer && !turnOut.timedOut && hadProactiveSendThisTurn && turnOut.answer.startsWith('答复未取到，请重发（本轮已结束但没有取到文本')) {
            recordActivity({
                channel: msg.channel,
                botId: effectiveBotId,
                direction: 'out',
                agentKey: targetAgent.agentKey,
                agentName: targetAgent.name,
                preview: (proactiveEntry.text || '[已通过主动消息送达]').slice(0, 120),
                hasMedia: Boolean(proactiveEntry.hasMedia),
            });
            return;
        }

        const duplicateProactiveText = Boolean(
            hadProactiveSendThisTurn
            && turnOut.rawAnswer
            && proactiveEntry?.text
            && turnOut.rawAnswer.trim() === proactiveEntry.text.trim(),
        );

        const isCrossBotAgent = Boolean(botOwnerAgent && targetAgent.agentKey !== botOwnerAgent.agentKey);
        const prefix = (inlineRouted || (isCrossBotAgent && msg.channel === 'wechat'))
            ? ('【' + targetAgent.name + '】\n')
            : '';
        const finalAnswer = prefix + turnOut.answer;

        if (!duplicateProactiveText) {
            if (msg.channel === 'feishu' && feishuClient) {
                const finalMd = inboundHadVoice
                    ? ('🎙️ *「' + effectiveUserText + '」*\n\n---\n' + turnOut.answer)
                    : turnOut.answer;
                const patched = feishuProgressMsgId
                    ? await feishuClient.updateCard({
                        messageId: feishuProgressMsgId,
                        title: targetAgent.name,
                        statusTag: turnOut.failed ? '执行异常' : (turnOut.toolCount > 0 ? ('已完成 · ' + turnOut.toolCount + ' 步工具') : '已回复'),
                        markdown: finalMd,
                        color: turnOut.failed ? 'red' : 'blue',
                    })
                    : false;
                if (!patched) {
                    await feishuClient.sendCard({
                        chatId: msg.chatId,
                        title: targetAgent.name,
                        markdown: finalMd,
                        replyToMessageId: msg.messageId,
                        color: turnOut.failed ? 'red' : 'blue',
                    });
                }
            } else if (msg.channel === 'wechat' && wechatClient) {
                await wechatClient.sendText({
                    to: msg.peerId,
                    text: finalAnswer,
                    contextToken: msg.contextToken,
                });
            }
        }

        const latestCfg = store.read();
        const voiceMode = resolveBotVoiceMode(latestCfg, msg);
        const alreadySentProactiveVoice = Math.max(
            lastProactiveVoiceAt.get(proactiveKey) || 0,
            lastProactiveVoiceAt.get(legacyProactiveKey) || 0,
        ) >= turnStartAt;
        const shouldReplyVoice = !alreadySentProactiveVoice && (
            voiceMode === 'always' || (voiceMode === 'auto' && (inboundHadVoice || userAskedForVoice))
        );
        let voiceDelivered = false;
        if (shouldReplyVoice && !turnOut.failed) {
            voiceDelivered = await deliverVoiceReply({
                channel: msg.channel,
                botId: effectiveBotId,
                agentKey: targetAgent.agentKey,
                chatId: msg.chatId,
                peerId: msg.peerId,
                contextToken: msg.contextToken,
                replyToMessageId: msg.messageId,
                targetAgent,
                text: turnOut.answer,
            }).catch(err => {
                logger.warn?.('[marshal-im] voice reply failed: ' + (err?.message || err));
                return false;
            });
        }

        recordActivity({
            channel: msg.channel,
            botId: effectiveBotId,
            direction: 'out',
            agentKey: targetAgent.agentKey,
            agentName: targetAgent.name,
            preview: turnOut.answer.slice(0, 120),
            hasMedia: voiceDelivered,
        });
    };

    const reconcileWechatBots = ({ notifyRemoved = false } = {}) => {
        const cfg = store.read();
        const globalEnabled = cfg.wechat.enabled !== false;
        const bots = Array.isArray(cfg.wechat.bots) ? cfg.wechat.bots : [];
        const wanted = new Map();
        if (globalEnabled) {
            for (const b of bots) {
                if (b.enabled !== false && b.account?.token) wanted.set(b.id, b);
            }
        }

        for (const [id, entry] of wechatClients) {
            const nextCfg = wanted.get(id);
            if (!nextCfg || entry.token !== nextCfg.account.token || entry.baseUrl !== (nextCfg.account.baseUrl || '')) {
                entry.client.stopAccount({ notifyRemote: notifyRemoved });
                wechatClients.delete(id);
            }
        }

        for (const [id, bot] of wanted) {
            if (wechatClients.has(id)) continue;
            const client = createWechatIlinkService({
                fetchImpl,
                ...(wechatBaseUrl ? { defaultBaseUrl: wechatBaseUrl } : {}),
                ...(wechatCdnBaseUrl ? { cdnBaseUrl: wechatCdnBaseUrl } : {}),
                logger,
                onStatusChange: emitChanged,
                onSyncCursor(nextBuf) {
                    store.update(s => {
                        const rec = s.wechat.bots?.find(b => b.id === id);
                        if (rec) rec.syncBuf = nextBuf;
                        syncLegacyWechatFields(s);
                    });
                },
                onContextToken(peerId, ctxToken) {
                    if (!peerId || !ctxToken) return;
                    store.update(s => {
                        const rec = s.wechat.bots?.find(b => b.id === id);
                        if (rec) {
                            if (!rec.peerContextTokens || typeof rec.peerContextTokens !== 'object') rec.peerContextTokens = {};
                            rec.peerContextTokens[peerId] = ctxToken;
                            if (!rec.lastPeerId) rec.lastPeerId = peerId;
                            if (rec.account && typeof rec.account === 'object') rec.account.lastContextToken = ctxToken;
                        }
                        if (!s.wechat.peerContextTokens || typeof s.wechat.peerContextTokens !== 'object') {
                            s.wechat.peerContextTokens = {};
                        }
                        s.wechat.peerContextTokens[peerId] = ctxToken;
                        syncLegacyWechatFields(s);
                    });
                },
                async onMessage(rawMsg) {
                    const currentBot = store.read().wechat.bots?.find(b => b.id === id);
                    const enriched = {
                        ...rawMsg,
                        botId: id,
                        pinnedAgentKey: currentBot?.agentKey || '',
                        voiceReplyMode: currentBot?.voiceReplyMode || 'auto',
                    };
                    try {
                        await handleInboundImMessage(enriched);
                    } catch (err) {
                        logger.warn?.('[marshal-im] WeChat inbound handler failed (' + id + '): ' + (err?.message || err));
                        await sendPlainReply({
                            ...enriched,
                            replyToMessageId: enriched?.messageId,
                            title: '调度官',
                            text: '处理该条消息时遇到异常：' + String(err?.message || err || '未知错误').slice(0, 240),
                        }).catch(() => {});
                    }
                },
            });
            wechatClients.set(id, {
                client,
                token: bot.account.token,
                baseUrl: bot.account.baseUrl || '',
            });
            client.startAccount(bot.account, bot.syncBuf || '', bot.peerContextTokens || {});
        }
        emitChanged();
    };

    const wechatProvisioner = createWechatIlinkService({
        fetchImpl,
        ...(wechatBaseUrl ? { defaultBaseUrl: wechatBaseUrl } : {}),
        ...(wechatCdnBaseUrl ? { cdnBaseUrl: wechatCdnBaseUrl } : {}),
        ...(wechatAcctwebBaseUrl ? { acctwebBaseUrl: wechatAcctwebBaseUrl } : {}),
        ...(typeof wechatRealnamePollIntervalMs === 'number' ? { realnamePollIntervalMs: wechatRealnamePollIntervalMs } : {}),
        ...(typeof wechatQrPollIntervalMs === 'number' ? { qrPollIntervalMs: wechatQrPollIntervalMs } : {}),
        logger,
        onStatusChange: emitChanged,
        async onAccountConfirmed(account) {
            const targetInfo = { ...wechatProvisionTarget };
            store.update(s => {
                if (!Array.isArray(s.wechat.bots)) s.wechat.bots = [];
                const byId = targetInfo.botId ? s.wechat.bots.find(b => b.id === targetInfo.botId) : null;
                const bySameAccount = account?.accountId
                    ? s.wechat.bots.find(b => b.account?.accountId === account.accountId)
                    : null;
                const byAgent = targetInfo.agentKey
                    ? s.wechat.bots.find(b => botMatchesAgent(b, targetInfo.agentKey, lastKnownAgents))
                    : (s.wechat.bots.length === 1 && !s.wechat.bots[0].agentKey ? s.wechat.bots[0] : null);
                const slot = byId || byAgent || bySameAccount || null;
                if (bySameAccount && slot && bySameAccount.id !== slot.id) {
                    const dupEntry = wechatClients.get(bySameAccount.id);
                    if (dupEntry) {
                        dupEntry.client.stopAccount();
                        wechatClients.delete(bySameAccount.id);
                    }
                    s.wechat.bots = s.wechat.bots.filter(b => b.id !== bySameAccount.id);
                }
                const savedId = slot?.id || (s.wechat.bots.length === 0 ? 'wechat-primary' : ('wechat-' + randomUUID().slice(0, 8)));
                const botName = targetInfo.name
                    || slot?.name
                    || (targetInfo.agentName ? ('微信 · ' + targetInfo.agentName) : '微信机器人');
                const record = {
                    id: savedId,
                    name: botName,
                    agentKey: targetInfo.agentKey || slot?.agentKey || '',
                    enabled: true,
                    voiceReplyMode: slot?.voiceReplyMode || s.wechat.voiceReplyMode || 'auto',
                    account: { ...account },
                    syncBuf: '',
                    peerContextTokens: { ...(slot?.peerContextTokens || {}) },
                    lastPeerId: account.userId || slot?.lastPeerId || '',
                };
                const idx = s.wechat.bots.findIndex(b => b.id === savedId);
                if (idx >= 0) s.wechat.bots[idx] = record;
                else s.wechat.bots.push(record);
                if (account.userId) s.wechat.lastPeerId = account.userId;
                s.wechat.enabled = true;
                syncLegacyWechatFields(s);
            });
            reconcileWechatBots();
            emitChanged();
        },
    });

    const reconcileFeishuBots = () => {
        const bots = store.read().feishu.bots || [];
        const wantedIds = new Set(bots.filter(b => b.enabled !== false && b.appId && b.appSecret).map(b => b.id));

        for (const [id, client] of feishuClients) {
            const cfg = bots.find(b => b.id === id);
            if (!wantedIds.has(id) || !cfg || client.config.appId !== cfg.appId || client.config.appSecret !== cfg.appSecret || client.config.domain !== cfg.domain) {
                client.stop();
                feishuClients.delete(id);
            } else {
                client.config.agentKey = cfg.agentKey;
                client.config.voiceReplyMode = cfg.voiceReplyMode;
                client.config.groupRequireMention = cfg.groupRequireMention;
                client.config.name = cfg.name;
            }
        }

        for (const bot of bots) {
            if (!wantedIds.has(bot.id) || feishuClients.has(bot.id)) continue;
            const client = createFeishuBotClient({
                botConfig: { ...bot },
                fetchImpl,
                ...(WebSocketImpl ? { WebSocketImpl } : {}),
                logger,
                onStatusChange: emitChanged,
                async onMessage(msg) {
                    await handleInboundImMessage(msg);
                },
            });
            feishuClients.set(bot.id, client);
            client.start();
        }
        emitChanged();
    };

    const bootCfg = store.read();
    if (bootCfg.wechat.enabled !== false && Array.isArray(bootCfg.wechat.bots) && bootCfg.wechat.bots.some(b => b.account?.token)) {
        reconcileWechatBots();
    }
    if (bootCfg.feishu.bots.length > 0) {
        reconcileFeishuBots();
    }

    const getPublicState = async () => {
        const cfg = store.read();
        const agents = (await listAgents().catch(() => [])) || [];
        if (agents.length > 0) {
            lastKnownAgents = agents;
            for (const a of agents) {
                if (a?.sessionId && a?.agentKey) sessionToAgentKey.set(a.sessionId, a.agentKey);
            }
        }

        const wxBotsView = (Array.isArray(cfg.wechat.bots) ? cfg.wechat.bots : []).map(b => {
            const live = wechatClients.get(b.id)?.client?.getStatus();
            const boundAgent = pickDefaultAgent(agents, b.agentKey);
            return {
                id: b.id,
                name: b.name || ('微信 · ' + (boundAgent?.name || '丞相')),
                enabled: cfg.wechat.enabled !== false && b.enabled !== false,
                bound: Boolean(b.account?.token),
                accountId: b.account?.accountId || '',
                userId: b.account?.userId || '',
                boundAt: b.account?.boundAt || '',
                lastPeerId: b.lastPeerId || b.account?.userId || '',
                agentKey: boundAgent?.agentKey || b.agentKey || '',
                agentName: boundAgent?.name || '丞相',
                voiceReplyMode: b.voiceReplyMode || 'auto',
                state: live?.state || 'disconnected',
                error: live?.error || '',
                lastPollAt: live?.lastPollAt || 0,
                lastMessageAt: live?.lastMessageAt || 0,
            };
        });

        const fsBotsView = (Array.isArray(cfg.feishu.bots) ? cfg.feishu.bots : []).map(b => {
            const live = feishuClients.get(b.id)?.getStatus();
            const boundAgent = pickDefaultAgent(agents, b.agentKey);
            return {
                id: b.id,
                name: b.name || live?.botName || ('飞书 · ' + (boundAgent?.name || '丞相')),
                domain: b.domain || 'feishu',
                appId: b.appId,
                enabled: b.enabled !== false,
                agentKey: boundAgent?.agentKey || b.agentKey || '',
                agentName: boundAgent?.name || '丞相',
                voiceReplyMode: b.voiceReplyMode || 'auto',
                groupRequireMention: b.groupRequireMention !== false,
                state: live?.state || 'disconnected',
                botOpenId: live?.botOpenId || '',
                lastEventAt: live?.lastEventAt || 0,
                error: live?.error || '',
            };
        });

        const provStatus = wechatProvisioner.getStatus();
        const wxProvision = {
            ...provStatus.login,
            bindOwnerMode: provStatus.login?.bindOwnerMode || wechatProvisionTarget.bindOwnerMode || 'self',
            agentKey: wechatProvisionTarget.agentKey || '',
            agentName: wechatProvisionTarget.agentName || '',
            botId: wechatProvisionTarget.botId || '',
        };
        const primaryWx = wxBotsView.find(b => b.state === 'online')
            || wxBotsView.find(b => b.bound)
            || wxBotsView[0]
            || null;
        const wxDefault = pickDefaultAgent(agents, primaryWx?.agentKey || cfg.wechat.defaultAgentKey);

        const callEndpoints = attachedCallServer?.getEndpoints ? attachedCallServer.getEndpoints() : null;
        const primaryCallBase = resolveCallBaseUrl();
        return {
            ok: true,
            publicBaseUrl: cfg.publicBaseUrl || '',
            hubBaseUrl: normalizedHubBaseUrl,
            hubVoiceTunnelConnected: Boolean(attachedHubVoiceTunnel?.isConnected?.()),
            resolvedCallBaseUrl: primaryCallBase,
            resolvedHttpsCallBaseUrl: primaryCallBase.startsWith('https://') ? primaryCallBase : (callEndpoints?.httpsBaseUrl || ''),
            callServer: callEndpoints,
            agents: agents.map(a => {
                const wxBot = wxBotsView.find(b => b.agentKey === a.agentKey) || null;
                const fsBot = fsBotsView.find(b => b.agentKey === a.agentKey) || null;
                return {
                    agentKey: a.agentKey,
                    name: a.name,
                    isPrimary: Boolean(a.isPrimary),
                    wechatBotId: wxBot?.id || '',
                    wechatState: wxBot?.state || 'unbound',
                    feishuBotId: fsBot?.id || '',
                    feishuState: fsBot?.state || 'unbound',
                };
            }),
            wechat: {
                enabled: cfg.wechat.enabled !== false,
                bound: Boolean(primaryWx?.bound),
                accountId: primaryWx?.accountId || '',
                userId: primaryWx?.userId || '',
                boundAt: primaryWx?.boundAt || '',
                defaultAgentKey: primaryWx?.agentKey || cfg.wechat.defaultAgentKey || wxDefault?.agentKey || '',
                defaultAgentName: primaryWx?.agentName || wxDefault?.name || '丞相',
                voiceReplyMode: primaryWx?.voiceReplyMode || cfg.wechat.voiceReplyMode || 'auto',
                state: primaryWx?.state || 'disconnected',
                error: primaryWx?.error || '',
                lastPollAt: primaryWx?.lastPollAt || 0,
                lastMessageAt: primaryWx?.lastMessageAt || 0,
                login: wxProvision,
                provision: wxProvision,
                bots: wxBotsView,
            },
            feishu: {
                provision: { ...feishuProvisionState },
                bots: fsBotsView,
            },
            recentActivity: [...recentActivity],
        };
    };

    const updateConfig = patch => {
        store.update(s => {
            if (typeof patch?.publicBaseUrl === 'string') s.publicBaseUrl = patch.publicBaseUrl.trim();
            if (patch?.wechat && typeof patch.wechat === 'object') {
                if (typeof patch.wechat.defaultAgentKey === 'string') {
                    const nextKey = patch.wechat.defaultAgentKey.trim();
                    s.wechat.defaultAgentKey = nextKey;
                    if (s.wechat.bots?.[0]) s.wechat.bots[0].agentKey = nextKey;
                }
                if (['auto', 'always', 'off'].includes(patch.wechat.voiceReplyMode)) {
                    s.wechat.voiceReplyMode = patch.wechat.voiceReplyMode;
                    if (s.wechat.bots?.[0]) s.wechat.bots[0].voiceReplyMode = patch.wechat.voiceReplyMode;
                }
                if (typeof patch.wechat.enabled === 'boolean') s.wechat.enabled = patch.wechat.enabled;
            }
        });
        const next = store.read();
        reconcileWechatBots({ notifyRemoved: next.wechat.enabled === false });
        emitChanged();
    };

    const startWechatQr = async ({ agentKey = '', botId = '', name = '', bindOwnerMode = 'self', verifyPin } = {}) => {
        const agents = (await listAgents().catch(() => lastKnownAgents)) || [];
        if (agents.length > 0) lastKnownAgents = agents;
        const cfg = store.read();
        const existingBot = botId ? cfg.wechat.bots?.find(b => b.id === botId) : null;
        const effectiveKey = String(agentKey || existingBot?.agentKey || '').trim();
        const target = pickDefaultAgent(agents, effectiveKey);
        const resolvedKey = target?.agentKey || effectiveKey;
        const resolvedName = target?.name || '丞相';
        const resolvedOwnerMode = bindOwnerMode === 'other' ? 'other' : 'self';
        wechatProvisionTarget = {
            agentKey: resolvedKey,
            agentName: resolvedName,
            botId: String(botId || '').trim(),
            name: String(name || '').trim(),
            bindOwnerMode: resolvedOwnerMode,
        };
        const existingTokens = (cfg.wechat.bots || [])
            .filter(b => b.account?.token && (!botId || b.id !== botId) && wechatClients.get(b.id)?.client?.getStatus?.()?.state !== 'paused')
            .map(b => b.account.token);
        const login = await wechatProvisioner.startQrLogin({
            existingTokens,
            bindOwnerMode: resolvedOwnerMode,
            ...(verifyPin !== undefined ? { verifyPin } : {}),
            agentName: resolvedName,
        });
        return {
            ...login,
            bindOwnerMode: resolvedOwnerMode,
            agentKey: resolvedKey,
            agentName: resolvedName,
            botId: wechatProvisionTarget.botId,
        };
    };

    const cancelWechatQr = () => {
        wechatProvisioner.cancelQrLogin();
        wechatProvisionTarget = { agentKey: '', agentName: '', botId: '', name: '', bindOwnerMode: 'self' };
        emitChanged();
    };

    const saveWechatBot = input => {
        const id = typeof input?.id === 'string' && input.id.trim() ? input.id.trim() : '';
        const reqAgentKey = typeof input?.agentKey === 'string' ? input.agentKey.trim() : undefined;
        let savedId = '';
        store.update(s => {
            const bots = Array.isArray(s.wechat.bots) ? s.wechat.bots : [];
            const bot = (id ? bots.find(b => b.id === id) : null)
                || (reqAgentKey ? bots.find(b => botMatchesAgent(b, reqAgentKey, lastKnownAgents)) : null)
                || bots[0];
            if (!bot) throw new Error('未找到对应的微信机器人记录');
            savedId = bot.id;
            if (typeof input?.name === 'string') bot.name = input.name.trim();
            if (reqAgentKey !== undefined) bot.agentKey = reqAgentKey;
            if (typeof input?.enabled === 'boolean') bot.enabled = input.enabled;
            if (['auto', 'always', 'off'].includes(input?.voiceReplyMode)) bot.voiceReplyMode = input.voiceReplyMode;
            syncLegacyWechatFields(s);
        });
        reconcileWechatBots({ notifyRemoved: true });
        return savedId;
    };

    const unbindWechat = ({ botId = '', agentKey = '' } = {}) => {
        const wantedId = String(botId || '').trim();
        const wantedAgent = String(agentKey || '').trim();
        if (!wantedId && !wantedAgent) {
            wechatProvisioner.cancelQrLogin();
        } else if (
            (wantedId && wechatProvisionTarget.botId === wantedId)
            || (wantedAgent && wechatProvisionTarget.agentKey === wantedAgent)
        ) {
            wechatProvisioner.cancelQrLogin();
        }

        store.update(s => {
            const bots = Array.isArray(s.wechat.bots) ? s.wechat.bots : [];
            let toRemove = [];
            if (wantedId) {
                toRemove = bots.filter(b => b.id === wantedId || b.account?.accountId === wantedId);
            } else if (wantedAgent) {
                toRemove = bots.filter(b => botMatchesAgent(b, wantedAgent, lastKnownAgents));
            } else {
                toRemove = bots.length > 0 ? [bots[0]] : [];
            }
            const removeIds = new Set(toRemove.map(b => b.id));
            for (const id of removeIds) {
                const entry = wechatClients.get(id);
                if (entry) {
                    entry.client.stopAccount({ notifyRemote: true });
                    wechatClients.delete(id);
                }
                for (const pk of Object.keys(s.wechat.peerAgents || {})) {
                    if (pk.startsWith(id + ':')) delete s.wechat.peerAgents[pk];
                }
            }
            s.wechat.bots = bots.filter(b => !removeIds.has(b.id));
            if (s.wechat.bots.length === 0) {
                s.wechat.account = null;
                s.wechat.syncBuf = '';
                s.wechat.peerAgents = {};
                s.wechat.peerContextTokens = {};
            } else {
                syncLegacyWechatFields(s);
            }
        });
        emitChanged();
    };

    const deleteWechatBot = botId => unbindWechat({ botId });

    const saveFeishuBot = input => {
        const id = typeof input?.id === 'string' && input.id.trim() ? input.id.trim() : '';
        const rawAppId = String(input?.appId || '').trim();
        const existing = store.read().feishu.bots.find(b => (id && b.id === id) || (rawAppId && b.appId === rawAppId));
        const appId = rawAppId || existing?.appId || '';
        const appSecret = String(input?.appSecret || '').trim() || existing?.appSecret || '';
        if (!appId || !appSecret) throw new Error('请填写完整的飞书 App ID 与 App Secret');

        const savedId = existing?.id || id || ('feishu-' + randomUUID().slice(0, 8));
        store.update(s => {
            const resolvedAgentKey = typeof input?.agentKey === 'string'
                ? input.agentKey.trim()
                : (existing?.agentKey || '');
            const boundAgent = pickDefaultAgent(lastKnownAgents, resolvedAgentKey);
            const defaultName = boundAgent?.name ? ('飞书 · ' + boundAgent.name) : '调度官飞书通道';
            const record = {
                id: savedId,
                name: String(input?.name ?? existing?.name ?? defaultName).trim() || defaultName,
                domain: (input?.domain ?? existing?.domain) === 'lark' ? 'lark' : 'feishu',
                appId,
                appSecret,
                enabled: input?.enabled !== undefined ? (input.enabled !== false) : (existing ? existing.enabled !== false : true),
                agentKey: resolvedAgentKey,
                voiceReplyMode: ['auto', 'always', 'off'].includes(input?.voiceReplyMode) ? input.voiceReplyMode : (existing?.voiceReplyMode || 'auto'),
                groupRequireMention: input?.groupRequireMention !== undefined ? (input.groupRequireMention !== false) : (existing ? existing.groupRequireMention !== false : true),
            };
            const idx = s.feishu.bots.findIndex(b => b.id === savedId);
            if (idx >= 0) s.feishu.bots[idx] = record;
            else s.feishu.bots.push(record);
        });
        reconcileFeishuBots();
        return savedId;
    };

    const deleteFeishuBot = botId => {
        const client = feishuClients.get(botId);
        if (client) {
            client.stop();
            feishuClients.delete(botId);
        }
        store.update(s => {
            s.feishu.bots = s.feishu.bots.filter(b => b.id !== botId);
        });
        emitChanged();
    };

    const cancelFeishuQr = () => {
        if (feishuProvisionAbort) {
            feishuProvisionAbort.abort();
            feishuProvisionAbort = null;
        }
        if (feishuProvisionState.phase !== 'done') {
            feishuProvisionState = { phase: 'idle', qrUrl: '', qrSvg: '', message: '', agentKey: '', agentName: '', botId: '' };
            emitChanged();
        }
    };

    const startFeishuQr = async ({ domain = 'feishu', agentKey = '', botId = '' } = {}) => {
        cancelFeishuQr();
        const agents = (await listAgents().catch(() => lastKnownAgents)) || [];
        if (agents.length > 0) lastKnownAgents = agents;
        const target = pickDefaultAgent(agents, agentKey);
        const resolvedAgentKey = target?.agentKey || agentKey;
        const ctrl = new AbortController();
        feishuProvisionAbort = ctrl;
        return await startFeishuQrProvision({
            domain,
            agentName: target?.name || '丞相',
            agentKey: resolvedAgentKey,
            fetchImpl,
            signal: ctrl.signal,
            onState(st) {
                feishuProvisionState = { ...st, agentKey: resolvedAgentKey, agentName: target?.name || '丞相', botId: botId || '' };
                emitChanged();
            },
            async onCompleted(created) {
                saveFeishuBot({
                    ...(botId ? { id: botId } : {}),
                    name: created.name,
                    domain: created.domain,
                    appId: created.appId,
                    appSecret: created.appSecret,
                    agentKey: created.agentKey || resolvedAgentKey,
                    enabled: true,
                });
            },
        });
    };

    const resolveCallerAgentKey = (agents, { agentKey = '', callerSessionId = '' } = {}) => {
        if (agentKey) {
            const picked = resolveAgentByQuery(agents, agentKey);
            if (picked?.agentKey) return picked.agentKey;
            return String(agentKey).trim();
        }
        if (callerSessionId) {
            const active = activeImTurnTargets.get(callerSessionId);
            if (active?.agentKey) return active.agentKey;
            const tracked = sessionToAgentKey.get(callerSessionId);
            if (tracked) return tracked;
            const fromRoster = agents.find(a => a.sessionId === callerSessionId);
            if (fromRoster?.agentKey) return fromRoster.agentKey;
        }
        return '';
    };

    const mintCallTicketFor = async ({ agentKey = '', callerSessionId = '' } = {}) => {
        const agents = (await listAgents().catch(() => lastKnownAgents)) || [];
        if (agents.length > 0) lastKnownAgents = agents;
        const resolved = resolveCallerAgentKey(agents, { agentKey, callerSessionId });
        const target = pickDefaultAgent(agents, resolved);
        return mintCallTicket(target?.agentKey || resolved || '');
    };

    const proactiveSend = async ({ channel = 'auto', botId = '', agentKey = '', to = '', text = '', filePath = '', voice = false, includeCallLink = false, callerSessionId = '' } = {}) => {
        const cfg = store.read();
        const agents = (await listAgents().catch(() => lastKnownAgents)) || [];
        if (agents.length > 0) lastKnownAgents = agents;
        const activeTurn = callerSessionId ? activeImTurnTargets.get(callerSessionId) : null;
        const resolvedAgentKey = resolveCallerAgentKey(agents, { agentKey, callerSessionId });

        let chosenChannel = channel;
        if (chosenChannel === 'auto') {
            if (botId) {
                if (cfg.wechat.bots?.some(b => b.id === botId || b.account?.accountId === botId)) chosenChannel = 'wechat';
                else if (cfg.feishu.bots?.some(b => b.id === botId || b.appId === botId)) chosenChannel = 'feishu';
            }
            if (chosenChannel === 'auto' && activeTurn?.channel) {
                chosenChannel = activeTurn.channel;
            }
            if (chosenChannel === 'auto' && resolvedAgentKey) {
                const agentWx = findWechatBot({ agentKey: resolvedAgentKey, strictAgent: true, agents });
                const agentFs = findFeishuBot({ agentKey: resolvedAgentKey, strictAgent: true, agents });
                if (agentWx?.account?.token && (to || agentWx.lastPeerId || agentWx.account.userId)) chosenChannel = 'wechat';
                else if (agentFs && feishuClients.has(agentFs.id)) chosenChannel = 'feishu';
            }
            if (chosenChannel === 'auto') {
                const anyWx = findWechatBot({ agents });
                if (anyWx?.account?.token && (to || anyWx.lastPeerId || anyWx.account.userId || cfg.wechat.lastPeerId)) chosenChannel = 'wechat';
                else if (feishuClients.size > 0) chosenChannel = 'feishu';
                else throw new Error('尚未绑定微信或飞书通道');
            }
        }

        if (chosenChannel === 'wechat') {
            const preferredBotId = botId || (activeTurn?.channel === 'wechat' ? activeTurn.botId : '');
            const { bot: wxBot, client: wxClient } = resolveWechatClient({ botId: preferredBotId, agentKey: resolvedAgentKey, agents });
            if (!wxClient) throw new Error('微信机器人未连接');
            const targetAgent = pickDefaultAgent(agents, resolvedAgentKey || wxBot?.agentKey || cfg.wechat.defaultAgentKey);
            const callUrl = includeCallLink && targetAgent ? mintCallTicket(targetAgent.agentKey).url : '';
            const peerId = to
                || (activeTurn?.channel === 'wechat' && (!wxBot || activeTurn.botId === wxBot.id) ? activeTurn.peerId : '')
                || wxBot?.lastPeerId
                || wxBot?.account?.userId
                || cfg.wechat.lastPeerId
                || cfg.wechat.account?.userId;
            if (!peerId) throw new Error('微信机器人已在线，请先在微信里向该机器人发一条消息以激活会话目标');
            const ctxTok = (activeTurn?.channel === 'wechat' && activeTurn.peerId === peerId && activeTurn.contextToken ? activeTurn.contextToken : '')
                || wxBot?.peerContextTokens?.[peerId]
                || wxBot?.account?.lastContextToken
                || cfg.wechat.peerContextTokens?.[peerId]
                || cfg.wechat.account?.lastContextToken;
            const results = [];
            const voiceOnlySend = Boolean(voice && text && targetAgent && !callUrl && !filePath);
            if ((text && !voiceOnlySend) || callUrl) {
                results.push(await sendPlainReply({
                    channel: 'wechat',
                    botId: wxBot?.id,
                    agentKey: targetAgent?.agentKey,
                    peerId,
                    contextToken: ctxTok,
                    text: text || ('来自「' + (targetAgent?.name || '丞相') + '」的通话邀请'),
                    callUrl,
                }));
            }
            if (filePath) {
                results.push(await deliverFileToChannel({
                    channel: 'wechat',
                    botId: wxBot?.id,
                    agentKey: targetAgent?.agentKey,
                    peerId,
                    contextToken: ctxTok,
                    filePath,
                }));
            }
            const pKey = proactiveKeyOf('wechat', wxBot?.id, peerId);
            if (voice && text && targetAgent) {
                const sentVoice = await deliverVoiceReply({
                    channel: 'wechat',
                    botId: wxBot?.id,
                    agentKey: targetAgent.agentKey,
                    peerId,
                    contextToken: ctxTok,
                    targetAgent,
                    text,
                });
                if (!sentVoice) throw new Error('TTS 语音合成失败，未能发送微信语音音频');
                lastProactiveVoiceAt.set(pKey, Date.now());
                results.push({ voice: true });
            }
            if (results.length > 0) {
                lastProactiveSendInfo.set(pKey, {
                    at: Date.now(),
                    text: String(text || ''),
                    hasMedia: Boolean(filePath || voice),
                });
            }
            return { ok: true, channel: 'wechat', botId: wxBot?.id || '', to: peerId, count: results.length, ...(callUrl ? { callUrl } : {}) };
        }

        if (chosenChannel === 'feishu') {
            const preferredBotId = botId || (activeTurn?.channel === 'feishu' ? activeTurn.botId : '');
            const fsBot = findFeishuBot({ botId: preferredBotId, agentKey: resolvedAgentKey, agents });
            const resolvedBotId = (fsBot && feishuClients.has(fsBot.id) ? fsBot.id : '')
                || preferredBotId
                || cfg.feishu.lastTarget?.botId
                || [...feishuClients.keys()][0];
            const client = resolvedBotId ? feishuClients.get(resolvedBotId) : null;
            if (!client) throw new Error('飞书机器人未连接');
            const targetAgent = pickDefaultAgent(agents, resolvedAgentKey || fsBot?.agentKey || cfg.feishu.bots.find(b => b.id === resolvedBotId)?.agentKey);
            const callUrl = includeCallLink && targetAgent ? mintCallTicket(targetAgent.agentKey).url : '';
            const chatId = to
                || (activeTurn?.channel === 'feishu' && activeTurn.botId === resolvedBotId ? activeTurn.chatId : '')
                || client.getStatus().knownChats?.[0]
                || (cfg.feishu.lastTarget?.botId === resolvedBotId ? cfg.feishu.lastTarget?.chatId : '')
                || cfg.feishu.lastTarget?.chatId;
            if (!chatId) throw new Error('飞书机器人已在线，请先在飞书里给机器人发一条消息以激活会话目标');
            const results = [];
            const voiceOnlySend = Boolean(voice && text && targetAgent && !callUrl && !filePath);
            if ((text && !voiceOnlySend) || callUrl) {
                results.push(await client.sendCard({
                    chatId,
                    title: targetAgent?.name || '调度官',
                    markdown: text || ('来自「' + (targetAgent?.name || '丞相') + '」的实时通话专线：'),
                    ...(callUrl ? { callUrl, callLabel: '📞 立即开启实时语音通话' } : {}),
                }));
            }
            if (filePath) {
                results.push(await deliverFileToChannel({ channel: 'feishu', botId: resolvedBotId, agentKey: targetAgent?.agentKey, chatId, filePath }));
            }
            const pKey = proactiveKeyOf('feishu', resolvedBotId, chatId);
            if (voice && text && targetAgent) {
                const sentVoice = await deliverVoiceReply({ channel: 'feishu', botId: resolvedBotId, agentKey: targetAgent.agentKey, chatId, targetAgent, text });
                if (!sentVoice) throw new Error('TTS 语音合成失败，未能发送飞书原生语音气泡');
                lastProactiveVoiceAt.set(pKey, Date.now());
                results.push({ voice: true });
            }
            if (results.length > 0) {
                lastProactiveSendInfo.set(pKey, {
                    at: Date.now(),
                    text: String(text || ''),
                    hasMedia: Boolean(filePath || voice),
                });
            }
            return { ok: true, channel: 'feishu', botId: resolvedBotId, chatId, count: results.length, ...(callUrl ? { callUrl } : {}) };
        }

        throw new Error('不支持的通道: ' + chosenChannel);
    };

    const attachCallServer = srv => {
        if (disposed) {
            srv?.close?.();
            return;
        }
        attachedCallServer?.close?.();
        attachedCallServer = srv || null;
        emitChanged();
    };

    const attachHubVoiceTunnel = tunnel => {
        if (disposed) {
            tunnel?.dispose?.();
            return;
        }
        attachedHubVoiceTunnel?.dispose?.();
        attachedHubVoiceTunnel = tunnel || null;
        if (attachedHubVoiceTunnel?.registerTicket) {
            const now = Date.now();
            for (const [t, v] of callTickets) {
                if (v.expiresAt > now) attachedHubVoiceTunnel.registerTicket(t, v.expiresAt);
            }
        }
        emitChanged();
    };

    const getSessionPromptContext = sid => (typeof sid === 'string' && sid ? (activeSessionPrompts.get(sid) || '') : '');

    const dispose = () => {
        disposed = true;
        try { attachedHubVoiceTunnel?.dispose?.(); } catch { /* ignore */ }
        attachedHubVoiceTunnel = null;
        try { attachedCallServer?.close?.(); } catch { /* ignore */ }
        attachedCallServer = null;
        activeSessionPrompts.clear();
        activeImTurnTargets.clear();
        cancelFeishuQr();
        wechatProvisioner.cancelQrLogin();
        for (const entry of wechatClients.values()) entry.client.stopAccount();
        wechatClients.clear();
        for (const client of feishuClients.values()) client.stop();
        feishuClients.clear();
        for (const ctrl of activeTurnAborts.values()) ctrl.abort();
        activeTurnAborts.clear();
    };

    return {
        getPublicState,
        updateConfig,
        startWechatQr,
        cancelWechatQr,
        submitWechatVerifyCode: code => wechatProvisioner.submitVerifyCode(code),
        saveWechatBot,
        deleteWechatBot,
        unbindWechat,
        startFeishuQr,
        cancelFeishuQr,
        saveFeishuBot,
        deleteFeishuBot,
        proactiveSend,
        mintCallTicket,
        mintCallTicketFor,
        resolveCallUrls,
        verifyCallTicket,
        attachCallServer,
        attachHubVoiceTunnel,
        getSessionPromptContext,
        dispose,
    };
}
