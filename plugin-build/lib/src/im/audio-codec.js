import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const WECHAT_SILK_SAMPLE_RATE = 24_000;

const FFMPEG_CANDIDATES = [
    process.env.FFMPEG_PATH,
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    'ffmpeg',
].filter(Boolean);

let cachedFfmpeg = undefined;

export function findFfmpeg() {
    if (cachedFfmpeg !== undefined) return cachedFfmpeg;
    for (const candidate of FFMPEG_CANDIDATES) {
        if (candidate === 'ffmpeg') {
            cachedFfmpeg = 'ffmpeg';
            return cachedFfmpeg;
        }
        if (existsSync(candidate)) {
            cachedFfmpeg = candidate;
            return cachedFfmpeg;
        }
    }
    cachedFfmpeg = null;
    return null;
}

function runFfmpeg(bin, args, timeoutMs = 20_000) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) {
                reject(Object.assign(new Error(stderr || err.message), { cause: err }));
                return;
            }
            resolve({ stdout, stderr });
        });
    });
}

export function isSilkBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 10) return false;
    return buf.subarray(0, 9).toString('ascii') === '#!SILK_V3'
        || buf.subarray(1, 10).toString('ascii') === '#!SILK_V3';
}

const OPUS_RAW_V1_MAGIC = '#!OPUS_RAW_V1';
const OPUS_RAW_SAMPLE_RATES = [8000, 12000, 16000, 24000, 48000];
let oggCrcTable = null;

function computeOggCrc32(buf) {
    if (!oggCrcTable) {
        oggCrcTable = new Uint32Array(256);
        for (let i = 0; i < 256; i += 1) {
            let r = i << 24;
            for (let j = 0; j < 8; j += 1) {
                r = (r & 0x80000000) ? (((r << 1) ^ 0x04c11db7) >>> 0) : ((r << 1) >>> 0);
            }
            oggCrcTable[i] = r >>> 0;
        }
    }
    let crc = 0;
    for (let i = 0; i < buf.length; i += 1) {
        crc = (((crc << 8) >>> 0) ^ oggCrcTable[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
    }
    return crc >>> 0;
}

function makeOggPage({ headerType = 0, granulePos = 0n, serial = 0x4d53484c, seq = 0, packets = [] }) {
    const lacing = [];
    let payloadSize = 0;
    for (const pkt of packets) {
        payloadSize += pkt.length;
        let rem = pkt.length;
        while (rem >= 255) {
            lacing.push(255);
            rem -= 255;
        }
        lacing.push(rem);
    }
    const page = Buffer.alloc(27 + lacing.length + payloadSize);
    page.write('OggS', 0, 'ascii');
    page[4] = 0; // version
    page[5] = headerType;
    page.writeBigUInt64LE(BigInt.asUintN(64, granulePos), 6);
    page.writeUInt32LE(serial >>> 0, 14);
    page.writeUInt32LE(seq >>> 0, 18);
    page.writeUInt32LE(0, 22); // CRC placeholder
    page[26] = lacing.length;
    for (let i = 0; i < lacing.length; i += 1) page[27 + i] = lacing[i];
    let off = 27 + lacing.length;
    for (const pkt of packets) {
        pkt.copy(page, off);
        off += pkt.length;
    }
    page.writeUInt32LE(computeOggCrc32(page), 22);
    return page;
}

export function isOpusRawV1Buffer(buf) {
    return Buffer.isBuffer(buf) && buf.length > 18 && buf.subarray(0, 13).toString('ascii') === OPUS_RAW_V1_MAGIC;
}

/**
 * Repackage WeChat 8.0.80+ iLink inbound `#!OPUS_RAW_V1` (encode_type=7) length-prefixed
 * raw Opus frames into a standard RFC 7845 Ogg Opus stream so ffmpeg / libopus can decode it.
 */
export function opusRawV1ToOgg(buf) {
    if (!isOpusRawV1Buffer(buf)) return null;
    const rateIdx = buf[13];
    const sampleRate = OPUS_RAW_SAMPLE_RATES[rateIdx] || 16000;
    const channels = Math.max(1, Math.min(2, buf[14] || 1));

    const packets = [];
    let offset = 16;
    while (offset + 2 <= buf.length) {
        const len = buf.readUInt16LE(offset);
        offset += 2;
        if (len === 0) continue; // lost-packet marker
        if (offset + len > buf.length) break;
        packets.push(buf.subarray(offset, offset + len));
        offset += len;
    }
    if (packets.length === 0) return null;

    const opusHead = Buffer.alloc(19);
    opusHead.write('OpusHead', 0, 'ascii');
    opusHead[8] = 1; // version
    opusHead[9] = channels;
    opusHead.writeUInt16LE(312, 10); // pre-skip (6.5ms @ 48kHz)
    opusHead.writeUInt32LE(sampleRate, 12);
    opusHead.writeInt16LE(0, 16); // output gain
    opusHead[18] = 0; // channel mapping family

    const vendor = Buffer.from('dsh-marshal', 'utf8');
    const opusTags = Buffer.alloc(8 + 4 + vendor.length + 4);
    opusTags.write('OpusTags', 0, 'ascii');
    opusTags.writeUInt32LE(vendor.length, 8);
    vendor.copy(opusTags, 12);
    opusTags.writeUInt32LE(0, 12 + vendor.length);

    const pages = [
        makeOggPage({ headerType: 0x02, granulePos: 0n, seq: 0, packets: [opusHead] }),
        makeOggPage({ headerType: 0x00, granulePos: 0n, seq: 1, packets: [opusTags] }),
    ];

    let granule = 312n;
    let seq = 2;
    const batchSize = 25; // ~500ms per Ogg page (well under 255 lacing segments)
    for (let i = 0; i < packets.length; i += batchSize) {
        const slice = packets.slice(i, i + batchSize);
        // 20ms per Opus voice packet -> 960 samples @ 48kHz Ogg Opus granule clock
        granule += BigInt(slice.length * 960);
        const isLast = i + batchSize >= packets.length;
        pages.push(makeOggPage({
            headerType: isLast ? 0x04 : 0x00,
            granulePos: granule,
            seq: seq++,
            packets: slice,
        }));
    }
    return Buffer.concat(pages);
}

export function pcm16ToWav(pcmBytes, sampleRate = 16_000, channels = 1) {
    const byteRate = sampleRate * channels * 2;
    const blockAlign = channels * 2;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + pcmBytes.length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(16, 34); // 16-bit
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(pcmBytes.length, 40);
    return Buffer.concat([header, pcmBytes]);
}

export function parseWavPcm16(wavBytes) {
    if (!Buffer.isBuffer(wavBytes) || wavBytes.length <= 44) return null;
    if (wavBytes.subarray(0, 4).toString('ascii') !== 'RIFF' || wavBytes.subarray(8, 12).toString('ascii') !== 'WAVE') {
        return null;
    }
    let offset = 12;
    let audioFormat = 0;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataChunk = null;
    while (offset + 8 <= wavBytes.length) {
        const id = wavBytes.subarray(offset, offset + 4).toString('ascii');
        const size = wavBytes.readUInt32LE(offset + 4);
        const bodyStart = offset + 8;
        const bodyEnd = Math.min(wavBytes.length, bodyStart + size);
        if (id === 'fmt ' && size >= 16) {
            audioFormat = wavBytes.readUInt16LE(bodyStart);
            channels = wavBytes.readUInt16LE(bodyStart + 2);
            sampleRate = wavBytes.readUInt32LE(bodyStart + 4);
            bitsPerSample = wavBytes.readUInt16LE(bodyStart + 14);
        } else if (id === 'data') {
            dataChunk = wavBytes.subarray(bodyStart, bodyEnd);
            break;
        }
        offset = bodyStart + size + (size % 2);
    }
    if (audioFormat !== 1 || bitsPerSample !== 16 || !channels || !sampleRate || !dataChunk || dataChunk.length < 2) {
        return null;
    }
    // Downmix multi-channel PCM16 to mono if needed
    let mono = dataChunk;
    if (channels > 1) {
        const frameCount = Math.floor(dataChunk.length / (2 * channels));
        mono = Buffer.alloc(frameCount * 2);
        for (let i = 0; i < frameCount; i += 1) {
            let acc = 0;
            for (let c = 0; c < channels; c += 1) {
                acc += dataChunk.readInt16LE((i * channels + c) * 2);
            }
            mono.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(acc / channels))), i * 2);
        }
    }
    return { pcm: mono, sampleRate };
}

export function resamplePcm16Mono(pcmBytes, fromRate, toRate) {
    if (!Buffer.isBuffer(pcmBytes) || pcmBytes.length < 2) return Buffer.alloc(0);
    if (fromRate === toRate) return pcmBytes;
    const inSamples = Math.floor(pcmBytes.length / 2);
    const outSamples = Math.max(1, Math.round((inSamples * toRate) / fromRate));
    const out = Buffer.alloc(outSamples * 2);
    const ratio = fromRate / toRate;
    for (let i = 0; i < outSamples; i += 1) {
        const srcPos = i * ratio;
        const idx0 = Math.min(inSamples - 1, Math.floor(srcPos));
        const idx1 = Math.min(inSamples - 1, idx0 + 1);
        const frac = srcPos - idx0;
        const s0 = pcmBytes.readInt16LE(idx0 * 2);
        const s1 = pcmBytes.readInt16LE(idx1 * 2);
        const val = Math.round(s0 + (s1 - s0) * frac);
        out.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
    }
    return out;
}

/**
 * Parse exact Opus duration (in milliseconds) from Ogg container pages.
 * Opus granule positions always count at 48,000 Hz regardless of input sample rate.
 */
export function parseOggOpusDurationMs(oggBytes) {
    if (!Buffer.isBuffer(oggBytes) || oggBytes.length < 28) return 0;
    let maxGranule = 0n;
    let offset = 0;
    while (offset + 27 <= oggBytes.length) {
        if (
            oggBytes[offset] === 0x4f && // 'O'
            oggBytes[offset + 1] === 0x67 && // 'g'
            oggBytes[offset + 2] === 0x67 && // 'g'
            oggBytes[offset + 3] === 0x53 // 'S'
        ) {
            const granule = oggBytes.readBigInt64LE(offset + 6);
            if (granule > maxGranule) maxGranule = granule;
            const segments = oggBytes[offset + 26];
            if (offset + 27 + segments > oggBytes.length) break;
            let bodyLen = 0;
            for (let i = 0; i < segments; i += 1) {
                bodyLen += oggBytes[offset + 27 + i];
            }
            offset += 27 + segments + bodyLen;
        } else {
            offset += 1;
        }
    }
    if (maxGranule <= 0n) return 0;
    const samples = maxGranule > 312n ? Number(maxGranule - 312n) : Number(maxGranule);
    return Math.max(200, Math.round((samples / 48_000) * 1000));
}

export function parseFfmpegStderrDurationMs(stderrText) {
    const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(stderrText || ''));
    if (!match) return 0;
    const hours = Number(match[1]);
    const mins = Number(match[2]);
    const secs = Number(match[3]);
    return Math.max(200, Math.round((hours * 3600 + mins * 60 + secs) * 1000));
}

export function extFromMime(mime = '', fallback = '.bin') {
    const m = String(mime).toLowerCase();
    if (m.includes('silk')) return '.silk';
    if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
    if (m.includes('wav')) return '.wav';
    if (m.includes('opus') || m.includes('ogg')) return '.opus';
    if (m.includes('webm')) return '.webm';
    if (m.includes('aiff')) return '.aiff';
    if (m.includes('amr')) return '.amr';
    if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return '.m4a';
    return fallback;
}

/**
 * Convert inbound voice/audio bytes (WeChat SILK v3, Opus, Ogg, WebM, MP3, AMR, M4A, WAV)
 * to 16kHz mono PCM WAV for SenseVoice STT.
 */
export async function transcodeToWav16k(inputBytes, extHint = '.opus') {
    if (!Buffer.isBuffer(inputBytes) || inputBytes.length === 0) return null;

    // 1. WeChat native SILK v3 -> silk-wasm decode -> 16kHz PCM16 WAV
    if (isSilkBuffer(inputBytes) || String(extHint).toLowerCase().endsWith('silk')) {
        try {
            const { decode } = await import('silk-wasm');
            const decoded = await decode(inputBytes, WECHAT_SILK_SAMPLE_RATE);
            const pcm24k = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
            const pcm16k = resamplePcm16Mono(pcm24k, WECHAT_SILK_SAMPLE_RATE, 16_000);
            return { wav: pcm16ToWav(pcm16k, 16_000, 1), durationMs: decoded.duration || 0 };
        } catch {
            // fall through to ffmpeg attempt if not valid silk
        }
    }

    // 2. Already RIFF WAVE: ensure 16kHz mono PCM16
    const parsedWav = parseWavPcm16(inputBytes);
    if (parsedWav) {
        if (parsedWav.sampleRate === 16_000) return { wav: pcm16ToWav(parsedWav.pcm, 16_000, 1) };
        const resampled = resamplePcm16Mono(parsedWav.pcm, parsedWav.sampleRate, 16_000);
        return { wav: pcm16ToWav(resampled, 16_000, 1) };
    }
    if (inputBytes.length > 44 && inputBytes.subarray(0, 4).toString('ascii') === 'RIFF' && inputBytes.subarray(8, 12).toString('ascii') === 'WAVE') {
        return { wav: inputBytes };
    }

    // 3. WeChat 8.0.80+ #!OPUS_RAW_V1 (encode_type=7) -> wrap into RFC 7845 Ogg Opus first
    let containerBytes = inputBytes;
    let effectiveExt = extHint;
    if (isOpusRawV1Buffer(inputBytes)) {
        const wrappedOgg = opusRawV1ToOgg(inputBytes);
        if (wrappedOgg) {
            containerBytes = wrappedOgg;
            effectiveExt = '.opus';
        }
    }

    // 4. Generic container decode via ffmpeg (Opus/WebM/M4A/MP3/AMR)
    const bin = findFfmpeg();
    if (!bin) return null;
    const dir = mkdtempSync(join(tmpdir(), 'marshal-im-stt-'));
    const safeExt = effectiveExt.startsWith('.') ? effectiveExt : '.' + effectiveExt;
    const inPath = join(dir, 'in' + safeExt);
    const outPath = join(dir, 'out.wav');
    try {
        writeFileSync(inPath, containerBytes);
        await runFfmpeg(bin, ['-y', '-i', inPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outPath]);
        if (!existsSync(outPath)) return null;
        return { wav: readFileSync(outPath) };
    } catch {
        return null;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Convert outbound synthesized TTS audio (MP3 / WAV / AIFF / Opus) into WeChat-native
 * 24kHz SILK v3 (`\x02#!SILK_V3`, encode_type = 6) with exact millisecond duration.
 */
export async function transcodeToSilk(inputBytes, inputMime = 'audio/mpeg', sampleRate = WECHAT_SILK_SAMPLE_RATE) {
    if (!Buffer.isBuffer(inputBytes) || inputBytes.length === 0) return null;

    try {
        const silkMod = await import('silk-wasm');
        if (isSilkBuffer(inputBytes)) {
            const dur = typeof silkMod.getDuration === 'function' ? silkMod.getDuration(inputBytes) : 2000;
            return {
                silk: inputBytes,
                durationMs: Math.max(1000, Math.round(dur || 2000)),
                sampleRate,
                bitsPerSample: 16,
            };
        }

        let pcm = null;
        // Fast in-memory path if input is already PCM16 WAV
        const parsedWav = parseWavPcm16(inputBytes);
        if (parsedWav) {
            pcm = resamplePcm16Mono(parsedWav.pcm, parsedWav.sampleRate, sampleRate);
        } else {
            const bin = findFfmpeg();
            if (!bin) return null;
            const dir = mkdtempSync(join(tmpdir(), 'marshal-im-silk-'));
            const inPath = join(dir, 'in' + extFromMime(inputMime, '.mp3'));
            const outPath = join(dir, 'out.pcm');
            try {
                writeFileSync(inPath, inputBytes);
                await runFfmpeg(bin, [
                    '-y', '-i', inPath, '-vn',
                    '-ac', '1',
                    '-ar', String(sampleRate),
                    '-f', 's16le',
                    '-acodec', 'pcm_s16le',
                    outPath,
                ]);
                if (existsSync(outPath)) pcm = readFileSync(outPath);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        }

        if (!pcm || pcm.length < 2) return null;
        const encoded = await silkMod.encode(pcm, sampleRate);
        const silk = Buffer.from(encoded.data.buffer, encoded.data.byteOffset, encoded.data.byteLength);
        if (!silk.length) return null;
        const computedMs = Math.round((pcm.length / 2 / sampleRate) * 1000);
        const durationMs = Math.max(1000, Math.round(encoded.duration || computedMs || 1000));
        return {
            silk,
            durationMs,
            sampleRate,
            bitsPerSample: 16,
        };
    } catch {
        return null;
    }
}

/**
 * Convert outbound synthesized TTS audio (MP3 / WAV / AIFF) into Feishu-native OGG/Opus voice bubble format.
 */
export async function transcodeToOpus(inputBytes, inputMime = 'audio/mpeg') {
    if (!Buffer.isBuffer(inputBytes) || inputBytes.length === 0) return null;
    if (inputBytes.length > 28 && inputBytes.subarray(0, 4).toString('ascii') === 'OggS') {
        return { opus: inputBytes, durationMs: parseOggOpusDurationMs(inputBytes) || 2000 };
    }
    const bin = findFfmpeg();
    if (!bin) return null;
    const dir = mkdtempSync(join(tmpdir(), 'marshal-im-opus-'));
    const inPath = join(dir, 'in' + extFromMime(inputMime, '.mp3'));
    const outPath = join(dir, 'out.opus');
    try {
        writeFileSync(inPath, inputBytes);
        const { stderr } = await runFfmpeg(bin, [
            '-y', '-i', inPath, '-vn',
            '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on',
            '-ac', '1', '-ar', '24000',
            outPath,
        ]);
        if (!existsSync(outPath)) return null;
        const opus = readFileSync(outPath);
        const durationMs = parseOggOpusDurationMs(opus) || parseFfmpegStderrDurationMs(stderr) || 2000;
        return { opus, durationMs };
    } catch {
        return null;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Convert outbound synthesized TTS audio into MP3 when needed for fallback file delivery.
 */
export async function transcodeToMp3(inputBytes, inputMime = 'audio/mpeg') {
    if (!Buffer.isBuffer(inputBytes) || inputBytes.length === 0) return null;
    if (String(inputMime).toLowerCase().includes('mpeg') || String(inputMime).toLowerCase().includes('mp3')) {
        return { mp3: inputBytes };
    }
    const bin = findFfmpeg();
    if (!bin) return null;
    const dir = mkdtempSync(join(tmpdir(), 'marshal-im-mp3-'));
    const inPath = join(dir, 'in' + extFromMime(inputMime, '.wav'));
    const outPath = join(dir, 'out.mp3');
    try {
        writeFileSync(inPath, inputBytes);
        await runFfmpeg(bin, ['-y', '-i', inPath, '-vn', '-ac', '1', '-ar', '24000', '-b:a', '48k', outPath]);
        if (!existsSync(outPath)) return null;
        return { mp3: readFileSync(outPath) };
    } catch {
        return null;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
