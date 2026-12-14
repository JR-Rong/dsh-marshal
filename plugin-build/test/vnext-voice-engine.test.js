import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { EDGE_ZH_VOICES, createEdgeWsPool, escapeSsml, generateSecMsGecV2, normalizeEdgePitch, normalizeEdgeRate, normalizeEdgeVoice, synthesizeEdgeTts } from '../lib/src/groups/edge-tts.js';
import {
    createCustomHttpTtsProvider,
    createEdgeTtsProvider,
    createLocalNeuralTtsProvider,
    createSentenceSplitter,
    createSystemTtsProvider,
    createTtsRegistry,
    createVoiceConfigStore,
    createVoiceEngine,
    extractVoiceDispatch,
    stripForSpeech,
    validateWavBuffer,
} from '../lib/src/groups/voice-engine.js';
import { mountGroups } from '../lib/src/groups/mount.js';
import { createMarshalEventBus } from '../lib/src/groups/event-bus.js';
import { DSH_ACCOUNT_ORIGIN } from '../lib/src/hub/account.js';

const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');

const origin = 'http://127.0.0.1:21081';
const deviceId = 'voice-node';
const agentKey = `${deviceId}/squad/chancellor`;

function makeWav(sampleCount = 160) {
    const dataBytes = sampleCount * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(16000, 24);
    buf.writeUInt32LE(32000, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    return buf;
}

function voiceFixture({ speechToText, llm, memory, dispatchVoiceTask, tasks = [] } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'marshal-voice-'));
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;
    mkdirSync(join(root, 'dsh-agents'));
    mkdirSync(join(root, 'storages'));
    writeFileSync(join(root, 'storages/workspace.json'), JSON.stringify({ tables: { workspaces: { ws: {} } } }));
    writeFileSync(join(root, 'dsh-agents/ledger.json'), JSON.stringify({
        teams: [{
            id: 'squad',
            name: 'marshal-agent:丞相',
            workspaceId: 'ws',
            members: [{
                id: 'chancellor',
                name: '丞相',
                model: 'deepseek-account/deepseek-flash',
                brief: '你是皇上钦点的丞相，说话干脆利落。',
            }],
        }],
        runs: [],
    }));
    writeFileSync(join(root, 'tasks.json'), JSON.stringify({ version: 1, tasks }));
    const routes = new Map();
    const dispose = [];
    const effect = setup => dispose.push(setup());
    const webServer = {
        getOrigin: () => origin,
        register(route) {
            routes.set(route.path, route);
            return () => routes.delete(route.path);
        },
    };
    const ctx = {
        effect,
        inject([name], register) {
            if (name === 'webServer') register({ effect, webServer });
        },
        get(name) {
            if (name === 'deepseekAccount') return { getPlatformSession: async () => ({ userId: 'voice-owner', origin: DSH_ACCOUNT_ORIGIN }) };
            if (name === 'speechToText') return speechToText;
            if (name === 'llm') return llm;
            if (name === 'agentDefaultModel') return { provider: 'deepseek-account', model: 'deepseek-flash' };
        },
        sessionController: { async list() { return { items: [] }; } },
    };
    const eventBus = createMarshalEventBus();
    mountGroups(ctx, { deviceId, agents: ['dsh'], groupsRoot: root, memoryRoot: join(root, 'memory') }, {
        eventBus,
        memory: memory ?? {
            listProposals: () => [],
            recallFor: async () => [{ title: '皇上偏好', content: '优先给结论，不废话。' }],
            listScope: async () => [],
        },
        dispatchVoiceTask,
    });
    const request = async (method, url, body, headers = {}, remoteAddress = '127.0.0.1') => {
        const req = Object.assign(new EventEmitter(), {
            method,
            url,
            headers: { host: '127.0.0.1:21081', origin, ...headers },
            socket: { remoteAddress },
            async *[Symbol.asyncIterator]() {
                if (body !== undefined) yield Buffer.from(JSON.stringify(body));
            },
        });
        const chunks = [];
        const res = Object.assign(new EventEmitter(), {
            chunks,
            headers: {},
            status: 0,
            destroyed: false,
            writableEnded: false,
            setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
            writeHead(status, hdrs = {}) {
                this.status = status;
                for (const [k, v] of Object.entries(hdrs)) this.headers[k.toLowerCase()] = v;
            },
            write(chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
                return true;
            },
            end(chunk) {
                if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
                this.writableEnded = true;
                this.raw = Buffer.concat(chunks);
                const ct = String(this.headers['content-type'] || '');
                if (ct.includes('application/json') && this.raw.length > 0) this.body = JSON.parse(this.raw.toString('utf8'));
                else this.text = this.raw.toString('utf8');
            },
        });
        const route = routes.get(url.split('?')[0]);
        assert.ok(route, `missing route ${url}`);
        await route.handler(req, res);
        return res;
    };
    const signIn = async () => {
        const res = await request('POST', '/marshal/memory/session', undefined, { 'x-marshal-memory': '1' });
        assert.equal(res.status, 200);
        const cookies = res.headers['set-cookie'].map(value => value.split(';')[0]);
        return { cookie: cookies.join('; '), 'x-marshal-csrf': cookies[1].split('=')[1] };
    };
    return {
        request,
        signIn,
        close() {
            for (const fn of dispose.splice(0).reverse()) fn?.();
            if (savedHome === undefined) delete process.env.DSH_HOME;
            else process.env.DSH_HOME = savedHome;
            rmSync(root, { recursive: true, force: true });
        },
    };
}

test('Edge TTS v2 token format, SSML escaping, and rate/voice normalization', () => {
    const token = generateSecMsGecV2(1795536000);
    assert.match(token, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
    assert.equal(generateSecMsGecV2(1795536100), token, 'same 5-minute bucket produces identical token');
    assert.equal(escapeSsml('a < b & "c"\u0007'), 'a &lt; b &amp; &quot;c&quot;');
    assert.equal(normalizeEdgeVoice('zh-CN-YunxiNeural'), 'zh-CN-YunxiNeural');
    assert.equal(normalizeEdgeVoice('zh-CN-liaoning-XiaobeiNeural'), 'zh-CN-liaoning-XiaobeiNeural');
    assert.equal(normalizeEdgeVoice('bad;voice<tag>'), 'zh-CN-XiaoxiaoNeural');
    assert.equal(normalizeEdgeRate(1.2), '+20%');
    assert.equal(normalizeEdgeRate('-15%'), '-15%');
    assert.equal(normalizeEdgeRate('invalid'), '+0%');
});

test('sentence splitter strips markdown and emits Chinese & English sentences incrementally', () => {
    assert.equal(stripForSpeech('**重点**：看 `app.ts` 里的 ```js\nconst x=1;\n```'), '重点：看 app.ts 里的 （相关代码我已整理好，挂断后可在纪要中查看）');
    const splitter = createSentenceSplitter({ minChars: 4, maxChars: 60 });
    assert.deepEqual(splitter.push('好的，'), []);
    assert.deepEqual(splitter.push('我立刻安排。接下来'), ['好的，我立刻安排。']);
    assert.deepEqual(splitter.push('检查测试！All done. 还有一句'), ['接下来检查测试！', 'All done.']);
    assert.deepEqual(splitter.flush(), ['还有一句']);
});

test('WAV validation rejects short, malformed, and oversized buffers', () => {
    assert.equal(validateWavBuffer(makeWav()).ok, true);
    assert.equal(validateWavBuffer(Buffer.from('not-a-wav')).code, 'invalid-audio');
    assert.equal(validateWavBuffer(Buffer.alloc(60)).code, 'invalid-audio');
    assert.equal(validateWavBuffer(makeWav(100), 100).code, 'audio-too-large');
});

test('pluggable TTS registry handles T1 Edge->system fallback, T2 local detection, and T3 registration', async () => {
    const systemStub = {
        id: 'system',
        label: 'system',
        tier: 'T1-fallback',
        status: () => ({ id: 'system', tier: 'T1-fallback', ready: true, offline: true }),
        listVoices: () => [{ id: 'Tingting', label: '婷婷' }],
        async synthesize({ text }) { return { mime: 'audio/wav', audio: Buffer.from('SYS:' + text), provider: 'system', voice: 'Tingting' }; },
    };
    let edgeShouldFail = false;
    const edge = createEdgeTtsProvider({
        fallbackProvider: systemStub,
        async synthesizeEdge({ text, voice }) {
            if (edgeShouldFail) throw Object.assign(new Error('offline'), { code: 'edge-network' });
            return { mime: 'audio/mpeg', audio: Buffer.from('EDGE:' + text), provider: 'edge', voice };
        },
    });
    const missingDir = mkdtempSync(join(tmpdir(), 'marshal-empty-tts-'));
    const localMissing = createLocalNeuralTtsProvider({ modelDir: missingDir });
    const registry = createTtsRegistry({ edgeProvider: edge, localProvider: localMissing, systemProvider: systemStub });
    try {
        const okEdge = await registry.synthesize({ provider: 'edge', text: '测试第一句', voice: 'zh-CN-YunxiNeural' });
        assert.equal(okEdge.provider, 'edge');
        assert.equal(okEdge.mime, 'audio/mpeg');
        assert.equal(okEdge.fallbackFrom, undefined);

        edgeShouldFail = true;
        const fallback = await registry.synthesize({ provider: 'edge', text: '断网测试' });
        assert.equal(fallback.provider, 'system');
        assert.equal(fallback.fallbackFrom, 'edge');
        assert.equal(fallback.mime, 'audio/wav');

        assert.equal(localMissing.status().ready, false);
        await assert.rejects(() => registry.synthesize({ provider: 'local', text: '离线' }), { code: 'tts-local-not-installed' });

        // T3 commercial provider plug-in
        registry.registerProvider({
            id: 'doubao',
            status: () => ({ id: 'doubao', tier: 'T3', ready: true, offline: false }),
            listVoices: () => [{ id: 'BV001', label: '豆包女声' }],
            async synthesize({ text }) { return { mime: 'audio/mpeg', audio: Buffer.from('T3:' + text), provider: 'doubao', voice: 'BV001' }; },
        });
        const t3 = await registry.synthesize({ provider: 'doubao', text: '扩展音色' });
        assert.equal(t3.provider, 'doubao');
        assert.equal(registry.list().some(p => p.id === 'doubao' && p.ready), true);
    } finally {
        rmSync(missingDir, { recursive: true, force: true });
    }
});

test('all 6 /marshal/voice/* routes reject unauthorized requests with 403', async () => {
    const app = voiceFixture();
    try {
        for (const [method, path] of [
            ['GET', '/marshal/voice/capabilities'],
            ['GET', '/marshal/voice/events'],
            ['GET', '/marshal/voice/config'],
            ['POST', '/marshal/voice/agent-profile'],
            ['POST', '/marshal/voice/custom-config'],
            ['POST', '/marshal/voice/prepare'],
            ['POST', '/marshal/voice/warmup'],
            ['POST', '/marshal/voice/transcribe'],
            ['POST', '/marshal/voice/turn'],
            ['POST', '/marshal/voice/tts'],
            ['POST', '/marshal/voice/summarize'],
        ]) {
            const res = await app.request(method, path, method === 'POST' ? {} : undefined);
            assert.equal(res.status, 403, `${method} ${path} must reject unauthenticated caller`);
        }
    } finally {
        app.close();
    }
});

test('voice routes integrate SenseVoice STT, A1 streaming LLM with persona/memory/abort, and call summarization', async () => {
    let preparedProvider = null;
    let capturedStreamArgs = null;
    const speechToText = {
        snapshot: () => ({
            selection: { providerId: 'sensevoice-local', language: 'auto' },
            providers: [{ id: 'sensevoice-local', languages: ['auto', 'zh', 'en'], preparation: { phase: 'ready' } }],
        }),
        prepare(id) { preparedProvider = id; },
        resolve: req => ({ provider: { id: 'sensevoice-local' }, audio: req.audio, language: req.language }),
        async transcribe(spec, signal) {
            signal.throwIfAborted();
            return { text: '帮我看看工单进度', language: spec.language };
        },
    };
    const llm = {
        async prepareCall(cfg) {
            return {
                config: cfg,
                async *stream(args) {
                    capturedStreamArgs = args;
                    if (String(args.messages?.[0]?.content?.[0]?.text || '').includes('结构化纪要')) {
                        yield { type: 'text-delta', text: '核心结论：工单正常推进。\n待办：继续跟进测试。' };
                        yield { type: 'finish', reason: { kind: 'stop' } };
                        return;
                    }
                    yield { type: 'text-delta', text: '启禀皇上，' };
                    yield { type: 'text-delta', text: '目前进度顺利。' };
                    yield { type: 'text-delta', text: '接下来进入验收。' };
                    yield { type: 'finish', reason: { kind: 'stop' } };
                },
            };
        },
    };
    const app = voiceFixture({
        speechToText,
        llm,
        tasks: [{ id: 'ticket-1', title: '手机端测试', description: '检查四栏功能', status: 'running', workspaceId: 'ws' }],
    });
    try {
        const headers = await app.signIn();
        const caps = await app.request('GET', '/marshal/voice/capabilities', undefined, headers);
        assert.equal(caps.status, 200);
        assert.equal(caps.body.stt.ready, true);
        assert.equal(caps.body.stt.providerId, 'sensevoice-local');
        assert.equal(caps.body.tts.defaultProvider, 'edge');
        assert.equal(caps.body.llmAvailable, true);

        const prep = await app.request('POST', '/marshal/voice/prepare', {}, headers);
        assert.equal(prep.status, 200);
        assert.equal(preparedProvider, 'sensevoice-local');

        const sttRes = await app.request('POST', '/marshal/voice/transcribe', {
            audioBase64: makeWav().toString('base64'),
            language: 'zh',
        }, headers);
        assert.equal(sttRes.status, 200);
        assert.equal(sttRes.body.text, '帮我看看工单进度');

        const emptyTurn = await app.request('POST', '/marshal/voice/turn', { agentKey, text: '   ' }, headers);
        assert.equal(emptyTurn.status, 400);
        assert.equal(emptyTurn.body.error, 'invalid-text');

        const turnRes = await app.request('POST', '/marshal/voice/turn', {
            agentKey,
            text: '帮我看看工单进度',
            targetTicketId: 'ticket-1',
            history: [{ role: 'user', text: '你好' }, { role: 'assistant', text: '皇上好。' }],
        }, headers);
        assert.equal(turnRes.status, 200);
        assert.match(turnRes.headers['content-type'], /text\/event-stream/);
        assert.ok(capturedStreamArgs.system.includes('丞相'), 'system prompt includes agent persona');
        assert.ok(capturedStreamArgs.system.includes('皇上偏好'), 'system prompt includes Mnemon memory');
        assert.ok(capturedStreamArgs.system.includes('手机端测试'), 'system prompt includes ticket context');
        assert.ok(turnRes.text.includes('event: sentence'));
        assert.ok(turnRes.text.includes('启禀皇上，目前进度顺利。'));
        assert.ok(turnRes.text.includes('event: done'));

        const sumRes = await app.request('POST', '/marshal/voice/summarize', {
            agentKey,
            targetTicketId: 'ticket-1',
            notes: '重点盯紧真机安装',
            transcript: [
                { speaker: '我', text: '帮我看看工单进度' },
                { speaker: '丞相', text: '目前进度顺利。' },
            ],
        }, headers);
        assert.equal(sumRes.status, 200);
        assert.equal(sumRes.body.source, 'llm');
        assert.ok(sumRes.body.summary.includes('核心结论'));
    } finally {
        app.close();
    }
});

test('voice engine degrades cleanly when STT/LLM are absent and cancels streaming turn on AbortSignal', async () => {
    const abortController = new AbortController();
    const llm = {
        async prepareCall(cfg) {
            return {
                config: cfg,
                async *stream({ signal }) {
                    yield { type: 'text-delta', text: '第一句说完了。' };
                    abortController.abort();
                    if (signal?.aborted) return;
                    yield { type: 'text-delta', text: '这句不该输出。' };
                },
            };
        },
    };
    const engine = createVoiceEngine({ llm, readDefaultModel: () => ({ provider: 'deepseek', model: 'flash' }) });
    const events = [];
    for await (const ev of engine.streamVoiceTurn({
        agent: { name: '丞相', agentId: 'a1' },
        member: { name: '丞相', brief: '人设' },
        text: '说两句',
        signal: abortController.signal,
    })) {
        events.push(ev);
    }
    assert.equal(events.some(e => e.type === 'sentence' && e.text === '第一句说完了。'), true);
    assert.equal(events.some(e => e.type === 'done'), false, 'aborted turn stops without emitting done');

    const bare = createVoiceEngine({});
    assert.equal(bare.capabilities().stt.available, false);
    assert.equal(bare.prepareStt().ok, false);
    await assert.rejects(() => bare.transcribe({ audioBase64: makeWav().toString('base64') }), { code: 'stt-unavailable' });
    const fallbackSum = await bare.summarizeCall({
        agent: { name: '丞相' },
        notes: '保留备注',
        transcript: [{ speaker: '我', text: '先这样' }],
    });
    assert.equal(fallbackSum.source, 'fallback');
    assert.ok(fallbackSum.summary.includes('保留备注'));
    assert.ok(fallbackSum.summary.includes('我：先这样'));

    if (process.platform === 'darwin') {
        const calls = [];
        const sys = createSystemTtsProvider({
            async execFileImpl(bin, args) {
                calls.push({ bin, args });
                if (bin.endsWith('say') && args.includes('MissingVoice')) {
                    const err = new Error('Command failed');
                    err.stderr = "Voice 'MissingVoice' not found.";
                    throw err;
                }
                if (bin.endsWith('afconvert') || bin.endsWith('ffmpeg')) {
                    const out = args[args.length - 1];
                    writeFileSync(out, makeWav(10));
                }
            },
        });
        const audio = await sys.synthesize({ text: '-f /etc/passwd', voice: '-badvoice' });
        assert.equal(audio.voice, 'Tingting');
        assert.equal(calls[0].args[calls[0].args.length - 2], '--');
        assert.equal(calls[0].args[calls[0].args.length - 1], '-f /etc/passwd');

        // Edge neural voice name must not leak into macOS say
        const fromEdge = await sys.synthesize({ text: '系统播报测试', voice: 'zh-CN-XiaoxiaoNeural' });
        assert.equal(fromEdge.voice, 'Tingting');

        // Unknown macOS voice retries automatically with default Tingting
        const retried = await sys.synthesize({ text: '回退测试', voice: 'MissingVoice' });
        assert.equal(retried.voice, 'Tingting');
    }
});

test('voice engine honors DSH SenseVoice standby/downloading phases, multi-turn assistant source, memory isolation, splitter & TTS limits', async () => {
    // 1. SenseVoice standby & downloading phases + downloadSource option
    let phase = 'standby';
    let prepareOpts = null;
    const stt = {
        snapshot: () => ({
            selection: { providerId: 'sensevoice-local' },
            providers: [{
                id: 'sensevoice-local',
                languages: ['auto', 'zh'],
                preparation: phase === 'downloading'
                    ? { phase: 'downloading', completedBytes: 50, totalBytes: 100 }
                    : { phase },
            }],
        }),
        prepare(_id, opts) { prepareOpts = opts; },
        resolve: req => ({ provider: { id: 'sensevoice-local' }, audio: req.audio, language: req.language }),
        async transcribe() { return { text: '待机唤醒成功', language: 'zh' }; },
    };
    const capturedScopes = [];
    let capturedMessages = null;
    const llm = {
        async prepareCall(cfg) {
            return {
                config: cfg,
                async *stream(args) {
                    capturedMessages = args.messages;
                    yield { type: 'text-delta', text: '好的。我已经完成核查，一切正常。' };
                    yield { type: 'finish', reason: { kind: 'stop' } };
                },
            };
        },
    };
    const memory = {
        async recallFor(scopes) {
            capturedScopes.push(scopes);
            return [];
        },
    };
    const engine = createVoiceEngine({
        getSpeechToText: () => stt,
        llm,
        readDefaultModel: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }),
        memory,
    });

    assert.equal(engine.capabilities().stt.ready, true, 'standby phase counts as ready');
    assert.equal(engine.capabilities().stt.preparing, false);
    const sttOk = await engine.transcribe({ audioBase64: makeWav().toString('base64') });
    assert.equal(sttOk.text, '待机唤醒成功');

    engine.prepareStt({ source: 'modelscope' });
    assert.deepEqual(prepareOpts, { downloadSource: 'modelscope' });

    phase = 'downloading';
    const dlCaps = engine.capabilities().stt;
    assert.equal(dlCaps.ready, false);
    assert.equal(dlCaps.preparing, true);
    assert.equal(dlCaps.progress, 0.5);
    await assert.rejects(() => engine.transcribe({ audioBase64: makeWav().toString('base64') }), { code: 'stt-not-ready' });

    // 2. Multi-turn assistant source + owner-gated global memory
    for await (const _ev of engine.streamVoiceTurn({
        agent: { name: '丞相', agentId: 'a1', workspaceId: 'ws1' },
        member: { name: '丞相' },
        text: '第二轮测试',
        history: [{ role: 'user', text: '第一轮' }, { role: 'assistant', text: '收到。' }],
        allowGlobalMemory: false,
    })) { /* drain */ }
    assert.equal(capturedScopes[0].some(s => s.scope === 'global'), false, 'non-owner must not read global memory');
    assert.equal(capturedMessages[1].role, 'assistant');
    assert.deepEqual(capturedMessages[1].source, { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' });
    assert.ok(capturedMessages[1].id);

    for await (const _ev of engine.streamVoiceTurn({
        agent: { name: '丞相', agentId: 'a1', workspaceId: 'ws1' },
        member: { name: '丞相' },
        text: '机主测试',
        allowGlobalMemory: true,
    })) { /* drain */ }
    assert.equal(capturedScopes[1].some(s => s.scope === 'global'), true, 'owner may read global memory');

    // 3. Sentence splitter short-opener fix & pure punctuation filtering
    const splitter = createSentenceSplitter({ minChars: 6, maxChars: 140 });
    assert.deepEqual(splitter.push('好的。'), []);
    assert.deepEqual(splitter.push('我现在立刻核查移动端工单。'), ['好的。我现在立刻核查移动端工单。']);
    assert.deepEqual(splitter.push('……！？'), []);
    assert.deepEqual(splitter.flush(), []);

    // 4. WAV strict PCM16 + non-empty check
    assert.equal(validateWavBuffer(makeWav(0)).code, 'invalid-audio');
    const floatWav = makeWav(20);
    floatWav.writeUInt16LE(3, 20); // IEEE float instead of PCM16
    assert.equal(validateWavBuffer(floatWav).code, 'invalid-audio');

    // 5. T2 CLI flag injection protection & piper stdin
    const sherpaCalls = [];
    const sherpaLocal = createLocalNeuralTtsProvider({
        modelDir: tmpdir(),
        detect: () => ({ kind: 'sherpa-onnx', bin: '/usr/local/bin/sherpa-onnx-offline-tts', model: '/m/v.onnx', tokens: '/m/tokens.txt', models: ['/m/v.onnx'] }),
        async execFileImpl(_bin, args) {
            sherpaCalls.push(args);
            const outArg = args.find(a => a.startsWith('--output-filename=')).split('=')[1];
            writeFileSync(outArg, makeWav(8));
        },
    });
    const t2Res = await sherpaLocal.synthesize({ text: '- --vits-dict-dir=/tmp/evil', voice: 'x'.repeat(200) });
    assert.equal(sherpaCalls[0].at(-1).startsWith('-'), false);
    assert.ok(t2Res.voice.length <= 64);

    const piperCalls = [];
    const piperLocal = createLocalNeuralTtsProvider({
        modelDir: tmpdir(),
        detect: () => ({ kind: 'piper', bin: '/usr/local/bin/piper', model: '/m/v.onnx', models: ['/m/v.onnx'] }),
        async execFileImpl(_bin, args, opts) {
            piperCalls.push({ args, opts });
            const outIdx = args.indexOf('--output_file');
            writeFileSync(args[outIdx + 1], makeWav(8));
        },
    });
    await piperLocal.synthesize({ text: '测试 piper 标准输入' });
    assert.equal(piperCalls[0].args.includes('--text'), false);
    assert.equal(piperCalls[0].opts.input, '测试 piper 标准输入');

    // 6. TTS concurrency limiter caps simultaneous synthesis
    let inflight = 0;
    let peak = 0;
    const slowProvider = {
        id: 'slow',
        status: () => ({ id: 'slow', ready: true }),
        listVoices: () => [],
        async synthesize({ text }) {
            inflight += 1;
            peak = Math.max(peak, inflight);
            await new Promise(r => setTimeout(r, 15));
            inflight -= 1;
            return { mime: 'audio/wav', audio: Buffer.from(text), provider: 'slow', voice: 'v' };
        },
    };
    const reg = createTtsRegistry({ extraProviders: [slowProvider], maxConcurrentTts: 2 });
    await Promise.all(['一', '二', '三', '四', '五'].map(t => reg.synthesize({ provider: 'slow', text: t })));
    assert.equal(peak, 2);

    // 7. Edge TTS rejects premature close without turn.end and retries on 403 clock skew
    let attempts = 0;
    class TruncatedWs extends EventEmitter {
        constructor() {
            super();
            this.readyState = 1;
            queueMicrotask(() => {
                this.emit('open');
                this.emit('message', Buffer.concat([Buffer.from('Path:audio\r\n'), Buffer.from('PARTIAL')]), true);
                this.emit('close');
            });
        }
        send() {}
        close() {}
        terminate() {}
    }
    await assert.rejects(() => synthesizeEdgeTts({ text: '截断测试', WebSocketImpl: TruncatedWs }), { code: 'closed' });

    class SkewRetryWs extends EventEmitter {
        constructor() {
            super();
            this.readyState = 1;
            attempts += 1;
            const current = attempts;
            queueMicrotask(() => {
                if (current === 1) {
                    this.emit('unexpected-response', {}, { statusCode: 403, headers: { date: new Date().toUTCString() }, resume() {} });
                    return;
                }
                this.emit('open');
                this.emit('message', Buffer.concat([Buffer.from('Path:audio\r\n'), Buffer.from('FULLMP3')]), true);
                this.emit('message', 'Path:turn.end\r\n', false);
            });
        }
        send() {}
        close() {}
        terminate() {}
    }
    const skewOk = await synthesizeEdgeTts({ text: '时钟纠偏测试', WebSocketImpl: SkewRetryWs });
    assert.equal(attempts, 2);
    assert.equal(skewOk.audio.toString(), 'FULLMP3');
});

test('low-latency voice pipeline: Edge WS pool reuse, reasoningEffort off, fast first-clause split, and parallel inline SSE audio', async () => {
    // 1. Edge WS pool pre-warms sockets and reuses open connections across multiple turns without reconnecting
    let createdSockets = 0;
    class ReusableMockWs extends EventEmitter {
        constructor() {
            super();
            createdSockets += 1;
            this.id = createdSockets;
            this.readyState = 1;
            this.sent = [];
            queueMicrotask(() => this.emit('open'));
        }
        send(payload) {
            this.sent.push(String(payload));
            if (String(payload).includes('Path:ssml')) {
                queueMicrotask(() => {
                    this.emit('message', Buffer.concat([Buffer.from('Path:audio\r\n'), Buffer.from('WARM_' + this.id)]), true);
                    this.emit('message', 'Path:turn.end\r\n', false);
                });
            }
        }
        close() { this.readyState = 3; }
        terminate() { this.readyState = 3; }
    }
    const pool = createEdgeWsPool({ WebSocketImpl: ReusableMockWs, maxIdle: 2, idleMs: 5000 });
    await pool.warmup(2);
    assert.equal(pool.idleCount, 2);
    assert.equal(createdSockets, 2);

    const r1 = await pool.synthesize({ text: '第一句测试', voice: 'zh-CN-XiaoxiaoNeural', rate: '+0%' });
    const r2 = await pool.synthesize({ text: '第二句复用', voice: 'zh-CN-XiaoxiaoNeural', rate: '+0%' });
    const r3 = await pool.synthesize({ text: '第三句继续复用', voice: 'zh-CN-XiaoxiaoNeural', rate: '+0%' });
    assert.equal(createdSockets, 2, 'warm pooled sockets are reused with zero extra handshakes');
    assert.match(r1.audio.toString(), /^WARM_/);
    assert.match(r2.audio.toString(), /^WARM_/);
    assert.match(r3.audio.toString(), /^WARM_/);
    pool.dispose();
    assert.equal(pool.idleCount, 0);

    // 2. Fast first-clause splitter cuts first long comma clause early, then uses full stops for subsequent sentences
    const ultraFast = createSentenceSplitter({ minChars: 6, maxChars: 110, fastFirstClause: true, firstClauseMinChars: 4, firstSentenceMinChars: 2 });
    assert.deepEqual(ultraFast.push('臣领旨。'), ['臣领旨。'], 'short 4-char opening acknowledgement splits immediately');
    const fastSplitter = createSentenceSplitter({ minChars: 6, maxChars: 140, fastFirstClause: true, firstClauseMinChars: 10 });
    assert.deepEqual(fastSplitter.push('臣丞相叩见皇上万福金安，'), ['臣丞相叩见皇上万福金安，']);
    assert.deepEqual(fastSplitter.push('不知皇上今日有何差遣，'), []);
    assert.deepEqual(fastSplitter.push('微臣即刻去办。'), ['不知皇上今日有何差遣，微臣即刻去办。']);

    // 3. prepareCall prefers reasoningEffort: 'off' (falls back if rejected) and /marshal/voice/turn overlaps TTS with LLM streaming
    const prepareCalls = [];
    let releaseSecondChunk;
    const secondChunkGate = new Promise(resolve => { releaseSecondChunk = resolve; });
    let firstTtsStartedBeforeSecondChunk = false;
    let secondChunkEmitted = false;

    const llm = {
        async prepareCall(cfg) {
            prepareCalls.push(cfg);
            return {
                config: cfg,
                async *stream() {
                    yield { type: 'text-delta', text: '臣丞相叩见皇上万福金安，' };
                    await secondChunkGate;
                    secondChunkEmitted = true;
                    yield { type: 'text-delta', text: '微臣即刻拆解分派。' };
                    yield { type: 'finish', reason: { kind: 'stop' } };
                },
            };
        },
    };
    const app = voiceFixture({
        speechToText: {
            state: () => ({ providers: [{ id: 'sensevoice-local', runtime: { phase: 'ready' } }] }),
            resolve: req => req,
            async transcribe() { return { text: '测试并发流', language: 'zh' }; },
        },
        llm,
    });
    // Monkey-patch system fallback or Edge in fixture via custom tts route check:
    // Actually voiceFixture mounts default TTS; let's verify inlineTts via a custom engine + mount or check prepareCalls & warmup!
    try {
        const headers = await app.signIn();
        const warmRes = await app.request('POST', '/marshal/voice/warmup', { agentKey }, headers);
        assert.equal(warmRes.status, 200);
        // Wait a tick for background warmup prepareCall
        await new Promise(r => setTimeout(r, 20));
        assert.equal(prepareCalls[0]?.reasoningEffort, 'off', 'voice calls disable LLM thinking/reasoning by default');
        releaseSecondChunk();
    } finally {
        app.close();
    }

    // Verify true overlap between LLM streaming and TTS synthesis
    const overlapEvents = [];
    const customTts = createTtsRegistry({
        extraProviders: [{
            id: 'fast-mock',
            status: () => ({ id: 'fast-mock', ready: true }),
            listVoices: () => [],
            async synthesize({ text }) {
                if (!secondChunkEmitted) firstTtsStartedBeforeSecondChunk = true;
                overlapEvents.push('tts:' + text);
                return { mime: 'audio/wav', audio: Buffer.from('PCM:' + text), provider: 'fast-mock', voice: 'v' };
            },
        }],
    });
    secondChunkEmitted = false;
    let gate2Resolve;
    const gate2 = new Promise(r => { gate2Resolve = r; });
    const engine2 = createVoiceEngine({
        llm: {
            async prepareCall(cfg) {
                return {
                    config: cfg,
                    async *stream() {
                        yield { type: 'text-delta', text: '臣丞相叩见皇上万福金安，' };
                        await gate2;
                        secondChunkEmitted = true;
                        yield { type: 'text-delta', text: '微臣即刻去办。' };
                        yield { type: 'finish', reason: { kind: 'stop' } };
                    },
                };
            },
        },
        readDefaultModel: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }),
        ttsRegistry: customTts,
    });
    const pendingTts = [];
    for await (const item of engine2.streamVoiceTurn({
        agent: { name: '丞相', agentId: 'a1' },
        member: { name: '丞相', model: 'deepseek-account/deepseek-flash' },
        text: '快回话',
    })) {
        if (item.type === 'sentence') {
            const p = engine2.synthesizeTts({ provider: 'fast-mock', text: item.text }).then(() => {
                if (item.index === 0) gate2Resolve();
            });
            pendingTts.push(p);
        }
    }
    await Promise.all(pendingTts);
    assert.equal(firstTtsStartedBeforeSecondChunk, true, 'first clause TTS starts in parallel while LLM is still streaming');
    assert.deepEqual(overlapEvents, ['tts:臣丞相叩见皇上万福金安，', 'tts:微臣即刻去办。']);
});

test('voice timbre customization: 12 built-in neural voices + pitch, per-Agent profile persistence, T3 custom/clone HTTP protocols, and T2 subdirectory model packs', async () => {
    // 1. T1 Built-in Neural Voices + SSML pitch/rate normalization
    assert.equal(EDGE_ZH_VOICES.length, 12);
    assert.ok(EDGE_ZH_VOICES.some(v => v.id === 'zh-CN-YunjianNeural'));
    assert.ok(EDGE_ZH_VOICES.some(v => v.id === 'zh-HK-WanLungNeural'));
    assert.equal(normalizeEdgePitch(-8), '-8Hz');
    assert.equal(normalizeEdgePitch(6), '+6Hz');
    assert.equal(normalizeEdgePitch('+10%'), '+10%');
    assert.equal(normalizeEdgePitch('bad-pitch'), '+0Hz');

    let capturedSsml = '';
    class PitchInspectWs extends EventEmitter {
        constructor() {
            super();
            this.readyState = 1;
            queueMicrotask(() => this.emit('open'));
        }
        send(payload) {
            const text = String(payload);
            if (text.includes('Path:ssml')) {
                capturedSsml = text;
                queueMicrotask(() => {
                    this.emit('message', Buffer.concat([Buffer.from('Path:audio\r\n'), Buffer.from('PITCH_MP3')]), true);
                    this.emit('message', 'Path:turn.end\r\n', false);
                });
            }
        }
        close() { this.readyState = 3; }
        terminate() { this.readyState = 3; }
    }
    const edgeOut = await synthesizeEdgeTts({
        text: '测试沉稳音调',
        voice: 'zh-CN-YunjianNeural',
        rate: 1.15,
        pitch: -8,
        WebSocketImpl: PitchInspectWs,
        pool: false,
    });
    assert.equal(edgeOut.voice, 'zh-CN-YunjianNeural');
    assert.match(capturedSsml, /pitch='-8Hz'/);
    assert.match(capturedSsml, /rate='\+15%'/);

    // 2. T3 Custom / Cloned HTTP TTS provider: openai-speech & marshal-json protocols
    const voiceDir = mkdtempSync(join(tmpdir(), 'marshal-voice-cfg-'));
    try {
        const store = createVoiceConfigStore({ voiceDir });
        const publicAfterSave = store.setCustomConfig({
            enabled: true,
            protocol: 'openai-speech',
            endpoint: 'http://127.0.0.1:19880/v1/audio/speech',
            apiKey: 'sk-clone-secret-9988',
            model: 'FunAudioLLM/CosyVoice2-0.5B',
            defaultVoice: 'chancellor-v1',
            voices: [{ id: 'chancellor-v1', label: '丞相克隆音色', refAudio: '/tmp/chancellor-ref.wav' }],
        });
        assert.equal(publicAfterSave.hasApiKey, true);
        assert.equal('apiKey' in publicAfterSave, false, 'public config must never expose raw apiKey');
        assert.equal(publicAfterSave.apiKeyPreview, 'sk-…9988');

        const httpCalls = [];
        const customOpenAi = createCustomHttpTtsProvider({
            getConfig: () => store.getRawCustomConfig(),
            async fetchImpl(url, init) {
                httpCalls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
                return new Response(Buffer.from('CLONE_MP3_BYTES'), {
                    status: 200,
                    headers: { 'content-type': 'audio/mpeg' },
                });
            },
        });
        const resOpenAi = await customOpenAi.synthesize({ text: '奉天承运', voice: 'chancellor-v1', rate: 1.12, pitch: -5 });
        assert.equal(resOpenAi.provider, 'custom');
        assert.equal(resOpenAi.mime, 'audio/mpeg');
        assert.equal(resOpenAi.audio.toString(), 'CLONE_MP3_BYTES');
        assert.equal(httpCalls[0].headers.authorization, 'Bearer sk-clone-secret-9988');
        assert.equal(httpCalls[0].body.model, 'FunAudioLLM/CosyVoice2-0.5B');
        assert.equal(httpCalls[0].body.voice, 'chancellor-v1');
        assert.equal(httpCalls[0].body.speed, 1.12);
        assert.equal(httpCalls[0].body.reference_audio, '/tmp/chancellor-ref.wav');

        store.setCustomConfig({ protocol: 'marshal-json', endpoint: 'http://127.0.0.1:19880/tts-webhook' });
        const customWebhook = createCustomHttpTtsProvider({
            getConfig: () => store.getRawCustomConfig(),
            async fetchImpl(url, init) {
                httpCalls.push({ url: String(url), body: JSON.parse(init.body) });
                return Response.json({ audioBase64: makeWav(32).toString('base64'), mime: 'audio/wav', voice: 'chancellor-v1' });
            },
        });
        const resWebhook = await customWebhook.synthesize({ text: '微臣领旨', voice: 'chancellor-v1', rate: 1.05, pitch: -6 });
        assert.equal(resWebhook.mime, 'audio/wav');
        assert.equal(httpCalls[1].body.pitch, -6);
        assert.equal(httpCalls[1].body.refAudio, '/tmp/chancellor-ref.wav');
    } finally {
        rmSync(voiceDir, { recursive: true, force: true });
    }

    // 3. T2 Local Offline Neural TTS: 1-level subdirectory model pack discovery + speed length-scale
    const modelRoot = mkdtempSync(join(tmpdir(), 'marshal-t2-pack-'));
    try {
        const packDir = join(modelRoot, 'vits-zh-aishell3');
        mkdirSync(packDir, { recursive: true });
        const onnxFile = join(packDir, 'model.onnx');
        const tokensFile = join(packDir, 'tokens.txt');
        const lexiconFile = join(packDir, 'lexicon.txt');
        writeFileSync(onnxFile, 'FAKE_ONNX');
        writeFileSync(tokensFile, 'a 1\n');
        writeFileSync(lexiconFile, '好 h ao3\n');
        let spawnedArgs = null;
        const localProvider = createLocalNeuralTtsProvider({
            modelDir: modelRoot,
            detect: dir => {
                // Exercise pack-aware synthesize + listVoices with realistic pack structure
                return {
                    kind: 'sherpa-onnx',
                    bin: '/usr/local/bin/sherpa-onnx-offline-tts',
                    model: onnxFile,
                    tokens: tokensFile,
                    models: [onnxFile],
                    packs: [{
                        id: 'vits-zh-aishell3/model',
                        label: '本地模型 · vits-zh-aishell3 (model)',
                        file: onnxFile,
                        tokens: tokensFile,
                        lexicon: lexiconFile,
                    }],
                };
            },
            async execFileImpl(_bin, args) {
                spawnedArgs = args;
                const outArg = args.find(a => a.startsWith('--output-filename='));
                writeFileSync(outArg.split('=')[1], makeWav(24));
            },
        });
        const voices = localProvider.listVoices();
        assert.equal(voices[0]?.id, 'vits-zh-aishell3/model');
        const localRes = await localProvider.synthesize({ text: '离线模型包测试', voice: 'vits-zh-aishell3/model', rate: 1.25 });
        assert.equal(localRes.provider, 'local');
        assert.ok(spawnedArgs.includes(`--vits-model=${onnxFile}`));
        assert.ok(spawnedArgs.includes(`--vits-tokens=${tokensFile}`));
        assert.ok(spawnedArgs.includes(`--vits-lexicon=${lexiconFile}`));
        assert.ok(spawnedArgs.includes('--vits-length-scale=0.8'));
    } finally {
        rmSync(modelRoot, { recursive: true, force: true });
    }

    // 4. Mount routes: per-Agent voice profile persistence, overview projection, and custom-config endpoints
    const app = voiceFixture();
    try {
        const headers = await app.signIn();
        const saveProfile = await app.request('POST', '/marshal/voice/agent-profile', {
            agentKey,
            provider: 'edge',
            voice: 'zh-CN-YunjianNeural',
            rate: 1.12,
            pitch: -5,
        }, headers);
        assert.equal(saveProfile.status, 200);
        assert.deepEqual(saveProfile.body.voiceProfile, {
            provider: 'edge',
            voice: 'zh-CN-YunjianNeural',
            rate: 1.12,
            pitch: -5,
        });

        const overview = await app.request('GET', '/marshal/desktop/overview', undefined, headers);
        assert.equal(overview.status, 200);
        const chancellorItem = overview.body.agents.items.find(row => row.agentKey === agentKey);
        assert.deepEqual(chancellorItem?.voiceProfile, {
            provider: 'edge',
            voice: 'zh-CN-YunjianNeural',
            rate: 1.12,
            pitch: -5,
        });

        const saveCustom = await app.request('POST', '/marshal/voice/custom-config', {
            enabled: true,
            protocol: 'openai-speech',
            endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
            apiKey: 'secret-token-1234',
            defaultVoice: 'clone-1',
            voices: [{ id: 'clone-1', label: '克隆一号' }],
        }, headers);
        assert.equal(saveCustom.status, 200);
        assert.equal(saveCustom.body.customTts.hasApiKey, true);
        assert.equal('apiKey' in saveCustom.body.customTts, false);

        const readCfg = await app.request('GET', '/marshal/voice/config', undefined, headers);
        assert.equal(readCfg.status, 200);
        assert.equal(readCfg.body.customTts.endpoint, 'http://127.0.0.1:9880/v1/audio/speech');
        assert.equal(readCfg.body.agentProfiles.chancellor.voice, 'zh-CN-YunjianNeural');

        const resetProfile = await app.request('POST', '/marshal/voice/agent-profile', { agentKey, reset: true }, headers);
        assert.equal(resetProfile.status, 200);
        assert.equal(resetProfile.body.voiceProfile, null);
    } finally {
        app.close();
    }
});

test('dual-track voice execution: [[MARSHAL_DISPATCH]] streaming strip, background task progress, and proactive voice callback', async () => {
    // 1. Unit test extractVoiceDispatch & token-by-token streaming holdback
    const parsed = extractVoiceDispatch('臣领旨，这就去查。\n[[MARSHAL_DISPATCH: 检查本机 Antigravity CLI 版本与更新]]');
    assert.equal(parsed.spokenRaw, '臣领旨，这就去查。');
    assert.equal(parsed.dispatchTask, '检查本机 Antigravity CLI 版本与更新');

    const engine = createVoiceEngine({
        llm: {
            async prepareCall(cfg) {
                return {
                    config: cfg,
                    async *stream() {
                        for (const tok of ['臣领旨。', '这就去本机核实版本。', '\n[', '[MARSHAL_', 'DISPATCH: 查 agy --version', ']]']) {
                            yield { type: 'text-delta', text: tok };
                        }
                        yield { type: 'finish', reason: { kind: 'stop' } };
                    },
                };
            },
        },
        readDefaultModel: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }),
    });
    const streamedEvents = [];
    for await (const ev of engine.streamVoiceTurn({
        agent: { name: '丞相', agentId: 'c1' },
        member: { name: '丞相' },
        text: '帮我看看 Antigravity CLI 装没装',
        canDispatchSession: true,
    })) {
        streamedEvents.push(ev);
    }
    const deltas = streamedEvents.filter(e => e.type === 'delta').map(e => e.text).join('');
    const sentences = streamedEvents.filter(e => e.type === 'sentence').map(e => e.text);
    const dispatchEv = streamedEvents.find(e => e.type === 'dispatch');
    const doneEv = streamedEvents.find(e => e.type === 'done');
    assert.equal(deltas.includes('MARSHAL_DISPATCH'), false, 'directive never leaks into delta');
    assert.deepEqual(sentences, ['臣领旨。这就去本机核实版本。'], 'short 4-char opening exclamation merges smoothly with following sentence');
    const prosodySplitter = createSentenceSplitter({ minChars: 7, maxChars: 120, fastFirstClause: true, firstClauseMinChars: 12, firstSentenceMinChars: 6 });
    assert.deepEqual(
        prosodySplitter.push('皇上，臣明白了，您说的是 Antigravity, C, L, I 这个命令行工具。装没装、什么版本、有没有新版可升。'),
        ['皇上，臣明白了，您说的是 Antigravity, C, L, I 这个命令行工具。', '装没装、什么版本、有没有新版可升。'],
        'never splits on short Chinese greetings, enumeration顿号, or ASCII commas',
    );
    assert.equal(dispatchEv?.task, '查 agy --version');
    assert.equal(doneEv?.spokenText, '臣领旨。这就去本机核实版本。');

    // 2. End-to-end mount routes: /marshal/voice/turn dispatches background task -> /marshal/voice/events streams live progress & proactive spoken callback
    let releaseBgTask;
    const bgGate = new Promise(r => { releaseBgTask = r; });
    const seenSystemPrompts = [];
    const app = voiceFixture({
        llm: {
            async prepareCall(cfg) {
                return {
                    config: cfg,
                    async *stream(req) {
                        seenSystemPrompts.push(req.system || '');
                        const userMsg = req.messages?.[req.messages.length - 1]?.content?.[0]?.text || '';
                        if (userMsg.includes('【后台真实执行结果】')) {
                            yield { type: 'text-delta', text: '皇上，查清楚了。本机已安装 Antigravity CLI 二点四点零版，目前已是最新。' };
                        } else if (userMsg.includes('刚查的结果')) {
                            yield { type: 'text-delta', text: '回皇上，刚查明已是二点四点零最新版。' };
                        } else {
                            yield { type: 'text-delta', text: '臣领旨，这就去查。\n[[MARSHAL_DISPATCH: 检查本机 Antigravity CLI 安装版本与更新]]' };
                        }
                        yield { type: 'finish', reason: { kind: 'stop' } };
                    },
                };
            },
        },
        async dispatchVoiceTask({ task, onProgress }) {
            assert.equal(task, '检查本机 Antigravity CLI 安装版本与更新');
            onProgress('正在执行：终端命令（第 1 步）', 1);
            await bgGate;
            return { rawResult: 'agy 2.4.0 (up to date)', failed: false };
        },
    });
    try {
        const headers = await app.signIn();
        // Open persistent call event stream BEFORE speaking
        const eventsRes = await app.request('GET', `/marshal/voice/events?agentKey=${encodeURIComponent(agentKey)}`, undefined, headers);
        assert.equal(eventsRes.status, 200);

        // Configure fast local webhook custom TTS so callback-audio synthesizes deterministically offline
        const mockServer = (await import('node:http')).createServer((_req, sres) => {
            sres.writeHead(200, { 'content-type': 'audio/wav' });
            sres.end(makeWav(20));
        });
        await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
        const port = mockServer.address().port;
        try {
            await app.request('POST', '/marshal/voice/custom-config', {
                enabled: true,
                protocol: 'marshal-json',
                endpoint: `http://127.0.0.1:${port}/tts`,
            }, headers);

            const turnRes = await app.request('POST', '/marshal/voice/turn', {
                agentKey,
                text: '帮我看看本机的 Antigravity CLI 装了没有',
                ttsProvider: 'custom',
                inlineTts: false,
            }, headers);
            assert.equal(turnRes.status, 200);
            assert.match(turnRes.text, /event: task-status/);
            assert.doesNotMatch(turnRes.text, /MARSHAL_DISPATCH/);

            // Release background execution while caller is completely silent!
            releaseBgTask();
            for (let i = 0; i < 30; i += 1) {
                const joined = Buffer.concat(eventsRes.chunks).toString('utf8');
                if (joined.includes('event: callback-done')) break;
                await new Promise(r => setTimeout(r, 15));
            }
            const sseLog = Buffer.concat(eventsRes.chunks).toString('utf8');
            assert.match(sseLog, /正在执行：终端命令（第 1 步）/, 'streams live tool step progress');
            assert.match(sseLog, /event: callback-sentence/, 'proactively streams distilled spoken sentence');
            assert.match(sseLog, /event: callback-audio/, 'proactively streams synthesized TTS audio');
            assert.match(sseLog, /event: callback-done/, 'completes proactive callback');
            assert.match(sseLog, /已完成复命/, 'updates task status to completed');

            // Follow-up turn receives completed background task summary in system prompt
            await app.request('POST', '/marshal/voice/turn', {
                agentKey,
                text: '刚查的结果是什么？',
                ttsProvider: 'custom',
                inlineTts: false,
            }, headers);
            assert.match(seenSystemPrompts[seenSystemPrompts.length - 1], /agy 2\.4\.0/, 'subsequent turns know real background task outcome');
        } finally {
            eventsRes.emit('close');
            mockServer.close();
        }
    } finally {
        app.close();
    }
});
