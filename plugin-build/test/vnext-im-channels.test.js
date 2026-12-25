import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';

import { createMarshalEventBus } from '../lib/src/groups/event-bus.js';
import { DSH_ACCOUNT_ORIGIN } from '../lib/src/hub/account.js';
import { mountGroups } from '../lib/src/groups/mount.js';
import { createHubVoiceRelay, VOICE_UPLINK_PATH } from '../lib/src/hub/voice-relay.js';
import { sha256Hex } from '../lib/src/hub/devices.js';
import { findFfmpeg, isOpusRawV1Buffer, isSilkBuffer, opusRawV1ToOgg, parseOggOpusDurationMs, transcodeToOpus, transcodeToSilk, transcodeToWav16k } from '../lib/src/im/audio-codec.js';
import { decodePbbpFrame, encodeFeishuAddons, encodePbbpFrame } from '../lib/src/im/feishu-channel.js';
import { agentToolDefinitions } from '../lib/src/groups/agent-tools.js';
import { createMarshalImGateway } from '../lib/src/im/gateway.js';
import { createDshAdapter } from '../lib/src/adapters/dsh/adapter.js';
import { createDshSurface } from '../lib/src/adapters/dsh/surface.js';
import {
    DEFAULT_CHANNEL_VERSION,
    aesEcbPaddedSize,
    aesKeyToBase64,
    aesKeyToHex,
    buildIlinkHeaders,
    clientVersionOf,
    decryptAesEcb,
    encodeBotSpamBusinessData,
    encryptAesEcb,
    parseAesKey,
    parseBotSpamAuthStatus,
    parseBotSpamTicketContext,
    parseWireJson,
    sanitizeWechatOutboundText,
    statusNeedsVerifyCode,
} from '../lib/src/im/wechat-ilink.js';

function makePcmWav(durationMs = 300, sampleRate = 16000) {
    const samples = Math.floor((sampleRate * durationMs) / 1000);
    const buf = Buffer.alloc(44 + samples * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + samples * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i += 1) {
        const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
        buf.writeInt16LE(v, 44 + i * 2);
    }
    return buf;
}

test('IM wire codecs: WeChat iLink version/uint64/AES-128-ECB, Feishu pbbp2.Frame protobuf, and OGG/Opus ffmpeg roundtrip', async () => {
    // 1. WeChat iLink clientVersion & lossless uint64
    assert.equal(clientVersionOf('2.4.10'), '132106');
    assert.equal(clientVersionOf('1.0.11'), '65547');
    const parsed = parseWireJson('{"message_id": 9007199254740999123, "ret": 0}');
    assert.equal(parsed.message_id, '9007199254740999123');

    // 2. WeChat AES-128-ECB & 44-char hex-base64 key contract
    const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const b64Hex = aesKeyToBase64(key);
    assert.equal(b64Hex.length, 44, 'encodes 32-char hex text into 44-char base64');
    assert.deepEqual(parseAesKey(b64Hex), key);
    assert.deepEqual(parseAesKey(aesKeyToHex(key)), key);
    assert.deepEqual(parseAesKey(key.toString('base64')), key);
    const plain = Buffer.from('调度官丞相密奏 PNG BYTES');
    const cipher = encryptAesEcb(plain, key);
    assert.equal(cipher.length, aesEcbPaddedSize(plain.length));
    assert.deepEqual(decryptAesEcb(cipher, key), plain);

    // 3. Feishu pbbp2.Frame protobuf binary roundtrip & addons encoding
    const rawFrame = encodePbbpFrame({
        SeqID: 9876543210123n,
        LogID: 42n,
        service: 335544,
        method: 1,
        headers: [
            { key: 'type', value: 'event' },
            { key: 'message_id', value: 'msg_001' },
        ],
        payloadType: 'json',
        payload: Buffer.from('{"hello":"丞相"}', 'utf8'),
        LogIDNew: 'trace-xyz',
    });
    const decoded = decodePbbpFrame(rawFrame);
    assert.equal(decoded.SeqID, 9876543210123n);
    assert.equal(decoded.LogID, 42n);
    assert.equal(decoded.service, 335544);
    assert.equal(decoded.method, 1);
    assert.deepEqual(decoded.headers, [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'msg_001' },
    ]);
    assert.equal(decoded.payload.toString('utf8'), '{"hello":"丞相"}');
    assert.equal(decoded.LogIDNew, 'trace-xyz');

    const addons = encodeFeishuAddons({ scopes: { tenant: ['im:message:send_as_bot'] } });
    assert.match(addons, /^[A-Za-z0-9_-]+$/);

    // 4. WeChat native 24kHz SILK v3 roundtrip (pure WebAssembly, zero external binary needed for WAV<->SILK)
    const wav24k = makePcmWav(600, 24000);
    const silkOut = await transcodeToSilk(wav24k, 'audio/wav');
    assert.ok(silkOut && isSilkBuffer(silkOut.silk), 'encodes genuine WeChat \x02#!SILK_V3 stream');
    assert.equal(silkOut.sampleRate, 24000);
    assert.equal(silkOut.bitsPerSample, 16);
    assert.ok(silkOut.durationMs >= 1000, 'enforces >= 1000ms WeChat voice playtime');
    const decodedWav16k = await transcodeToWav16k(silkOut.silk, '.silk');
    assert.ok(decodedWav16k && decodedWav16k.wav.subarray(0, 4).toString('ascii') === 'RIFF');
    assert.equal(decodedWav16k.wav.readUInt32LE(24), 16000, 'resamples decoded SILK to 16kHz PCM WAV for SenseVoice');

    // 5. Audio transcode roundtrip when ffmpeg is available
    if (findFfmpeg()) {
        const wavIn = makePcmWav(350);
        const opusOut = await transcodeToOpus(wavIn, 'audio/wav');
        assert.ok(opusOut && opusOut.opus.subarray(0, 4).toString('ascii') === 'OggS');
        assert.ok(opusOut.durationMs >= 200 && opusOut.durationMs <= 1500);
        assert.ok(parseOggOpusDurationMs(opusOut.opus) >= 200);
        const backWav = await transcodeToWav16k(opusOut.opus, '.opus');
        assert.ok(backWav && backWav.wav.subarray(0, 4).toString('ascii') === 'RIFF');
    }
});

test('End-to-end Marshal IM Gateway: WeChat iLink + Feishu WS multi-agent routing to 丞相 & 兵部尚书, images/files, Opus voice bubbles, call tickets, and marshal_im tool', async () => {
    const root = mkdtempSync(join(tmpdir(), 'marshal-im-e2e-'));
    const dshHome = join(root, 'dsh-home');
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = dshHome;

    // Prepare ledger with 丞相 (primary) + 兵部尚书 (specialist) and real resident session runs!
    const agentsDir = join(dshHome, 'dsh-agents');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(agentsDir, { recursive: true });
    const deliverableImgPath = join(root, 'report-chart.png');
    writeFileSync(deliverableImgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    writeFileSync(join(agentsDir, 'ledger.json'), JSON.stringify({
        teams: [
            {
                id: 'team-main',
                name: 'marshal-agent:chancellor',
                createdAt: 100,
                members: [{ id: 'chancellor', name: '丞相', brief: '统管全局', createdAt: 100 }],
            },
            {
                id: 'team-war',
                name: 'marshal-agent:war',
                createdAt: 200,
                members: [{ id: 'war', name: '兵部尚书', brief: '掌管测试与防务', createdAt: 200 }],
            },
        ],
        runs: [
            { id: 'r1', teamId: 'team-main', memberId: 'chancellor', sessionId: 'sess-chancellor', purpose: 'direct', createdAt: 100 },
            { id: 'r2', teamId: 'team-war', memberId: 'war', sessionId: 'sess-war', purpose: 'direct', createdAt: 200 },
        ],
    }));

    // Mock DSH sessionController with follow + prompt + deliverables/presented!
    const promptCalls = [];
    const sessionFollowers = new Map();
    const emitSessionEvents = (sessionId, events) => {
        const listeners = sessionFollowers.get(sessionId) || new Set();
        for (const push of listeners) {
            for (const ev of events) push(ev);
        }
    };

    const sessionController = {
        async list() {
            return {
                items: [
                    { sessionId: 'sess-chancellor', running: false, updatedAt: Date.now(), blank: false, projections: { values: { title: '丞相' } } },
                    { sessionId: 'sess-war', running: false, updatedAt: Date.now(), blank: false, projections: { values: { title: '兵部尚书' } } },
                ],
            };
        },
        follow({ address }, signal) {
            const sid = address.sessionId;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'snapshot', cursor: 1, records: [], hasMore: false };
                    const queue = [];
                    let wake = null;
                    const push = ev => { queue.push(ev); wake?.(); wake = null; };
                    if (!sessionFollowers.has(sid)) sessionFollowers.set(sid, new Set());
                    sessionFollowers.get(sid).add(push);
                    signal?.addEventListener('abort', () => { wake?.(); }, { once: true });
                    try {
                        while (!signal?.aborted) {
                            if (queue.length === 0) await new Promise(r => { wake = r; });
                            while (queue.length > 0) yield queue.shift();
                        }
                    } finally {
                        sessionFollowers.get(sid)?.delete(push);
                    }
                },
            };
        },
        async prompt(req) {
            promptCalls.push(req);
            const textBlock = req.content.find(c => c.type === 'text')?.text || '';
            queueMicrotask(() => {
                const replyText = req.sessionId === 'sess-war'
                    ? '兵部核查完毕：全军 266 项防务测试全绿！'
                    : ('丞相已阅：' + textBlock.split('\n').pop());
                const turnNo = promptCalls.length;
                const events = [
                    { type: 'event', event: { seq: 2, time: Date.now(), type: 'turn/start', data: { turn: turnNo } } },
                    { type: 'event', event: { seq: 3, time: Date.now(), type: 'tool/call', data: { callId: 'c' + turnNo, name: 'bash', arguments: '{}' } } },
                ];
                if (textBlock.includes('发图')) {
                    events.push({
                        type: 'event',
                        event: { seq: 4, time: Date.now(), type: 'deliverables/presented', data: { files: [{ path: deliverableImgPath }] } },
                    });
                }
                events.push(
                    { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-' + turnNo, chunk: { type: 'text-delta', index: 0, text: replyText } } },
                    { type: 'event', event: { seq: 5, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: turnNo, step: 1, message: { id: 'm' + turnNo, content: [{ type: 'text', text: replyText }] } } } },
                    { type: 'event', event: { seq: 6, time: Date.now(), type: 'turn/end', data: { turn: turnNo, reason: 'completed' } } },
                );
                emitSessionEvents(req.sessionId, events);
            });
            return { accepted: true };
        },
    };

    // Mock Feishu WebSocket server + Mock HTTP handlers for both WeChat iLink and Feishu OpenAPI!
    const wss = new WebSocketServer({ port: 0 });
    const wsPort = wss.address().port;
    const feishuWsConnections = [];
    const feishuWsFramesReceived = [];
    wss.on('connection', socket => {
        feishuWsConnections.push(socket);
        socket.on('message', buf => {
            feishuWsFramesReceived.push(decodePbbpFrame(buf));
        });
    });

    const wechatInboundQueue = [];
    const wechatSentMessages = [];
    const wechatCdnUploads = new Map();
    const feishuApiLog = [];
    let wxQrStatus = { status: 'wait' };
    let feishuPollResult = { error: 'authorization_pending' };

    // Create an encrypted inbound WeChat image and a valid Opus voice sample for Feishu
    const inboundAesKey = Buffer.from('11223344556677889900aabbccddeeff', 'hex');
    const inboundImgPlain = Buffer.from('FAKE_WECHAT_JPEG_DATA');
    const inboundImgCipher = encryptAesEcb(inboundImgPlain, inboundAesKey);
    const sampleWav = makePcmWav(260);
    const sampleOpus = (findFfmpeg() ? (await transcodeToOpus(sampleWav, 'audio/wav'))?.opus : null) || sampleWav;

    const mockImFetch = async (urlStr, init = {}) => {
        const u = new URL(urlStr);
        // --- WeChat iLink & CDN ---
        if (u.hostname === 'wx.test') {
            if (u.pathname === '/ilink/bot/get_bot_qrcode') {
                return new Response(JSON.stringify({ qrcode: 'qr-handle-1', qrcode_img_content: 'https://liteapp.weixin.qq.com/qr1' }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/get_qrcode_status') {
                return new Response(JSON.stringify(wxQrStatus), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/getupdates') {
                if (wechatInboundQueue.length > 0) {
                    const batch = wechatInboundQueue.splice(0);
                    return new Response(JSON.stringify({ ret: 0, msgs: batch, get_updates_buf: 'cursor-2', longpolling_timeout_ms: 5000 }), { status: 200 });
                }
                await new Promise((resolve, reject) => {
                    const t = setTimeout(resolve, 60);
                    init.signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
                });
                return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: 'cursor-2' }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/getconfig') {
                return new Response(JSON.stringify({ ret: 0, typing_ticket: 'tt-1' }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/sendtyping') {
                return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/getuploadurl') {
                const body = JSON.parse(init.body);
                return new Response(JSON.stringify({ ret: 0, upload_full_url: 'https://cdn.wx.test/upload?fk=' + body.filekey }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/sendmessage') {
                const body = JSON.parse(init.body);
                wechatSentMessages.push(body.msg);
                return new Response('{"ret":0,"message_id":9007199254740999888}', { status: 200 });
            }
        }
        if (u.hostname === 'cdn.wx.test') {
            if (u.pathname === '/download') {
                return new Response(inboundImgCipher, { status: 200 });
            }
            if (u.pathname === '/upload') {
                const param = 'dl-' + u.searchParams.get('fk');
                wechatCdnUploads.set(param, Buffer.from(init.body));
                return new Response('', { status: 200, headers: { 'x-encrypted-param': param } });
            }
        }

        // --- Feishu Accounts QR Registration & OpenAPI ---
        if (u.pathname === '/oauth/v1/app/registration') {
            const form = new URLSearchParams(init.body);
            if (form.get('action') === 'begin') {
                return Response.json({
                    device_code: 'dc-feishu-1',
                    verification_uri_complete: 'https://accounts.feishu.cn/scan?code=123',
                    interval: 0.05,
                    expires_in: 120,
                });
            }
            return Response.json(feishuPollResult);
        }
        if (u.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
            return Response.json({ code: 0, tenant_access_token: 't-feishu-tok', expire: 7200 });
        }
        if (u.pathname === '/open-apis/bot/v3/info') {
            return Response.json({ code: 0, bot: { open_id: 'ou_bot_chancellor', app_name: '调度官 · 丞相' } });
        }
        if (u.pathname === '/callback/ws/endpoint') {
            return Response.json({
                code: 0,
                data: { URL: `ws://127.0.0.1:${wsPort}/ws?service_id=77`, ClientConfig: { PingInterval: 60 } },
            });
        }
        if (u.pathname.includes('/resources/')) {
            return new Response(sampleOpus, { status: 200 });
        }
        if (u.pathname === '/open-apis/im/v1/images') {
            feishuApiLog.push({ op: 'upload-image' });
            return Response.json({ code: 0, data: { image_key: 'img_v3_chart' } });
        }
        if (u.pathname === '/open-apis/im/v1/files') {
            const fileType = init.body?.get?.('file_type') || 'stream';
            feishuApiLog.push({ op: 'upload-file', fileType, duration: init.body?.get?.('duration') });
            return Response.json({ code: 0, data: { file_key: 'file_v3_' + fileType } });
        }
        if (u.pathname.startsWith('/open-apis/im/v1/messages')) {
            const body = init.body ? JSON.parse(init.body) : {};
            feishuApiLog.push({ op: init.method + ' ' + u.pathname, body });
            return Response.json({ code: 0, data: { message_id: 'om_card_' + feishuApiLog.length } });
        }
        if (u.pathname.startsWith('/open-apis/application/v7/')) {
            feishuApiLog.push({ op: 'app-config-patch', path: u.pathname });
            return Response.json({ code: 0 });
        }
        throw new Error('Unexpected fetch in IM test: ' + urlStr);
    };

    // Local custom TTS mock server so voice bubble synthesis runs deterministically offline!
    const ttsMock = createServer((_req, sres) => {
        sres.writeHead(200, { 'content-type': 'audio/wav' });
        sres.end(sampleWav);
    });
    await new Promise(r => ttsMock.listen(0, '127.0.0.1', r));
    const ttsPort = ttsMock.address().port;

    const routes = new Map();
    const registeredTools = [];
    const origin = 'http://127.0.0.1:21081';
    const disposers = [];
    const ctx = {
        logger: { info() {}, warn() {}, error() {} },
        effect(fn) { disposers.push(fn()); },
        get(name) {
            if (name === 'deepseekAccount') return { getPlatformSession: async () => ({ userId: 'im-owner', origin: DSH_ACCOUNT_ORIGIN }) };
            if (name === 'speechToText') {
                return {
                    snapshot: () => ({
                        selection: { providerId: 'sensevoice-local' },
                        providers: [{ id: 'sensevoice-local', preparation: { phase: 'ready' }, languages: ['auto', 'zh', 'en'] }],
                    }),
                    resolve: spec => spec,
                    async transcribe() { return { text: '飞书语音指令：汇报今日军情' }; },
                };
            }
            return undefined;
        },
        inject(deps, fn) {
            if (deps[0] === 'webServer') {
                fn({
                    effect(run) { disposers.push(run()); },
                    webServer: {
                        getOrigin: () => origin,
                        register(route) { routes.set((route.method ? route.method + ' ' : '') + route.path, route); return () => {}; },
                    },
                });
            } else if (deps[0] === 'tools') {
                fn({
                    effect(run) { disposers.push(run()); },
                    tools: {
                        register(def) { registeredTools.push(def); return () => {}; },
                    },
                });
            }
        },
        sessionController,
    };

    mountGroups(ctx, { deviceId: 'mac-m5', agents: ['dsh'], groupsRoot: root, memoryRoot: join(root, 'mem') }, {
        eventBus: createMarshalEventBus(),
        memory: { listProposals: () => [], recallFor: async () => [], listScope: async () => [] },
        imFetch: mockImFetch,
        wechatBaseUrl: 'https://wx.test',
        wechatCdnBaseUrl: 'https://cdn.wx.test',
    });

    const callRoute = async (method, url, body, headers = {}) => {
        const req = Object.assign(new EventEmitter(), {
            method,
            url,
            headers: { host: '127.0.0.1:21081', origin, ...headers },
            socket: { remoteAddress: '127.0.0.1' },
            async *[Symbol.asyncIterator]() {
                if (body !== undefined) yield Buffer.from(JSON.stringify(body));
            },
        });
        const chunks = [];
        const res = Object.assign(new EventEmitter(), {
            headers: {},
            status: 0,
            setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
            writeHead(st, hdrs = {}) {
                this.status = st;
                for (const [k, v] of Object.entries(hdrs)) this.headers[k.toLowerCase()] = v;
            },
            write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
            end(c) {
                if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
                this.raw = Buffer.concat(chunks);
                const ct = String(this.headers['content-type'] || '');
                if (ct.includes('application/json') && this.raw.length) this.body = JSON.parse(this.raw.toString('utf8'));
                else this.text = this.raw.toString('utf8');
            },
        });
        const pathOnly = url.split('?')[0];
        const route = routes.get(method + ' ' + pathOnly) || routes.get(pathOnly);
        assert.ok(route, 'missing route ' + pathOnly);
        await route.handler(req, res);
        return res;
    };

    try {
        // Verify marshal_im tool registered & schema stays well under 1950B!
        const imTool = registeredTools.find(t => t.name === 'marshal_im');
        assert.ok(imTool, 'registers marshal_im agent tool');
        assert.ok(JSON.stringify(imTool.parameters).length < 1200, 'marshal_im schema stays compact');

        // Sign in desktop owner
        const loginSession = await callRoute('POST', '/marshal/memory/session', undefined, { 'x-marshal-memory': '1' });
        const cookies = loginSession.headers['set-cookie'].map(v => v.split(';')[0]);
        const authHeaders = { cookie: cookies.join('; '), 'x-marshal-csrf': cookies[1].split('=')[1] };

        // Configure custom TTS for deterministic voice bubble synthesis
        await callRoute('POST', '/marshal/voice/custom-config', {
            enabled: true,
            protocol: 'marshal-json',
            endpoint: `http://127.0.0.1:${ttsPort}/tts`,
        }, authHeaders);
        await callRoute('POST', '/marshal/voice/agent-profile', {
            agentKey: 'mac-m5/team-main/chancellor',
            provider: 'custom',
            voice: 'chancellor-clone',
        }, authHeaders);

        // --- PART A: WeChat Official iLink QR Login + Multimodal Routing to 丞相 & 兵部尚书 ---
        const wxQr = await callRoute('POST', '/marshal/im/wechat/qr-start', {}, authHeaders);
        assert.equal(wxQr.status, 200);
        assert.match(wxQr.body.login.qrSvg, /<svg/);

        wxQrStatus = {
            status: 'confirmed',
            bot_token: 'wx-bot-tok-1',
            ilink_bot_id: 'bot_123@im.bot',
            ilink_user_id: 'wx_user_emperor',
            baseurl: 'https://wx.test',
        };
        for (let i = 0; i < 20; i += 1) {
            const st = await callRoute('GET', '/marshal/im/state', undefined, authHeaders);
            if (st.body.wechat.bound && st.body.wechat.state === 'online') break;
            await new Promise(r => setTimeout(r, 40));
        }
        const stAfterWx = (await callRoute('GET', '/marshal/im/state', undefined, authHeaders)).body;
        assert.equal(stAfterWx.wechat.bound, true);
        assert.equal(stAfterWx.wechat.defaultAgentName, '丞相');

        // 1. User sends WeChat message with encrypted image + '发图' -> goes to 丞相 (sess-chancellor), returns text + encrypted deliverable PNG!
        wechatInboundQueue.push({
            message_id: '1001',
            from_user_id: 'wx_user_emperor',
            message_type: 1,
            context_token: 'ctx-tok-1',
            item_list: [
                { type: 1, text_item: { text: '请过目架构图并发图给我' } },
                { type: 2, image_item: { aeskey: aesKeyToHex(inboundAesKey), media: { encrypt_query_param: 'in-img-1' } } },
            ],
        });
        for (let i = 0; i < 30; i += 1) {
            if (wechatSentMessages.length >= 2) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(promptCalls[0]?.sessionId, 'sess-chancellor', 'WeChat defaults directly to 丞相 real DSH session');
        const imgPart = promptCalls[0]?.content.find(c => c.type === 'image');
        assert.equal(Buffer.from(imgPart.data, 'base64').toString('utf8'), 'FAKE_WECHAT_JPEG_DATA', 'decrypts inbound WeChat image into DSH prompt');
        assert.ok(wechatSentMessages.some(m => m.item_list?.[0]?.type === 2), 'encrypts and sends presented PNG back to WeChat');
        assert.ok(wechatSentMessages.some(m => m.item_list?.[0]?.text_item?.text?.includes('丞相已阅')), 'sends 丞相 reply to WeChat');

        // 2. User sends '@兵部尚书 汇报防务' on WeChat -> routes to 兵部尚书 (sess-war)!
        const prevSentLen = wechatSentMessages.length;
        wechatInboundQueue.push({
            message_id: '1002',
            from_user_id: 'wx_user_emperor',
            message_type: 1,
            context_token: 'ctx-tok-2',
            item_list: [{ type: 1, text_item: { text: '@兵部尚书 汇报防务' } }],
        });
        for (let i = 0; i < 30; i += 1) {
            if (wechatSentMessages.length > prevSentLen) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(promptCalls[1]?.sessionId, 'sess-war', 'inline @兵部尚书 routes directly to 兵部尚书 session');
        const warReply = wechatSentMessages[wechatSentMessages.length - 1].item_list[0].text_item.text;
        assert.match(warReply, /【兵部尚书】/);
        assert.match(warReply, /266 项防务测试全绿/);

        // 3. User sends '/call' on WeChat -> receives signed H5 Real-Time Voice Call URL; verify ticket scoping!
        const beforeCallLen = wechatSentMessages.length;
        wechatInboundQueue.push({
            message_id: '1003',
            from_user_id: 'wx_user_emperor',
            message_type: 1,
            context_token: 'ctx-tok-3',
            item_list: [{ type: 1, text_item: { text: '/call' } }],
        });
        for (let i = 0; i < 30; i += 1) {
            if (wechatSentMessages.length > beforeCallLen) break;
            await new Promise(r => setTimeout(r, 40));
        }
        const callMsgText = wechatSentMessages[wechatSentMessages.length - 1].item_list[0].text_item.text;
        const urlMatch = /(http[^\s]+\/marshal\/voice\/call\?[^\s]+)/.exec(callMsgText);
        assert.ok(urlMatch, 'mints clickable voice call URL');
        const parsedCallUrl = new URL(urlMatch[1]);
        const callTicket = parsedCallUrl.searchParams.get('ticket');
        assert.match(callTicket, /^mcall_/);

        // Unauthenticated without ticket -> 403; with ticket -> 200 HTML call page; non-voice admin route with ticket -> 403!
        assert.equal((await callRoute('GET', '/marshal/voice/call')).status, 403);
        const callHtmlRes = await callRoute('GET', `/marshal/voice/call?agentKey=${encodeURIComponent('mac-m5/team-main/chancellor')}&ticket=${encodeURIComponent(callTicket)}`);
        assert.equal(callHtmlRes.status, 200);
        assert.match(callHtmlRes.text, /语音通话 · 丞相/);
        assert.equal((await callRoute('GET', '/marshal/voice/capabilities', undefined, { 'x-marshal-call-ticket': callTicket })).status, 200);
        assert.equal((await callRoute('GET', '/marshal/im/state', undefined, { 'x-marshal-call-ticket': callTicket })).status, 403, 'call ticket never grants admin route access');

        // --- PART B: Feishu QR Scan-to-Create Bot + WebSocket pbbp2 Multi-Fragment Audio -> SenseVoice -> 丞相 -> Native Opus Voice Bubble ---
        const fsQr = await callRoute('POST', '/marshal/im/feishu/qr-start', { domain: 'feishu', agentKey: 'mac-m5/team-main/chancellor' }, authHeaders);
        assert.equal(fsQr.status, 200);
        assert.match(fsQr.body.provision.qrSvg, /<svg/);

        feishuPollResult = { client_id: 'cli_feishu_chancellor', client_secret: 'sec_feishu_1' };
        for (let i = 0; i < 40; i += 1) {
            if (feishuWsConnections.length > 0) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(feishuWsConnections.length, 1, 'Feishu QR completion auto-configured and connected WebSocket');

        // Push a 2-fragment pbbp2.Frame inbound Feishu voice message (msg_type: 'audio')!
        const feishuEventJson = Buffer.from(JSON.stringify({
            header: { event_type: 'im.message.receive_v1' },
            event: {
                sender: { sender_type: 'user', sender_id: { open_id: 'ou_emperor' } },
                message: {
                    message_id: 'om_voice_1',
                    chat_id: 'oc_dm_chancellor',
                    chat_type: 'p2p',
                    message_type: 'audio',
                    content: JSON.stringify({ file_key: 'fk_in_opus', duration: 2200 }),
                },
            },
        }), 'utf8');
        const half = Math.floor(feishuEventJson.length / 2);
        const frag0 = encodePbbpFrame({
            SeqID: 10n, LogID: 20n, service: 77, method: 1,
            headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: 'frag-1' }, { key: 'sum', value: '2' }, { key: 'seq', value: '0' }],
            payload: feishuEventJson.subarray(0, half),
        });
        const frag1 = encodePbbpFrame({
            SeqID: 11n, LogID: 20n, service: 77, method: 1,
            headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: 'frag-1' }, { key: 'sum', value: '2' }, { key: 'seq', value: '1' }],
            payload: feishuEventJson.subarray(half),
        });
        feishuWsConnections[0].send(frag0);
        feishuWsConnections[0].send(frag1);

        for (let i = 0; i < 60; i += 1) {
            const hasAudioReply = feishuApiLog.some(x => x.body?.msg_type === 'audio' || x.body?.msg_type === 'file');
            if (hasAudioReply) break;
            await new Promise(r => setTimeout(r, 50));
        }

        // Verify WS immediate ACK frame with code:200 & biz_rt
        const ackFrame = feishuWsFramesReceived.find(f => f.method === 1 && f.headers.some(h => h.key === 'biz_rt'));
        assert.ok(ackFrame, 'Feishu WS client immediately sent pbbp2 ACK frame with biz_rt');
        assert.equal(JSON.parse(ackFrame.payload.toString('utf8')).code, 200);

        // Verify SenseVoice STT transcription fed into 丞相 session
        const feishuPrompt = promptCalls.find(p => p.content[0]?.text?.includes('飞书语音指令：汇报今日军情'));
        assert.ok(feishuPrompt, 'SenseVoice transcribed Feishu Opus voice message and prompted 丞相');
        assert.equal(feishuPrompt.sessionId, 'sess-chancellor');

        // Verify native Feishu Opus voice bubble sent back!
        if (findFfmpeg()) {
            const opusUpload = feishuApiLog.find(x => x.op === 'upload-file' && x.fileType === 'opus');
            assert.ok(opusUpload, 'uploaded synthesized TTS as Feishu opus audio');
            const audioSend = feishuApiLog.find(x => x.body?.msg_type === 'audio');
            assert.ok(audioSend, 'replied with native Feishu msg_type=audio voice bubble');
        }

        // --- PART C: Proactive push via marshal_im tool ---
        const toolOut = JSON.parse(await imTool.execute({
            action: 'send',
            channel: 'feishu',
            text: '丞相主动奏报：夜间巡检全部正常。',
            filePath: deliverableImgPath,
        }));
        assert.equal(toolOut.ok, true);
        assert.equal(toolOut.channel, 'feishu');
        assert.ok(feishuApiLog.some(x => x.op === 'upload-image'), 'marshal_im tool uploaded local image to Feishu');
    } finally {
        for (const d of disposers.reverse()) { try { d?.(); } catch {} }
        wss.close();
        ttsMock.close();
        if (savedHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = savedHome;
        rmSync(root, { recursive: true, force: true });
    }
});

function rawNetRequest(urlStr, { method = 'GET', headers = {}, body, ca } = {}) {
    const u = new URL(urlStr);
    const fn = u.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
        const req = fn({
            protocol: u.protocol,
            hostname: u.hostname,
            port: u.port,
            path: u.pathname + u.search,
            method,
            headers,
            ...(ca ? { ca } : {}),
        }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const raw = Buffer.concat(chunks);
                resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString('utf8') });
            });
        });
        req.on('error', reject);
        if (body !== undefined) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
        req.end();
    });
}

test('WeChat native SILK v3 voice bubble reply, text voice-intent trigger, contextToken persistence, and dual-stack 0.0.0.0 HTTP+HTTPS Call Bridge', async () => {
    const root = mkdtempSync(join(tmpdir(), 'marshal-im-silk-call-'));
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;

    const { mkdirSync, readFileSync } = await import('node:fs');
    mkdirSync(join(root, 'storages'), { recursive: true });
    mkdirSync(join(root, 'dsh-agents'), { recursive: true });
    writeFileSync(join(root, 'storages/workspace.json'), JSON.stringify({ tables: { workspaces: { ws: {} } } }));
    writeFileSync(join(root, 'dsh-agents/ledger.json'), JSON.stringify({
        teams: [{
            id: 'team-main',
            name: 'marshal-agent:丞相',
            workspaceId: null,
            members: [{ id: 'chancellor', name: '丞相', model: 'deepseek-account/deepseek-flash', brief: '驻机丞相' }],
        }],
        runs: [{ id: 'r-1', teamId: 'team-main', memberId: 'chancellor', sessionId: 'sess-chancellor', purpose: 'direct', status: 'settled', createdAt: 100 }],
    }));
    writeFileSync(join(root, 'tasks.json'), JSON.stringify({ version: 1, tasks: [] }));

    // Pre-bind WeChat account so polling starts immediately
    mkdirSync(join(root, 'im'), { recursive: true });
    writeFileSync(join(root, 'im/config.json'), JSON.stringify({
        publicBaseUrl: '',
        wechat: {
            enabled: true,
            defaultAgentKey: '',
            voiceReplyMode: 'auto',
            account: {
                accountId: 'bot_1@im.bot',
                token: 'tok-wx-1',
                baseUrl: 'https://wx.test',
                userId: 'emperor@im.wechat',
                boundAt: '2026-12-12T00:00:00.000Z',
            },
            syncBuf: 'cur-0',
            peerAgents: {},
            peerContextTokens: {},
            lastPeerId: 'emperor@im.wechat',
        },
        feishu: { bots: [], peerAgents: {}, lastTarget: null },
    }));

    const sampleWav = makePcmWav(700, 24000);
    const sampleSilk = (await transcodeToSilk(sampleWav, 'audio/wav')).silk;
    const inboundVoiceKey = Buffer.from('aabbccddeeff00112233445566778899', 'hex');
    const inboundSilkCipher = encryptAesEcb(sampleSilk, inboundVoiceKey);

    const wechatInboundQueue = [];
    const wechatSentMessages = [];
    const wechatUploadRequests = [];
    const wechatCdnUploads = new Map();

    const mockImFetch = async (urlStr, init = {}) => {
        const u = new URL(urlStr);
        if (u.hostname === 'wx.test') {
            if (u.pathname === '/ilink/bot/getupdates') {
                if (wechatInboundQueue.length > 0) {
                    const batch = wechatInboundQueue.splice(0);
                    return new Response(JSON.stringify({ ret: 0, msgs: batch, get_updates_buf: 'cur-1', longpolling_timeout_ms: 5000 }), { status: 200 });
                }
                await new Promise((resolve, reject) => {
                    const t = setTimeout(resolve, 50);
                    init.signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
                });
                return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: 'cur-1' }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/getconfig') return new Response(JSON.stringify({ ret: 0, typing_ticket: 'tt-1' }), { status: 200 });
            if (u.pathname === '/ilink/bot/sendtyping') return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
            if (u.pathname === '/ilink/bot/getuploadurl') {
                const body = JSON.parse(init.body);
                wechatUploadRequests.push(body);
                return new Response(JSON.stringify({ ret: 0, upload_full_url: 'https://cdn.wx.test/upload?fk=' + body.filekey }), { status: 200 });
            }
            if (u.pathname === '/ilink/bot/sendmessage') {
                const body = JSON.parse(init.body);
                wechatSentMessages.push(body.msg);
                return new Response('{"ret":0,"message_id":9007199254740999777}', { status: 200 });
            }
        }
        if (u.hostname === 'cdn.wx.test') {
            if (u.pathname === '/download') return new Response(inboundSilkCipher, { status: 200 });
            if (u.pathname === '/upload') {
                const param = 'dl-' + u.searchParams.get('fk');
                wechatCdnUploads.set(param, Buffer.from(init.body));
                return new Response('', { status: 200, headers: { 'x-encrypted-param': param } });
            }
        }
        throw new Error('Unexpected fetch: ' + urlStr);
    };

    const ttsMock = createServer((_req, sres) => {
        sres.writeHead(200, { 'content-type': 'audio/wav' });
        sres.end(sampleWav);
    });
    await new Promise(r => ttsMock.listen(0, '127.0.0.1', r));
    const ttsPort = ttsMock.address().port;

    const sessionStreams = new Map();
    const sttInputs = [];
    let mockSeq = 2;
    let mockTurn = 1;
    const sessionController = {
        async list() {
            return {
                items: [{ sessionId: 'sess-chancellor', running: false, updatedAt: Date.now(), blank: false, projections: { values: { title: '丞相' } } }],
            };
        },
        follow({ address }, signal) {
            const sid = address.sessionId;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'snapshot', cursor: 1, records: [], hasMore: false };
                    const q = [];
                    let wake = null;
                    const push = item => { q.push(item); wake?.(); wake = null; };
                    if (!sessionStreams.has(sid)) sessionStreams.set(sid, new Set());
                    sessionStreams.get(sid).add(push);
                    signal?.addEventListener('abort', () => { wake?.(); }, { once: true });
                    try {
                        while (!signal?.aborted) {
                            if (q.length === 0) await new Promise(r => { wake = r; });
                            while (q.length > 0) yield q.shift();
                        }
                    } finally {
                        sessionStreams.get(sid)?.delete(push);
                    }
                },
            };
        },
        async prompt(req) {
            const text = req.content?.find(b => b.type === 'text')?.text || '';
            const sid = req.address?.sessionId ?? req.sessionId;
            const injectedSysCtx = systemPromptContexts.map(c => c.text({ agent: { id: sid } })).filter(Boolean).join('\n');
            observedPrompts.push({ sid, text, injectedSysCtx });
            queueMicrotask(() => {
                const reply = '臣丞相谨遵圣谕，语音已通。';
                const t = mockTurn++;
                const s1 = mockSeq++, s2 = mockSeq++, s3 = mockSeq++;
                for (const push of sessionStreams.get(sid) || []) {
                    push({ type: 'event', event: { seq: s1, time: Date.now(), type: 'turn/start', data: { turn: t } } });
                    push({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a' + t, chunk: { type: 'text-delta', index: 0, text: reply } } });
                    push({ type: 'event', event: { seq: s2, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: t, step: 1, message: { id: 'm' + t, content: [{ type: 'text', text: reply + ' (' + text.slice(-8) + ')' }] } } } });
                    push({ type: 'event', event: { seq: s3, time: Date.now(), type: 'turn/end', data: { turn: t, reason: 'completed' } } });
                }
            });
            return { accepted: true };
        },
    };

    const routes = new Map();
    const registeredTools = [];
    const systemPromptContexts = [];
    const observedPrompts = [];
    const disposers = [];
    const origin = 'http://127.0.0.1:21081';
    const ctx = {
        logger: { info() {}, warn() {}, error() {} },
        effect(fn) { disposers.push(fn()); },
        get(name) {
            if (name === 'deepseekAccount') return { getPlatformSession: async () => ({ userId: 'im-owner', origin: DSH_ACCOUNT_ORIGIN }) };
            if (name === 'speechToText') {
                return {
                    snapshot: () => ({
                        selection: { providerId: 'sensevoice-local' },
                        providers: [{ id: 'sensevoice-local', preparation: { phase: 'ready' }, languages: ['auto', 'zh'] }],
                    }),
                    resolve: s => s,
                    async transcribe(req) {
                        const a = req?.audio;
                        const raw = Buffer.isBuffer(a)
                            ? a
                            : (a instanceof Uint8Array ? Buffer.from(a.buffer, a.byteOffset, a.byteLength)
                                : (typeof a?.data === 'string' ? Buffer.from(a.data, 'base64') : Buffer.from(a?.bytes || [])));
                        sttInputs.push(raw);
                        return { text: '皇上微信原声：能听到吗' };
                    },
                };
            }
            if (name === 'llm') {
                return {
                    async prepareCall(cfg) {
                        return {
                            config: cfg,
                            async *stream() {
                                yield { type: 'text-delta', text: '回皇上，专线语音电话已接通。' };
                                yield { type: 'finish', reason: { kind: 'stop' } };
                            },
                        };
                    },
                };
            }
            if (name === 'agentDefaultModel') return { provider: 'deepseek-account', model: 'deepseek-flash' };
            return undefined;
        },
        inject(deps, fn) {
            if (deps[0] === 'webServer') {
                fn({
                    effect(run) { disposers.push(run()); },
                    webServer: {
                        getOrigin: () => origin,
                        register(route) { routes.set((route.method ? route.method + ' ' : '') + route.path, route); return () => {}; },
                    },
                });
            } else if (deps[0] === 'tools') {
                fn({
                    effect(run) { disposers.push(run()); },
                    tools: { register(def) { registeredTools.push(def); return () => {}; } },
                });
            } else if (deps[0] === 'systemPrompt') {
                fn({
                    effect(run) { disposers.push(run()); },
                    systemPrompt: {
                        context(def) { systemPromptContexts.push(def); return () => {}; },
                    },
                });
            }
        },
        sessionController,
    };

    mountGroups(ctx, { deviceId: 'mac-m5', agents: ['dsh'], groupsRoot: root, memoryRoot: join(root, 'mem') }, {
        eventBus: createMarshalEventBus(),
        memory: { listProposals: () => [], recallFor: async () => [], listScope: async () => [] },
        imFetch: mockImFetch,
        wechatBaseUrl: 'https://wx.test',
        wechatCdnBaseUrl: 'https://cdn.wx.test',
        callServer: { httpPort: 0, httpsPort: 0, host: '127.0.0.1' },
    });

    const callRoute = async (method, url, body, headers = {}) => {
        const req = Object.assign(new EventEmitter(), {
            method, url,
            headers: { host: '127.0.0.1:21081', origin, ...headers },
            socket: { remoteAddress: '127.0.0.1' },
            async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); },
        });
        const chunks = [];
        const res = Object.assign(new EventEmitter(), {
            headers: {}, status: 0,
            setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
            writeHead(st, hdrs = {}) { this.status = st; for (const [k, v] of Object.entries(hdrs)) this.headers[k.toLowerCase()] = v; },
            write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
            end(c) {
                if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
                this.raw = Buffer.concat(chunks);
                if (String(this.headers['content-type'] || '').includes('application/json') && this.raw.length) {
                    this.body = JSON.parse(this.raw.toString('utf8'));
                } else {
                    this.text = this.raw.toString('utf8');
                }
            },
        });
        const pathOnly = url.split('?')[0];
        const route = routes.get(method + ' ' + pathOnly) || routes.get(pathOnly);
        await route.handler(req, res);
        return res;
    };

    try {
        const loginSession = await callRoute('POST', '/marshal/memory/session', undefined, { 'x-marshal-memory': '1' });
        const cookies = loginSession.headers['set-cookie'].map(v => v.split(';')[0]);
        const authHeaders = { cookie: cookies.join('; '), 'x-marshal-csrf': cookies[1].split('=')[1] };

        await callRoute('POST', '/marshal/voice/custom-config', {
            enabled: true,
            protocol: 'marshal-json',
            endpoint: `http://127.0.0.1:${ttsPort}/tts`,
        }, authHeaders);
        await callRoute('POST', '/marshal/voice/agent-profile', {
            agentKey: 'mac-m5/team-main/chancellor',
            provider: 'custom',
            voice: 'chancellor-clone',
        }, authHeaders);

        // Wait for dedicated 0.0.0.0/127.0.0.1 Call Bridge Server (HTTP + HTTPS) to attach
        let imState;
        for (let i = 0; i < 40; i += 1) {
            imState = (await callRoute('GET', '/marshal/im/state', undefined, authHeaders)).body;
            if (imState?.callServer?.httpPort > 0) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.ok(imState?.callServer?.httpPort > 0, 'dedicated HTTP call server bound');
        assert.ok(imState?.callServer?.httpsPort > 0, 'dedicated HTTPS call server bound with auto-generated SAN cert');
        assert.notEqual(imState.callServer.httpPort, 21081, 'does not point mobile users at loopback-only DSH IDE port');

        // 1. Inbound WeChat raw SILK voice message -> decoded via silk-wasm -> SenseVoice ->
        //    DSH chat prompt stays 100% pure (system hint injected via systemPrompt.context!) ->
        //    replies with TEXT + guaranteed-delivery WeChat MP3 audio file attachment (since iLink silently drops type=3)!
        wechatInboundQueue.push({
            message_id: '2001',
            from_user_id: 'emperor@im.wechat',
            message_type: 1,
            context_token: 'ctx-silk-voice-1',
            item_list: [{
                type: 3, // VOICE
                voice_item: {
                    media: { encrypt_query_param: 'dl-inbound-silk', aes_key: aesKeyToBase64(inboundVoiceKey), encrypt_type: 1 },
                    encode_type: 6,
                    sample_rate: 24000,
                    bits_per_sample: 16,
                    playtime: 1200,
                },
            }],
        });

        for (let i = 0; i < 60; i += 1) {
            if (wechatSentMessages.some(m => m.item_list?.[0]?.type === 4)) break;
            await new Promise(r => setTimeout(r, 40));
        }

        assert.equal(sttInputs.length, 1, 'decoded inbound WeChat SILK v3 and passed 16kHz WAV to SenseVoice');
        assert.equal(sttInputs[0].subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(sttInputs[0].readUInt32LE(24), 16000);

        // Verify DSH chat box receives PURE user text without ugly [来自微信...] header, while systemPrompt.context gets the guidance!
        assert.ok(observedPrompts.length >= 1, 'recorded prompt call');
        assert.equal(observedPrompts[0].text, '皇上微信原声：能听到吗', 'DSH chat prompt contains pure user message with zero header clutter');
        assert.doesNotMatch(observedPrompts[0].text, /系统提示|来自微信/);
        assert.match(observedPrompts[0].injectedSysCtx, /来自微信语音消息 · 直连智能体：丞相/, 'channel context injected invisibly via systemPrompt.context');
        assert.match(observedPrompts[0].injectedSysCtx, /系统提示：本轮网关会自动用你的专属音色/);
        const postTurnSysCtx = systemPromptContexts.map(c => c.text({ agent: { id: 'sess-chancellor' } })).join('');
        assert.equal(postTurnSysCtx, '', 'systemPrompt.context clears immediately after IM turn ends so desktop turns stay clean');

        const voiceFileMsg = wechatSentMessages.find(m => m.item_list?.[0]?.type === 4);
        assert.ok(voiceFileMsg, 'sent guaranteed-delivery WeChat MessageItemType.FILE (type=4) MP3 voice attachment');
        assert.equal(voiceFileMsg.context_token, 'ctx-silk-voice-1');
        const fi = voiceFileMsg.item_list[0].file_item;
        assert.match(fi.file_name, /^丞相语音_\d+秒\.mp3$/, 'friendly Chinese agent voice MP3 filename');
        assert.ok(Number(fi.len) > 100, 'file_item.len carries plaintext byte length');
        assert.ok(wechatUploadRequests.some(r => r.media_type === 3), 'requested UploadMediaType.FILE (3) on getuploadurl');

        // Decrypt the actual uploaded CDN payload and prove it is valid audio!
        const uploadedCipher = wechatCdnUploads.get(fi.media.encrypt_query_param);
        const uploadedPlain = decryptAesEcb(uploadedCipher, parseAesKey(fi.media.aes_key));
        assert.equal(uploadedPlain.length, Number(fi.len));

        // Verify context_token was persisted to im/config.json!
        const persistedCfg = JSON.parse(readFileSync(join(root, 'im/config.json'), 'utf8'));
        assert.equal(persistedCfg.wechat.peerContextTokens['emperor@im.wechat'], 'ctx-silk-voice-1');

        // 2. Inbound WeChat TEXT message asking "回我语音吧" in auto mode -> automatically sends MP3 voice attachment!
        const beforeTextVoice = wechatSentMessages.filter(m => m.item_list?.[0]?.type === 4).length;
        wechatInboundQueue.push({
            message_id: '2002',
            from_user_id: 'emperor@im.wechat',
            message_type: 1,
            context_token: 'ctx-silk-voice-2',
            item_list: [{ type: 1, text_item: { text: '回我语音吧' } }],
        });
        for (let i = 0; i < 60; i += 1) {
            if (wechatSentMessages.filter(m => m.item_list?.[0]?.type === 4).length > beforeTextVoice) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(wechatSentMessages.filter(m => m.item_list?.[0]?.type === 4).length, beforeTextVoice + 1, 'text voice-intent triggers WeChat MP3 voice reply');
        assert.equal(observedPrompts[1].text, '回我语音吧', 'text prompt in DSH chat box is also pure user text');

        // 3. marshal_im(action="send", channel="wechat", voice=true) sends ONLY the MP3 voice reply using persisted context_token
        const imTool = registeredTools.find(t => t.name === 'marshal_im');
        const beforeToolTotal = wechatSentMessages.length;
        const toolVoiceRes = JSON.parse(await imTool.execute({
            action: 'send',
            channel: 'wechat',
            text: '丞相主动语音奏报',
            voice: true,
        }));
        assert.equal(toolVoiceRes.ok, true);
        assert.equal(wechatSentMessages.length, beforeToolTotal + 1, 'voice-only proactive send does not spam duplicate plain text');
        assert.equal(wechatSentMessages[wechatSentMessages.length - 1].item_list[0].type, 4);
        assert.equal(wechatSentMessages[wechatSentMessages.length - 1].context_token, 'ctx-silk-voice-2');

        // 4. Natural call phrase "我们可以通个电话吗？" -> mints Call Bridge URL -> verify live HTTP & HTTPS Call Bridge end-to-end!
        const beforeCallMsgs = wechatSentMessages.length;
        wechatInboundQueue.push({
            message_id: '2003',
            from_user_id: 'emperor@im.wechat',
            message_type: 1,
            context_token: 'ctx-call-3',
            item_list: [{ type: 1, text_item: { text: '我们可以通个电话吗？' } }],
        });
        for (let i = 0; i < 40; i += 1) {
            if (wechatSentMessages.length > beforeCallMsgs) break;
            await new Promise(r => setTimeout(r, 40));
        }
        const naturalCallReply = wechatSentMessages[wechatSentMessages.length - 1].item_list[0].text_item.text;
        const callUrlMatch = /(http[^\s]+\/marshal\/voice\/call\?[^\s]+)/.exec(naturalCallReply);
        assert.ok(callUrlMatch, 'natural phrase "我们可以通个电话吗？" immediately mints call link');
        const mintedUrl = new URL(callUrlMatch[1]);
        assert.equal(Number(mintedUrl.port), imState.callServer.httpPort, 'call link points to dedicated Call Bridge port');
        const ticket = mintedUrl.searchParams.get('ticket');

        const httpBase = `http://127.0.0.1:${imState.callServer.httpPort}`;
        const httpsBase = `https://127.0.0.1:${imState.callServer.httpsPort}`;

        // Ping endpoint works with Private Network CORS for same-Mac Secure Context auto-upgrade
        const pingRes = await rawNetRequest(httpBase + '/marshal/voice/ping');
        assert.equal(pingRes.status, 200);
        assert.equal(pingRes.headers['access-control-allow-private-network'], 'true');
        assert.equal(JSON.parse(pingRes.text).ok, true);

        // Security gates on dedicated Call Bridge port
        assert.equal((await rawNetRequest(httpBase + '/marshal/voice/call')).status, 403, 'rejects call page without ticket');
        assert.equal((await rawNetRequest(httpBase + '/marshal/im/state', { headers: { 'x-marshal-call-ticket': ticket } })).status, 404, 'never exposes admin routes on 0.0.0.0 call bridge');

        // HTTP Call Page loads immediately EVEN with non-loopback LAN Host + WeChat cross-site sec-fetch-site header!
        const pageHttp = await rawNetRequest(`${httpBase}/marshal/voice/call?agentKey=${encodeURIComponent('mac-m5/team-main/chancellor')}&ticket=${encodeURIComponent(ticket)}`, {
            headers: {
                host: `192.168.1.226:${imState.callServer.httpPort}`,
                'sec-fetch-site': 'cross-site',
            },
        });
        assert.equal(pageHttp.status, 200);
        assert.match(pageHttp.text, /语音通话 · 丞相/);
        assert.match(pageHttp.text, /clipInput/, 'includes HTTP WeChat audio capture fallback');
        assert.match(pageHttp.text, /httpsJumpBtn/, 'includes 1-tap HTTPS hands-free switch');

        // Download CA cert with valid ticket and verify real TLS handshake against HTTPS Call Bridge!
        assert.equal((await rawNetRequest(httpBase + '/marshal/voice/ca.cer')).status, 403);
        const caRes = await rawNetRequest(`${httpBase}/marshal/voice/ca.cer?ticket=${encodeURIComponent(ticket)}`);
        assert.equal(caRes.status, 200);
        assert.match(caRes.text, /-----BEGIN CERTIFICATE-----/);

        // Real TLS-verified HTTPS call to /marshal/voice/transcribe (with non-16kHz SILK clip) & /marshal/voice/turn!
        const httpsStt = await rawNetRequest(httpsBase + '/marshal/voice/transcribe', {
            method: 'POST',
            ca: caRes.raw,
            headers: { 'content-type': 'application/json', 'x-marshal-call-ticket': ticket },
            body: { audioBase64: sampleSilk.toString('base64'), mime: 'audio/silk' },
        });
        assert.equal(httpsStt.status, 200, 'HTTPS SAN certificate passes strict CA verification');
        assert.equal(JSON.parse(httpsStt.text).text, '皇上微信原声：能听到吗');

        const httpsTurn = await rawNetRequest(httpsBase + '/marshal/voice/turn', {
            method: 'POST',
            ca: caRes.raw,
            headers: { 'content-type': 'application/json', 'x-marshal-call-ticket': ticket },
            body: { agentKey: 'mac-m5/team-main/chancellor', text: '测试通话', inlineTts: true },
        });
        assert.equal(httpsTurn.status, 200);
        assert.match(httpsTurn.text, /专线语音电话已接通/);
        assert.match(httpsTurn.text, /event: audio/);
    } finally {
        for (const d of disposers.reverse()) { try { d?.(); } catch {} }
        ttsMock.close();
        if (savedHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = savedHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test('Public Hub Voice Relay (cross-network /marshal/voice-uplink tunnel without LAN) and WeChat 8.0.80 #!OPUS_RAW_V1 inbound decoding', async () => {
    // 1. Verify WeChat 8.0.80 #!OPUS_RAW_V1 -> RFC 7845 Ogg Opus -> 16kHz PCM WAV roundtrip
    if (findFfmpeg()) {
        const wavSrc = makePcmWav(500, 16000);
        const oggOut = await transcodeToOpus(wavSrc, 'audio/wav');
        assert.ok(oggOut?.opus, 'encoded sample Ogg Opus');
        const rawPackets = [];
        let off = 0;
        let pageIdx = 0;
        while (off + 27 <= oggOut.opus.length) {
            if (oggOut.opus.subarray(off, off + 4).toString('ascii') !== 'OggS') break;
            const segCount = oggOut.opus[off + 26];
            const segTable = oggOut.opus.subarray(off + 27, off + 27 + segCount);
            let dataOff = off + 27 + segCount;
            let curPkt = [];
            for (let s = 0; s < segCount; s += 1) {
                const segLen = segTable[s];
                curPkt.push(oggOut.opus.subarray(dataOff, dataOff + segLen));
                dataOff += segLen;
                if (segLen < 255) {
                    if (pageIdx >= 2) rawPackets.push(Buffer.concat(curPkt));
                    curPkt = [];
                }
            }
            off = dataOff;
            pageIdx += 1;
        }
        assert.ok(rawPackets.length > 0, 'extracted raw Opus packets');
        const header = Buffer.alloc(16);
        header.write('#!OPUS_RAW_V1', 0, 'ascii');
        header[13] = 2; // 16000 Hz
        header[14] = 1; // 1 channel
        header[15] = 0;
        const framed = [header, Buffer.alloc(2)]; // 0-length lost packet marker
        for (const pkt of rawPackets) {
            const lenBuf = Buffer.alloc(2);
            lenBuf.writeUInt16LE(pkt.length, 0);
            framed.push(lenBuf, pkt);
        }
        const opusRawV1 = Buffer.concat(framed);
        assert.equal(isOpusRawV1Buffer(opusRawV1), true);
        const rewrappedOgg = opusRawV1ToOgg(opusRawV1);
        assert.ok(rewrappedOgg && rewrappedOgg.subarray(0, 4).toString('ascii') === 'OggS');
        const decodedWav = await transcodeToWav16k(opusRawV1, '.mp3');
        assert.ok(decodedWav?.wav && decodedWav.wav.subarray(0, 4).toString('ascii') === 'RIFF', 'decoded #!OPUS_RAW_V1 to 16kHz RIFF WAV');
        assert.equal(decodedWav.wav.readUInt32LE(24), 16000);
    }

    // 2. End-to-end Public Hub Voice Relay over WebSocket uplink (mobile phone NOT on LAN!)
    const root = mkdtempSync(join(tmpdir(), 'marshal-hub-voice-'));
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;
    mkdirSync(join(root, 'storages'), { recursive: true });
    mkdirSync(join(root, 'dsh-agents'), { recursive: true });
    writeFileSync(join(root, 'storages/workspace.json'), JSON.stringify({ tables: { workspaces: { ws: {} } } }));
    writeFileSync(join(root, 'dsh-agents/ledger.json'), JSON.stringify({
        teams: [{
            id: 'team-main',
            name: 'marshal-agent:丞相',
            workspaceId: null,
            members: [{ id: 'chancellor', name: '丞相', model: 'deepseek-account/deepseek-flash', brief: '驻机丞相' }],
        }],
        runs: [{ id: 'r-1', teamId: 'team-main', memberId: 'chancellor', sessionId: 'sess-chancellor', purpose: 'direct', status: 'settled', createdAt: 100 }],
    }));
    writeFileSync(join(root, 'tasks.json'), JSON.stringify({ version: 1, tasks: [] }));

    const deviceToken = 'secret-hub-node-token-123';
    const tokenDigest = sha256Hex(deviceToken);
    const hubVoiceRelay = createHubVoiceRelay({
        deviceStore: {
            findByTokenDigest(d) {
                if (d === tokenDigest) return { id: 'rjr-mac-local', role: 'node', revoked: false, tokenDigest };
                return undefined;
            },
        },
    });

    const hubServer = createServer((req, res) => {
        void hubVoiceRelay.handleHttp(req, res);
    });
    hubServer.on('upgrade', (req, socket, head) => {
        if ((req.url || '').startsWith(VOICE_UPLINK_PATH)) {
            hubVoiceRelay.handleUpgrade(req, socket, head);
        } else {
            socket.destroy();
        }
    });
    await new Promise(r => hubServer.listen(0, '127.0.0.1', r));
    const hubPort = hubServer.address().port;
    const hubHttpBase = `http://127.0.0.1:${hubPort}`;
    const hubWsUplink = `ws://127.0.0.1:${hubPort}/marshal/uplink`;

    const sampleWav = makePcmWav(300, 16000);
    const ttsMock = createServer((_req, sres) => {
        sres.writeHead(200, { 'content-type': 'audio/mpeg' });
        sres.end(sampleWav);
    });
    await new Promise(r => ttsMock.listen(0, '127.0.0.1', r));
    const ttsPort = ttsMock.address().port;

    const routes = new Map();
    const disposers = [];
    const origin = 'http://127.0.0.1:21099';
    const ctx = {
        logger: { info() {}, warn() {}, error() {} },
        effect(fn) { disposers.push(fn()); },
        get(name) {
            if (name === 'deepseekAccount') return { getPlatformSession: async () => ({ userId: 'im-owner', origin: DSH_ACCOUNT_ORIGIN }) };
            if (name === 'speechToText') {
                return {
                    snapshot: () => ({
                        selection: { providerId: 'sensevoice-local' },
                        providers: [{ id: 'sensevoice-local', preparation: { phase: 'ready' }, languages: ['auto', 'zh'] }],
                    }),
                    resolve: s => s,
                    async transcribe() { return { text: '公网5G手机来电测试' }; },
                };
            }
            if (name === 'llm') {
                return {
                    async prepareCall(cfg) {
                        return {
                            config: cfg,
                            async *stream() {
                                yield { type: 'text-delta', text: '公网Hub语音专线已连通。' };
                                yield { type: 'finish', reason: { kind: 'stop' } };
                            },
                        };
                    },
                };
            }
            if (name === 'agentDefaultModel') return { provider: 'deepseek-account', model: 'deepseek-flash' };
            return undefined;
        },
        inject(deps, fn) {
            if (deps[0] === 'webServer') {
                fn({
                    effect(run) { disposers.push(run()); },
                    webServer: {
                        getOrigin: () => origin,
                        register(route) { routes.set((route.method ? route.method + ' ' : '') + route.path, route); return () => {}; },
                    },
                });
            } else if (deps[0] === 'tools') {
                fn({ effect(run) { disposers.push(run()); }, tools: { register() { return () => {}; } } });
            }
        },
        sessionController: {
            async list() { return { items: [] }; },
            follow() { return { async *[Symbol.asyncIterator]() {} }; },
            async prompt() { return { accepted: true }; },
        },
    };

    mountGroups(ctx, {
        deviceId: 'rjr-mac-local',
        hubUrl: hubWsUplink,
        token: deviceToken,
        agents: ['dsh'],
        groupsRoot: root,
        memoryRoot: join(root, 'mem'),
    }, {
        eventBus: createMarshalEventBus(),
        memory: { listProposals: () => [], recallFor: async () => [], listScope: async () => [] },
        callServer: { httpPort: 0, enableHttps: false, host: '127.0.0.1' },
    });

    const callLocalRoute = async (method, url, body, headers = {}) => {
        const req = Object.assign(new EventEmitter(), {
            method, url,
            headers: { host: '127.0.0.1:21099', origin, ...headers },
            socket: { remoteAddress: '127.0.0.1' },
            async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); },
        });
        const chunks = [];
        const res = Object.assign(new EventEmitter(), {
            headers: {}, status: 0,
            setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
            writeHead(st, hdrs = {}) { this.status = st; for (const [k, v] of Object.entries(hdrs)) this.headers[k.toLowerCase()] = v; },
            write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
            end(c) {
                if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
                this.raw = Buffer.concat(chunks);
                if (String(this.headers['content-type'] || '').includes('application/json') && this.raw.length) {
                    this.body = JSON.parse(this.raw.toString('utf8'));
                } else {
                    this.text = this.raw.toString('utf8');
                }
            },
        });
        const pathOnly = url.split('?')[0];
        const route = routes.get(method + ' ' + pathOnly) || routes.get(pathOnly);
        await route.handler(req, res);
        return res;
    };

    try {
        const loginSession = await callLocalRoute('POST', '/marshal/memory/session', undefined, { 'x-marshal-memory': '1' });
        const cookies = loginSession.headers['set-cookie'].map(v => v.split(';')[0]);
        const authHeaders = { cookie: cookies.join('; '), 'x-marshal-csrf': cookies[1].split('=')[1] };

        await callLocalRoute('POST', '/marshal/voice/custom-config', {
            enabled: true,
            protocol: 'marshal-json',
            endpoint: `http://127.0.0.1:${ttsPort}/tts`,
        }, authHeaders);

        let imState;
        for (let i = 0; i < 50; i += 1) {
            imState = (await callLocalRoute('GET', '/marshal/im/state', undefined, authHeaders)).body;
            if (imState?.hubVoiceTunnelConnected) break;
            await new Promise(r => setTimeout(r, 40));
        }
        assert.equal(imState.hubVoiceTunnelConnected, true, 'Node connected /marshal/voice-uplink WebSocket tunnel to Hub');
        assert.equal(imState.resolvedCallBaseUrl, hubHttpBase, 'resolvedCallBaseUrl defaults to public Hub URL instead of LAN IP');

        const minted = (await callLocalRoute('POST', '/marshal/im/call-link', {}, authHeaders)).body;
        assert.equal(minted.ok, true);
        const callUrl = new URL(minted.url);
        assert.equal(callUrl.origin, hubHttpBase);
        assert.equal(callUrl.searchParams.get('deviceId'), 'rjr-mac-local');
        const ticket = callUrl.searchParams.get('ticket');
        assert.match(ticket, /^mcall_/);

        assert.equal((await rawNetRequest(hubHttpBase + '/marshal/voice/call')).status, 403, 'Hub blocks unauthenticated call page');
        assert.equal((await rawNetRequest(hubHttpBase + '/marshal/im/state', { headers: { 'x-marshal-call-ticket': ticket } })).status, 404, 'Hub only proxies whitelisted /marshal/voice/* paths');

        const hubPageRes = await rawNetRequest(minted.url);
        assert.equal(hubPageRes.status, 200);
        assert.match(hubPageRes.text, /语音通话 · 丞相/);
        assert.match(hubPageRes.text, /"deviceId":"rjr-mac-local"/);

        const hubSttRes = await rawNetRequest(hubHttpBase + '/marshal/voice/transcribe', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-marshal-call-ticket': ticket,
                'x-marshal-device-id': 'rjr-mac-local',
            },
            body: { audioBase64: sampleWav.toString('base64'), mime: 'audio/wav' },
        });
        assert.equal(hubSttRes.status, 200);
        assert.equal(JSON.parse(hubSttRes.text).text, '公网5G手机来电测试');

        const hubTurnRes = await rawNetRequest(hubHttpBase + '/marshal/voice/turn', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-marshal-call-ticket': ticket,
            },
            body: { agentKey: 'rjr-mac-local/team-main/chancellor', text: '外网呼叫', inlineTts: true },
        });
        assert.equal(hubTurnRes.status, 200);
        assert.match(hubTurnRes.headers['content-type'], /text\/event-stream/);
        assert.equal(hubTurnRes.headers['x-accel-buffering'], 'no');
        assert.match(hubTurnRes.text, /公网Hub语音专线已连通/);
        assert.match(hubTurnRes.text, /event: audio/);
    } finally {
        for (const d of disposers.reverse()) { try { d?.(); } catch {} }
        hubVoiceRelay.dispose();
        hubServer.close();
        ttsMock.close();
        if (savedHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = savedHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test('WeChat stability hardening: file:// Markdown sanitization, 9-tool-call sliding watchdog, rpcId turn isolation, no stale history leak, image modality fallback, proactive send completion, /status & /stop host cancel, quote & dedupe', async () => {
    const sanitized = sanitizeWechatOutboundText([
        '##### 五级标题降为四级',
        '已修改 [dsh-opencode-native/client.js](file:///Volumes/SystemDisk/Workspace/dsh-opencode-native/client.js#L12) 与 [gateway.js:619](<plugin-build/lib/src/im/gateway.js#L619>)',
        '裸链接 <file:///tmp/demo/report.pdf> 与 file:///Users/test/a.ts',
        '保留公网 [PR #9](<https://github.com/JR-Rong/dsh-marshal/pull/9>) 以及 **加粗** 与 *中文斜体过滤*',
        '![示意图](file:///tmp/chart.png)',
        '```js',
        'const keep = "[raw](file:///inside/code/fence.js)";',
        '```',
    ].join('\n'));
    assert.ok(!sanitized.includes('file:///Volumes'), 'strips file:/// from markdown links');
    assert.ok(!sanitized.includes('plugin-build/lib'), 'strips relative workspace link targets');
    assert.ok(sanitized.includes('`dsh-opencode-native/client.js`'));
    assert.ok(sanitized.includes('`gateway.js:619`'));
    assert.ok(sanitized.includes('`report.pdf`'));
    assert.ok(sanitized.includes('[PR #9](https://github.com/JR-Rong/dsh-marshal/pull/9)'));
    assert.match(sanitized, /^#### 五级标题降为四级/m);
    assert.ok(sanitized.includes('**加粗** 与 中文斜体过滤'));
    assert.ok(sanitized.includes('[图片: 示意图]'));
    assert.ok(sanitized.includes('file:///inside/code/fence.js'), 'preserves code fences verbatim');

    const root = mkdtempSync(join(tmpdir(), 'marshal-wx-stability-'));
    const inboundQueue = [];
    const wxBodies = [];
    const cancelledSessions = [];
    const promptCalls = [];
    const followers = new Set();
    const historyRecords = [
        { event: { seq: 1, time: Date.now() - 60_000, type: 'user/message', surfaceOp: 'append', data: { id: 'u-old', source: { kind: 'user', rpcId: 'old-1' }, content: [{ type: 'text', text: '旧问题' }] } } },
        { event: { seq: 2, time: Date.now() - 59_000, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, message: { id: 'm-old', content: [{ type: 'text', text: '微臣丞相叩见皇上，已按圣旨改得服服帖帖！' }] } } } },
    ];
    let currentSeq = 2;
    let promptHandler = null;

    const emitEv = pkt => {
        if (pkt?.type === 'event' && pkt.event) {
            historyRecords.push({ event: pkt.event });
        }
        for (const push of [...followers]) push(pkt);
    };

    const sessionController = {
        async list() {
            return { items: [{ sessionId: 'sess-cx', running: false, updatedAt: Date.now(), blank: false, projections: { values: { title: '丞相' } } }] };
        },
        async page({ beforeSeq, maxMessages = 20 }) {
            const slice = historyRecords.filter(r => r.event.seq < beforeSeq).slice(-maxMessages);
            return { records: slice, hasMore: false };
        },
        follow(_req, signal) {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'snapshot', cursor: currentSeq, records: historyRecords.slice(-8), hasMore: false };
                    const q = [];
                    let wake = null;
                    const push = p => { q.push(p); wake?.(); wake = null; };
                    followers.add(push);
                    signal?.addEventListener('abort', () => { wake?.(); }, { once: true });
                    try {
                        while (!signal?.aborted) {
                            if (q.length === 0) await new Promise(r => { wake = r; });
                            while (q.length > 0) yield q.shift();
                        }
                    } finally {
                        followers.delete(push);
                    }
                },
            };
        },
        async cancel({ sessionId }) {
            cancelledSessions.push(sessionId);
            return { ok: true };
        },
        async prompt(req) {
            promptCalls.push(req);
            return await promptHandler(req);
        },
    };

    const dshSurface = createDshSurface(sessionController);
    const localDirectAdapter = createDshAdapter(dshSurface, { deviceId: 'mac-test', nodeEpoch: 'ep-1' });

    const inboundAesKey = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
    const pngMagicPayload = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('FAKE_PNG_BODY')]);
    const inboundImgCipher = encryptAesEcb(pngMagicPayload, inboundAesKey);
    let failCdnDownload = false;

    const mockFetch = async (urlStr, init = {}) => {
        const u = new URL(urlStr);
        if (u.pathname === '/ilink/bot/msg/notifystart' || u.pathname === '/ilink/bot/msg/notifystop') {
            return new Response('{"ret":0}', { status: 200 });
        }
        if (u.pathname === '/ilink/bot/getupdates') {
            if (inboundQueue.length > 0) {
                const msgs = inboundQueue.splice(0);
                return new Response(JSON.stringify({ ret: 0, msgs, get_updates_buf: 'buf-next', longpolling_timeout_ms: 5000 }), { status: 200 });
            }
            await new Promise((resolve, reject) => {
                const t = setTimeout(resolve, 40);
                init.signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
            });
            return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: 'buf-next' }), { status: 200 });
        }
        if (u.pathname === '/ilink/bot/getconfig') {
            return new Response(JSON.stringify({ ret: 0, typing_ticket: 'tt-stab' }), { status: 200 });
        }
        if (u.pathname === '/ilink/bot/sendtyping') {
            return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
        }
        if (u.pathname === '/ilink/bot/sendmessage') {
            const parsed = JSON.parse(init.body);
            wxBodies.push(parsed);
            return new Response('{"ret":0,"message_id":123456789}', { status: 200 });
        }
        if (u.hostname === 'cdn.wx.test' && u.pathname === '/download') {
            if (failCdnDownload) return new Response('err', { status: 403 });
            return new Response(inboundImgCipher, { status: 200 });
        }
        throw new Error('Unexpected URL: ' + urlStr);
    };

    mkdirSync(join(root, 'im'), { recursive: true });
    writeFileSync(join(root, 'im', 'config.json'), JSON.stringify({
        wechat: {
            enabled: true,
            voiceReplyMode: 'auto',
            account: { accountId: 'bot@im.bot', token: 'tok-stab', baseUrl: 'https://wx.test', userId: 'u_emperor' },
            peerContextTokens: { u_emperor: 'ctx-init' },
            lastPeerId: 'u_emperor',
        },
    }));

    const gw = createMarshalImGateway({
        rootDir: root,
        listAgents: async () => [{ agentKey: 'mac/t1/cx', agentId: 'cx', teamId: 't1', name: '丞相', isPrimary: true }],
        lookupMember: () => ({ id: 'cx', name: '丞相' }),
        ensureAgentSession: async () => 'sess-cx',
        dshSurface,
        sessionController,
        localDirectAdapter,
        hubBaseUrl: 'https://123.57.223.115',
        deviceId: 'rjr-mac-local',
        isSystemPromptMounted: () => true,
        fetchImpl: mockFetch,
        wechatBaseUrl: 'https://wx.test',
        wechatCdnBaseUrl: 'https://cdn.wx.test',
        turnInactivityTimeoutMs: 5_000,
    });

    const waitForWxCount = async (target, maxWaitMs = 3000) => {
        const deadline = Date.now() + maxWaitMs;
        while (wxBodies.length < target && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 25));
        }
        assert.ok(wxBodies.length >= target, 'expected >= ' + target + ' WeChat outbound calls, got ' + wxBodies.length);
    };

    try {
        promptHandler = async (req) => {
            setTimeout(() => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 2, message: { id: 'm-stale', content: [{ type: 'text', text: '旧回合残余消息绝不该串台！' }] } } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 1, reason: 'completed' } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 2 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-gui', source: { kind: 'user', rpcId: 'gui-other-req' }, content: [{ type: 'text', text: '桌面端提问' }] } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: 2, step: 1, message: { id: 'm-gui', content: [{ type: 'text', text: '桌面端回答绝不该发到微信！' }] } } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 2, reason: 'completed' } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 3 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-wx', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
                for (let step = 1; step <= 10; step += 1) {
                    emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'tool/call', data: { turn: 3, callId: 'tc-' + step, name: 'bash', arguments: '{}' } } });
                    emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'tool/result', data: { turn: 3, message: { toolCallId: 'tc-' + step, content: [{ type: 'text', text: 'ok' }] } } } });
                }
                emitEv({
                    type: 'event',
                    event: {
                        seq: ++currentSeq,
                        time: Date.now(),
                        type: 'assistant/message',
                        surfaceOp: 'append',
                        data: {
                            turn: 3,
                            step: 11,
                            message: {
                                id: 'm-final-3',
                                content: [{ type: 'text', text: 'B站视频10步拆解完毕！详见 [report.md](file:///tmp/report.md)' }],
                            },
                        },
                    },
                });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 3, reason: 'completed' } } });
            }, 20);
            return { accepted: true };
        };

        const dupMsg = {
            message_id: '9001',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9001',
            ref_msg: { title: '流动性危机来了 https://b23.tv/oueLxXZ' },
            item_list: [{ type: 1, text_item: { text: '这个视频帮我分析一下' } }],
        };
        inboundQueue.push(dupMsg, { ...dupMsg });
        await waitForWxCount(1);
        assert.equal(promptCalls.length, 1, 'deduplicates repeated WeChat message_id');
        assert.ok(promptCalls[0].content[0].text.includes('[引用消息：流动性危机来了'), 'extracts WeChat quoted ref_msg context');
        assert.ok(wxBodies[0].base_info?.channel_version, 'attaches base_info to ilink/bot/sendmessage');
        const replyA = wxBodies[0].msg.item_list[0].text_item.text;
        assert.match(replyA, /B站视频10步拆解完毕/);
        assert.ok(replyA.includes('`report.md`'), 'sanitizes file:// link into inline code');
        assert.ok(!replyA.includes('旧回合') && !replyA.includes('桌面端'), 'never leaks prior or foreign turn output');

        promptHandler = async (req) => {
            setTimeout(() => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 4 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-fail', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 4, reason: 'failed' } } });
            }, 15);
            return { accepted: true };
        };
        inboundQueue.push({
            message_id: '9002',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9002',
            item_list: [{ type: 1, text_item: { text: '为什么' } }],
        });
        await waitForWxCount(2);
        const replyB = wxBodies[1].msg.item_list[0].text_item.text;
        assert.match(replyB, /本轮执行失败/, 'reports turn failure accurately');
        assert.ok(!replyB.includes('B站视频10步拆解完毕') && !replyB.includes('服服帖帖'), 'never leaks stale previous turn message on failure');

        promptHandler = async (req) => {
            setTimeout(async () => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 5 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-pro', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'tool/call', data: { turn: 5, callId: 'tc-im', name: 'marshal_im', arguments: '{}' } } });
                await gw.proactiveSend({ channel: 'wechat', text: '微臣已通过主动工具直接回禀皇上！' });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'tool/result', data: { turn: 5, message: { toolCallId: 'tc-im', content: [{ type: 'text', text: 'sent' }] } } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 5, reason: 'completed' } } });
            }, 15);
            return { accepted: true };
        };
        inboundQueue.push({
            message_id: '9003',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9003',
            item_list: [{ type: 1, text_item: { text: '主动汇报一下' } }],
        });
        await waitForWxCount(3);
        await new Promise(r => setTimeout(r, 80));
        assert.equal(wxBodies.length, 3, 'does not emit extra 答复未取到 after proactive send');
        assert.equal(wxBodies[2].msg.item_list[0].text_item.text, '微臣已通过主动工具直接回禀皇上！');

        let sawImageAttempt = false;
        let detectedInboundMime = '';
        promptHandler = async (req) => {
            const imgBlock = req.content.find(c => c.type === 'image');
            if (imgBlock) {
                sawImageAttempt = true;
                detectedInboundMime = imgBlock.mediaType;
                throw new Error('Model "deepseek-flash" does not support image input. (MODEL_DOES_NOT_SUPPORT_IMAGES)');
            }
            setTimeout(() => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 6 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-imgfb', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
                const txt = req.content[0].text;
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: 6, step: 1, message: { id: 'm-imgfb', content: [{ type: 'text', text: '已降级收到本地图片路径：' + (txt.includes('inbox') ? 'OK' : 'MISSING') }] } } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 6, reason: 'completed' } } });
            }, 15);
            return { accepted: true };
        };
        inboundQueue.push({
            message_id: '9004',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9004',
            item_list: [{ type: 2, image_item: { aeskey: aesKeyToHex(inboundAesKey), media: { encrypt_query_param: 'img-fb' } } }],
        });
        await waitForWxCount(4);
        assert.equal(sawImageAttempt, true);
        assert.equal(detectedInboundMime, 'image/png', 'sniffs real PNG magic bytes instead of hardcoding image/jpeg');
        assert.match(wxBodies[3].msg.item_list[0].text_item.text, /已降级收到本地图片路径：OK/);

        promptHandler = async (req) => {
            setTimeout(() => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 7 } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-long', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
            }, 10);
            return { accepted: true };
        };
        inboundQueue.push({
            message_id: '9005',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9005',
            item_list: [{ type: 1, text_item: { text: '跑一个超长任务' } }],
        });
        await new Promise(r => setTimeout(r, 60));
        inboundQueue.push({
            message_id: '9006',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9006',
            item_list: [{ type: 1, text_item: { text: '/status' } }],
        });
        await waitForWxCount(5);
        assert.match(wxBodies[4].msg.item_list[0].text_item.text, /正在执行任务/, '/status reports active running state');

        inboundQueue.push({
            message_id: '9007',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9007',
            item_list: [{ type: 1, text_item: { text: '/stop' } }],
        });
        await waitForWxCount(6);
        await new Promise(r => setTimeout(r, 80));
        assert.ok(cancelledSessions.includes('sess-cx'), '/stop invokes sessionController.cancel on host');
        assert.equal(wxBodies.length, 6, '/stop does not trigger extra 答复未取到 bubble from aborted turn');
        assert.match(wxBodies[5].msg.item_list[0].text_item.text, /已向「丞相」发送中止指令/);

        failCdnDownload = true;
        inboundQueue.push({
            message_id: '9008',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9008',
            item_list: [{ type: 2, image_item: { aeskey: aesKeyToHex(inboundAesKey), media: { encrypt_query_param: 'img-403' } } }],
        });
        await waitForWxCount(7);
        assert.match(wxBodies[6].msg.item_list[0].text_item.text, /图片从微信服务器下载失败/);

        // Case G: Cold unmigrated session throws session/projections-unavailable on initial follow() BEFORE prompt() migrates it!
        let coldSessionMigrated = false;
        const origFollow = sessionController.follow;
        sessionController.follow = (req, sig) => {
            if (!coldSessionMigrated) {
                return {
                    async *[Symbol.asyncIterator]() {
                        throw new Error('session/projections-unavailable: Session projections are unavailable');
                    },
                };
            }
            return origFollow(req, sig);
        };
        promptHandler = async (req) => {
            // prompt() migrates the cold session and appends turn/start + user/message before follow reconnects!
            coldSessionMigrated = true;
            emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/start', data: { turn: 8 } } });
            emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-cold', source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
            setTimeout(() => {
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: 8, step: 1, message: { id: 'm-cold', content: [{ type: 'text', text: '兵部冷会话唤醒迁移成功，末将在此听令！' }] } } } });
                emitEv({ type: 'event', event: { seq: ++currentSeq, time: Date.now(), type: 'turn/end', data: { turn: 8, reason: 'completed' } } });
            }, 220);
            return { accepted: true };
        };
        inboundQueue.push({
            message_id: '9009',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-9009',
            item_list: [{ type: 1, text_item: { text: '唤醒冷会话测试' } }],
        });
        await waitForWxCount(8);
        assert.equal(wxBodies[7].msg.item_list[0].text_item.text, '兵部冷会话唤醒迁移成功，末将在此听令！', 'reconnects follow after cold-session migration instead of returning November history');
    } finally {
        gw?.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test('Multi-agent per-agent WeChat + Feishu bots: legacy single-WeChat migration, concurrent per-agent WeChat iLink & Feishu bots, isolated routing/unbind, and caller-session-aware marshal_im', async () => {
    const root = mkdtempSync(join(tmpdir(), 'marshal-multi-im-'));
    mkdirSync(join(root, 'im'), { recursive: true });
    // Seed legacy single-WeChat config (pre-multi-bot format, defaultAgentKey='') to verify automatic migration to 丞相!
    writeFileSync(join(root, 'im/config.json'), JSON.stringify({
        wechat: {
            enabled: true,
            defaultAgentKey: '',
            voiceReplyMode: 'auto',
            account: {
                accountId: 'bot_cx@im.bot',
                token: 'tok-wx-cx',
                baseUrl: 'https://wx.multi.test',
                userId: 'u_emperor',
                boundAt: '2026-12-10T00:00:00.000Z',
                lastContextToken: 'ctx-cx-boot',
            },
            syncBuf: 'buf-cx-0',
            peerContextTokens: { u_emperor: 'ctx-cx-boot' },
            lastPeerId: 'u_emperor',
        },
        feishu: { bots: [] },
    }));

    const cxKey = 'dev1/team-cx/cx';
    const libuKey = 'dev1/team-libu/libu';
    const gongbuKey = 'dev1/team-gongbu/gongbu';
    const roster = [
        { agentKey: cxKey, agentId: 'cx', name: '丞相', isPrimary: true, sessionId: 'sess-cx' },
        { agentKey: libuKey, agentId: 'libu', name: '礼部尚书', isPrimary: false, sessionId: 'sess-libu' },
        { agentKey: gongbuKey, agentId: 'gongbu', name: '工部尚书', isPrimary: false, sessionId: 'sess-gongbu' },
    ];

    const wxQueuesByToken = { 'tok-wx-cx': [], 'tok-wx-libu': [] };
    const wxSentByToken = { 'tok-wx-cx': [], 'tok-wx-libu': [] };
    const qrLocalTokenLists = [];
    let nextQrStatus = { status: 'wait' };
    const feishuCardSends = [];

    const mockFetch = async (rawUrl, init = {}) => {
        const url = String(rawUrl);
        const auth = init.headers?.Authorization || init.headers?.authorization || '';
        const bearer = auth.replace(/^Bearer\s+/i, '').trim();
        const bodyObj = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {};

        if (url.includes('ilink/bot/get_bot_qrcode')) {
            qrLocalTokenLists.push(bodyObj.local_token_list || []);
            return new Response(JSON.stringify({ qrcode: 'qr-libu-1', qrcode_img_content: 'https://wx.multi.test/qr/libu' }), { status: 200 });
        }
        if (url.includes('ilink/bot/get_qrcode_status')) {
            return new Response(JSON.stringify(nextQrStatus), { status: 200 });
        }
        if (url.includes('ilink/bot/getupdates')) {
            const q = wxQueuesByToken[bearer] || [];
            if (q.length > 0) {
                const msgs = q.splice(0, q.length);
                return new Response(JSON.stringify({ ret: 0, msgs, get_updates_buf: 'buf-' + bearer + '-1' }), { status: 200 });
            }
            await new Promise(resolve => {
                const t = setTimeout(resolve, 60);
                init.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
            return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: bodyObj.get_updates_buf || '' }), { status: 200 });
        }
        if (url.includes('ilink/bot/getconfig')) {
            return new Response(JSON.stringify({ ret: 0, typing_ticket: 'tt-' + bearer }), { status: 200 });
        }
        if (url.includes('ilink/bot/sendtyping') || url.includes('ilink/bot/notifystart')) {
            return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
        }
        if (url.includes('ilink/bot/sendmessage')) {
            if (!wxSentByToken[bearer]) wxSentByToken[bearer] = [];
            wxSentByToken[bearer].push(bodyObj);
            return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
        }
        // Mock Feishu HTTP endpoints (tenant_access_token, bot info, ws endpoint, im/v1/messages)
        if (url.includes('/auth/v3/tenant_access_token/internal')) {
            return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tat-' + bodyObj.app_id, expire: 7200 }), { status: 200 });
        }
        if (url.includes('/bot/v3/info')) {
            const appId = bearer.replace(/^tat-/, '');
            return new Response(JSON.stringify({ code: 0, bot: { open_id: 'ou_' + appId, app_name: 'Bot-' + appId } }), { status: 200 });
        }
        if (url.includes('/callback/ws/endpoint')) {
            return new Response(JSON.stringify({ code: 0, data: { URL: 'wss://feishu.mock/ws?app=' + (bodyObj.AppID || bearer), ClientConfig: { PingInterval: 120 } } }), { status: 200 });
        }
        if (url.includes('/im/v1/messages')) {
            feishuCardSends.push({ token: bearer, url, body: bodyObj });
            return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_' + feishuCardSends.length } }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
    };

    class FakeFeishuWs extends EventEmitter {
        static instances = [];
        constructor(url) {
            super();
            this.url = url;
            this.readyState = 1;
            FakeFeishuWs.instances.push(this);
            setTimeout(() => this.emit('open'), 5);
        }
        send() {}
        close() { this.readyState = 3; this.emit('close'); }
    }

    const sessionStreams = new Map();
    const promptsBySession = [];
    let seq = 10;
    const emitSessionEvent = (sid, ev) => {
        for (const fn of (sessionStreams.get(sid) || [])) fn(ev);
    };
    const sessionController = {
        follow({ address }, signal) {
            const sid = address.sessionId;
            return {
                async *[Symbol.asyncIterator]() {
                    const q = [];
                    let wake = null;
                    const push = item => { q.push(item); if (wake) { const w = wake; wake = null; w(); } };
                    if (!sessionStreams.has(sid)) sessionStreams.set(sid, new Set());
                    sessionStreams.get(sid).add(push);
                    signal?.addEventListener('abort', () => { if (wake) { const w = wake; wake = null; w(); } }, { once: true });
                    try {
                        yield { type: 'snapshot', records: [] };
                        while (!signal?.aborted) {
                            if (q.length === 0) await new Promise(r => { wake = r; });
                            while (q.length > 0) yield q.shift();
                        }
                    } finally {
                        sessionStreams.get(sid)?.delete(push);
                    }
                },
            };
        },
        async prompt(req) {
            const sid = req.sessionId || req.address?.sessionId;
            const txt = req.content.find(c => c.type === 'text')?.text || '';
            promptsBySession.push({ sid, text: txt });
            const turnNo = ++seq;
            emitSessionEvent(sid, { type: 'event', event: { seq: ++seq, time: Date.now(), type: 'turn/start', data: { turn: turnNo } } });
            emitSessionEvent(sid, { type: 'event', event: { seq: ++seq, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: { id: 'u-' + seq, source: { kind: 'user', rpcId: req.requestId }, content: req.content } } });
            const replyText = sid === 'sess-cx' ? '微臣丞相奉旨回奏！' : sid === 'sess-libu' ? '臣礼部尚书谨呈礼制方案！' : '臣工部尚书领命！';
            setTimeout(() => {
                emitSessionEvent(sid, { type: 'event', event: { seq: ++seq, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { turn: turnNo, step: 1, message: { id: 'a-' + seq, content: [{ type: 'text', text: replyText }] } } } });
                emitSessionEvent(sid, { type: 'event', event: { seq: ++seq, time: Date.now(), type: 'turn/end', data: { turn: turnNo, reason: 'completed' } } });
            }, 25);
            return { accepted: true };
        },
    };

    const dshSurface = createDshSurface(sessionController);
    const localDirectAdapter = createDshAdapter(dshSurface, { deviceId: 'dev1', nodeEpoch: 'ep-1' });
    let gw;
    try {
        gw = createMarshalImGateway({
            rootDir: root,
            listAgents: async () => roster,
            ensureAgentSession: async a => a.sessionId,
            dshSurface,
            sessionController,
            localDirectAdapter,
            isSystemPromptMounted: () => true,
            fetchImpl: mockFetch,
            WebSocketImpl: FakeFeishuWs,
            wechatBaseUrl: 'https://wx.multi.test',
        });

        // 1. Wait for migrated primary WeChat bot (丞相) to come online
        for (let i = 0; i < 25; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.bots?.length === 1 && st.wechat.bots[0].state === 'online') break;
            await new Promise(r => setTimeout(r, 30));
        }
        const st1 = await gw.getPublicState();
        assert.equal(st1.wechat.bots.length, 1, 'migrated legacy single WeChat account into wechat.bots[0]');
        assert.equal(st1.wechat.bots[0].agentKey, cxKey, 'migrated bot resolves defaultAgentKey="" to primary agent 丞相');
        assert.equal(st1.wechat.bots[0].agentName, '丞相');

        // 2. Bind a SECOND independent WeChat bot specifically for 礼部尚书 while 丞相's bot stays online!
        const qrLibu = await gw.startWechatQr({ agentKey: libuKey, name: '微信 · 礼部尚书' });
        assert.equal(qrLibu.agentKey, libuKey);
        assert.match(qrLibu.message, /礼部尚书/);
        assert.deepEqual(qrLocalTokenLists[0], ['tok-wx-cx'], 'passes existing bound bot tokens in local_token_list so iLink mints a distinct ClawBot');

        nextQrStatus = {
            status: 'confirmed',
            bot_token: 'tok-wx-libu',
            ilink_bot_id: 'bot_libu@im.bot',
            ilink_user_id: 'u_emperor',
            baseurl: 'https://wx.multi.test',
        };
        for (let i = 0; i < 30; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.bots.length === 2 && st.wechat.bots.every(b => b.state === 'online')) break;
            await new Promise(r => setTimeout(r, 35));
        }
        const st2 = await gw.getPublicState();
        assert.equal(st2.wechat.bots.length, 2, 'both 丞相 and 礼部尚书 WeChat bots run concurrently');
        const cxWxBot = st2.wechat.bots.find(b => b.agentKey === cxKey);
        const libuWxBot = st2.wechat.bots.find(b => b.agentKey === libuKey);
        assert.ok(cxWxBot && libuWxBot);
        assert.equal(cxWxBot.state, 'online');
        assert.equal(libuWxBot.state, 'online');

        // 3. Same user sends messages to BOTH WeChat bots concurrently -> each routes to its own agent session & replies via its own token!
        wxQueuesByToken['tok-wx-cx'].push({
            message_id: 'm-cx-1',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-cx-live',
            item_list: [{ type: 1, text_item: { text: '丞相早朝奏事' } }],
        });
        wxQueuesByToken['tok-wx-libu'].push({
            message_id: 'm-libu-1',
            from_user_id: 'u_emperor',
            message_type: 1,
            context_token: 'ctx-libu-live',
            item_list: [{ type: 1, text_item: { text: '礼部拟定大典章程' } }],
        });
        for (let i = 0; i < 40; i += 1) {
            if (wxSentByToken['tok-wx-cx'].length >= 1 && wxSentByToken['tok-wx-libu'].length >= 1) break;
            await new Promise(r => setTimeout(r, 35));
        }
        assert.ok(promptsBySession.some(p => p.sid === 'sess-cx' && p.text.includes('丞相早朝奏事')));
        assert.ok(promptsBySession.some(p => p.sid === 'sess-libu' && p.text.includes('礼部拟定大典章程')));
        assert.equal(wxSentByToken['tok-wx-cx'][0].msg.item_list[0].text_item.text, '微臣丞相奉旨回奏！');
        assert.equal(wxSentByToken['tok-wx-cx'][0].msg.context_token, 'ctx-cx-live');
        // Dedicated 礼部尚书 WeChat bot replies cleanly as 礼部尚书 without redundant 【礼部尚书】 prefix!
        assert.equal(wxSentByToken['tok-wx-libu'][0].msg.item_list[0].text_item.text, '臣礼部尚书谨呈礼制方案！');
        assert.equal(wxSentByToken['tok-wx-libu'][0].msg.context_token, 'ctx-libu-live');

        // 4. Add dedicated Feishu bots for 丞相 and 工部尚书
        const fsCxId = gw.saveFeishuBot({ name: '飞书 · 丞相', appId: 'cli_cx', appSecret: 'sec_cx', agentKey: cxKey });
        const fsGongbuId = gw.saveFeishuBot({ name: '飞书 · 工部尚书', appId: 'cli_gongbu', appSecret: 'sec_gongbu', agentKey: gongbuKey });
        for (let i = 0; i < 30; i += 1) {
            const st = await gw.getPublicState();
            if (st.feishu.bots.length === 2 && st.feishu.bots.every(b => b.state === 'online')) break;
            await new Promise(r => setTimeout(r, 30));
        }
        // Simulate an inbound Feishu P2P message on 工部尚书's Feishu bot to register its chatId
        const gongbuWs = FakeFeishuWs.instances.find(w => w.url.includes('cli_gongbu'));
        assert.ok(gongbuWs, '工部尚书 Feishu WebSocket connected');
        const fsEventPayload = Buffer.from(JSON.stringify({
            schema: '2.0',
            header: { event_id: 'ev-gb-1', event_type: 'im.message.receive_v1' },
            event: {
                sender: { sender_type: 'user', sender_id: { open_id: 'ou_emperor' } },
                message: {
                    message_id: 'om_in_gb_1',
                    chat_id: 'oc_gongbu_p2p',
                    chat_type: 'p2p',
                    message_type: 'text',
                    content: JSON.stringify({ text: '工部核查营造进度' }),
                },
            },
        }), 'utf8');
        gongbuWs.emit('message', encodePbbpFrame({
            seqId: 1n, logId: 1n, service: 1, method: 1,
            headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: 'm1' }, { key: 'sum', value: '1' }, { key: 'seq', value: '0' }],
            payload: fsEventPayload,
        }));
        for (let i = 0; i < 40; i += 1) {
            if (promptsBySession.some(p => p.sid === 'sess-gongbu')) break;
            await new Promise(r => setTimeout(r, 35));
        }
        assert.ok(promptsBySession.some(p => p.sid === 'sess-gongbu' && p.text.includes('工部核查营造进度')), '工部尚书 Feishu bot routes directly to sess-gongbu');

        // 5. Caller-session-aware marshal_im tool: 礼部尚书 sends via its own WeChat bot, 工部尚书 sends via its own Feishu bot!
        const imTool = agentToolDefinitions({ getIm: () => gw }).find(t => t.name === 'marshal_im');
        const libuProactive = JSON.parse(await imTool.execute(
            { action: 'send', text: '礼部主动奏报微信！' },
            { agent: { session: { id: 'sess-libu' } } },
        ));
        assert.equal(libuProactive.channel, 'wechat');
        assert.equal(libuProactive.botId, libuWxBot.id, 'marshal_im automatically selects 礼部尚书 own WeChat bot from caller session');
        assert.equal(wxSentByToken['tok-wx-libu'].at(-1).msg.item_list[0].text_item.text, '礼部主动奏报微信！');

        const gongbuProactive = JSON.parse(await imTool.execute(
            { action: 'send', text: '工部主动奏报飞书！' },
            { agent: { session: { id: 'sess-gongbu' } } },
        ));
        assert.equal(gongbuProactive.channel, 'feishu');
        assert.equal(gongbuProactive.botId, fsGongbuId, 'marshal_im automatically selects 工部尚书 own Feishu bot from caller session');
        assert.ok(feishuCardSends.some(c => c.token === 'tat-cli_gongbu' && JSON.stringify(c.body).includes('工部主动奏报飞书！')));

        const gongbuCall = JSON.parse(await imTool.execute(
            { action: 'call_link' },
            { agent: { session: { id: 'sess-gongbu' } } },
        ));
        assert.ok(gongbuCall.url.includes(encodeURIComponent(gongbuKey)), 'call_link mints ticket for calling agent 工部尚书');

        // 6. Unbinding 礼部尚书 WeChat bot leaves 丞相 WeChat bot & both Feishu bots online!
        gw.unbindWechat({ botId: libuWxBot.id });
        const stAfterUnbind = await gw.getPublicState();
        assert.equal(stAfterUnbind.wechat.bots.length, 1);
        assert.equal(stAfterUnbind.wechat.bots[0].agentKey, cxKey);
        assert.equal(stAfterUnbind.wechat.bots[0].state, 'online');
        assert.equal(stAfterUnbind.feishu.bots.length, 2);
        assert.ok(fsCxId);
    } finally {
        gw?.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test('WeChat iLink 3.0 multi-account binding protocol: GET/POST header split, confirmed_but_need_verifycode + verify_code_blocked PIN flow, and cross-owner real-name bot_spam_ticket flow', async () => {
    // 1. Protocol unit checks: 3.0.0 version, GET vs POST headers, statusNeedsVerifyCode, bot_spam_ticket helpers
    assert.equal(DEFAULT_CHANNEL_VERSION, '3.0.0');
    assert.equal(clientVersionOf('3.0.0'), '196608');
    assert.equal(encodeBotSpamBusinessData({ verify_pin: 1 }), 'eyJ2ZXJpZnlfcGluIjoxfQ==');
    assert.equal(statusNeedsVerifyCode('need_verifycode'), true);
    assert.equal(statusNeedsVerifyCode('confirmed_but_need_verifycode'), true);
    assert.equal(statusNeedsVerifyCode('verify_code_blocked'), false);

    const postQrHeaders = buildIlinkHeaders({ method: 'POST', env: {} });
    assert.equal(postQrHeaders['Content-Type'], 'application/json');
    assert.equal(postQrHeaders.AuthorizationType, 'ilink_bot_token', 'POST get_bot_qrcode must send AuthorizationType even without Bearer token');
    assert.ok(postQrHeaders['X-WECHAT-UIN'], 'POST requests include random X-WECHAT-UIN');
    assert.equal(postQrHeaders.Authorization, undefined);
    assert.equal(postQrHeaders['iLink-App-Id'], 'bot');
    assert.equal(postQrHeaders['iLink-App-ClientVersion'], '196608');

    const getPollHeaders = buildIlinkHeaders({ method: 'GET', env: { DSH_WECHAT_ILINK_ROUTE_TAG: '10086' } });
    assert.deepEqual(getPollHeaders, {
        'iLink-App-Id': 'bot',
        'iLink-App-ClientVersion': '196608',
        SKRouteTag: '10086',
    }, 'GET get_qrcode_status must omit Content-Type, AuthorizationType, and X-WECHAT-UIN');

    const parsedTicket = parseBotSpamTicketContext({
        data: {
            bot_spam_ticket: '0123456789abcdef0123456789abcdef',
            auth_url: 'liteapp://wxalite/realname?ticket=0123456789abcdef0123456789abcdef',
            expire_time: '1900000000',
        },
    }, 1800000000);
    assert.equal(parsedTicket.botSpamTicket, '0123456789abcdef0123456789abcdef');
    assert.equal(parsedTicket.expireTimeSec, 1900000000);
    assert.equal(parseBotSpamAuthStatus({ data: { auth_status: '1' } }), 1);

    // 2. End-to-end Gateway tests for (A) confirmed_but_need_verifycode + verify_code_blocked + bare IDC redirect_host
    //    and (B) cross-owner bindOwnerMode='other' real-name two-QR flow
    const root = mkdtempSync(join(tmpdir(), 'marshal-wx-v3-auth-'));
    const cxKey = 'host-1/team-cx/cx';
    const hubuKey = 'host-1/team-hubu/hubu';
    const xingbuKey = 'host-1/team-xingbu/xingbu';
    const agents = [
        { agentKey: cxKey, teamId: 'team-cx', agentId: 'cx', name: '丞相', isPrimary: true },
        { agentKey: hubuKey, teamId: 'team-hubu', agentId: 'hubu', name: '户部尚书', isPrimary: false },
        { agentKey: xingbuKey, teamId: 'team-xingbu', agentId: 'xingbu', name: '刑部尚书', isPrimary: false },
    ];

    mkdirSync(join(root, 'im'), { recursive: true });
    writeFileSync(join(root, 'im', 'config.json'), JSON.stringify({
        version: 2,
        wechat: {
            enabled: true,
            bots: [{
                id: 'wechat-primary',
                name: '微信 · 丞相',
                agentKey: cxKey,
                enabled: true,
                account: { accountId: 'bot_cx@im.bot', token: 'tok-cx-existing', userId: 'u_owner', baseUrl: 'https://wx.v3.test' },
            }],
        },
        feishu: { bots: [] },
    }));

    const observedCalls = [];
    let qrMintSeq = 0;
    const pollScript = [];
    const realnameTickets = [
        { bot_spam_ticket: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', auth_url: 'https://weixin110.test/auth1', expire_time: Math.floor(Date.now() / 1000) + 600 },
        { bot_spam_ticket: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', auth_url: 'https://weixin110.test/auth2', expire_time: Math.floor(Date.now() / 1000) + 600 },
    ];
    let ticketIdx = 0;
    const realnameAuthStatuses = [3, 0, 1];

    const mockFetch = async (url, init = {}) => {
        const u = new URL(url);
        const headers = init.headers || {};
        const rawBody = init.body ? JSON.parse(String(init.body)) : null;
        observedCalls.push({ origin: u.origin, pathname: u.pathname, search: u.search, method: init.method || 'GET', headers, body: rawBody });

        if (u.pathname.endsWith('/security/acct/botrealnameverifycgi')) {
            const step = u.searchParams.get('step');
            if (step === 'get_auth_url') {
                const next = realnameTickets[Math.min(ticketIdx, realnameTickets.length - 1)];
                ticketIdx += 1;
                return new Response(JSON.stringify({ ret: 0, data: next }), { status: 200 });
            }
            if (step === 'query_auth_result') {
                const st = realnameAuthStatuses.length > 0 ? realnameAuthStatuses.shift() : 1;
                return new Response(JSON.stringify({ ret: 0, data: { auth_status: st } }), { status: 200 });
            }
        }
        if (u.pathname.endsWith('/ilink/bot/get_bot_qrcode')) {
            qrMintSeq += 1;
            return new Response(JSON.stringify({
                qrcode: 'qr-ticket-' + qrMintSeq,
                qrcode_img_content: 'https://wx.v3.test/qr/' + qrMintSeq,
            }), { status: 200 });
        }
        if (u.pathname.endsWith('/ilink/bot/get_qrcode_status')) {
            const next = pollScript.length > 0 ? pollScript.shift() : { status: 'wait' };
            const resolved = typeof next === 'function' ? next(u) : next;
            return new Response(JSON.stringify(resolved), { status: 200 });
        }
        if (u.pathname.endsWith('/ilink/bot/getupdates')) {
            await new Promise(resolve => {
                const t = setTimeout(resolve, 120);
                t.unref?.();
                init.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
            return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: 'buf' }), { status: 200 });
        }
        return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
    };

    let gw = null;
    try {
        gw = createMarshalImGateway({
            rootDir: root,
            listAgents: async () => agents,
            ensureAgentSession: async () => 'sess-any',
            sessionController: { async list() { return { items: [] }; } },
            fetchImpl: mockFetch,
            wechatBaseUrl: 'https://wx.v3.test',
            wechatAcctwebBaseUrl: 'https://weixin110.test',
            wechatRealnamePollIntervalMs: 15,
            wechatQrPollIntervalMs: 15,
        });

        pollScript.push(
            { status: 'scaned_but_redirect', redirect_host: 'idc-sz.wx.v3.test' },
            { status: 'confirmed_but_need_verifycode' },
            u => {
                assert.equal(u.origin, 'https://idc-sz.wx.v3.test', 'switches poll host to https://<redirect_host>');
                assert.equal(u.searchParams.get('verify_code'), '000000', 'carries wrong verify_code on next GET');
                return { status: 'confirmed_but_need_verifycode' };
            },
            u => {
                assert.equal(u.searchParams.get('verify_code'), '111111');
                return { status: 'verify_code_blocked' };
            },
            u => {
                assert.equal(u.origin, 'https://wx.v3.test', 'resets pollHost to defaultBaseUrl after QR refresh');
                assert.equal(u.searchParams.get('qrcode'), 'qr-ticket-2', 'polls newly refreshed QR code');
                assert.equal(u.searchParams.get('verify_code'), null, 'clears stale verify_code after verify_code_blocked');
                return { status: 'confirmed_but_need_verifycode' };
            },
            u => {
                assert.equal(u.searchParams.get('verify_code'), '654321');
                return { status: 'scaned' };
            },
            u => {
                assert.equal(u.searchParams.get('verify_code'), null, 'drops verify_code after scaned accepts PIN');
                return {
                    status: 'confirmed',
                    bot_token: 'tok-hubu-v3',
                    ilink_bot_id: 'bot_hubu@im.bot',
                    ilink_user_id: 'u_second_wx',
                    baseurl: 'https://idc-sz.wx.v3.test',
                };
            },
        );

        const qrHubu = await gw.startWechatQr({ agentKey: hubuKey, name: '微信 · 户部尚书', verifyPin: true });
        assert.equal(qrHubu.phase, 'qr');
        const firstQrPost = observedCalls.find(c => c.pathname.endsWith('/ilink/bot/get_bot_qrcode'));
        assert.equal(firstQrPost.headers.AuthorizationType, 'ilink_bot_token');
        assert.equal(firstQrPost.body.bot_spam_business_data, 'eyJ2ZXJpZnlfcGluIjoxfQ==');
        assert.deepEqual(firstQrPost.body.local_token_list, ['tok-cx-existing']);

        for (let i = 0; i < 40; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.provision.phase === 'verifycode') break;
            await new Promise(r => setTimeout(r, 15));
        }
        assert.equal((await gw.getPublicState()).wechat.provision.phase, 'verifycode');
        const firstGetPoll = observedCalls.find(c => c.pathname.endsWith('/ilink/bot/get_qrcode_status'));
        assert.equal(firstGetPoll.headers.AuthorizationType, undefined, 'GET poll omits AuthorizationType');
        assert.equal(firstGetPoll.headers['Content-Type'], undefined, 'GET poll omits Content-Type');
        assert.equal(firstGetPoll.headers['X-WECHAT-UIN'], undefined, 'GET poll omits X-WECHAT-UIN');

        assert.equal(gw.submitWechatVerifyCode('000000'), true);
        for (let i = 0; i < 40; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.provision.phase === 'verifycode' && st.wechat.provision.message.includes('不匹配')) break;
            await new Promise(r => setTimeout(r, 15));
        }
        assert.match((await gw.getPublicState()).wechat.provision.message, /不匹配/);
        assert.equal(gw.submitWechatVerifyCode('111111'), true);

        for (let i = 0; i < 50; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.provision.qrcode === 'qr-ticket-2' && st.wechat.provision.phase === 'verifycode') break;
            await new Promise(r => setTimeout(r, 15));
        }
        assert.equal((await gw.getPublicState()).wechat.provision.qrcode, 'qr-ticket-2');
        assert.equal(gw.submitWechatVerifyCode('654321'), true);

        for (let i = 0; i < 50; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.bots.some(b => b.agentKey === hubuKey && b.state === 'online')) break;
            await new Promise(r => setTimeout(r, 15));
        }
        assert.ok((await gw.getPublicState()).wechat.bots.some(b => b.agentKey === hubuKey && b.accountId === 'bot_hubu@im.bot'));

        pollScript.push({
            status: 'confirmed',
            bot_token: 'tok-xingbu-other',
            ilink_bot_id: 'bot_xingbu@im.bot',
            ilink_user_id: 'u_other_person',
            baseurl: 'https://wx.v3.test',
        });
        const realnameStart = await gw.startWechatQr({
            agentKey: xingbuKey,
            name: '微信 · 刑部尚书',
            bindOwnerMode: 'other',
        });
        assert.equal(realnameStart.phase, 'realname');
        assert.equal(realnameStart.bindOwnerMode, 'other');
        assert.equal(realnameStart.qrUrl, 'https://weixin110.test/auth1');

        for (let i = 0; i < 60; i += 1) {
            const st = await gw.getPublicState();
            if (st.wechat.bots.some(b => b.agentKey === xingbuKey && b.state === 'online')) break;
            await new Promise(r => setTimeout(r, 20));
        }
        const finalState = await gw.getPublicState();
        assert.equal(finalState.wechat.bots.length, 3, 'all 3 WeChat bots (丞相, 户部尚书, 刑部尚书) bound and online');
        const otherQrPost = observedCalls.filter(c => c.pathname.endsWith('/ilink/bot/get_bot_qrcode')).pop();
        assert.equal(otherQrPost.body.bot_spam_ticket, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'uses refreshed real-name bot_spam_ticket after auth_status=3 replacement');
    } finally {
        gw?.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

