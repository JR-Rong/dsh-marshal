/**
 * @module marshal/groups/voice-engine
 *
 * Backend engine for live voice calls with resident Agents:
 * - STT: dynamically reuses DSH's built-in `speechToText` service (SenseVoice + Silero VAD)
 * - Brain (A1): low-latency streaming LLM turn with Agent persona, Mnemon memory, and call context
 * - TTS: pluggable provider registry (T1 Edge neural + macOS `say` fallback, T2 local offline neural, T3 extensible)
 * - Summary: structured post-call summary feeding MarshalVoiceSummaryCard
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { EDGE_DEFAULT_VOICE, EDGE_ZH_VOICES, normalizeEdgePitch, normalizeEdgeVoice, synthesizeEdgeTts, warmupEdgeTts } from './edge-tts.js';

const execFileAsync = promisify(execFile);
const MAX_WAV_BYTES = 4 * 1024 * 1024;
const MAX_CUSTOM_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_TTS_TEXT_CHARS = 800;
const MAX_HISTORY_TURNS = 12;
const DEFAULT_VOICE_DIR = join(homedir(), '.dsh-marshal', 'voice');
const DEFAULT_LOCAL_MODEL_DIR = join(DEFAULT_VOICE_DIR, 'models');
const SAFE_SAY_VOICE_RE = /^[A-Za-z0-9][A-Za-z0-9 _()-]{0,63}$/;
const EDGE_NEURAL_VOICE_RE = /-[A-Za-z0-9]+Neural$/i;
const HAS_SPEAKABLE_CHAR_RE = /[\p{L}\p{N}]/u;
const STT_READY_PHASES = new Set(['ready', 'standby', 'idle']);
const STT_PREPARING_PHASES = new Set(['preparing', 'checking', 'downloading', 'loading', 'waking']);
const DEFAULT_SAY_VOICE = 'Tingting';

function sliceSafeChars(text, maxChars) {
    const str = String(text ?? '');
    if (str.length <= maxChars) return str;
    const end = maxChars;
    const code = str.charCodeAt(end - 1);
    return (code >= 0xD800 && code <= 0xDBFF) ? str.slice(0, end - 1) : str.slice(0, end);
}

function createConcurrencyLimiter(limit = 2) {
    const cap = Math.max(1, Number(limit) || 2);
    let active = 0;
    const queue = [];
    const pump = () => {
        while (active < cap && queue.length > 0) {
            const entry = queue.shift();
            if (entry.cancelled) continue;
            active += 1;
            entry.start();
        }
    };
    return (fn, signal) => new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(makeVoiceError('aborted', '语音合成已取消。', 499));
            return;
        }
        const entry = {
            cancelled: false,
            start() {
                signal?.removeEventListener('abort', onAbort);
                Promise.resolve()
                    .then(fn)
                    .then(resolve, reject)
                    .finally(() => {
                        active -= 1;
                        pump();
                    });
            },
        };
        const onAbort = () => {
            entry.cancelled = true;
            reject(makeVoiceError('aborted', '语音合成已取消。', 499));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        queue.push(entry);
        pump();
    });
}

function execFileWithStdin(bin, args, { input, signal, timeout = 20_000 } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile(bin, args, { signal, timeout }, (error, stdout, stderr) => {
            if (error) reject(error);
            else resolve({ stdout, stderr });
        });
        if (typeof input === 'string' && child.stdin) {
            child.stdin.on('error', () => { /* ignore EPIPE if process exits early */ });
            child.stdin.end(input + '\n');
        }
    });
}

export const SYSTEM_ZH_VOICES = Object.freeze([
    { id: 'Tingting', label: '婷婷（macOS 离线中文）', lang: 'zh-CN', gender: 'female' },
    { id: 'Sinji', label: '善怡（macOS 粤语）', lang: 'zh-HK', gender: 'female' },
    { id: 'Meijia', label: '美嘉（macOS 台湾中文）', lang: 'zh-TW', gender: 'female' },
]);

/** Clean Markdown syntax so spoken TTS stays natural and concise. */
export function stripForSpeech(text) {
    return String(text ?? '')
        .replace(/```[\s\S]*?```/g, '（相关代码我已整理好，挂断后可在纪要中查看）')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*>\s+/gm, '')
        .replace(/(\*\*|__|~~|\*)/g, '')
        .replace(/\|/g, ' ')
        .replace(/\r/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

/**
 * Incremental sentence splitter for streaming LLM text.
 * Emits speakable chunks as soon as a sentence terminator arrives so the client
 * can overlap TTS synthesis with ongoing token generation.
 */
export function createSentenceSplitter({ minChars = 6, maxChars = 140, fastFirstClause = false, firstClauseMinChars = 10, firstSentenceMinChars } = {}) {
    let buffer = '';
    let emittedCount = 0;
    const pushIfSpeakable = (out, raw) => {
        const spoken = stripForSpeech(raw);
        if (spoken && HAS_SPEAKABLE_CHAR_RE.test(spoken)) {
            emittedCount += 1;
            out.push(spoken);
        }
    };
    const hasOpenCodeFence = text => {
        const fences = text.match(/```/g);
        return Boolean(fences && fences.length % 2 === 1);
    };
    const findSentenceCut = text => {
        if (fastFirstClause && emittedCount === 0) {
            const firstRe = /[。！？；\n，；：]+|[.!?](?=\s|$)/g;
            let firstMatch;
            while ((firstMatch = firstRe.exec(text)) !== null) {
                const end = firstMatch.index + firstMatch[0].length;
                const candidate = text.slice(0, end);
                if (hasOpenCodeFence(candidate)) continue;
                const isFullStop = /[。！？；\n]|[.!?]/.test(firstMatch[0]);
                const stopMin = typeof firstSentenceMinChars === 'number' ? firstSentenceMinChars : minChars;
                const clauseMin = typeof firstSentenceMinChars === 'number' ? firstClauseMinChars : Math.max(minChars, firstClauseMinChars);
                const needed = isFullStop ? stopMin : clauseMin;
                if (candidate.trim().length >= needed) return end;
            }
            return -1;
        }
        const re = /[。！？；\n]+|[.!?](?=\s|$)/g;
        let match;
        while ((match = re.exec(text)) !== null) {
            const end = match.index + match[0].length;
            const candidate = text.slice(0, end);
            if (hasOpenCodeFence(candidate)) continue;
            if (candidate.trim().length >= minChars) return end;
        }
        return -1;
    };
    const extract = flush => {
        const out = [];
        while (buffer.length > 0) {
            const cutEnd = findSentenceCut(buffer);
            if (cutEnd > 0) {
                const raw = buffer.slice(0, cutEnd);
                buffer = buffer.slice(cutEnd);
                pushIfSpeakable(out, raw);
                continue;
            }
            if (!hasOpenCodeFence(buffer) && buffer.length >= maxChars) {
                const soft = buffer.slice(0, maxChars).match(/^([\s\S]*[，；：\s])/);
                const cut = soft && soft[1].trim().length >= minChars ? soft[1].length : maxChars;
                const raw = buffer.slice(0, cut);
                buffer = buffer.slice(cut);
                pushIfSpeakable(out, raw);
                continue;
            }
            if (hasOpenCodeFence(buffer) && buffer.length >= maxChars * 6) {
                const raw = buffer.slice(0, maxChars);
                buffer = buffer.slice(maxChars);
                pushIfSpeakable(out, raw);
                continue;
            }
            break;
        }
        if (flush && buffer.trim()) {
            const raw = buffer;
            buffer = '';
            pushIfSpeakable(out, raw);
        }
        return out;
    };
    return {
        push(delta) {
            if (typeof delta === 'string' && delta) buffer += delta;
            return extract(false);
        },
        flush() {
            return extract(true);
        },
    };
}

export function validateWavBuffer(buffer, maxBytes = MAX_WAV_BYTES) {
    if (!Buffer.isBuffer(buffer) || buffer.length <= 44) {
        return { ok: false, code: 'invalid-audio', message: '音频内容过短或不是有效的 WAV 文件。' };
    }
    if (buffer.length > maxBytes) {
        return { ok: false, code: 'audio-too-large', message: `单段语音超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）。` };
    }
    if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF' || buffer.subarray(8, 12).toString('ascii') !== 'WAVE') {
        return { ok: false, code: 'invalid-audio', message: '音频必须是标准 WAV（RIFF/WAVE）格式。' };
    }
    let offset = 12;
    let foundFmt = false;
    let foundData = false;
    while (offset + 8 <= buffer.length) {
        const chunkId = buffer.subarray(offset, offset + 4).toString('ascii');
        const chunkSize = buffer.readUInt32LE(offset + 4);
        const bodyStart = offset + 8;
        if (chunkId === 'fmt ') {
            if (chunkSize < 16 || bodyStart + 16 > buffer.length) {
                return { ok: false, code: 'invalid-audio', message: 'WAV 音频格式头损坏。' };
            }
            const audioFormat = buffer.readUInt16LE(bodyStart);
            const channels = buffer.readUInt16LE(bodyStart + 2);
            const sampleRate = buffer.readUInt32LE(bodyStart + 4);
            const bitsPerSample = buffer.readUInt16LE(bodyStart + 14);
            if (audioFormat !== 1 || channels < 1 || channels > 2 || sampleRate < 8000 || sampleRate > 48000 || bitsPerSample !== 16) {
                return { ok: false, code: 'invalid-audio', message: '仅支持 16-bit PCM WAV 音频（8kHz–48kHz，单/双声道）。' };
            }
            foundFmt = true;
        } else if (chunkId === 'data') {
            if (chunkSize > 0 && bodyStart < buffer.length) foundData = true;
        }
        const padded = chunkSize + (chunkSize % 2);
        if (padded === 0 && chunkId === '\0\0\0\0') break;
        offset = bodyStart + padded;
    }
    if (!foundFmt || !foundData) {
        return { ok: false, code: 'invalid-audio', message: 'WAV 缺少有效的 PCM 格式头或音频数据。' };
    }
    return { ok: true };
}

function makeVoiceError(code, message, status = 400) {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    return error;
}

function findBinary(candidates) {
    for (const candidate of candidates) {
        if (candidate.startsWith('/') && existsSync(candidate)) return candidate;
    }
    return undefined;
}

/** Built-in offline fallback on macOS using `/usr/bin/say` + `afconvert`/`ffmpeg`. */
export function createSystemTtsProvider({ execFileImpl = execFileAsync, platform = process.platform } = {}) {
    const sayBin = platform === 'darwin' ? findBinary(['/usr/bin/say']) : undefined;
    const afconvertBin = platform === 'darwin' ? findBinary(['/usr/bin/afconvert']) : undefined;
    const ffmpegBin = findBinary(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
    return {
        id: 'system',
        label: '系统离线语音（macOS say）',
        tier: 'T1-fallback',
        status() {
            const ready = Boolean(sayBin && (afconvertBin || ffmpegBin));
            return {
                id: 'system',
                label: '系统离线语音（macOS say）',
                tier: 'T1-fallback',
                ready,
                offline: true,
                ...(ready ? {} : { reason: '仅 macOS 环境支持系统离线语音合成。' }),
            };
        },
        listVoices() {
            return [...SYSTEM_ZH_VOICES];
        },
        async synthesize({ text, voice, rate, signal }) {
            if (!sayBin || (!afconvertBin && !ffmpegBin)) {
                throw makeVoiceError('tts-system-unavailable', '当前系统不支持离线 say 语音合成。', 503);
            }
            const spoken = sliceSafeChars(stripForSpeech(text), MAX_TTS_TEXT_CHARS);
            if (!spoken || !HAS_SPEAKABLE_CHAR_RE.test(spoken)) {
                throw makeVoiceError('invalid-text', '合成文本不能为空或仅包含标点。', 400);
            }
            const trimmedVoice = typeof voice === 'string' ? voice.trim() : '';
            let selectedVoice = trimmedVoice && !EDGE_NEURAL_VOICE_RE.test(trimmedVoice) && SAFE_SAY_VOICE_RE.test(trimmedVoice)
                ? trimmedVoice
                : DEFAULT_SAY_VOICE;
            const rateNum = typeof rate === 'number' && Number.isFinite(rate)
                ? Math.max(120, Math.min(320, Math.round(190 * rate)))
                : 190;
            const dir = mkdtempSync(join(tmpdir(), 'marshal-say-'));
            const aiffPath = join(dir, 'speech.aiff');
            const wavPath = join(dir, 'speech.wav');
            try {
                try {
                    await execFileImpl(sayBin, ['-v', selectedVoice, '-r', String(rateNum), '-o', aiffPath, '--', spoken], {
                        signal,
                        timeout: 15_000,
                    });
                } catch (err) {
                    const detail = `${err?.stderr ?? ''} ${err?.message ?? ''}`;
                    if (!signal?.aborted && selectedVoice !== DEFAULT_SAY_VOICE && /voice .* not found/i.test(detail)) {
                        selectedVoice = DEFAULT_SAY_VOICE;
                        await execFileImpl(sayBin, ['-v', selectedVoice, '-r', String(rateNum), '-o', aiffPath, '--', spoken], {
                            signal,
                            timeout: 15_000,
                        });
                    } else {
                        throw err;
                    }
                }
                if (afconvertBin) {
                    await execFileImpl(afconvertBin, ['-f', 'WAVE', '-d', 'LEI16@22050', aiffPath, wavPath], {
                        signal,
                        timeout: 10_000,
                    });
                } else {
                    await execFileImpl(ffmpegBin, ['-y', '-i', aiffPath, '-ar', '22050', '-ac', '1', wavPath], {
                        signal,
                        timeout: 10_000,
                    });
                }
                const audio = await readFile(wavPath);
                return { mime: 'audio/wav', audio, provider: 'system', voice: selectedVoice };
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        },
    };
}

/** T1 Default: Edge neural TTS with automatic offline fallback to macOS `say`. */
export function createEdgeTtsProvider({ synthesizeEdge = synthesizeEdgeTts, fallbackProvider } = {}) {
    return {
        id: 'edge',
        label: 'Edge 神经语音（默认 · 断网自动离线兜底）',
        tier: 'T1',
        status() {
            return {
                id: 'edge',
                label: 'Edge 神经语音（默认）',
                tier: 'T1',
                ready: true,
                offline: false,
                fallback: fallbackProvider?.status?.().ready ? 'system' : null,
            };
        },
        listVoices() {
            return [...EDGE_ZH_VOICES];
        },
        warmup() {
            return synthesizeEdge === synthesizeEdgeTts ? warmupEdgeTts(3) : Promise.resolve();
        },
        async synthesize({ text, voice, rate, pitch, signal }) {
            const spoken = sliceSafeChars(stripForSpeech(text), MAX_TTS_TEXT_CHARS);
            if (!spoken || !HAS_SPEAKABLE_CHAR_RE.test(spoken)) {
                throw makeVoiceError('invalid-text', '合成文本不能为空或仅包含标点。', 400);
            }
            const resolvedVoice = normalizeEdgeVoice(voice);
            const resolvedPitch = normalizeEdgePitch(pitch);
            try {
                return await synthesizeEdge({ text: spoken, voice: resolvedVoice, rate, pitch: resolvedPitch, signal });
            } catch (error) {
                if (signal?.aborted || error?.code === 'aborted') throw error;
                if (fallbackProvider && fallbackProvider.status().ready) {
                    const fallback = await fallbackProvider.synthesize({ text: spoken, voice: DEFAULT_SAY_VOICE, rate, signal });
                    return { ...fallback, fallbackFrom: 'edge' };
                }
                throw makeVoiceError('tts-edge-failed', `Edge 语音合成失败：${error instanceof Error ? error.message : String(error)}`, 502);
            }
        },
    };
}

/** Discover local offline neural TTS binaries & ONNX models (both root and 1-level pack folders) for T2. */
function detectLocalTts(modelDir) {
    const piperBin = findBinary(['/opt/homebrew/bin/piper', '/usr/local/bin/piper', join(modelDir, 'piper')]);
    const sherpaBin = findBinary(['/opt/homebrew/bin/sherpa-onnx-offline-tts', '/usr/local/bin/sherpa-onnx-offline-tts', join(modelDir, 'sherpa-onnx-offline-tts')]);
    const kokoroBin = findBinary(['/opt/homebrew/bin/kokoro-tts', '/usr/local/bin/kokoro-tts', join(modelDir, 'kokoro-tts')]);
    const onnxFiles = [];
    const modelPacks = [];
    let rootTokens;
    if (existsSync(modelDir)) {
        try {
            const entries = readdirSync(modelDir);
            if (entries.includes('tokens.txt')) rootTokens = join(modelDir, 'tokens.txt');
            for (const name of entries) {
                const full = join(modelDir, name);
                if (name.endsWith('.onnx')) {
                    onnxFiles.push(full);
                    const stem = name.replace(/\.onnx$/, '');
                    modelPacks.push({
                        id: stem,
                        label: '本地模型 · ' + stem,
                        file: full,
                        tokens: rootTokens,
                        lexicon: entries.includes('lexicon.txt') ? join(modelDir, 'lexicon.txt') : undefined,
                    });
                } else {
                    try {
                        if (!statSync(full).isDirectory()) continue;
                        const subEntries = readdirSync(full);
                        const subTokens = subEntries.includes('tokens.txt') ? join(full, 'tokens.txt') : rootTokens;
                        const subLexicon = subEntries.includes('lexicon.txt') ? join(full, 'lexicon.txt') : undefined;
                        for (const sub of subEntries) {
                            if (!sub.endsWith('.onnx')) continue;
                            const subFile = join(full, sub);
                            const subStem = sub.replace(/\.onnx$/, '');
                            const packId = name + '/' + subStem;
                            onnxFiles.push(subFile);
                            modelPacks.push({
                                id: packId,
                                label: '本地模型 · ' + name + ' (' + subStem + ')',
                                file: subFile,
                                tokens: subTokens,
                                lexicon: subLexicon,
                            });
                        }
                    } catch { /* ignore unreadable subdir */ }
                }
            }
        } catch { /* unreadable dir */ }
    }
    const sherpaPacks = modelPacks.filter(p => p.tokens);
    if (sherpaBin && sherpaPacks.length > 0) {
        return { kind: 'sherpa-onnx', bin: sherpaBin, model: sherpaPacks[0].file, tokens: sherpaPacks[0].tokens, models: sherpaPacks.map(p => p.file), packs: sherpaPacks };
    }
    if (piperBin && onnxFiles.length > 0) {
        return { kind: 'piper', bin: piperBin, model: onnxFiles[0], models: onnxFiles, packs: modelPacks };
    }
    if (kokoroBin) {
        return { kind: 'kokoro', bin: kokoroBin, model: onnxFiles[0], models: onnxFiles, packs: modelPacks };
    }
    return null;
}

/** T2 Optional: fully offline local neural TTS (sherpa-onnx / piper / kokoro). */
export function createLocalNeuralTtsProvider({ modelDir = DEFAULT_LOCAL_MODEL_DIR, execFileImpl = execFileAsync, detect = detectLocalTts } = {}) {
    return {
        id: 'local',
        label: '本地离线神经语音（T2）',
        tier: 'T2',
        status() {
            const found = detect(modelDir);
            if (found) {
                return { id: 'local', label: '本地离线神经语音（' + found.kind + '）', tier: 'T2', ready: true, offline: true, engine: found.kind, modelDir };
            }
            return {
                id: 'local',
                label: '本地离线神经语音（T2）',
                tier: 'T2',
                ready: false,
                offline: true,
                modelDir,
                installHint: '请将 sherpa-onnx / piper 的 .onnx 模型（或解压后的模型文件夹）放入 ' + modelDir + ' 并安装对应可执行文件。',
            };
        },
        listVoices() {
            const found = detect(modelDir);
            if (!found) return [];
            if (Array.isArray(found.packs) && found.packs.length > 0) {
                return found.packs.map(p => ({ id: p.id, label: p.label, lang: 'zh-CN' }));
            }
            return (found.models ?? []).map(file => {
                const name = file.split('/').pop().replace(/\.onnx$/, '');
                return { id: name, label: '本地模型 · ' + name, lang: 'zh-CN' };
            });
        },
        async synthesize({ text, voice, rate, signal }) {
            const found = detect(modelDir);
            if (!found) {
                throw makeVoiceError('tts-local-not-installed', '尚未安装本地离线神经语音模型（目录：' + modelDir + '）。', 503);
            }
            const spoken = sliceSafeChars(stripForSpeech(text), MAX_TTS_TEXT_CHARS);
            if (!spoken || !HAS_SPEAKABLE_CHAR_RE.test(spoken)) {
                throw makeVoiceError('invalid-text', '合成文本不能为空或仅包含标点。', 400);
            }
            const safePositionalText = spoken.replace(/^[\s-]+/, '').trim();
            if (!safePositionalText || !HAS_SPEAKABLE_CHAR_RE.test(safePositionalText)) {
                throw makeVoiceError('invalid-text', '合成文本不能为空或仅包含标点。', 400);
            }
            const dir = mkdtempSync(join(tmpdir(), 'marshal-local-tts-'));
            const outPath = join(dir, 'out.wav');
            try {
                const rawVoice = typeof voice === 'string' && !voice.includes('\\') && !voice.includes('..') && !voice.startsWith('/')
                    ? voice.trim().slice(0, 64)
                    : '';
                const matchedPack = (found.packs ?? []).find(p => rawVoice && p.id === rawVoice);
                const selectedModel = matchedPack?.file
                    ?? (found.models ?? []).find(file => rawVoice && !rawVoice.includes('/') && file.endsWith('/' + rawVoice + '.onnx'))
                    ?? found.model;
                const selectedTokens = matchedPack?.tokens ?? found.tokens;
                const selectedLexicon = matchedPack?.lexicon ?? join(dirname(selectedModel || modelDir), 'lexicon.txt');
                if (found.kind === 'sherpa-onnx') {
                    const args = ['--vits-model=' + selectedModel, '--vits-tokens=' + selectedTokens, '--output-filename=' + outPath, safePositionalText];
                    if (selectedLexicon && existsSync(selectedLexicon)) args.splice(2, 0, '--vits-lexicon=' + selectedLexicon);
                    if (typeof rate === 'number' && Number.isFinite(rate) && Math.abs(rate - 1) >= 0.05) {
                        const lengthScale = Math.max(0.5, Math.min(1.6, Number((1 / rate).toFixed(2))));
                        args.splice(args.length - 1, 0, '--vits-length-scale=' + lengthScale);
                    }
                    await execFileImpl(found.bin, args, { signal, timeout: 20_000 });
                } else if (found.kind === 'piper') {
                    const piperArgs = ['--model', selectedModel, '--output_file', outPath];
                    if (typeof rate === 'number' && Number.isFinite(rate) && Math.abs(rate - 1) >= 0.05) {
                        const lengthScale = Math.max(0.5, Math.min(1.6, Number((1 / rate).toFixed(2))));
                        piperArgs.push('--length_scale', String(lengthScale));
                    }
                    if (execFileImpl === execFileAsync) {
                        await execFileWithStdin(found.bin, piperArgs, { input: spoken, signal, timeout: 20_000 });
                    } else {
                        await execFileImpl(found.bin, piperArgs, { input: spoken, signal, timeout: 20_000 });
                    }
                } else {
                    await execFileImpl(found.bin, ['--output', outPath, '--text', safePositionalText], { signal, timeout: 20_000 });
                }
                const audio = await readFile(outPath);
                return { mime: 'audio/wav', audio, provider: 'local', voice: rawVoice || 'local-default' };
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        },
    };
}

function normalizeSpeedNumber(rate) {
    if (typeof rate === 'number' && Number.isFinite(rate)) {
        return Math.max(0.5, Math.min(2.0, Number(rate.toFixed(2))));
    }
    if (typeof rate === 'string' && rate.trim()) {
        const s = rate.trim();
        if (s.endsWith('%')) {
            const pct = Number.parseFloat(s);
            if (Number.isFinite(pct)) return Math.max(0.5, Math.min(2.0, Number((1 + pct / 100).toFixed(2))));
        }
        const n = Number.parseFloat(s);
        if (Number.isFinite(n)) return Math.max(0.5, Math.min(2.0, Number(n.toFixed(2))));
    }
    return 1.0;
}

function normalizePitchNumber(pitch) {
    if (typeof pitch === 'number' && Number.isFinite(pitch)) {
        return Math.max(-36, Math.min(36, Math.round(pitch)));
    }
    if (typeof pitch === 'string' && pitch.trim()) {
        const n = Number.parseInt(pitch.trim(), 10);
        if (Number.isFinite(n)) return Math.max(-36, Math.min(36, n));
    }
    return 0;
}

/** Persistent store for per-Agent voice profiles and T3 Custom / Cloned TTS endpoint config. */
export function createVoiceConfigStore({ voiceDir = DEFAULT_VOICE_DIR } = {}) {
    const configPath = join(voiceDir, 'voice-config.json');
    let cached = null;

    const sanitizeProfile = raw => {
        if (!raw || typeof raw !== 'object') return null;
        const provider = typeof raw.provider === 'string' ? raw.provider.trim().slice(0, 40) : '';
        const voice = typeof raw.voice === 'string' ? raw.voice.trim().slice(0, 120) : '';
        const rate = raw.rate !== undefined && raw.rate !== null && raw.rate !== '' ? normalizeSpeedNumber(raw.rate) : undefined;
        const pitch = raw.pitch !== undefined && raw.pitch !== null && raw.pitch !== '' ? normalizePitchNumber(raw.pitch) : undefined;
        if (!provider && !voice && rate === undefined && pitch === undefined) return null;
        return {
            ...(provider ? { provider } : {}),
            ...(voice ? { voice } : {}),
            ...(rate !== undefined && rate !== 1 ? { rate } : {}),
            ...(pitch !== undefined && pitch !== 0 ? { pitch } : {}),
        };
    };

    const sanitizeCustomVoices = list => {
        if (!Array.isArray(list)) return [];
        const out = [];
        const seen = new Set();
        for (const item of list.slice(0, 40)) {
            if (!item || typeof item !== 'object') continue;
            const id = typeof item.id === 'string' ? item.id.trim().slice(0, 120) : '';
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 80) : id;
            const model = typeof item.model === 'string' && item.model.trim() ? item.model.trim().slice(0, 120) : undefined;
            const refAudio = typeof item.refAudio === 'string' && item.refAudio.trim() ? item.refAudio.trim().slice(0, 512) : undefined;
            out.push({ id, label, ...(model ? { model } : {}), ...(refAudio ? { refAudio } : {}) });
        }
        return out;
    };

    const defaultState = () => ({
        version: 1,
        agentProfiles: {},
        customTts: {
            enabled: false,
            protocol: 'openai-speech',
            endpoint: '',
            apiKey: '',
            model: '',
            defaultVoice: '',
            headers: {},
            voices: [],
        },
    });

    const load = () => {
        if (cached) return cached;
        const base = defaultState();
        try {
            if (existsSync(configPath)) {
                const raw = JSON.parse(readFileSync(configPath, 'utf8'));
                if (raw?.agentProfiles && typeof raw.agentProfiles === 'object') {
                    for (const [k, v] of Object.entries(raw.agentProfiles)) {
                        const cleanKey = String(k).trim().slice(0, 160);
                        const cleanVal = sanitizeProfile(v);
                        if (cleanKey && cleanVal && Object.keys(cleanVal).length > 0) base.agentProfiles[cleanKey] = cleanVal;
                    }
                }
                if (raw?.customTts && typeof raw.customTts === 'object') {
                    const ct = raw.customTts;
                    base.customTts = {
                        enabled: Boolean(ct.enabled),
                        protocol: ct.protocol === 'marshal-json' ? 'marshal-json' : 'openai-speech',
                        endpoint: typeof ct.endpoint === 'string' ? ct.endpoint.trim().slice(0, 512) : '',
                        apiKey: typeof ct.apiKey === 'string' ? ct.apiKey.trim().slice(0, 512) : '',
                        model: typeof ct.model === 'string' ? ct.model.trim().slice(0, 120) : '',
                        defaultVoice: typeof ct.defaultVoice === 'string' ? ct.defaultVoice.trim().slice(0, 120) : '',
                        headers: (ct.headers && typeof ct.headers === 'object' && !Array.isArray(ct.headers))
                            ? Object.fromEntries(Object.entries(ct.headers).slice(0, 10)
                                .filter(([hk, hv]) => typeof hk === 'string' && hk.trim() && typeof hv === 'string')
                                .map(([hk, hv]) => [hk.trim().slice(0, 80), hv.slice(0, 256)]))
                            : {},
                        voices: sanitizeCustomVoices(ct.voices),
                    };
                }
            }
        } catch { /* ignore corrupted file, reset cleanly on next write */ }
        cached = base;
        return cached;
    };

    const persist = state => {
        mkdirSync(voiceDir, { recursive: true });
        const tmp = join(voiceDir, '.voice-config.' + randomUUID() + '.tmp');
        writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
        renameSync(tmp, configPath);
        cached = state;
    };

    const maskKey = key => {
        if (!key) return '';
        if (key.length <= 8) return '****';
        return key.slice(0, 3) + '…' + key.slice(-4);
    };

    return {
        getRawCustomConfig() {
            return load().customTts;
        },
        getPublicConfig() {
            const state = load();
            const { apiKey, ...rest } = state.customTts;
            return {
                agentProfiles: { ...state.agentProfiles },
                customTts: {
                    ...rest,
                    hasApiKey: Boolean(apiKey),
                    apiKeyPreview: maskKey(apiKey),
                },
            };
        },
        getAgentProfile(agent) {
            if (!agent) return null;
            const state = load();
            const keys = typeof agent === 'string'
                ? [agent]
                : [agent.agentId, agent.id, agent.agentKey].filter(Boolean);
            for (const k of keys) {
                if (state.agentProfiles[k]) return { ...state.agentProfiles[k] };
            }
            return null;
        },
        setAgentProfile(agentIdentifier, patch) {
            const key = String(agentIdentifier ?? '').trim().slice(0, 160);
            if (!key) throw makeVoiceError('invalid-agent', '智能体标识不能为空。', 400);
            const state = structuredClone(load());
            if (!patch || patch.reset === true) {
                delete state.agentProfiles[key];
            } else {
                const sanitized = sanitizeProfile(patch);
                if (!sanitized || Object.keys(sanitized).length === 0) delete state.agentProfiles[key];
                else state.agentProfiles[key] = sanitized;
            }
            persist(state);
            return state.agentProfiles[key] ?? null;
        },
        setCustomConfig(patch = {}) {
            const state = structuredClone(load());
            const prev = state.customTts;
            let endpoint = prev.endpoint;
            if (typeof patch.endpoint === 'string') {
                endpoint = patch.endpoint.trim().slice(0, 512);
                if (endpoint) {
                    let parsed;
                    try { parsed = new URL(endpoint); } catch { parsed = null; }
                    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
                        throw makeVoiceError('invalid-endpoint', '自定义 TTS 接口地址必须为有效的 http:// 或 https:// URL。', 400);
                    }
                }
            }
            const nextApiKey = patch.clearApiKey === true
                ? ''
                : (typeof patch.apiKey === 'string' && patch.apiKey.trim() ? patch.apiKey.trim().slice(0, 512) : prev.apiKey);
            state.customTts = {
                enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(endpoint),
                protocol: patch.protocol === 'marshal-json' ? 'marshal-json' : (patch.protocol === 'openai-speech' ? 'openai-speech' : prev.protocol),
                endpoint,
                apiKey: nextApiKey,
                model: typeof patch.model === 'string' ? patch.model.trim().slice(0, 120) : prev.model,
                defaultVoice: typeof patch.defaultVoice === 'string' ? patch.defaultVoice.trim().slice(0, 120) : prev.defaultVoice,
                headers: (patch.headers && typeof patch.headers === 'object' && !Array.isArray(patch.headers))
                    ? Object.fromEntries(Object.entries(patch.headers).slice(0, 10)
                        .filter(([hk, hv]) => typeof hk === 'string' && hk.trim() && typeof hv === 'string')
                        .map(([hk, hv]) => [hk.trim().slice(0, 80), hv.slice(0, 256)]))
                    : prev.headers,
                voices: patch.voices !== undefined ? sanitizeCustomVoices(patch.voices) : prev.voices,
            };
            persist(state);
            return this.getPublicConfig().customTts;
        },
    };
}

/**
 * T3 Extensible Custom / Cloned Voice HTTP Provider:
 * - openai-speech: OpenAI /v1/audio/speech compatible (CosyVoice / SiliconFlow / Fish Audio / GPT-SoVITS / Kokoro-FastAPI)
 * - marshal-json: Simple JSON webhook POST { text, voice, rate, pitch, model, refAudio } -> audio/* or { audioBase64, mime }
 */
export function createCustomHttpTtsProvider({ getConfig, fetchImpl = fetch, fallbackProvider } = {}) {
    const readCfg = () => (typeof getConfig === 'function' ? getConfig() : null) ?? { enabled: false, endpoint: '', voices: [] };
    return {
        id: 'custom',
        label: '自定义 / 克隆音色接口（T3）',
        tier: 'T3',
        status() {
            const cfg = readCfg();
            const ready = Boolean(cfg.enabled && cfg.endpoint);
            return {
                id: 'custom',
                label: '自定义 / 克隆音色（T3）',
                tier: 'T3',
                ready,
                offline: false,
                protocol: cfg.protocol || 'openai-speech',
                endpoint: cfg.endpoint || '',
                installHint: '在「音色与克隆接口」中配置 OpenAI Speech 兼容地址（如 CosyVoice / Fish Audio / GPT-SoVITS）或 JSON Webhook 后即可启用。',
            };
        },
        listVoices() {
            const cfg = readCfg();
            const list = Array.isArray(cfg.voices) ? cfg.voices.map(v => ({ id: v.id, label: v.label || v.id, lang: 'zh-CN' })) : [];
            if (cfg.defaultVoice && !list.some(v => v.id === cfg.defaultVoice)) {
                list.unshift({ id: cfg.defaultVoice, label: '默认音色 · ' + cfg.defaultVoice, lang: 'zh-CN' });
            }
            if (list.length === 0 && cfg.enabled && cfg.endpoint) {
                list.push({ id: 'default', label: '自定义接口默认音色', lang: 'zh-CN' });
            }
            return list;
        },
        async synthesize({ text, voice, rate, pitch, signal }) {
            const cfg = readCfg();
            if (!cfg.enabled || !cfg.endpoint) {
                throw makeVoiceError('tts-custom-not-configured', '尚未启用或配置 T3 自定义音色接口。', 503);
            }
            const spoken = sliceSafeChars(stripForSpeech(text), MAX_TTS_TEXT_CHARS);
            if (!spoken || !HAS_SPEAKABLE_CHAR_RE.test(spoken)) {
                throw makeVoiceError('invalid-text', '合成文本不能为空或仅包含标点。', 400);
            }
            const chosenId = (typeof voice === 'string' && voice.trim()) ? voice.trim() : (cfg.defaultVoice || cfg.voices?.[0]?.id || 'default');
            const entry = (cfg.voices ?? []).find(v => v.id === chosenId);
            const speed = normalizeSpeedNumber(rate);
            const pitchVal = normalizePitchNumber(pitch);
            const effectiveSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);

            const payload = cfg.protocol === 'marshal-json'
                ? {
                    text: spoken,
                    voice: chosenId,
                    rate: speed,
                    pitch: pitchVal,
                    ...(entry?.model || cfg.model ? { model: entry?.model || cfg.model } : {}),
                    ...(entry?.refAudio ? { refAudio: entry.refAudio } : {}),
                }
                : {
                    model: entry?.model || cfg.model || 'tts-1',
                    input: spoken,
                    voice: chosenId,
                    response_format: 'mp3',
                    speed,
                    ...(entry?.refAudio ? { reference_audio: entry.refAudio } : {}),
                };

            try {
                const response = await fetchImpl(cfg.endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        ...(cfg.headers ?? {}),
                        ...(cfg.apiKey ? { authorization: 'Bearer ' + cfg.apiKey } : {}),
                    },
                    body: JSON.stringify(payload),
                    signal: effectiveSignal,
                });
                if (!response.ok) {
                    const detail = await response.text().catch(() => '');
                    throw makeVoiceError('tts-custom-http-error', '自定义 TTS 接口返回 HTTP ' + response.status + (detail ? '：' + detail.slice(0, 120) : ''), 502);
                }
                const ct = String(response.headers?.get?.('content-type') || '').toLowerCase();
                if (ct.includes('application/json')) {
                    const data = await response.json();
                    const b64 = typeof data?.audioBase64 === 'string' ? data.audioBase64 : (typeof data?.audio === 'string' ? data.audio : '');
                    if (!b64) throw makeVoiceError('tts-custom-empty', '自定义 TTS JSON 响应缺少 audioBase64 字段。', 502);
                    const audio = Buffer.from(b64, 'base64');
                    if (audio.length === 0 || audio.length > MAX_CUSTOM_AUDIO_BYTES) {
                        throw makeVoiceError('tts-custom-invalid-size', '自定义 TTS 返回音频大小无效。', 502);
                    }
                    const mime = typeof data?.mime === 'string' && data.mime.startsWith('audio/') ? data.mime : 'audio/mpeg';
                    return { mime, audio, provider: 'custom', voice: chosenId };
                }
                const ab = await response.arrayBuffer();
                const audio = Buffer.from(ab);
                if (audio.length === 0 || audio.length > MAX_CUSTOM_AUDIO_BYTES) {
                    throw makeVoiceError('tts-custom-invalid-size', '自定义 TTS 返回音频为空或超出上限。', 502);
                }
                const mime = ct.startsWith('audio/') ? ct.split(';')[0].trim() : (audio.subarray(0, 4).toString('ascii') === 'RIFF' ? 'audio/wav' : 'audio/mpeg');
                return { mime, audio, provider: 'custom', voice: chosenId };
            } catch (error) {
                if (signal?.aborted || error?.code === 'aborted') throw makeVoiceError('aborted', '语音合成已取消。', 499);
                if (fallbackProvider && fallbackProvider.status?.().ready) {
                    const fb = await fallbackProvider.synthesize({ text: spoken, rate: speed, signal });
                    return { ...fb, fallbackFrom: 'custom' };
                }
                if (error?.code?.startsWith?.('tts-custom-')) throw error;
                throw makeVoiceError('tts-custom-failed', '自定义音色合成失败：' + (error instanceof Error ? error.message : String(error)), 502);
            }
        },
    };
}

/** Pluggable TTS registry supporting T1 (default), T2 (local), system fallback, and T3 custom/cloned providers. */
export function createTtsRegistry(options = {}) {
    const system = options.systemProvider ?? createSystemTtsProvider(options);
    const edge = options.edgeProvider ?? createEdgeTtsProvider({ ...options, fallbackProvider: system });
    const local = options.localProvider ?? createLocalNeuralTtsProvider(options);
    const providers = new Map([
        [edge.id, edge],
        [local.id, local],
        [system.id, system],
    ]);
    if (options.customProvider) {
        providers.set(options.customProvider.id, options.customProvider);
    }
    for (const extra of options.extraProviders ?? []) {
        if (extra?.id && typeof extra.synthesize === 'function') providers.set(extra.id, extra);
    }
    const limitTts = createConcurrencyLimiter(options.maxConcurrentTts ?? 4);
    return {
        defaultProviderId: 'edge',
        registerProvider(provider) {
            if (!provider?.id || typeof provider.synthesize !== 'function') {
                throw makeVoiceError('invalid-tts-provider', 'TTS Provider 缺少 id 或 synthesize 方法。');
            }
            providers.set(provider.id, provider);
        },
        get(id) {
            return providers.get(id || 'edge');
        },
        list() {
            return [...providers.values()].map(provider => ({
                ...provider.status(),
                voices: provider.listVoices(),
            }));
        },
        warmup(providerId) {
            const target = providers.get(providerId || 'edge');
            return typeof target?.warmup === 'function' ? Promise.resolve(target.warmup()).catch(() => {}) : Promise.resolve();
        },
        async synthesize({ provider: providerId, text, voice, rate, pitch, signal }) {
            const target = providers.get(providerId || 'edge');
            if (!target) throw makeVoiceError('unknown-tts-provider', '不支持的 TTS 引擎：' + providerId);
            return await limitTts(() => target.synthesize({ text, voice, rate, pitch, signal }), signal);
        },
    };
}

function parseModelRoute(value) {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    const slash = trimmed.indexOf('/');
    if (slash <= 0 || slash >= trimmed.length - 1) return undefined;
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
}

function collectFastLlmCandidates(readDefaultModel, preferredModel) {
    const candidates = [];
    const seen = new Set();
    const push = (provider, model) => {
        if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) return;
        const key = `${provider}/${model}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({ provider, model });
    };
    const agentRoute = parseModelRoute(preferredModel);
    if (agentRoute) push(agentRoute.provider, agentRoute.model);
    if (typeof readDefaultModel === 'function') {
        try {
            const def = readDefaultModel();
            if (def?.provider && def?.model) push(def.provider, def.model);
        } catch { /* ignore unavailable default service */ }
    }
    return { candidates, seen, push };
}

async function collectCatalogLlmCandidates(llm, seen, push, signal) {
    const added = [];
    if (typeof llm?.listProviders !== 'function') return added;
    try {
        for (const entry of llm.listProviders() ?? []) {
            if (signal?.aborted) break;
            const provider = typeof entry === 'string' ? entry : entry?.id;
            if (!provider) continue;
            try {
                const models = await llm.listModels?.(provider);
                const first = Array.isArray(models) ? models.find(item => typeof item?.id === 'string' && item.id) : undefined;
                if (first) {
                    const key = `${provider}/${first.id}`;
                    if (!seen.has(key)) {
                        push(provider, first.id);
                        added.push({ provider, model: first.id });
                    }
                }
            } catch { /* try next provider */ }
        }
    } catch { /* ignore catalog errors */ }
    return added;
}

const BASE_MEMORY_TTL_MS = 90_000;
const baseMemoryCache = new WeakMap();

function getMemoryScopeCache(memory) {
    let map = baseMemoryCache.get(memory);
    if (!map) {
        map = new Map();
        baseMemoryCache.set(memory, map);
    }
    return map;
}

async function collectAgentMemoryContext(memory, agent, query, { allowGlobal = false, warmup = false, signal } = {}) {
    if (!memory || signal?.aborted) return '';
    const scopes = [];
    if (agent?.agentId) scopes.push({ scope: 'agent', ownerId: agent.agentId });
    if (agent?.workspaceId) scopes.push({ scope: 'workspace', ownerId: agent.workspaceId });
    if (allowGlobal) scopes.push({ scope: 'global', ownerId: 'global' });
    if (scopes.length === 0) return '';

    const cache = getMemoryScopeCache(memory);
    const cacheKey = scopes.map(s => `${s.scope}:${s.ownerId}`).join('|');
    const now = Date.now();
    const cachedBase = cache.get(cacheKey);
    const hasFreshBase = Boolean(cachedBase && now - cachedBase.at < BASE_MEMORY_TTL_MS);

    const snippets = [];
    const pushRows = rows => {
        for (const row of Array.isArray(rows) ? rows : []) {
            const title = typeof row?.title === 'string' ? row.title.trim() : '';
            const content = typeof row?.content === 'string' ? row.content.trim() : '';
            const line = title && content ? `${title}：${content.slice(0, 180)}` : (title || content.slice(0, 180));
            if (line && !snippets.includes(line)) snippets.push(line);
        }
    };

    const loadBaseRows = async () => {
        if (hasFreshBase) return cachedBase.rows;
        if (typeof memory.listScope !== 'function') return [];
        const lists = await Promise.all(scopes.slice(0, 2).map(target =>
            memory.listScope(target, 4, { group: false, workspaceId: agent?.workspaceId }).catch(() => []),
        ));
        const flat = lists.flat();
        if (cache.size >= 32) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(cacheKey, { at: Date.now(), rows: flat });
        return flat;
    };

    const work = async () => {
        const recallTask = (query && typeof memory.recallFor === 'function')
            ? memory.recallFor(scopes, query, 5, { group: false, workspaceId: agent?.workspaceId })
                .then(rows => {
                    const entry = cache.get(cacheKey);
                    if (entry && Array.isArray(rows) && rows.length > 0) entry.recalledRows = rows;
                    return rows;
                })
                .catch(() => [])
            : Promise.resolve([]);
        const [recalled, baseRows] = await Promise.all([recallTask, loadBaseRows()]);
        pushRows(recalled);
        if (snippets.length < 4) pushRows(baseRows);
    };

    try {
        const budgetMs = warmup ? 1500 : (hasFreshBase ? 45 : 260);
        let timer;
        const timeoutPromise = new Promise(resolve => {
            timer = setTimeout(resolve, budgetMs);
            timer.unref?.();
        });
        await Promise.race([work(), timeoutPromise]).finally(() => clearTimeout(timer));
        if (snippets.length === 0 && hasFreshBase) {
            if (Array.isArray(cachedBase.recalledRows)) pushRows(cachedBase.recalledRows);
            if (snippets.length < 4) pushRows(cachedBase.rows);
        }
    } catch { /* memory enrichment is best-effort */ }
    return snippets.slice(0, 6).join('\n').slice(0, 1600);
}

const DISPATCH_COMPLETE_RE = /\[\[?\s*MARSHAL_DISPATCH\s*[:：]\s*([\s\S]+?)\]\]?|【\s*MARSHAL_DISPATCH\s*[:：]\s*([\s\S]+?)】/i;
const DISPATCH_UNCLOSED_RE = /(?:\[\[?|【)\s*MARSHAL_DISPATCH\s*[:：]\s*([\s\S]+)$/i;
const DISPATCH_PREFIX_SOURCE = '[[MARSHAL_DISPATCH:';

export function extractVoiceDispatch(rawText) {
    const text = String(rawText ?? '');
    const m = DISPATCH_COMPLETE_RE.exec(text);
    if (m) {
        const task = (m[1] ?? m[2] ?? '').trim().slice(0, 1200);
        const before = text.slice(0, m.index);
        const after = text.slice(m.index + m[0].length);
        return { spokenRaw: (before + ' ' + after).trim(), dispatchTask: task || null };
    }
    const unclosed = DISPATCH_UNCLOSED_RE.exec(text);
    if (unclosed) {
        const task = String(unclosed[1] ?? '').replace(/[\]】]+$/, '').trim().slice(0, 1200);
        return { spokenRaw: text.slice(0, unclosed.index).trim(), dispatchTask: task || null };
    }
    return { spokenRaw: text.trim(), dispatchTask: null };
}

function findPossibleDispatchStart(buffer) {
    for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer[i];
        if (ch !== '[' && ch !== '【') continue;
        const tail = buffer.slice(i);
        if (/^(?:\[\[?|【)\s*MARSHAL_DISPATCH/i.test(tail)) return i;
        const upper = tail.replace(/^【/, '[').replace(/^\[\[/, '[').toUpperCase();
        const target = '[MARSHAL_DISPATCH:';
        if (upper.length < target.length && target.startsWith(upper.replace(/\s+/g, ''))) return i;
    }
    return -1;
}

function buildVoiceSystemPrompt({ agent, member, memoryContext, ticketContext, canDispatchSession = false, activeTaskSummary = '' }) {
    const name = member?.name || agent?.name || '智能体';
    const brief = typeof member?.brief === 'string' ? member.brief.trim().slice(0, 2000) : '';
    const executionRule = canDispatchSession
        ? [
            '【后台真实执行与派单规则（极重要）】',
            '1. 你的语音通道本身不直接读取本机终端或文件，但你拥有「派发驻机主会话后台真实执行」的能力，后台执行完成后会自动替你向用户开口复命。',
            '2. 只要用户要求你检查本机软件/环境/版本、运行命令、查看文件/代码/日志、核实状态或派发执行任务（且上方后台状态尚未查出该结果）：',
            '   - 先用 1~2 句简短自然的口语接旨（例如：「臣领旨，这就去本机核查 Antigravity CLI 的安装与版本，查完立即向皇上复命。」）；',
            '   - 必须在回复最末尾另起一行严格附上派单标记：[[MARSHAL_DISPATCH: 用一句话写清需要驻机主会话具体执行并核实的目标]]。',
            '3. 铁律：除非你在本轮末尾真正输出了 [[MARSHAL_DISPATCH: ...]]，或者上方【当前后台办差实时状态】明确显示任务正在运行，否则严禁口头声称「正在去查」「已经差人去查」「正在等回禀」！若上方已有后台状态或结果，请直接据实汇报，不要重复派单。',
        ].join('\n')
        : '【执行边界】当前语音通道未挂载后台终端或文件工具；若用户要求检查本机命令或改代码，请如实说明需挂断后同步至 1:1 会话执行，严禁假装正在后台查询或等回禀。';
    const parts = [
        `你现在正在与用户进行实时语音电话通话。你的身份是「${name}」。`,
        brief ? `【角色人设与职责】\n${brief}` : '',
        memoryContext ? `【相关长期记忆】\n${memoryContext}` : '',
        ticketContext ? `【当前关联工单上下文】\n${ticketContext.slice(0, 800)}` : '',
        activeTaskSummary ? `【当前后台办差实时状态】\n${activeTaskSummary.slice(0, 1000)}` : '',
        [
            '【语音通话表达要求】',
            '1. 用自然连贯的口语整句对话，控制在 1~3 句内；避免两三个字就断句或连续使用感叹号（例如不要写成「臣在！皇上！臣领旨！」，应连成自然顺畅的一整句「皇上，臣在，这就去办。」），让语音朗读气口自然流畅。',
            '2. 用户通过语音口述中英文软件名或命令（如 Antigravity CLI、agy、Codex、Git 等）时可能出现同音或拆字母识别误差（如「安Tgravity」「小I」「C I」），请结合上下文主动理解，不要生硬照念误识字词。',
            '3. 口语正文中严禁输出 Markdown 表格、代码块、复杂符号或冗长清单。',
        ].join('\n'),
        executionRule,
    ];
    return parts.filter(Boolean).join('\n\n');
}

function normalizeHistory(history, selected) {
    if (!Array.isArray(history)) return [];
    const out = [];
    let index = 0;
    for (const item of history.slice(-MAX_HISTORY_TURNS)) {
        const role = item?.role === 'assistant' ? 'assistant' : item?.role === 'user' ? 'user' : null;
        const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 1000) : '';
        if (!role || !text) continue;
        index += 1;
        if (role === 'assistant') {
            out.push({
                id: `voice-hist-${index}`,
                role: 'assistant',
                source: { kind: 'model', provider: selected.provider, model: selected.model },
                content: [{ type: 'text', text }],
            });
        } else {
            out.push({
                id: `voice-hist-${index}`,
                role: 'user',
                content: [{ type: 'text', text }],
            });
        }
    }
    return out;
}

function fallbackCallSummary(agentName, transcript, notes) {
    const lines = [];
    if (notes) lines.push(`【通话笔记】\n${notes}`);
    if (transcript.length > 0) {
        lines.push('【通话记录】\n' + transcript.map(item => `${item.speaker || agentName}：${item.text}`).join('\n'));
    }
    return lines.join('\n\n').slice(0, 3000);
}

export function createVoiceEngine({
    getSpeechToText = () => undefined,
    llm: initialLlm,
    getLlm,
    readDefaultModel,
    memory,
    voiceDir = DEFAULT_VOICE_DIR,
    configStore: injectedConfigStore,
    customFetch,
    ttsRegistry: injectedTtsRegistry,
} = {}) {
    const configStore = injectedConfigStore ?? createVoiceConfigStore({ voiceDir });
    const ttsRegistry = injectedTtsRegistry ?? createTtsRegistry({
        modelDir: join(voiceDir, 'models'),
    });
    if (!ttsRegistry.get('custom')) {
        ttsRegistry.registerProvider(createCustomHttpTtsProvider({
            getConfig: () => configStore.getRawCustomConfig(),
            fetchImpl: customFetch,
            fallbackProvider: ttsRegistry.get('edge') ?? ttsRegistry.get('system'),
        }));
    }
    const resolveLlm = () => (typeof getLlm === 'function' ? getLlm() : undefined) ?? initialLlm;
    const getSttCapabilities = () => {
        const stt = getSpeechToText?.();
        if (!stt || typeof stt.snapshot !== 'function') {
            return {
                available: false,
                ready: false,
                providerId: null,
                phase: 'unavailable',
                languages: [],
                message: '宿主未启用语音识别服务（SenseVoice）。',
            };
        }
        try {
            const snap = stt.snapshot();
            const providerId = snap?.selection?.providerId || 'sensevoice-local';
            const selected = (snap?.providers ?? []).find(item => item?.id === providerId) ?? snap?.providers?.[0];
            const prep = selected?.preparation ?? { phase: selected ? 'ready' : 'unavailable' };
            const phase = typeof prep.phase === 'string' ? prep.phase : (selected ? 'ready' : 'unavailable');
            const progress = typeof prep.progress === 'number' && Number.isFinite(prep.progress)
                ? Math.min(1, Math.max(0, prep.progress))
                : (typeof prep.completedBytes === 'number' && typeof prep.totalBytes === 'number' && prep.totalBytes > 0
                    ? Math.min(1, Math.max(0, prep.completedBytes / prep.totalBytes))
                    : undefined);
            return {
                available: Boolean(selected),
                ready: Boolean(selected) && STT_READY_PHASES.has(phase),
                preparing: Boolean(selected) && STT_PREPARING_PHASES.has(phase),
                providerId: selected?.id ?? providerId,
                phase,
                progress,
                message: typeof prep.message === 'string' ? prep.message : undefined,
                languages: Array.isArray(selected?.languages) ? selected.languages : ['auto', 'zh', 'en'],
            };
        } catch (error) {
            return {
                available: false,
                ready: false,
                preparing: false,
                providerId: null,
                phase: 'error',
                languages: [],
                message: error instanceof Error ? error.message : String(error),
            };
        }
    };

    const prepareStt = ({ providerId, source, downloadSource } = {}) => {
        const stt = getSpeechToText?.();
        if (!stt || typeof stt.prepare !== 'function') {
            return { ok: false, code: 'stt-unavailable', message: '宿主未启用 SenseVoice 语音识别服务。', stt: getSttCapabilities() };
        }
        const caps = getSttCapabilities();
        const targetId = typeof providerId === 'string' && providerId.trim() ? providerId.trim() : (caps.providerId || 'sensevoice-local');
        const resolvedSource = typeof downloadSource === 'string' && downloadSource.trim()
            ? downloadSource.trim()
            : (typeof source === 'string' && source.trim() ? source.trim() : undefined);
        try {
            stt.prepare(targetId, resolvedSource ? { downloadSource: resolvedSource } : undefined);
            return { ok: true, started: true, providerId: targetId, stt: getSttCapabilities() };
        } catch (error) {
            return {
                ok: false,
                code: 'stt-prepare-failed',
                message: error instanceof Error ? error.message : String(error),
                stt: getSttCapabilities(),
            };
        }
    };

    const transcribe = async ({ audioBase64, audioBuffer, language = 'auto', providerId }, signal) => {
        const stt = getSpeechToText?.();
        if (!stt || typeof stt.resolve !== 'function' || typeof stt.transcribe !== 'function') {
            throw makeVoiceError('stt-unavailable', '宿主未启用语音识别服务（SenseVoice）。', 503);
        }
        const caps = getSttCapabilities();
        if (!STT_READY_PHASES.has(caps.phase)) {
            throw makeVoiceError(
                'stt-not-ready',
                STT_PREPARING_PHASES.has(caps.phase) ? 'SenseVoice 模型正在准备中，请稍候。' : 'SenseVoice 语音模型尚未就绪，请先点击准备模型。',
                503,
            );
        }
        let buf = audioBuffer;
        if (!buf) {
            if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
                throw makeVoiceError('invalid-audio', '缺少音频数据。', 400);
            }
            if (audioBase64.length > Math.ceil(MAX_WAV_BYTES / 3) * 4 + 16) {
                throw makeVoiceError('audio-too-large', '语音片段超出大小限制。', 413);
            }
            buf = Buffer.from(audioBase64.trim(), 'base64');
        }
        const check = validateWavBuffer(buf);
        if (!check.ok) throw makeVoiceError(check.code, check.message, check.code === 'audio-too-large' ? 413 : 400);
        const lang = typeof language === 'string' && language.trim() ? language.trim() : 'auto';
        const effectiveSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
        try {
            const spec = stt.resolve({
                audio: buf,
                language: lang,
                ...(typeof providerId === 'string' && providerId.trim() ? { providerId: providerId.trim() } : {}),
            });
            const result = await stt.transcribe(spec, effectiveSignal);
            const text = typeof result === 'string' ? result.trim() : String(result?.text ?? '').trim();
            return { ok: true, text, language: result?.language ?? lang };
        } catch (error) {
            if (effectiveSignal.aborted) throw makeVoiceError('aborted', '语音识别已取消。', 499);
            const msg = error instanceof Error ? error.message : String(error);
            const notReady = /not ready|missing|prepare|download|model/i.test(msg);
            throw makeVoiceError(notReady ? 'stt-not-ready' : 'stt-failed', msg, notReady ? 503 : 500);
        }
    };

    const effortCache = new Map();

    const prepareWithLowLatency = async (llm, candidate, maxTokens, signal, preferNoReasoning) => {
        const key = `${candidate.provider}/${candidate.model}`;
        const efforts = !preferNoReasoning
            ? [undefined]
            : effortCache.has(key)
                ? [effortCache.get(key), ...['off', 'none', undefined].filter(e => e !== effortCache.get(key))]
                : ['off', 'none', undefined];
        const tokenBudgets = maxTokens === 2048 ? [2048] : [maxTokens, 2048];
        let lastErr;
        for (const effort of efforts) {
            for (const budget of tokenBudgets) {
                if (signal?.aborted) return null;
                try {
                    const prepared = await llm.prepareCall({
                        provider: candidate.provider,
                        model: candidate.model,
                        maxTokens: budget,
                        ...(effort !== undefined ? { reasoningEffort: effort } : {}),
                    }, signal);
                    if (preferNoReasoning) effortCache.set(key, effort);
                    return prepared;
                } catch (err) {
                    lastErr = err;
                }
            }
        }
        throw lastErr ?? new Error('prepare-failed');
    };

    const tryPrepareCandidates = async (llm, candidates, maxTokens, signal, { preferNoReasoning = false } = {}) => {
        for (const candidate of candidates) {
            if (signal?.aborted) return null;
            try {
                if (typeof llm.prepareCall === 'function') {
                    const prepared = await prepareWithLowLatency(llm, candidate, maxTokens, signal, preferNoReasoning);
                    if (prepared) return { prepared, selected: candidate };
                    continue;
                }
                return {
                    prepared: {
                        config: {
                            provider: candidate.provider,
                            model: candidate.model,
                            maxTokens,
                            ...(preferNoReasoning ? { reasoningEffort: 'off' } : {}),
                        },
                        stream: req => llm.stream(req),
                    },
                    selected: candidate,
                };
            } catch { /* try next candidate */ }
        }
        return null;
    };

    const warmup = async ({ agent, member, allowGlobalMemory = false, provider, signal } = {}) => {
        const tasks = [ttsRegistry.warmup?.(provider)];
        if (agent) {
            tasks.push(collectAgentMemoryContext(memory, agent, '', { allowGlobal: allowGlobalMemory === true, warmup: true, signal }));
        }
        const llm = resolveLlm();
        if (llm && typeof llm.prepareCall === 'function') {
            const { candidates } = collectFastLlmCandidates(readDefaultModel, member?.model);
            if (candidates.length > 0) {
                tasks.push(tryPrepareCandidates(llm, candidates, 600, signal, { preferNoReasoning: true }));
            }
        }
        await Promise.allSettled(tasks);
        return { ok: true };
    };

    const streamVoiceTurn = async function* ({ agent, member, text, history, ticketContext, allowGlobalMemory = false, canDispatchSession = false, activeTaskSummary = '', ttsProvider, signal }) {
        const utterance = typeof text === 'string' ? text.trim().slice(0, 2000) : '';
        if (!utterance) throw makeVoiceError('invalid-text', '语音输入内容不能为空。', 400);
        const llm = resolveLlm();
        if (!llm || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
            throw makeVoiceError('no-llm', '当前宿主未提供可用的对话模型服务。', 503);
        }
        void ttsRegistry.warmup?.(ttsProvider);
        const { candidates: fastCandidates, seen, push } = collectFastLlmCandidates(readDefaultModel, member?.model);
        const [memoryContext, fastInit] = await Promise.all([
            collectAgentMemoryContext(memory, agent, utterance, { allowGlobal: allowGlobalMemory === true, signal }),
            tryPrepareCandidates(llm, fastCandidates, 600, signal, { preferNoReasoning: true }),
        ]);
        if (signal?.aborted) return;
        let init = fastInit;
        if (!init) {
            const catalogCandidates = await collectCatalogLlmCandidates(llm, seen, push, signal);
            if (signal?.aborted) return;
            if (fastCandidates.length === 0 && catalogCandidates.length === 0) {
                throw makeVoiceError('no-model', '未找到可用于语音对话的模型配置。', 503);
            }
            init = await tryPrepareCandidates(llm, catalogCandidates, 600, signal, { preferNoReasoning: true });
        }
        if (!init) throw makeVoiceError('no-model', '模型初始化失败，请检查当前模型配置。', 503);
        const { prepared, selected } = init;
        const system = buildVoiceSystemPrompt({ agent, member, memoryContext, ticketContext, canDispatchSession, activeTaskSummary });
        const prior = normalizeHistory(history, selected);
        const messages = [
            ...prior,
            { id: `voice-user-${prior.length + 1}`, role: 'user', content: [{ type: 'text', text: utterance }] },
        ];

        const splitter = createSentenceSplitter({ minChars: 7, maxChars: 120, fastFirstClause: true, firstClauseMinChars: 12, firstSentenceMinChars: 6 });
        let rawFullText = '';
        let spokenAccum = '';
        let pendingStreamBuf = '';
        let dispatchTask = null;
        let sentenceIndex = 0;

        const emitSafeSpoken = function* (textPiece) {
            if (!textPiece) return;
            spokenAccum += textPiece;
            yield { type: 'delta', text: textPiece };
            for (const sentence of splitter.push(textPiece)) {
                yield { type: 'sentence', index: sentenceIndex++, text: sentence };
            }
        };

        const drainPendingBuf = function* (isFinal) {
            while (pendingStreamBuf.length > 0) {
                const complete = DISPATCH_COMPLETE_RE.exec(pendingStreamBuf);
                if (complete) {
                    const before = pendingStreamBuf.slice(0, complete.index);
                    const extracted = (complete[1] ?? complete[2] ?? '').trim().slice(0, 1200);
                    if (extracted && !dispatchTask) dispatchTask = extracted;
                    pendingStreamBuf = pendingStreamBuf.slice(complete.index + complete[0].length);
                    yield* emitSafeSpoken(before);
                    continue;
                }
                if (isFinal) {
                    const { spokenRaw, dispatchTask: tailTask } = extractVoiceDispatch(pendingStreamBuf);
                    if (tailTask && !dispatchTask) dispatchTask = tailTask;
                    pendingStreamBuf = '';
                    if (spokenRaw) yield* emitSafeSpoken(spokenRaw);
                    break;
                }
                const holdAt = findPossibleDispatchStart(pendingStreamBuf);
                if (holdAt === -1) {
                    const safe = pendingStreamBuf;
                    pendingStreamBuf = '';
                    yield* emitSafeSpoken(safe);
                    break;
                }
                if (holdAt > 0) {
                    const safe = pendingStreamBuf.slice(0, holdAt);
                    pendingStreamBuf = pendingStreamBuf.slice(holdAt);
                    yield* emitSafeSpoken(safe);
                }
                break;
            }
        };

        if (typeof prepared.stream === 'function') {
            for await (const chunk of prepared.stream({
                ...prepared.config,
                system,
                signal,
                tools: [],
                messages,
            })) {
                if (signal?.aborted) return;
                if (!chunk || typeof chunk !== 'object') continue;
                if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
                    rawFullText += chunk.text;
                    pendingStreamBuf += chunk.text;
                    yield* drainPendingBuf(false);
                } else if (chunk.type === 'finish') {
                    if (chunk.reason?.kind === 'error' && !rawFullText.trim()) {
                        throw makeVoiceError('model-error', chunk.reason?.failure?.message || '模型返回异常。', 502);
                    }
                    break;
                }
            }
        } else if (typeof prepared.text === 'string') {
            rawFullText = prepared.text;
            pendingStreamBuf = prepared.text;
        }
        if (signal?.aborted) return;
        yield* drainPendingBuf(true);
        for (const sentence of splitter.flush()) {
            yield { type: 'sentence', index: sentenceIndex++, text: sentence };
        }
        if (canDispatchSession && dispatchTask) {
            yield { type: 'dispatch', task: dispatchTask };
        }
        const cleanFinalText = spokenAccum.trim();
        yield {
            type: 'done',
            text: cleanFinalText,
            spokenText: stripForSpeech(cleanFinalText),
            ...(canDispatchSession && dispatchTask ? { dispatchedTask: dispatchTask } : {}),
            model: `${selected.provider}/${selected.model}`,
        };
    };

    const distillExecutionReport = async function* ({ agent, member, task = '', rawResult = '', failed = false, signal }) {
        const name = member?.name || agent?.name || '智能体';
        const brief = typeof member?.brief === 'string' ? member.brief.trim().slice(0, 500) : '';
        const cleanedRaw = String(rawResult ?? '').trim();
        const splitter = createSentenceSplitter({ minChars: 7, maxChars: 120, fastFirstClause: true, firstClauseMinChars: 12, firstSentenceMinChars: 6 });
        let sentenceIndex = 0;
        let fullSpoken = '';

        if (!cleanedRaw) {
            const fallbackMsg = failed
                ? '启禀用户，刚才交代的后台核查执行遇到异常，未能拿到有效输出，请您在单聊会话查看详情。'
                : '刚才交代的后台任务已经执行完毕。';
            yield { type: 'sentence', index: 0, text: fallbackMsg };
            yield { type: 'done', text: fallbackMsg };
            return;
        }

        const llm = resolveLlm();
        let usedLlm = false;
        if (llm && (typeof llm.prepareCall === 'function' || typeof llm.stream === 'function')) {
            try {
                const { candidates } = collectFastLlmCandidates(readDefaultModel, member?.model);
                const init = await tryPrepareCandidates(llm, candidates, 320, signal, { preferNoReasoning: true });
                if (init && !signal?.aborted) {
                    const sys = [
                        `你现在正在与用户通电话，你的身份是「${name}」。`,
                        brief ? `【角色语气参考】\n${brief}` : '',
                        '你的驻机主会话刚刚完成了后台核查/执行任务，请把下方【后台真实执行结果】精炼成 1~3 句自然、干脆的电话口语主动向用户复命：',
                        '1. 直接报出核心结论（例如是否安装、具体版本号、是否有更新、执行结果），绝不编造；',
                        '2. 严禁输出 Markdown 符号、代码块、文件路径长串或列表序号；保持角色口吻。',
                    ].filter(Boolean).join('\n\n');
                    const userMsg = `【交代的任务】\n${String(task).slice(0, 300)}\n\n【后台真实执行结果】\n${cleanedRaw.slice(0, 3000)}`;
                    if (typeof init.prepared.stream === 'function') {
                        for await (const chunk of init.prepared.stream({
                            ...init.prepared.config,
                            system: sys,
                            signal,
                            tools: [],
                            messages: [{ id: 'voice-cb-1', role: 'user', content: [{ type: 'text', text: userMsg }] }],
                        })) {
                            if (signal?.aborted) return;
                            if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
                                fullSpoken += chunk.text;
                                for (const s of splitter.push(chunk.text)) {
                                    yield { type: 'sentence', index: sentenceIndex++, text: s };
                                }
                            } else if (chunk?.type === 'finish') {
                                break;
                            }
                        }
                        usedLlm = Boolean(fullSpoken.trim());
                    } else if (typeof init.prepared.text === 'string' && init.prepared.text.trim()) {
                        fullSpoken = init.prepared.text.trim();
                        for (const s of splitter.push(fullSpoken)) {
                            yield { type: 'sentence', index: sentenceIndex++, text: s };
                        }
                        usedLlm = true;
                    }
                }
            } catch { /* fallback below */ }
        }

        if (!usedLlm) {
            fullSpoken = stripForSpeech(cleanedRaw).slice(0, 220);
            for (const s of splitter.push(fullSpoken)) {
                yield { type: 'sentence', index: sentenceIndex++, text: s };
            }
        }
        for (const s of splitter.flush()) {
            yield { type: 'sentence', index: sentenceIndex++, text: s };
        }
        yield { type: 'done', text: stripForSpeech(fullSpoken) };
    };

    const summarizeCall = async ({ agent, member, transcript = [], notes = '', ticketTitle = '', signal }) => {
        const cleanTranscript = Array.isArray(transcript)
            ? transcript.slice(-120).map(item => ({
                speaker: String(item?.speaker || '').trim().slice(0, 80),
                text: String(item?.text || '').trim().slice(0, 1200),
            })).filter(item => item.text)
            : [];
        const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 3000) : '';
        const agentName = member?.name || agent?.name || '智能体';
        if (cleanTranscript.length === 0 && !cleanNotes) return { ok: true, summary: '', source: 'empty' };

        const llm = resolveLlm();
        if (llm && typeof llm.prepareCall === 'function') {
            const totalSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
            try {
                const { candidates: fastCandidates, seen, push } = collectFastLlmCandidates(readDefaultModel, member?.model);
                const transcriptBlock = cleanTranscript.map(item => `${item.speaker || agentName}：${item.text}`).join('\n');
                const userPrompt = [
                    `请将以下与「${agentName}」的语音通话整理为简洁清晰的结构化纪要（不超过 800 字），按「核心结论 / 待办事项 / 需同步指导要点」分点输出，不要编造未提及的内容。`,
                    ticketTitle ? `关联工单：${ticketTitle}` : '',
                    cleanNotes ? `通话笔记：\n${cleanNotes}` : '',
                    transcriptBlock ? `通话记录：\n${transcriptBlock.slice(0, 8000)}` : '',
                ].filter(Boolean).join('\n\n');

                const trySummarize = async list => {
                    for (const candidate of list) {
                        if (totalSignal.aborted) return null;
                        try {
                            const prepared = await llm.prepareCall({
                                provider: candidate.provider,
                                model: candidate.model,
                                maxTokens: 1536,
                            }, totalSignal);
                            let summary = '';
                            if (typeof prepared.stream === 'function') {
                                for await (const chunk of prepared.stream({
                                    ...prepared.config,
                                    signal: totalSignal,
                                    tools: [],
                                    messages: [{ id: 'voice-summary-1', role: 'user', content: [{ type: 'text', text: userPrompt }] }],
                                })) {
                                    if (totalSignal.aborted) break;
                                    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') summary += chunk.text;
                                    if (chunk?.type === 'finish') break;
                                }
                            } else if (typeof prepared.text === 'string') {
                                summary = prepared.text;
                            }
                            if (summary.trim()) return { ok: true, summary: summary.trim().slice(0, 3000), source: 'llm' };
                        } catch { /* try next candidate */ }
                    }
                    return null;
                };
                const fastResult = await trySummarize(fastCandidates);
                if (fastResult) return fastResult;
                if (!totalSignal.aborted) {
                    const catalogCandidates = await collectCatalogLlmCandidates(llm, seen, push, totalSignal);
                    const catalogResult = await trySummarize(catalogCandidates);
                    if (catalogResult) return catalogResult;
                }
            } catch { /* fallback below */ }
        }
        return { ok: true, summary: fallbackCallSummary(agentName, cleanTranscript, cleanNotes), source: 'fallback' };
    };

    const resolveVoiceParams = (agent, overrides = {}) => {
        const saved = configStore.getAgentProfile(agent) ?? {};
        const provider = (typeof overrides.provider === 'string' && overrides.provider.trim()) ? overrides.provider.trim() : (saved.provider || ttsRegistry.defaultProviderId);
        const sameProvider = !saved.provider || saved.provider === provider;
        const voice = (typeof overrides.voice === 'string' && overrides.voice.trim())
            ? overrides.voice.trim()
            : (sameProvider ? saved.voice : undefined);
        const rate = overrides.rate !== undefined && overrides.rate !== null && overrides.rate !== ''
            ? overrides.rate
            : saved.rate;
        const pitch = overrides.pitch !== undefined && overrides.pitch !== null && overrides.pitch !== ''
            ? overrides.pitch
            : saved.pitch;
        return { provider, voice, rate, pitch };
    };

    return {
        capabilities() {
            const ttsProviders = ttsRegistry.list();
            const pub = configStore.getPublicConfig();
            return {
                ok: true,
                warmupSupported: true,
                voiceEventsSupported: true,
                stt: getSttCapabilities(),
                tts: {
                    defaultProvider: ttsRegistry.defaultProviderId,
                    defaultVoice: EDGE_DEFAULT_VOICE,
                    providers: ttsProviders,
                },
                agentProfiles: pub.agentProfiles,
                customTts: pub.customTts,
                llmAvailable: Boolean(resolveLlm() && (typeof resolveLlm().prepareCall === 'function' || typeof resolveLlm().stream === 'function')),
            };
        },
        getConfig: () => configStore.getPublicConfig(),
        getAgentProfile: (agent) => configStore.getAgentProfile(agent),
        setAgentProfile: (agentId, patch) => configStore.setAgentProfile(agentId, patch),
        setCustomConfig: (patch) => configStore.setCustomConfig(patch),
        resolveVoiceParams,
        prepareStt,
        warmup,
        warmupTts: (provider) => ttsRegistry.warmup?.(provider) ?? Promise.resolve(),
        transcribe,
        streamVoiceTurn,
        distillExecutionReport,
        synthesizeTts: (params) => ttsRegistry.synthesize(params),
        summarizeCall,
        ttsRegistry,
    };
}
