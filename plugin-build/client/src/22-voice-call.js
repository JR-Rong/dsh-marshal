    const mvVoiceIdle = Object.freeze({ status: 'idle' });
    const mvVoiceLabels = { connecting: '正在连接', active: '通话中', ending: '正在结束', summary: '语音纪要' };
    const mvVoicePhaseLabels = {
      listening: '聆听中',
      transcribing: '识别中',
      thinking: '思考中',
      speaking: '说话中',
      ptt: '按住说话',
      notes: '本地笔记模式',
    };
    const mvVoiceNow = () => performance.now();

    /** Prepend a sub-audible warm-up cushion (default 240ms) so macOS CoreAudio / Bluetooth / AEC never clips the first syllable. */
    function mvPrependLeadInBuffer(ctx, srcBuffer, leadSec = 0.24) {
      if (!ctx || !srcBuffer || typeof ctx.createBuffer !== 'function' || !(leadSec > 0)) return srcBuffer;
      try {
        const channels = Math.max(1, srcBuffer.numberOfChannels || 1);
        const rate = srcBuffer.sampleRate || ctx.sampleRate || 24000;
        const leadFrames = Math.max(1, Math.round(rate * leadSec));
        const totalFrames = leadFrames + srcBuffer.length;
        const padded = ctx.createBuffer(channels, totalFrames, rate);
        for (let ch = 0; ch < channels; ch += 1) {
          const dst = padded.getChannelData(ch);
          for (let i = 0; i < leadFrames; i += 1) {
            dst[i] = 0.00014 * Math.sin((2 * Math.PI * 30 * i) / rate);
          }
          dst.set(srcBuffer.getChannelData(ch), leadFrames);
        }
        return padded;
      } catch {
        return srcBuffer;
      }
    }

    function mvStripTrailingPunct(raw) {
      return String(raw || '').trim().replace(/[。，、！？；：,.!?;:…~～\s]+$/g, '').trim();
    }

    /** Detect mid-sentence pause fragments (e.g. '我让你查的是。', '帮我查一下本地的') so VAD waits to merge the rest of the sentence. */
    function mvIsIncompleteUtterance(raw) {
      const clean = mvStripTrailingPunct(raw);
      if (!clean) return false;
      if (/^(?:好|好的|行|可以|是的|对|对的|没错|嗯|明白|收到|不用|算了|没有|装了|有的|在吗|你好|喂|继续|停|停下|打住|谢谢)$/u.test(clean)) {
        return false;
      }
      if (/(?:的是|查的是|说的是|指的是|问的是|看的是|找的是|叫做|名叫|本地的|本机的|关于|对于|但是|不过|因为|所以|如果|要是|还有|以及|或者|[的地得着把被给向往跟和与])$/u.test(clean)) {
        return true;
      }
      if (clean.length <= 8 && /^(?:我?(?:想|要|准备|打算)?(?:问|查|看|找|说)(?:一下|看看)?|(?:帮我|请你|麻烦)?(?:看看|查查|查一下|看一下|找一下|搜一下)|那个|这个|就是(?:说)?|比如(?:说)?)$/u.test(clean)) {
        return true;
      }
      return false;
    }

    function mvBase64ToBlob(b64, mime = 'audio/mpeg') {
      try {
        const bin = globalThis.atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new globalThis.Blob([bytes], { type: mime });
      } catch {
        return null;
      }
    }

    function mvBytesToBase64(bytes) {
      let binary = '';
      const step = 0x8000;
      for (let i = 0; i < bytes.length; i += step) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
      }
      return btoa(binary);
    }

    /** Downsample Float32 mono PCM chunks to 16kHz 16-bit PCM WAV bytes. */
    function mvEncodePcm16Wav(chunks, inputSampleRate = 16000, targetRate = 16000) {
      let total = 0;
      for (const chunk of chunks) total += chunk.length;
      if (total === 0) return new Uint8Array(0);
      const merged = new Float32Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      let samples = merged;
      if (inputSampleRate > 0 && inputSampleRate !== targetRate) {
        const ratio = inputSampleRate / targetRate;
        const outLen = Math.max(1, Math.round(merged.length / ratio));
        samples = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const pos = i * ratio;
          const idx = Math.floor(pos);
          const frac = pos - idx;
          const a = merged[idx] ?? 0;
          const b = merged[Math.min(idx + 1, merged.length - 1)] ?? a;
          samples[i] = a + (b - a) * frac;
        }
      }
      const dataSize = samples.length * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);
      const writeAscii = (at, str) => { for (let i = 0; i < str.length; i++) view.setUint8(at + i, str.charCodeAt(i)); };
      writeAscii(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeAscii(8, 'WAVE');
      writeAscii(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, targetRate, true);
      view.setUint32(28, targetRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeAscii(36, 'data');
      view.setUint32(40, dataSize, true);
      let pos = 44;
      for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(pos, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
        pos += 2;
      }
      return new Uint8Array(buffer);
    }

    async function mvVoiceAuthFetch(path, body, signal, fetchImpl = fetch) {
      const url = new URL(path, document.baseURI);
      const send = proof => {
        signal?.throwIfAborted();
        return fetchImpl(url, {
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
          ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
          headers: {
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(typeof proof === 'string' ? { 'x-marshal-csrf': proof } : proof),
          },
        });
      };
      signal?.throwIfAborted();
      const proof = await ensureMemorySession(undefined, signal);
      let response = await send(proof);
      let shouldRefresh = response.status === 401;
      if (response.status === 403) {
        let code = '';
        try {
          const parsed = typeof response.clone === 'function' ? await response.clone().json().catch(() => null) : null;
          code = typeof parsed?.code === 'string' ? parsed.code : '';
        } catch {}
        shouldRefresh = !code || code === 'unauthorized' || code === 'memory-csrf-mismatch';
      }
      if (shouldRefresh) {
        try { void response.body?.cancel?.().catch?.(() => {}); } catch {}
        signal?.throwIfAborted();
        const refreshed = await ensureMemorySession(proof, signal);
        response = await send(refreshed);
      }
      return response;
    }

    async function* mvReadSseEvents(response, signal) {
      const reader = response.body?.getReader?.();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buffer = '';
      let completed = false;
      const safeCancel = () => { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {} };
      const onAbort = () => safeCancel();
      if (signal) {
        if (signal.aborted) { safeCancel(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const parseBlock = block => {
        let event = 'message';
        const dataLines = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) return null;
        try { return { event, data: JSON.parse(dataLines.join('\n')) }; } catch { return null; }
      };
      try {
        while (!signal?.aborted) {
          const { done, value } = await reader.read();
          if (done) { completed = true; break; }
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let sep;
          while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const parsed = parseBlock(buffer.slice(0, sep));
            buffer = buffer.slice(sep + 2);
            if (parsed) yield parsed;
          }
        }
        if (!signal?.aborted) {
          buffer += decoder.decode().replace(/\r\n/g, '\n');
          const tail = buffer.trim();
          if (tail) {
            const parsed = parseBlock(tail);
            if (parsed) yield parsed;
          }
        }
      } finally {
        signal?.removeEventListener?.('abort', onAbort);
        if (!completed) safeCancel();
        try { reader.releaseLock(); } catch {}
      }
    }

    const mvIsSttPreparing = stt => Boolean(
      stt?.preparing || ['preparing', 'checking', 'downloading', 'loading', 'waking'].includes(stt?.phase),
    );

    function mvTrimSummaryTranscript(transcript) {
      if (!Array.isArray(transcript)) return [];
      const recent = transcript.slice(-80).map(item => ({
        speaker: String(item?.speaker || '').slice(0, 80),
        text: String(item?.text || '').slice(0, 800),
      })).filter(item => item.text.trim());
      const out = [];
      let approxBytes = 0;
      for (let i = recent.length - 1; i >= 0; i--) {
        const entry = recent[i];
        const cost = (entry.speaker.length + entry.text.length) * 3 + 48;
        if (approxBytes + cost > 48_000 && out.length > 0) break;
        approxBytes += cost;
        out.push(entry);
      }
      return out.reverse();
    }

    // Adapter contract: connect({agent, targetTicketId, signal, onTranscript, onUpdateTranscript, onState}),
    // optional setMuted(bool), setMode(mode), setPttActive(bool), setTts({provider, voice}),
    // interrupt(), prepareStt(), end({signal, agent, targetTicketId, transcript, notes}) -> {summary},
    // and synchronous dispose(). dispose releases all session resources and permits a later fresh connect.
    function createVoiceCallProvider(adapter) {
      const store = createMvStore(mvVoiceIdle);
      const get = store.getSnapshot;
      const patch = next => store.set({ ...get(), ...next });
      let session, disposed = false;
      const release = call => {
        if (call.released) return;
        call.released = true;
        call.connection.abort();
        call.ending.abort();
        try { adapter.dispose?.(); } catch {}
      };
      const clearSession = () => {
        const call = session;
        session = undefined;
        if (call) {
          call.actions.abort();
          release(call);
        }
      };
      const reset = () => {
        if (disposed || !['idle', 'summary'].includes(get().status)) return false;
        clearSession();
        store.set(mvVoiceIdle);
        return true;
      };
      // Failed or cancelled connections never acquire an active session or a summary.
      const exitConnecting = (outcome, message) => {
        if (get().status !== 'connecting' || !session) return false;
        clearSession();
        store.set({ status: 'idle', outcome, message });
        return true;
      };
      const end = async () => {
        const call = session;
        if (!call || get().status !== 'active') return;
        const snapshot = get();
        patch({ status: 'ending', duration: mvVoiceNow() - snapshot.startedAt, level: 0 });
        if (session !== call) return;
        let result;
        try {
          result = await adapter.end?.({
            signal: call.ending.signal,
            agent: snapshot.agent,
            targetTicketId: snapshot.targetTicketId,
            transcript: snapshot.transcript,
            notes: snapshot.notes,
          });
        } catch {
          if (session !== call) return;
          clearSession();
          store.set({ status: 'idle', outcome: 'error', message: '语音连接结束失败，未生成纪要。' });
          return;
        }
        if (session !== call) return;
        release(call);
        if (session !== call) return;
        const { notes, transcript } = get();
        const hasSummary = typeof result?.summary === 'string' && result.summary.trim().length > 0;
        const summary = [
          typeof result?.summary === 'string' ? result.summary : '',
          hasSummary && result?.includesNotes ? '' : notes,
        ].filter(Boolean).join('\n\n')
          || transcript.map(line => line.speaker + '：' + line.text).join('\n');
        patch({ status: 'summary', expanded: true, summary: summary.slice(0, 3000), message: '' });
      };
      const action = async (kind, targetTicketId) => {
        const call = session;
        const { status, agent, summary, busy, savedId, savedTask } = get();
        const text = summary?.trim();
        if (!call || status !== 'summary' || !text || busy ||
          (kind === 'save' ? Boolean(savedId) : get().synced || (!targetTicketId && !savedId))) return;
        const { signal } = call.actions;
        patch({ busy: kind, message: '' });
        try {
          if (kind === 'save') {
            const draft = {
              agentKey: agent.agentKey, type: 'direct', title: ('语音纪要 · ' + agent.name).slice(0, 512),
              lastSummary: text, ...(targetTicketId ? { linkedTicketId: targetTicketId } : {}),
            };
            const result = await fetchJson('marshal/agent-tasks/create', draft, true, signal);
            if (!result.task?.id) throw Error('Missing task id');
            if (session === call) patch({ savedId: result.task.id, savedTask: { ...draft, ...result.task }, message: '已保存为 1:1 任务。' });
          } else {
            await fetchJson('marshal/agents/guidance-sync', {
              agentKey: agent.agentKey, guidanceText: text,
              ...(savedId ? { taskIds: [savedId] } : {}),
              ...(targetTicketId ? { targetTicketId, wakeTicket: savedTask?.linkedTicketId === targetTicketId } : {}),
            }, true, signal);
            if (session === call) patch({ synced: true, message: '已同步指导。' });
          }
        } catch (error) {
          if (session === call) patch({ message: kind === 'save'
            ? '未确认保存，请核对任务清单。'
            : error?.code === 'direct-session-not-found' ? '请先建立智能体的 1:1 直连会话。' : '未确认同步，请核对目标会话。' });
        } finally { if (session === call) patch({ busy: null }); }
      };
      return {
        getSnapshot: get, subscribe: store.subscribe, local: adapter.local === true,
        async start(agent, { targetTicketId, ticketNo } = {}) {
          if (disposed || get().status !== 'idle' || !agent?.agentKey) return;
          const call = { connection: new AbortController(), ending: new AbortController(), actions: new AbortController() };
          session = call;
          store.set({
            status: 'connecting', agent, targetTicketId, ticketNo, expanded: true, muted: false,
            notes: '', transcript: [], phase: adapter.local ? 'notes' : 'listening',
            mode: 'vad', pttActive: false, level: 0,
            ttsProvider: agent?.voiceProfile?.provider || 'edge',
            ttsVoice: agent?.voiceProfile?.voice || '',
            ttsRate: agent?.voiceProfile?.rate ?? 1,
            ttsPitch: agent?.voiceProfile?.pitch ?? 0,
            sttNeedsPrepare: false, preparingStt: false, fallbackLocal: adapter.local === true,
          });
          if (session !== call) return;
          try {
            await adapter.connect({
              agent, targetTicketId, signal: call.connection.signal,
              onTranscript(line) {
                if (session !== call || call.released || !['connecting', 'active', 'ending'].includes(get().status) ||
                  typeof line?.text !== 'string' || !line.text.trim()) return;
                patch({ transcript: [...get().transcript.slice(-199),
                  { id: line.id, speaker: String(line.speaker || agent.name).slice(0, 120), text: line.text.slice(0, 3000) }] });
              },
              onUpdateTranscript(id, text, speaker) {
                if (session !== call || call.released || !['connecting', 'active', 'ending'].includes(get().status) ||
                  typeof text !== 'string') return;
                const list = get().transcript;
                const idx = list.findIndex(item => item.id && item.id === id);
                const nextLine = { id, speaker: String(speaker || agent.name).slice(0, 120), text: text.slice(0, 3000) };
                if (idx >= 0) {
                  const copy = list.slice();
                  copy[idx] = nextLine;
                  patch({ transcript: copy });
                } else if (text.trim()) {
                  patch({ transcript: [...list.slice(-199), nextLine] });
                }
              },
              onState(partial) {
                if (session !== call || call.released || !['connecting', 'active', 'ending'].includes(get().status)) return;
                if (partial && typeof partial === 'object') patch(partial);
              },
            });
            if (session === call && get().status === 'connecting') patch({ status: 'active', startedAt: mvVoiceNow() });
          } catch { if (session === call) exitConnecting('error', '无法建立语音会话。'); }
        },
        async toggleMuted() {
          const call = session;
          if (!call || call.muting || get().status !== 'active') return;
          call.muting = true;
          const muted = !get().muted;
          try {
            await adapter.setMuted?.(muted);
            if (session === call && get().status === 'active') patch({ muted, level: muted ? 0 : get().level, message: '' });
          } catch {
            if (session === call && get().status === 'active') patch({ message: '无法切换静音。' });
          } finally { call.muting = false; }
        },
        setMode(mode) {
          if (get().status !== 'active' || !['vad', 'ptt'].includes(mode)) return;
          patch({ mode, pttActive: false });
          adapter.setMode?.(mode);
        },
        setPttActive(active) {
          if (get().status !== 'active' || get().mode !== 'ptt' || get().muted) return;
          const next = Boolean(active);
          patch({ pttActive: next });
          adapter.setPttActive?.(next);
        },
        setTts(providerOrPatch, voiceArg, extra) {
          if (get().status !== 'active') return;
          const cur = get();
          const input = (providerOrPatch && typeof providerOrPatch === 'object')
            ? providerOrPatch
            : { provider: providerOrPatch, voice: voiceArg, ...(extra || {}) };
          const providerId = input.provider || cur.ttsProvider;
          if (!providerId) return;
          const changedProvider = providerId !== cur.ttsProvider;
          const nextVoice = input.voice !== undefined ? input.voice : (changedProvider ? '' : undefined);
          const nextRate = input.rate !== undefined ? Number(input.rate) || 1 : cur.ttsRate;
          const nextPitch = input.pitch !== undefined ? Number(input.pitch) || 0 : cur.ttsPitch;
          patch({
            ttsProvider: providerId,
            ...(nextVoice !== undefined ? { ttsVoice: nextVoice } : {}),
            ttsRate: nextRate,
            ttsPitch: nextPitch,
          });
          adapter.setTts?.({ provider: providerId, voice: nextVoice, rate: nextRate, pitch: nextPitch, persist: Boolean(input.persist) });
        },
        previewVoice(sampleText) {
          if (get().status !== 'active') return;
          void adapter.previewVoice?.(sampleText);
        },
        interrupt() {
          if (get().status !== 'active') return;
          adapter.interrupt?.();
        },
        prepareStt() {
          if (get().status !== 'active' || get().preparingStt) return;
          void adapter.prepareStt?.();
        },
        switchToLocalNotes() {
          if (get().status !== 'active') return;
          adapter.switchToLocalNotes?.();
          patch({ fallbackLocal: true, phase: 'notes', level: 0, message: '已切换为本地笔记模式，不录音。' });
        },
        end, reset,
        cancel() { return exitConnecting('cancelled', '已取消语音连接。'); },
        setExpanded(expanded) { if (session) patch({ expanded }); },
        setNotes(notes) { if (['connecting', 'active'].includes(get().status)) patch({ notes: notes.slice(0, 3000) }); },
        editSummary(summary) {
          const { status, busy, savedId, synced } = get();
          if (status === 'summary' && !busy && !(savedId && synced)) patch({ summary: summary.slice(0, 3000) });
        },
        saveSummary() { return action('save', get().targetTicketId); },
        syncGuidance() { return action('sync', get().targetTicketId); },
        confirmGuidance(snapshot) {
          if (get() === snapshot && snapshot.status === 'summary') patch({ synced: true, message: '已同步指导。' });
        },
        close() { if (get().status === 'summary' && !get().busy) reset(); },
        dispose() {
          if (disposed) return;
          disposed = true;
          // Destruction is not an operation on the live state machine.
          store.clear();
          clearSession();
          store.set(mvVoiceIdle);
        },
      };
    }

    function createLocalVoiceSessionProvider() {
      // This adapter deliberately does not request a microphone or simulate speech.
      return createVoiceCallProvider({ local: true, connect({ signal }) { signal.throwIfAborted(); } });
    }

    /**
     * Live real-time voice call adapter:
     * - Microphone capture with hardware echoCancellation / noiseSuppression / autoGainControl
     * - VAD auto-endpointing (default) + Push-to-Talk dual mode
     * - SenseVoice STT via POST /marshal/voice/transcribe
     * - A1 SSE streaming dialogue via POST /marshal/voice/turn
     * - Pipelined sentence TTS playback queue via POST /marshal/voice/tts (T1 default / T2 local)
     * - Automatic & manual Barge-in interruption cancelling in-flight LLM/TTS/audio
     * - Post-call summary via POST /marshal/voice/summarize
     */
    function createLiveVoiceCallProvider(env = {}) {
      let activeAgent = null;
      let activeTicketId;
      let emitTranscript = () => {};
      let emitUpdateTranscript = () => {};
      let emitState = () => {};
      let muted = false;
      let mode = 'vad';
      let pttRecording = false;
      let phase = 'listening';
      let localFallback = false;
      let ttsProvider = 'edge';
      let ttsVoice = '';
      let ttsRate = 1;
      let ttsPitch = 0;
      let userPinnedTts = false;
      let history = [];
      let stream = null;
      let audioCtx = null;
      let sourceNode = null;
      let processorNode = null;
      let sinkGain = null;
      let keepAliveOsc = null;
      let keepAliveGain = null;
      let sampleRate = 16000;
      let sttAbort = null;
      let turnAbort = null;
      let ttsAbort = null;
      let callAbort = null;
      let prepareTimer = null;
      let continuationTimer = null;
      let pendingUtterancePrefix = '';
      let pendingHoldCount = 0;
      let disposed = false;
      let activeAudio = null;
      let stopActiveAudio = null;
      let playQueue = [];
      let pendingTts = [];
      let ttsInflight = 0;
      const MAX_TTS_INFLIGHT = 2;
      let drainingSeq = 0;
      let playbackSeq = 1;
      let utteranceSeq = 0;
      let connectSeq = 0;

      // VAD capture buffers
      let preRoll = [];
      let speechChunks = [];
      let inSpeech = false;
      let speechMs = 0;
      let captureMs = 0;
      let silenceMs = 0;
      let bargeMs = 0;
      let lastLevelEmit = 0;
      const PRE_ROLL_MAX = 5;
      const callbackBundles = new Map();
      let deferredCallbacks = [];

      const getFetch = () => env.fetch ?? fetch;
      const liveFetchJson = async (path, body, signal) => {
        const response = await mvVoiceAuthFetch(path, body, signal, getFetch());
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw Object.assign(new Error(data?.message || data?.error || ('HTTP ' + response.status)), {
            status: response.status,
            code: data?.code || data?.error,
            data,
          });
        }
        return data;
      };
      const getMedia = () => env.getUserMedia ?? (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
        ? constraints => navigator.mediaDevices.getUserMedia(constraints) : null);
      const getAudioCtxCtor = () => env.AudioContext ?? (typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null);
      const getAudioCtor = () => env.Audio ?? (typeof Audio !== 'undefined' ? Audio : null);
      const getUrlApi = () => env.URL ?? URL;

      const setPhase = nextPhase => {
        phase = nextPhase;
        emitState({ phase: nextPhase });
      };

      const stopAudioPlayback = () => {
        playbackSeq += 1;
        playQueue = [];
        const queued = pendingTts;
        pendingTts = [];
        for (const item of queued) item.resolve(null);
        const stopFn = stopActiveAudio;
        stopActiveAudio = null;
        if (stopFn) {
          try { stopFn(); } catch {}
        } else if (activeAudio) {
          const audio = activeAudio;
          activeAudio = null;
          try { audio.pause(); } catch {}
          try { audio.src = ''; } catch {}
        }
      };

      const clearPendingContinuation = () => {
        if (continuationTimer) { clearTimeout(continuationTimer); continuationTimer = null; }
        pendingUtterancePrefix = '';
        pendingHoldCount = 0;
      };

      const cancelTurn = () => {
        if (sttAbort) { try { sttAbort.abort(); } catch {} sttAbort = null; }
        if (turnAbort) { try { turnAbort.abort(); } catch {} turnAbort = null; }
        if (ttsAbort) { try { ttsAbort.abort(); } catch {} ttsAbort = null; }
        clearPendingContinuation();
        stopAudioPlayback();
      };

      const releaseCapture = () => {
        clearPendingContinuation();
        if (prepareTimer) { clearTimeout(prepareTimer); prepareTimer = null; }
        if (processorNode) {
          try { processorNode.onaudioprocess = null; processorNode.disconnect(); } catch {}
          processorNode = null;
        }
        if (keepAliveOsc) { try { keepAliveOsc.stop?.(); keepAliveOsc.disconnect?.(); } catch {} keepAliveOsc = null; }
        if (keepAliveGain) { try { keepAliveGain.disconnect?.(); } catch {} keepAliveGain = null; }
        if (sourceNode) { try { sourceNode.disconnect(); } catch {} sourceNode = null; }
        if (sinkGain) { try { sinkGain.disconnect(); } catch {} sinkGain = null; }
        if (stream) {
          for (const track of stream.getTracks?.() ?? []) { try { track.stop(); } catch {} }
          stream = null;
        }
        if (audioCtx) { try { void audioCtx.close?.(); } catch {} audioCtx = null; }
        preRoll = [];
        speechChunks = [];
        inSpeech = false;
        speechMs = 0;
        captureMs = 0;
        silenceMs = 0;
        bargeMs = 0;
        pttRecording = false;
      };

      const predecodeAudioBlob = blob => {
        if (!blob) return Promise.resolve(null);
        if (audioCtx && typeof audioCtx.decodeAudioData === 'function' && typeof audioCtx.createBufferSource === 'function' && typeof blob.arrayBuffer === 'function') {
          return blob.arrayBuffer()
            .then(ab => audioCtx.decodeAudioData(ab.slice(0)))
            .then(audioBuffer => ({ blob, audioBuffer }))
            .catch(() => blob);
        }
        return Promise.resolve(blob);
      };

      const playBlob = (item, seq, opts = {}) => new Promise(resolve => {
        if (disposed || seq !== playbackSeq || !item) { resolve(); return; }
        if (item.audioBuffer && audioCtx && typeof audioCtx.createBufferSource === 'function') {
          let done = false;
          let source = null;
          const finish = () => {
            if (done) return;
            done = true;
            if (stopActiveAudio === abortBufferPlayback) stopActiveAudio = null;
            resolve();
          };
          const abortBufferPlayback = () => {
            try { source?.stop?.(); } catch {}
            try { source?.disconnect?.(); } catch {}
            finish();
          };
          try {
            if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
              void audioCtx.resume().catch(() => {});
            }
            const targetBuffer = opts.leadIn
              ? mvPrependLeadInBuffer(audioCtx, item.audioBuffer, 0.24)
              : item.audioBuffer;
            source = audioCtx.createBufferSource();
            source.buffer = targetBuffer;
            source.onended = finish;
            source.connect(audioCtx.destination);
            stopActiveAudio = abortBufferPlayback;
            const startAt = typeof audioCtx.currentTime === 'number' ? audioCtx.currentTime + 0.02 : 0;
            source.start(startAt);
          } catch { finish(); }
          return;
        }
        const blob = item.blob || item;
        const AudioCtor = getAudioCtor();
        const urlApi = getUrlApi();
        if (!AudioCtor || typeof urlApi?.createObjectURL !== 'function') { resolve(); return; }
        const objectUrl = urlApi.createObjectURL(blob);
        const audio = new AudioCtor(objectUrl);
        activeAudio = audio;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (activeAudio === audio) activeAudio = null;
          if (stopActiveAudio === abortPlayback) stopActiveAudio = null;
          try { urlApi.revokeObjectURL?.(objectUrl); } catch {}
          resolve();
        };
        const abortPlayback = () => {
          try { audio.pause?.(); } catch {}
          try { audio.src = ''; } catch {}
          finish();
        };
        stopActiveAudio = abortPlayback;
        audio.onended = finish;
        audio.onerror = finish;
        audio.onpause = finish;
        try {
          const maybePromise = audio.play?.();
          if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(finish);
        } catch { finish(); }
      });

      const drainPlayQueue = async seq => {
        if (drainingSeq === seq) return;
        drainingSeq = seq;
        let burstStarted = phase === 'speaking';
        try {
          while (!disposed && seq === playbackSeq && playQueue.length > 0) {
            const job = playQueue.shift();
            const blob = await job;
            if (disposed || seq !== playbackSeq) break;
            if (blob) {
              const needLeadIn = !burstStarted;
              burstStarted = true;
              setPhase('speaking');
              await playBlob(blob, seq, { leadIn: needLeadIn });
            }
          }
        } finally {
          if (drainingSeq === seq) drainingSeq = 0;
          if (!disposed && seq === playbackSeq && !turnAbort && playQueue.length === 0) {
            setPhase(localFallback ? 'notes' : (mode === 'ptt' ? 'ptt' : 'listening'));
          }
        }
      };

      const pumpTtsQueue = () => {
        while (ttsInflight < MAX_TTS_INFLIGHT && pendingTts.length > 0) {
          const item = pendingTts.shift();
          if (disposed || item.signal.aborted || item.seq !== playbackSeq) {
            item.resolve(null);
            continue;
          }
          ttsInflight += 1;
          (async () => {
            try {
              const response = await mvVoiceAuthFetch('marshal/voice/tts', {
                provider: ttsProvider,
                voice: ttsVoice || undefined,
                ...(ttsRate !== 1 ? { rate: ttsRate } : {}),
                ...(ttsPitch !== 0 ? { pitch: ttsPitch } : {}),
                text: item.sentence,
              }, item.signal, getFetch());
              if (!response.ok || item.signal.aborted || item.seq !== playbackSeq) return null;
              const fallback = response.headers?.get?.('x-marshal-tts-fallback');
              if (fallback) emitState({ message: '网络语音暂不可用，已自动切换本机离线朗读。' });
              return await predecodeAudioBlob(await response.blob());
            } catch {
              return null;
            }
          })()
            .then(item.resolve, () => item.resolve(null))
            .finally(() => {
              ttsInflight -= 1;
              pumpTtsQueue();
            });
        }
      };

      const enqueueTtsSentence = (sentence, seq, signal) => {
        if (!sentence || disposed || signal.aborted || seq !== playbackSeq) return;
        const job = new Promise(resolve => {
          pendingTts.push({ sentence, seq, signal, resolve });
          pumpTtsQueue();
        });
        playQueue.push(job);
        void drainPlayQueue(seq);
      };

      const getCallbackBundle = taskId => {
        const key = String(taskId || 'default');
        let bundle = callbackBundles.get(key);
        if (!bundle) {
          bundle = {
            taskId: key,
            slots: new Map(),
            textParts: new Map(),
            sawServerAudio: false,
            deferred: false,
            fullText: '',
            done: false,
          };
          callbackBundles.set(key, bundle);
        }
        return bundle;
      };

      const ensureCallbackSlot = (bundle, idx) => {
        let slot = bundle.slots.get(idx);
        if (!slot) {
          let resolve;
          const promise = new Promise(r => { resolve = r; });
          slot = { promise, resolve, settled: false, enqueued: false, text: '' };
          bundle.slots.set(idx, slot);
        }
        return slot;
      };

      const orderedBundleText = bundle => [...bundle.textParts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(entry => entry[1])
        .join('');

      const isUserSpeakingOrMidSentence = () => Boolean(inSpeech || pttRecording || sttAbort || turnAbort || pendingUtterancePrefix);

      const flushDeferredCallbacks = () => {
        if (disposed || localFallback || isUserSpeakingOrMidSentence()) return;
        while (deferredCallbacks.length > 0) {
          const bundle = deferredCallbacks.shift();
          const text = (bundle.fullText || orderedBundleText(bundle)).trim();
          if (text) {
            emitUpdateTranscript('agent-cb-' + bundle.taskId, text, activeAgent?.name || '智能体');
            history = [...history.slice(-10), { role: 'assistant', text }];
          }
          const curSeq = playbackSeq;
          const orderedSlots = [...bundle.slots.entries()].sort((a, b) => a[0] - b[0]);
          for (const [, slot] of orderedSlots) {
            if (!slot.enqueued) {
              slot.enqueued = true;
              playQueue.push(slot.promise);
            }
          }
          if (orderedSlots.length > 0) void drainPlayQueue(curSeq);
        }
      };

      const startVoiceEventsLoop = (agentKey, loopSignal) => {
        if (!agentKey || !loopSignal) return;
        const delays = [800, 2000, 4000];
        let retry = 0;
        void (async () => {
          while (!disposed && !loopSignal.aborted) {
            try {
              const res = await mvVoiceAuthFetch(
                'marshal/voice/events?' + new URLSearchParams({ agentKey }),
                undefined,
                loopSignal,
                getFetch(),
              );
              if (loopSignal.aborted || disposed) return;
              if (res.ok && res.body) {
                retry = 0;
                for await (const { event, data } of mvReadSseEvents(res, loopSignal)) {
                  if (loopSignal.aborted || disposed) return;
                  if (event === 'task-status' && data && typeof data === 'object') {
                    emitState({ bgTask: data });
                  } else if (event === 'callback-sentence' && typeof data?.text === 'string') {
                    const bundle = getCallbackBundle(data.taskId);
                    const idx = typeof data.index === 'number' ? data.index : bundle.textParts.size;
                    bundle.textParts.set(idx, data.text);
                    const slot = ensureCallbackSlot(bundle, idx);
                    slot.text = data.text;
                    const userBusy = isUserSpeakingOrMidSentence();
                    if (userBusy || bundle.deferred) {
                      bundle.deferred = true;
                    } else {
                      const preview = orderedBundleText(bundle);
                      if (preview) emitUpdateTranscript('agent-cb-' + bundle.taskId, preview, activeAgent?.name || '智能体');
                      if (!slot.enqueued) {
                        slot.enqueued = true;
                        playQueue.push(slot.promise);
                        void drainPlayQueue(playbackSeq);
                      }
                    }
                  } else if (event === 'callback-audio') {
                    const bundle = getCallbackBundle(data?.taskId);
                    bundle.sawServerAudio = true;
                    if (data?.fallbackFrom) emitState({ message: '网络语音暂不可用，已自动切换本机离线朗读。' });
                    const idx = typeof data?.index === 'number' ? data.index : 0;
                    const slot = ensureCallbackSlot(bundle, idx);
                    if (!slot.settled) {
                      slot.settled = true;
                      const rawBlob = typeof data?.audioBase64 === 'string' && data.audioBase64
                        ? mvBase64ToBlob(data.audioBase64, data.mime || 'audio/mpeg')
                        : null;
                      slot.resolve(predecodeAudioBlob(rawBlob));
                    }
                    if (!bundle.deferred && !isUserSpeakingOrMidSentence() && !slot.enqueued) {
                      slot.enqueued = true;
                      playQueue.push(slot.promise);
                      void drainPlayQueue(playbackSeq);
                    }
                  } else if (event === 'callback-audio-error') {
                    const bundle = getCallbackBundle(data?.taskId);
                    bundle.sawServerAudio = true;
                    const idx = typeof data?.index === 'number' ? data.index : 0;
                    const slot = ensureCallbackSlot(bundle, idx);
                    if (!slot.settled) { slot.settled = true; slot.resolve(null); }
                  } else if (event === 'callback-done') {
                    const bundle = getCallbackBundle(data?.taskId);
                    bundle.done = true;
                    bundle.fullText = (typeof data?.text === 'string' && data.text.trim())
                      ? data.text.trim()
                      : orderedBundleText(bundle).trim();
                    for (const slot of bundle.slots.values()) {
                      if (!slot.settled) {
                        slot.settled = true;
                        if (!bundle.sawServerAudio && slot.text && callAbort && !callAbort.signal.aborted) {
                          pendingTts.push({ sentence: slot.text, seq: playbackSeq, signal: callAbort.signal, resolve: slot.resolve });
                          pumpTtsQueue();
                        } else {
                          slot.resolve(null);
                        }
                      }
                    }
                    if (bundle.deferred) {
                      deferredCallbacks.push(bundle);
                      flushDeferredCallbacks();
                    } else if (bundle.fullText) {
                      emitUpdateTranscript('agent-cb-' + bundle.taskId, bundle.fullText, activeAgent?.name || '智能体');
                      history = [...history.slice(-10), { role: 'assistant', text: bundle.fullText }];
                    }
                  }
                }
              } else if (res.status === 403 || res.status === 404) {
                return;
              }
            } catch {
              if (loopSignal.aborted || disposed) return;
            }
            if (loopSignal.aborted || disposed) return;
            const wait = delays[Math.min(retry++, delays.length - 1)];
            await new Promise(resolve => {
              const t = setTimeout(resolve, wait);
              loopSignal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
          }
        })();
      };

      const processUtterance = async wavBytes => {
        if (disposed || localFallback || !wavBytes || wavBytes.length <= 44) return;
        if (continuationTimer) { clearTimeout(continuationTimer); continuationTimer = null; }
        if (sttAbort) { try { sttAbort.abort(); } catch {} sttAbort = null; }
        if (turnAbort) { try { turnAbort.abort(); } catch {} turnAbort = null; }
        if (ttsAbort) { try { ttsAbort.abort(); } catch {} ttsAbort = null; }
        stopAudioPlayback();
        const myUtterance = ++utteranceSeq;
        const sttCtrl = new AbortController();
        sttAbort = sttCtrl;
        if (!inSpeech) setPhase('transcribing');
        let recognized = '';
        try {
          const sttRes = await liveFetchJson('marshal/voice/transcribe', {
            audioBase64: mvBytesToBase64(wavBytes),
            language: 'auto',
            ttsProvider,
          }, sttCtrl.signal);
          recognized = typeof sttRes?.text === 'string' ? sttRes.text.trim() : '';
        } catch (error) {
          if (sttAbort === sttCtrl) sttAbort = null;
          if (sttCtrl.signal.aborted || disposed) return;
          if (error?.code === 'stt-not-ready') {
            emitState({ sttNeedsPrepare: true, message: 'SenseVoice 模型尚未就绪，请先点击「准备本地语音识别模型」。' });
          } else {
            emitState({ message: error?.message || '语音识别失败，请重试。' });
          }
          setPhase(mode === 'ptt' ? 'ptt' : 'listening');
          return;
        }
        if (sttAbort === sttCtrl) sttAbort = null;
        if (sttCtrl.signal.aborted || disposed || myUtterance !== utteranceSeq) return;
        if (!recognized) {
          if (pendingUtterancePrefix && !inSpeech && mode === 'vad') {
            continuationTimer = setTimeout(() => {
              continuationTimer = null;
              if (disposed || inSpeech || pttRecording) return;
              const flushed = pendingUtterancePrefix;
              pendingUtterancePrefix = '';
              pendingHoldCount = 0;
              if (flushed) void submitVoiceTurnText(flushed, ++utteranceSeq);
            }, 500);
          } else {
            flushDeferredCallbacks();
          }
          setPhase(mode === 'ptt' ? 'ptt' : 'listening');
          return;
        }

        const combined = pendingUtterancePrefix
          ? (mvStripTrailingPunct(pendingUtterancePrefix) + ' ' + recognized).trim()
          : recognized;

        if (mode === 'vad' && inSpeech) {
          pendingUtterancePrefix = mvStripTrailingPunct(combined);
          setPhase('listening');
          emitState({ message: '正在听您继续说完…' });
          return;
        }

        if (mode === 'vad' && pendingHoldCount < 2 && mvIsIncompleteUtterance(combined)) {
          pendingUtterancePrefix = mvStripTrailingPunct(combined);
          pendingHoldCount += 1;
          setPhase('listening');
          emitState({ message: '等待您说完：「' + pendingUtterancePrefix.slice(-18) + '…」' });
          continuationTimer = setTimeout(() => {
            continuationTimer = null;
            if (disposed || inSpeech || pttRecording) return;
            const flushed = pendingUtterancePrefix;
            pendingUtterancePrefix = '';
            pendingHoldCount = 0;
            if (flushed) void submitVoiceTurnText(flushed, ++utteranceSeq);
          }, 1150);
          return;
        }

        pendingUtterancePrefix = '';
        pendingHoldCount = 0;
        await submitVoiceTurnText(combined, myUtterance);
      };
      const submitVoiceTurnText = async (recognized, myUtterance) => {
        if (disposed || localFallback || !recognized) return;
        if (turnAbort) { try { turnAbort.abort(); } catch {} turnAbort = null; }
        if (ttsAbort) { try { ttsAbort.abort(); } catch {} ttsAbort = null; }
        stopAudioPlayback();
        const mySeq = playbackSeq;
        const ctrl = new AbortController();
        const myTtsAbort = new AbortController();
        turnAbort = ctrl;
        ttsAbort = myTtsAbort;
        emitState({ message: '' });
        emitTranscript({ speaker: '我', text: recognized });
        setPhase('thinking');
        const replyLineId = 'agent-turn-' + myUtterance;
        let replyText = '';
        const inlineSlots = new Map();
        let nextSentenceIdx = 0;
        let sawServerAudio = false;
        const ensureInlineSlot = idx => {
          let slot = inlineSlots.get(idx);
          if (!slot) {
            let resolve;
            const promise = new Promise(r => { resolve = r; });
            slot = { promise, resolve, settled: false, enqueued: false, text: '' };
            inlineSlots.set(idx, slot);
          }
          return slot;
        };
        const abortSlots = () => {
          for (const slot of inlineSlots.values()) {
            if (!slot.settled) { slot.settled = true; slot.resolve(null); }
          }
        };
        myTtsAbort.signal.addEventListener('abort', abortSlots, { once: true });

        try {
          const response = await mvVoiceAuthFetch('marshal/voice/turn', {
            agentKey: activeAgent.agentKey,
            text: recognized,
            history: history.slice(-12),
            inlineTts: true,
            ttsProvider,
            ...(ttsVoice ? { ttsVoice } : {}),
            ...(ttsRate !== 1 ? { ttsRate } : {}),
            ...(ttsPitch !== 0 ? { ttsPitch } : {}),
            ...(activeTicketId ? { targetTicketId: activeTicketId } : {}),
          }, ctrl.signal, getFetch());
          if (!response.ok) {
            const errBody = await response.json().catch(() => ({}));
            throw Object.assign(new Error(errBody?.message || '模型回复失败'), { code: errBody?.code || 'turn-failed' });
          }
          for await (const { event, data } of mvReadSseEvents(response, ctrl.signal)) {
            if (ctrl.signal.aborted || disposed || mySeq !== playbackSeq) break;
            if (event === 'delta' && typeof data?.text === 'string') {
              replyText += data.text;
              emitUpdateTranscript(replyLineId, replyText, activeAgent.name);
            } else if (event === 'sentence' && typeof data?.text === 'string') {
              const idx = typeof data.index === 'number' ? data.index : nextSentenceIdx++;
              if (idx >= nextSentenceIdx) nextSentenceIdx = idx + 1;
              const slot = ensureInlineSlot(idx);
              slot.text = data.text;
              if (!slot.enqueued) {
                slot.enqueued = true;
                playQueue.push(slot.promise);
                void drainPlayQueue(mySeq);
              }
            } else if (event === 'audio') {
              sawServerAudio = true;
              if (data?.fallbackFrom) emitState({ message: '网络语音暂不可用，已自动切换本机离线朗读。' });
              const idx = typeof data?.index === 'number' ? data.index : 0;
              const slot = ensureInlineSlot(idx);
              if (!slot.settled) {
                slot.settled = true;
                const rawBlob = typeof data?.audioBase64 === 'string' && data.audioBase64
                  ? mvBase64ToBlob(data.audioBase64, data.mime || 'audio/mpeg')
                  : null;
                slot.resolve(predecodeAudioBlob(rawBlob));
              }
              if (!slot.enqueued) {
                slot.enqueued = true;
                playQueue.push(slot.promise);
                void drainPlayQueue(mySeq);
              }
            } else if (event === 'audio-error') {
              sawServerAudio = true;
              const idx = typeof data?.index === 'number' ? data.index : 0;
              const slot = ensureInlineSlot(idx);
              if (!slot.settled) { slot.settled = true; slot.resolve(null); }
            } else if (event === 'task-status' && data && typeof data === 'object') {
              emitState({ bgTask: data });
            } else if (event === 'error') {
              emitState({ message: data?.message || '语音对话异常，请重试。' });
            }
          }
          if (!ctrl.signal.aborted && replyText.trim()) {
            history = [...history.slice(-10), { role: 'user', text: recognized }, { role: 'assistant', text: replyText.trim() }];
          }
        } catch (error) {
          if (!ctrl.signal.aborted && !disposed) {
            emitState({ message: error?.message || '对话流中断，请重试。' });
          }
        } finally {
          for (const slot of inlineSlots.values()) {
            if (!slot.settled) {
              slot.settled = true;
              if (!sawServerAudio && !ctrl.signal.aborted && !disposed && mySeq === playbackSeq && slot.text) {
                pendingTts.push({ sentence: slot.text, seq: mySeq, signal: myTtsAbort.signal, resolve: slot.resolve });
                pumpTtsQueue();
              } else {
                slot.resolve(null);
              }
            }
          }
          if (turnAbort === ctrl) turnAbort = null;
          flushDeferredCallbacks();
          if (!disposed && drainingSeq !== mySeq && playQueue.length === 0 && mySeq === playbackSeq) {
            setPhase(localFallback ? 'notes' : (mode === 'ptt' ? 'ptt' : 'listening'));
          }
        }
      };

      const onAudioFrame = samples => {
        if (disposed || localFallback || muted || !samples?.length) return;
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
        const rms = Math.sqrt(sumSq / samples.length);
        const frameMs = (samples.length / Math.max(8000, sampleRate)) * 1000;
        const now = mvVoiceNow();
        if (now - lastLevelEmit >= 80) {
          lastLevelEmit = now;
          emitState({ level: Math.min(1, rms * 6) });
        }
        const copy = new Float32Array(samples);
        if (mode === 'ptt') {
          if (pttRecording) {
            speechChunks.push(copy);
            speechMs += frameMs;
            if (speechMs >= 30_000) {
              pttRecording = false;
              const wav = mvEncodePcm16Wav(speechChunks, sampleRate);
              speechChunks = [];
              speechMs = 0;
              emitState({ pttActive: false });
              void processUtterance(wav);
            }
          }
          return;
        }
        // VAD mode + Barge-in
        const busyTalking = phase === 'speaking' || phase === 'thinking';
        const threshold = busyTalking ? 0.048 : 0.024;
        if (busyTalking) {
          if (rms >= threshold) {
            preRoll.push(copy);
            if (preRoll.length > PRE_ROLL_MAX) preRoll.shift();
            bargeMs += frameMs;
            if (bargeMs >= 260) {
              cancelTurn();
              inSpeech = true;
              speechChunks = preRoll.slice();
              preRoll = [];
              speechMs = bargeMs;
              captureMs = bargeMs;
              silenceMs = 0;
              bargeMs = 0;
              setPhase('listening');
              emitState({ message: '已打断，正在聆听…' });
            }
          } else {
            bargeMs = Math.max(0, bargeMs - frameMs);
          }
          return;
        }
        const activeSpeechThreshold = inSpeech ? 0.014 : threshold;
        if (rms >= activeSpeechThreshold) {
          if (!inSpeech) {
            if (continuationTimer) { clearTimeout(continuationTimer); continuationTimer = null; }
            inSpeech = true;
            speechChunks = preRoll.slice();
            preRoll = [];
            speechMs = 0;
            captureMs = 0;
            silenceMs = 0;
          }
          speechChunks.push(copy);
          speechMs += frameMs;
          captureMs += frameMs;
          silenceMs = 0;
          if (speechMs >= 25_000 || captureMs >= 28_000) {
            const wav = mvEncodePcm16Wav(speechChunks, sampleRate);
            inSpeech = false; speechChunks = []; speechMs = 0; captureMs = 0; silenceMs = 0;
            void processUtterance(wav);
          }
        } else if (inSpeech) {
          speechChunks.push(copy);
          silenceMs += frameMs;
          captureMs += frameMs;
          if (silenceMs >= 720 || captureMs >= 28_000) {
            const wav = speechMs >= 240 ? mvEncodePcm16Wav(speechChunks, sampleRate) : null;
            inSpeech = false; speechChunks = []; speechMs = 0; captureMs = 0; silenceMs = 0;
            if (wav) void processUtterance(wav);
          }
        } else {
          preRoll.push(copy);
          if (preRoll.length > PRE_ROLL_MAX) preRoll.shift();
        }
      };

      const refreshCapabilities = async signal => {
        try {
          const caps = await liveFetchJson('marshal/voice/capabilities', undefined, signal);
          const stt = caps?.stt ?? {};
          const needsPrepare = Boolean(stt.available && !stt.ready);
          const providers = caps?.tts?.providers ?? [];
          const defaultTts = caps?.tts?.defaultProvider || 'edge';
          const defaultVoice = caps?.tts?.defaultVoice || '';
          const savedProfile = !userPinnedTts
            ? (activeAgent?.voiceProfile || caps?.agentProfiles?.[activeAgent?.agentId] || caps?.agentProfiles?.[activeAgent?.agentKey])
            : null;
          if (savedProfile) {
            if (savedProfile.provider && providers.some(p => p.id === savedProfile.provider && p.ready)) ttsProvider = savedProfile.provider;
            if (savedProfile.voice) ttsVoice = savedProfile.voice;
            if (savedProfile.rate !== undefined) ttsRate = Number(savedProfile.rate) || 1;
            if (savedProfile.pitch !== undefined) ttsPitch = Number(savedProfile.pitch) || 0;
          }
          const resolvedProvider = providers.some(p => p.id === ttsProvider && p.ready) ? ttsProvider : defaultTts;
          if (resolvedProvider !== ttsProvider) {
            ttsProvider = resolvedProvider;
            ttsVoice = resolvedProvider === defaultTts ? defaultVoice : '';
          } else if (!ttsVoice && resolvedProvider === defaultTts) {
            ttsVoice = defaultVoice;
          }
          emitState({
            capabilities: caps,
            sttNeedsPrepare: needsPrepare,
            preparingStt: mvIsSttPreparing(stt),
            ttsProvider: resolvedProvider,
            ttsVoice,
            ttsRate,
            ttsPitch,
          });
          return caps;
        } catch {
          return null;
        }
      };

      const schedulePrepareWatch = () => {
        if (disposed || localFallback) return;
        if (prepareTimer) clearTimeout(prepareTimer);
        prepareTimer = setTimeout(async () => {
          prepareTimer = null;
          if (disposed || localFallback) return;
          const caps = await refreshCapabilities(callAbort?.signal);
          if (disposed || localFallback) return;
          if (caps?.stt?.ready) {
            emitState({ sttNeedsPrepare: false, preparingStt: false, message: 'SenseVoice 语音模型已就绪，可以直接开口对话。' });
            return;
          }
          if (mvIsSttPreparing(caps?.stt)) schedulePrepareWatch();
          else emitState({ preparingStt: false });
        }, 1500);
      };

      return createVoiceCallProvider({
        local: false,
        async connect({ agent, targetTicketId, signal, onTranscript, onUpdateTranscript, onState }) {
          signal.throwIfAborted();
          const myConnect = ++connectSeq;
          disposed = false;
          callAbort?.abort();
          callAbort = new AbortController();
          activeAgent = agent;
          activeTicketId = targetTicketId;
          emitTranscript = onTranscript;
          emitUpdateTranscript = onUpdateTranscript;
          emitState = onState;
          muted = false;
          mode = 'vad';
          pttRecording = false;
          localFallback = false;
          userPinnedTts = false;
          ttsProvider = agent?.voiceProfile?.provider || 'edge';
          ttsVoice = agent?.voiceProfile?.voice || '';
          ttsRate = agent?.voiceProfile?.rate ?? 1;
          ttsPitch = agent?.voiceProfile?.pitch ?? 0;
          history = [];
          callbackBundles.clear();
          deferredCallbacks = [];
          emitState({ bgTask: null });
          const caps = await refreshCapabilities(signal);
          signal.throwIfAborted();
          if (myConnect !== connectSeq || disposed) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          if (!caps || caps.llmAvailable === false || caps.stt?.available === false) {
            localFallback = true;
            const reason = caps && caps.stt?.available === false
              ? '宿主未启用 SenseVoice 语音识别服务，已切换本地笔记模式。'
              : '后端语音服务暂不可用，已切换本地笔记模式。';
            emitState({ fallbackLocal: true, phase: 'notes', message: reason });
            return;
          }
          const requestMic = getMedia();
          const AudioCtx = getAudioCtxCtor();
          if (!requestMic || !AudioCtx) {
            localFallback = true;
            emitState({ fallbackLocal: true, phase: 'notes', message: '当前环境不支持麦克风采集，已切换本地笔记模式。' });
            return;
          }
          if (caps?.warmupSupported) {
            void liveFetchJson('marshal/voice/warmup', {
              agentKey: agent?.agentKey,
              provider: ttsProvider,
            }, callAbort.signal).catch(() => {});
          }
          if (caps?.voiceEventsSupported && agent?.agentKey) {
            startVoiceEventsLoop(agent.agentKey, callAbort.signal);
          }
          let micStream = null;
          let localCtx = null;
          const stopLocalCapture = () => {
            if (micStream) {
              for (const track of micStream.getTracks?.() ?? []) { try { track.stop(); } catch {} }
              micStream = null;
            }
            if (localCtx) { try { void localCtx.close?.(); } catch {} localCtx = null; }
          };
          try {
            micStream = await requestMic({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
            });
            if (signal.aborted || disposed || myConnect !== connectSeq) {
              stopLocalCapture();
              signal.throwIfAborted();
              throw Object.assign(new Error('aborted'), { name: 'AbortError' });
            }
            localCtx = new AudioCtx();
            const localRate = localCtx.sampleRate || 16000;
            const localSource = localCtx.createMediaStreamSource(micStream);
            const localProcessor = localCtx.createScriptProcessor(2048, 1, 1);
            const localSink = localCtx.createGain();
            localSink.gain.value = 0;
            localProcessor.onaudioprocess = event => {
              const data = event?.inputBuffer?.getChannelData?.(0);
              if (data) onAudioFrame(data);
            };
            localSource.connect(localProcessor);
            localProcessor.connect(localSink);
            localSink.connect(localCtx.destination);
            let localOsc = null;
            let localOscGain = null;
            if (typeof localCtx.createOscillator === 'function' && typeof localCtx.createGain === 'function') {
              try {
                localOsc = localCtx.createOscillator();
                localOscGain = localCtx.createGain();
                localOsc.type = 'sine';
                if (localOsc.frequency) localOsc.frequency.value = 24;
                localOscGain.gain.value = 0.00004;
                localOsc.connect(localOscGain);
                localOscGain.connect(localCtx.destination);
                localOsc.start?.(0);
              } catch {
                localOsc = null;
                localOscGain = null;
              }
            }
            if (typeof localCtx.resume === 'function') { try { await localCtx.resume(); } catch {} }
            if (signal.aborted || disposed || myConnect !== connectSeq) {
              try { localOsc?.stop?.(); localOsc?.disconnect?.(); } catch {}
              try { localOscGain?.disconnect?.(); } catch {}
              try { localProcessor.onaudioprocess = null; localProcessor.disconnect(); } catch {}
              try { localSource.disconnect(); } catch {}
              try { localSink.disconnect(); } catch {}
              stopLocalCapture();
              signal.throwIfAborted();
              throw Object.assign(new Error('aborted'), { name: 'AbortError' });
            }
            stream = micStream;
            audioCtx = localCtx;
            sampleRate = localRate;
            sourceNode = localSource;
            processorNode = localProcessor;
            sinkGain = localSink;
            keepAliveOsc = localOsc;
            keepAliveGain = localOscGain;
            micStream = null;
            localCtx = null;
            setPhase('listening');
          } catch (error) {
            stopLocalCapture();
            if (signal.aborted || disposed || myConnect !== connectSeq) throw error;
            releaseCapture();
            localFallback = true;
            emitState({ fallbackLocal: true, phase: 'notes', message: '麦克风未授权或不可用，已切换为本地笔记模式。' });
          }
        },
        setMuted(nextMuted) {
          muted = Boolean(nextMuted);
          if (stream) {
            const tracks = stream.getAudioTracks?.() ?? stream.getTracks?.() ?? [];
            for (const track of tracks) {
              try { if ('enabled' in track) track.enabled = !muted; } catch {}
            }
          }
          if (muted) {
            clearPendingContinuation();
            const wasPttRecording = pttRecording;
            inSpeech = false; speechChunks = []; preRoll = [];
            speechMs = 0; captureMs = 0; silenceMs = 0; bargeMs = 0; pttRecording = false;
            emitState({ level: 0, pttActive: false });
            if (wasPttRecording && mode === 'ptt' && phase === 'listening') setPhase('ptt');
          }
        },
        setMode(nextMode) {
          clearPendingContinuation();
          mode = nextMode;
          inSpeech = false; speechChunks = []; speechMs = 0; captureMs = 0; silenceMs = 0; pttRecording = false;
          if (phase !== 'speaking' && phase !== 'thinking' && phase !== 'transcribing') {
            setPhase(nextMode === 'ptt' ? 'ptt' : 'listening');
          }
        },
        setPttActive(active) {
          if (localFallback || muted || mode !== 'ptt') return;
          if (active) {
            if (pttRecording) return;
            cancelTurn();
            speechChunks = [];
            speechMs = 0;
            captureMs = 0;
            pttRecording = true;
            setPhase('listening');
          } else if (pttRecording) {
            pttRecording = false;
            const wav = speechMs >= 160 ? mvEncodePcm16Wav(speechChunks, sampleRate) : null;
            speechChunks = [];
            speechMs = 0;
            captureMs = 0;
            if (wav) void processUtterance(wav);
            else setPhase('ptt');
          }
        },
        setTts({ provider, voice, rate, pitch, persist }) {
          userPinnedTts = true;
          const changed = Boolean(provider && provider !== ttsProvider);
          if (provider) ttsProvider = provider;
          if (voice !== undefined) ttsVoice = voice;
          else if (changed) ttsVoice = '';
          if (rate !== undefined) ttsRate = Number(rate) || 1;
          if (pitch !== undefined) ttsPitch = Number(pitch) || 0;
          if (persist && activeAgent?.agentKey && callAbort && !callAbort.signal.aborted) {
            void liveFetchJson('marshal/voice/agent-profile', {
              agentKey: activeAgent.agentKey,
              provider: ttsProvider,
              voice: ttsVoice,
              rate: ttsRate,
              pitch: ttsPitch,
            }, callAbort.signal).catch(() => {});
          }
        },
        async previewVoice(sampleText) {
          if (disposed || !callAbort || callAbort.signal.aborted) return;
          const mySeq = ++playbackSeq;
          stopAudioPlayback();
          playQueue = [];
          const previewLine = sampleText || ('你好，我是' + (activeAgent?.name || '智能体') + '，当前音色已就绪。');
          try {
            const response = await mvVoiceAuthFetch('marshal/voice/tts', {
              provider: ttsProvider,
              voice: ttsVoice || undefined,
              ...(ttsRate !== 1 ? { rate: ttsRate } : {}),
              ...(ttsPitch !== 0 ? { pitch: ttsPitch } : {}),
              text: previewLine,
            }, callAbort.signal, getFetch());
            if (!response.ok || disposed || mySeq !== playbackSeq) return;
            const decoded = await predecodeAudioBlob(await response.blob());
            if (decoded && !disposed && mySeq === playbackSeq) {
              setPhase('speaking');
              await playBlob(decoded, mySeq, { leadIn: true });
              if (!disposed && mySeq === playbackSeq && !turnAbort) {
                setPhase(localFallback ? 'notes' : (mode === 'ptt' ? 'ptt' : 'listening'));
              }
            }
          } catch {
            emitState({ message: '音色试听失败，请检查当前语音引擎配置。' });
          }
        },
        interrupt() {
          cancelTurn();
          inSpeech = false; speechChunks = []; preRoll = [];
          speechMs = 0; captureMs = 0; silenceMs = 0; bargeMs = 0;
          setPhase(localFallback ? 'notes' : (mode === 'ptt' ? 'ptt' : 'listening'));
          emitState({ message: '已打断回复。' });
        },
        async prepareStt() {
          const myCallAbort = callAbort;
          emitState({ preparingStt: true, message: '正在后台准备 SenseVoice 语音模型…' });
          try {
            const res = await liveFetchJson('marshal/voice/prepare', {}, myCallAbort?.signal);
            if (disposed || localFallback || myCallAbort?.signal?.aborted) return;
            if (res?.stt?.ready) {
              emitState({ sttNeedsPrepare: false, preparingStt: false, message: 'SenseVoice 已就绪，可以直接说话。' });
            } else {
              schedulePrepareWatch();
            }
          } catch (error) {
            if (disposed || myCallAbort?.signal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted') return;
            emitState({ preparingStt: false, message: error?.message || '触发模型准备失败。' });
          }
        },
        switchToLocalNotes() {
          cancelTurn();
          releaseCapture();
          localFallback = true;
        },
        async end({ signal, agent, targetTicketId, transcript, notes }) {
          callAbort?.abort();
          callAbort = null;
          cancelTurn();
          releaseCapture();
          const trimmedTranscript = mvTrimSummaryTranscript(transcript);
          if ((localFallback && trimmedTranscript.length === 0) || (trimmedTranscript.length === 0 && !notes?.trim())) return {};
          const timeoutCtrl = new AbortController();
          const onExternalAbort = () => timeoutCtrl.abort();
          if (signal?.aborted) timeoutCtrl.abort();
          else signal?.addEventListener?.('abort', onExternalAbort, { once: true });
          const timer = setTimeout(() => timeoutCtrl.abort(), 18_000);
          try {
            const res = await liveFetchJson('marshal/voice/summarize', {
              agentKey: agent.agentKey,
              ...(targetTicketId ? { targetTicketId } : {}),
              transcript: trimmedTranscript,
              notes: String(notes ?? '').slice(0, 3000),
            }, timeoutCtrl.signal);
            const summary = typeof res?.summary === 'string' ? res.summary : '';
            return { summary, includesNotes: Boolean(summary.trim()) };
          } catch {
            return {};
          } finally {
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', onExternalAbort);
          }
        },
        dispose() {
          disposed = true;
          connectSeq += 1;
          callAbort?.abort();
          callAbort = null;
          cancelTurn();
          releaseCapture();
          history = [];
          callbackBundles.clear();
          deferredCallbacks = [];
        },
      });
    }

    function mvVoiceDuration(ms) {
      const seconds = Math.max(0, Math.floor(ms / 1000));
      const pad = value => String(value).padStart(2, '0');
      return pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
    }
    function MvVoiceTimer({ call }) {
      const [now, setNow] = React.useState(mvVoiceNow);
      React.useEffect(() => {
        if (call.status !== 'active') return;
        let timer;
        const tick = () => {
          const time = mvVoiceNow();
          setNow(time);
          timer = setTimeout(tick, 1000 - (Math.max(0, time - call.startedAt) % 1000));
        };
        tick();
        return () => clearTimeout(timer);
      }, [call.status, call.startedAt]);
      return h('span', { className: 'mv-time', 'aria-label': '通话时长' },
        mvVoiceDuration(call.duration ?? (call.startedAt === undefined ? 0 : now - call.startedAt)));
    }
    function MvVoiceTranscript({ lines }) {
      return h('div', { className: 'mv-transcript', 'aria-label': '对话记录' },
        lines.length ? lines.map((line, index) => h('div', { key: line.id || index }, h('strong', null, line.speaker + '：'), line.text))
          : h('span', { className: 'mv-muted' }, '暂无对话记录'));
    }
    function mvVoiceGuidanceAction({ voice, call, runtime }) {
      const state = mvUseAgentTasks(runtime, call.agent.agentKey);
      const { items } = useMvSnapshot(runtime.tickets);
      const { tasks: selected, ticket } = mvSelection(state, items);
      // Keep a saved, unlinked summary usable for direct sync, but never add
      // an unselected ticket-bound summary or reuse the call's initial target.
      const saved = state.rows.find(task => task.id === call.savedId) ?? call.savedTask;
      const tasks = selected.length ? selected : saved && !saved.linkedTicketId ? [saved] : [];
      return h(MvButton, { icon: 'send', className: 'mv-guidance-action', label: call.synced ? '已同步' : mvGuidanceLabel(ticket),
        disabled: Boolean(call.busy || call.synced || !call.summary.trim()),
        onClick: () => runtime.showModal({ agent: call.agent, tasks, ticket,
          guidanceText: call.summary, onSuccess: () => voice.confirmGuidance(call) }) });
    }
    function MarshalVoiceSummaryCard({ voice, call, guidanceRuntime }) {
      const canSync = Boolean(call.targetTicketId || call.savedId);
      return h('section', { id: 'marshal-voice-detail', className: 'mv-summary-card mv-stack', role: 'region', 'aria-label': '语音纪要' },
        h('div', { className: 'mv-line' }, h(MvAvatar, { agent: call.agent }),
          h('div', { className: 'mv-copy' }, h('h2', { className: 'mv-voice-title' }, '语音纪要 · ' + call.agent.name),
            h(MvVoiceTimer, { call }))),
        h('label', { className: 'mv-stack' }, '纪要摘要',
          h('textarea', { className: 'mv-field', rows: 4, maxLength: 3000, value: call.summary,
            readOnly: Boolean(call.busy || (call.savedId && call.synced)), onChange: event => voice.editSummary(event.target.value) })),
        call.transcript.length > 0 && h('details', null, h('summary', null, '对话记录'), h(MvVoiceTranscript, { lines: call.transcript })),
        !guidanceRuntime && h('div', { className: 'mv-muted' }, call.targetTicketId ? '同步目标：关联工单群' :
          canSync ? '同步目标：智能体 1:1 直连会话' : '先保存为任务，再同步至智能体的 1:1 会话。'),
        h('div', { className: 'mv-actions' },
          h(MvButton, { icon: 'save', label: call.savedId ? '已保存' : '保存为 1:1 任务',
            disabled: Boolean(call.busy || call.savedId || !call.summary.trim()), onClick: () => void voice.saveSummary() }),
          guidanceRuntime ? h(mvVoiceGuidanceAction, { voice, call, runtime: guidanceRuntime }) :
            h(MvButton, { icon: 'send', label: call.synced ? '已同步' : '汇总同步指导',
            disabled: Boolean(call.busy || call.synced || !canSync || !call.summary.trim()), onClick: () => void voice.syncGuidance() }),
          h(MvButton, { icon: 'close', label: '关闭', disabled: Boolean(call.busy), onClick: () => voice.close() })),
        h('div', { className: 'mv-muted', role: 'status' }, call.busy ? '正在提交…' : call.message));
    }
    function MarshalVoiceCallOverlay({ voice, guidanceRuntime }) {
      const call = useMvSnapshot(voice);
      if (call.status === 'idle') return call.message ? h('div', { className: 'mv-scope mv-voice-dock' },
        h('section', { className: 'mv-voice-panel mv-line' },
          h('span', { className: 'mv-copy', role: 'status' }, call.message),
          h(MvButton, { icon: 'close', label: '关闭', iconOnly: true, onClick: () => voice.reset() }))) : null;
      const summary = call.status === 'summary';
      const connecting = call.status === 'connecting';
      const isLocal = voice.local || call.fallbackLocal;
      const phaseLabel = !isLocal && call.status === 'active' && !call.muted && mvVoicePhaseLabels[call.phase]
        ? mvVoicePhaseLabels[call.phase] : null;
      const label = call.status === 'active' && call.muted ? '已静音' : mvVoiceLabels[call.status];
      const ttsProviders = call.capabilities?.tts?.providers ?? [];
      const canInterrupt = !isLocal && call.status === 'active' && (call.phase === 'speaking' || call.phase === 'thinking' || call.phase === 'transcribing');
      const sttProgress = typeof call.capabilities?.stt?.progress === 'number'
        ? Math.round(call.capabilities.stt.progress * 100) : null;
      return h('div', { className: 'mv-scope mv-voice-dock' },
        h(MvButton, { icon: call.expanded ? 'down' : 'phone', label: label, className: 'mv-capsule',
          'aria-expanded': call.expanded, 'aria-controls': call.expanded ? 'marshal-voice-detail' : undefined,
          onClick: () => voice.setExpanded(!call.expanded) },
          (phaseLabel || label) + (call.bgTask?.status === 'running' ? ' · 办差中' : '') + ' · ' + call.agent.name, h(MvVoiceTimer, { call })),
        call.expanded && (summary ? h(MarshalVoiceSummaryCard, { voice, call, guidanceRuntime })
          : h('section', { id: 'marshal-voice-detail', className: 'mv-voice-panel mv-stack', role: 'region', 'aria-label': '语音小会话' },
            h('div', { className: 'mv-line' },
              h(MvAvatar, { agent: call.agent, breathing: call.status === 'active' && !call.muted }),
              h('div', { className: 'mv-copy' }, h('h2', { className: 'mv-voice-title' }, '语音小会话 · ' + call.agent.name),
                h('div', { className: 'mv-muted', role: 'status' }, phaseLabel ? label + ' · ' + phaseLabel : label))),
            !isLocal && call.status === 'active' && h('div', { className: 'mv-voice-meter', 'aria-hidden': true },
              h('div', { className: 'mv-voice-meter-fill', style: { width: Math.round((call.level || 0) * 100) + '%' } })),
            !isLocal && call.bgTask && call.bgTask.task && h('div', {
              className: 'mv-voice-task-bar',
              'data-status': call.bgTask.status || 'running',
              role: 'status',
              'aria-live': 'polite',
            },
              h('div', { className: 'mv-line' },
                h('span', { className: 'mv-voice-task-dot', 'aria-hidden': true }),
                h('strong', null, call.bgTask.status === 'running' ? '后台办差中' : call.bgTask.status === 'failed' ? '后台执行异常' : '后台办差已完成'),
                h('span', { className: 'mv-muted' }, call.bgTask.stepLabel || '')),
              h('div', { className: 'mv-muted mv-voice-task-desc' }, '任务：' + call.bgTask.task)),
            !isLocal && call.sttNeedsPrepare && h('div', { className: 'mv-voice-banner' },
              h('span', null, call.preparingStt
                ? ('正在准备 SenseVoice 语音识别模型' + (sttProgress !== null ? '（' + sttProgress + '%）' : '') + '…')
                : '首次通话需准备本机 SenseVoice 模型'),
              h(MvButton, { label: call.preparingStt ? '准备中…' : '准备模型', disabled: Boolean(call.preparingStt),
                onClick: () => voice.prepareStt() })),
            !isLocal && call.status === 'active' && h('div', { className: 'mv-voice-controls', role: 'group', 'aria-label': '通话设置' },
              h(MvButton, { className: 'mv-chip', label: '免提自动', 'aria-pressed': call.mode === 'vad',
                onClick: () => voice.setMode('vad') }),
              h(MvButton, { className: 'mv-chip', label: '按住说话', 'aria-pressed': call.mode === 'ptt',
                onClick: () => voice.setMode('ptt') }),
              ttsProviders.filter(item => item.id === 'edge' || item.id === 'local' || item.id === 'custom' || item.id === 'system').map(item =>
                h(MvButton, {
                  key: item.id, className: 'mv-chip',
                  label: item.id === 'edge' ? 'T1 神经语音' : item.id === 'local' ? 'T2 本地离线' : item.id === 'custom' ? 'T3 克隆接口' : '系统离线',
                  title: item.ready ? item.label : (item.installHint || item.reason || '未就绪'),
                  disabled: !item.ready,
                  'aria-pressed': call.ttsProvider === item.id,
                  onClick: () => {
                    const firstVoice = item.voices?.[0]?.id || '';
                    voice.setTts({ provider: item.id, voice: firstVoice, persist: Boolean(call.capabilities?.warmupSupported) });
                  },
                }))),
            !isLocal && call.status === 'active' && (() => {
              const activeProv = ttsProviders.find(p => p.id === call.ttsProvider);
              const voices = activeProv?.voices ?? [];
              if (!voices.length) return null;
              return h('div', { className: 'mv-voice-controls', role: 'group', 'aria-label': '音色与韵律' },
                h('select', {
                  'aria-label': '通话音色',
                  className: 'mv-field',
                  style: { width: 'auto', minWidth: 148, padding: '4px 8px', fontSize: 12 },
                  value: call.ttsVoice || voices[0]?.id || '',
                  onChange: event => voice.setTts({ provider: call.ttsProvider, voice: event.target.value, persist: true }),
                }, ...voices.map(v => h('option', { key: v.id, value: v.id }, v.label || v.id))),
                h('select', {
                  'aria-label': '通话语速',
                  className: 'mv-field',
                  style: { width: 'auto', padding: '4px 6px', fontSize: 12 },
                  value: String(call.ttsRate ?? 1),
                  onChange: event => voice.setTts({ rate: Number(event.target.value), persist: true }),
                },
                  h('option', { value: '0.85' }, '0.85x 沉稳'),
                  h('option', { value: '1' }, '1.0x 标准'),
                  h('option', { value: '1.12' }, '1.12x 干练'),
                  h('option', { value: '1.25' }, '1.25x 快速')),
                call.ttsProvider !== 'system' && call.ttsProvider !== 'local' && h('select', {
                  'aria-label': '通话音调',
                  className: 'mv-field',
                  style: { width: 'auto', padding: '4px 6px', fontSize: 12 },
                  value: String(call.ttsPitch ?? 0),
                  onChange: event => voice.setTts({ pitch: Number(event.target.value), persist: true }),
                },
                  h('option', { value: '-10' }, '低沉 -10Hz'),
                  h('option', { value: '-5' }, '浑厚 -5Hz'),
                  h('option', { value: '0' }, '原声 0Hz'),
                  h('option', { value: '5' }, '清亮 +5Hz')),
                h(MvButton, { className: 'mv-chip', label: '试听', onClick: () => voice.previewVoice() }));
            })(),
            !isLocal && call.status === 'active' && call.mode === 'ptt' && h(MvButton, {
              icon: 'mic', className: 'mv-voice-ptt',
              label: call.pttActive ? '松开发送' : '按住说话（或按住空格）',
              disabled: Boolean(call.muted),
              'aria-pressed': Boolean(call.pttActive),
              onPointerDown: event => {
                try { event?.currentTarget?.setPointerCapture?.(event.pointerId); } catch {}
                voice.setPttActive(true);
              },
              onPointerUp: () => voice.setPttActive(false),
              onPointerCancel: () => voice.setPttActive(false),
              onLostPointerCapture: () => voice.setPttActive(false),
              onBlur: () => voice.setPttActive(false),
              onKeyDown: event => { if (event.code === 'Space' && !event.repeat) { event.preventDefault(); voice.setPttActive(true); } },
              onKeyUp: event => { if (event.code === 'Space') { event.preventDefault(); voice.setPttActive(false); } },
            }),
            h('div', { className: 'mv-muted' }, isLocal ? '本地笔记模式，不录音。' : '实时语音通话中，可随时开口打断。', 'SenseVoice 听写仍可在原输入框使用。'),
            h(MvVoiceTranscript, { lines: call.transcript }),
            h('label', { className: 'mv-stack' }, '通话笔记', h('textarea', { className: 'mv-field', rows: 2,
              maxLength: 3000, value: call.notes, readOnly: call.status === 'ending', onChange: event => voice.setNotes(event.target.value) })),
            h('div', { className: 'mv-actions' },
              h(MvButton, { icon: call.muted ? 'mute' : 'mic', label: '静音', disabled: call.status !== 'active',
                'aria-pressed': call.muted, onClick: () => void voice.toggleMuted() }),
              canInterrupt && h(MvButton, { icon: 'close', label: '打断', onClick: () => voice.interrupt() }),
              !isLocal && call.status === 'active' && h(MvButton, { label: '切笔记模式', onClick: () => voice.switchToLocalNotes() }),
              h(MvButton, { icon: 'hangup', label: connecting ? '取消连接' : '挂断并生成纪要',
                className: 'mv-danger', disabled: call.status === 'ending',
                onClick: () => { if (connecting) voice.cancel(); else void voice.end(); } })),
            call.message && h('div', { className: 'mv-muted', role: 'status' }, call.message))));
    }
