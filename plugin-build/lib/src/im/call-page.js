/**
 * Self-contained mobile & desktop H5 Real-Time Full-Duplex Voice Call page for WeChat & Feishu WebViews.
 * Supports:
 *  1. Same-Mac auto-upgrade (http://<lanIp>:port -> http://127.0.0.1:port Secure Context)
 *  2. Full WebRTC getUserMedia hands-free VAD + PTT + barge-in over HTTPS / localhost
 *  3. Zero-setup HTTP WeChat WebView fallback (native OS audio capture + keyboard dictation/text -> live streaming TTS voice reply)
 *  4. 1-tap jump to dedicated LAN HTTPS call endpoint + optional 1-tap iOS CA profile download
 */
function escHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function renderMobileVoiceCallHtml({
    agentName = '丞相',
    agentKey = '',
    ticket = '',
    deviceId = '',
    roleLabel = '驻机主智能体',
    httpsCallUrl = '',
    localCallUrl = '',
    localPingUrl = '',
    caCertUrl = '',
}) {
    const bootJson = JSON.stringify({
        agentName,
        agentKey,
        ticket,
        deviceId,
        roleLabel,
        httpsCallUrl,
        localCallUrl,
        localPingUrl,
        caCertUrl,
    }).replace(/</g, '\u003c');

    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
<title>语音通话 · ${escHtml(agentName)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0; min-height: 100dvh; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    background: radial-gradient(circle at 50% 18%, #1e293b 0%, #0b0f17 68%);
    color: #f8fafc; display: flex; flex-direction: column; justify-content: space-between;
    padding: calc(env(safe-area-inset-top, 14px) + 14px) 18px calc(env(safe-area-inset-bottom, 16px) + 18px);
    gap: 10px;
  }
  .top { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .avatar {
    width: 80px; height: 80px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    font-size: 30px; font-weight: 700; background: linear-gradient(135deg, #3b82f6, #1d4ed8);
    box-shadow: 0 0 0 8px rgba(59,130,246,0.14); transition: box-shadow .2s ease, transform .2s ease;
  }
  .avatar[data-speaking="true"] {
    box-shadow: 0 0 0 14px rgba(59,130,246,0.28), 0 0 32px rgba(96,165,250,0.45);
    transform: scale(1.04);
  }
  .name { font-size: 21px; font-weight: 700; letter-spacing: .02em; }
  .badge {
    font-size: 12px; color: #93c5fd; background: rgba(59,130,246,0.16);
    border: 1px solid rgba(96,165,250,0.28); padding: 3px 10px; border-radius: 999px;
  }
  .phase { font-size: 14px; color: #cbd5e1; min-height: 20px; }
  .timer { font-size: 13px; font-variant-numeric: tabular-nums; color: #64748b; }
  .meter { width: 160px; height: 5px; background: rgba(255,255,255,0.08); border-radius: 999px; overflow: hidden; }
  .meter-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #34d399, #60a5fa); transition: width 70ms linear; }
  .task-bar, .https-banner {
    display: none; width: 100%; max-width: 440px; text-align: left;
    background: rgba(30,41,59,0.82); border: 1px solid rgba(148,163,184,0.24);
    border-radius: 12px; padding: 10px 12px; font-size: 12px; line-height: 1.5;
  }
  .task-bar[data-visible="true"], .https-banner[data-visible="true"] { display: block; }
  .https-banner { background: rgba(30, 58, 138, 0.36); border-color: rgba(96, 165, 250, 0.38); }
  .task-title { font-weight: 600; color: #fde68a; margin-bottom: 2px; }
  .banner-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; align-items: center; }
  .mini-link {
    display: inline-flex; align-items: center; justify-content: center;
    padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 600;
    background: #2563eb; color: #fff; text-decoration: none; border: 1px solid #3b82f6;
  }
  .mini-link.ghost { background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.18); color: #cbd5e1; font-weight: 500; }
  .log {
    flex: 1; width: 100%; max-width: 460px; margin: 4px auto; overflow-y: auto;
    display: flex; flex-direction: column; gap: 8px; max-height: 36dvh; padding: 4px 2px;
  }
  .msg {
    padding: 9px 13px; border-radius: 14px; font-size: 14px; line-height: 1.48;
    max-width: 88%; word-break: break-word;
  }
  .msg.user { align-self: flex-end; background: #2563eb; color: #fff; border-bottom-right-radius: 4px; }
  .msg.agent { align-self: flex-start; background: rgba(30,41,59,0.92); color: #f1f5f9; border: 1px solid rgba(148,163,184,0.18); border-bottom-left-radius: 4px; }
  .controls { display: flex; flex-direction: column; align-items: center; gap: 10px; width: 100%; max-width: 440px; margin: 0 auto; }
  .ptt-btn {
    display: none; width: 100%; padding: 15px; border-radius: 16px; border: 1px solid rgba(96,165,250,0.4);
    background: rgba(37,99,235,0.24); color: #e2e8f0; font-size: 16px; font-weight: 600;
    user-select: none; -webkit-user-select: none; touch-action: none;
  }
  .ptt-btn[data-visible="true"] { display: block; }
  .ptt-btn[data-active="true"] { background: #2563eb; color: #fff; transform: scale(0.99); }
  .quick-bar {
    display: flex; width: 100%; gap: 8px; align-items: center;
  }
  .quick-input {
    flex: 1; min-width: 0; padding: 10px 13px; border-radius: 999px;
    border: 1px solid rgba(148,163,184,0.28); background: rgba(15,23,42,0.78);
    color: #f8fafc; font-size: 14px; outline: none;
  }
  .quick-input:focus { border-color: #60a5fa; }
  .row { display: flex; gap: 10px; justify-content: center; width: 100%; flex-wrap: wrap; }
  .btn {
    padding: 11px 18px; border-radius: 999px; border: 1px solid rgba(148,163,184,0.25);
    background: rgba(30,41,59,0.9); color: #f8fafc; font-size: 14px; font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  }
  .btn.primary { background: #16a34a; border-color: #22c55e; padding: 13px 28px; font-size: 15px; }
  .btn.blue { background: #2563eb; border-color: #3b82f6; }
  .btn.danger { background: #dc2626; border-color: #ef4444; padding: 11px 22px; }
</style>
</head>
<body>
  <div class="top">
    <div class="avatar" id="avatar">${escHtml(String(agentName).slice(0, 1))}</div>
    <div class="name">${escHtml(agentName)}</div>
    <div class="badge">${escHtml(roleLabel)} · 调度官直连实时通话</div>
    <div class="phase" id="phase">点击下方「开始通话」接通</div>
    <div class="timer" id="timer">00:00</div>
    <div class="meter"><div class="meter-fill" id="meter"></div></div>
    <div class="https-banner" id="httpsBanner">
      <div id="httpsHint" style="color:#dbeafe"></div>
      <div class="banner-actions">
        <a class="mini-link" id="httpsJumpBtn" href="#" style="display:none">🔒 切换 HTTPS 开启免提实时麦克风</a>
        <a class="mini-link ghost" id="caCertBtn" href="#" style="display:none">安装本机信任证书（免警告）</a>
      </div>
    </div>
    <div class="task-bar" id="taskBar">
      <div class="task-title" id="taskTitle">后台办差中</div>
      <div id="taskStep" style="color:#cbd5e1"></div>
    </div>
  </div>

  <div class="log" id="log"></div>

  <div class="controls">
    <button type="button" class="ptt-btn" id="pttBtn">按住说话 · 松开发送</button>

    <div class="quick-bar">
      <label class="btn blue" id="clipLabel" style="display:none;padding:10px 14px;flex-shrink:0">
        🎙️ 录音说
        <input type="file" id="clipInput" accept="audio/*" capture style="display:none" />
      </label>
      <input type="text" class="quick-input" id="textInput" placeholder="点键盘🎤听写或打字，智能体即时开口回话…" enterkeyhint="send" />
      <button type="button" class="btn blue" id="sendTextBtn" style="padding:10px 15px;flex-shrink:0">发送</button>
    </div>

    <div class="row" id="idleRow">
      <button type="button" class="btn primary" id="startBtn">📞 开始通话</button>
    </div>
    <div class="row" id="activeRow" style="display:none">
      <button type="button" class="btn" id="modeBtn">切换按住说</button>
      <button type="button" class="btn" id="muteBtn">静音</button>
      <button type="button" class="btn danger" id="endBtn">挂断</button>
    </div>
  </div>

<script>
(() => {
  const BOOT = ${bootJson};
  const el = id => document.getElementById(id);
  const isWechat = /MicroMessenger/i.test(navigator.userAgent || '');
  const hasRealtimeMic = () => Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

  // 1. Same-Mac auto-upgrade: if user tapped LAN HTTP link inside Mac WeChat, hop to 127.0.0.1 Secure Context!
  if (location.protocol === 'http:' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost' && BOOT.localPingUrl && BOOT.localCallUrl) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 320);
    fetch(BOOT.localPingUrl, { mode: 'cors', signal: c.signal })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        clearTimeout(t);
        if (d && d.ok) location.replace(BOOT.localCallUrl);
      })
      .catch(() => clearTimeout(t));
  }

  let audioCtx = null, micStream = null, procNode = null, active = false, muted = false, mode = 'vad';
  let inSpeech = false, speechChunks = [], silenceFrames = 0, preRoll = [];
  let pttDown = false, history = [], playQueue = [], playing = false, playbackSeq = 0;
  let startTs = 0, timerId = null, eventsAbort = null, turnAbort = null, eventsRunning = false;

  const resolvedDeviceId = BOOT.deviceId || new URLSearchParams(location.search).get('deviceId') || '';
  const headers = () => ({
    'Content-Type': 'application/json',
    'x-marshal-call-ticket': BOOT.ticket,
    ...(resolvedDeviceId ? { 'x-marshal-device-id': resolvedDeviceId } : {}),
  });
  const setPhase = text => { el('phase').textContent = text; };
  const appendLog = (id, role, text) => {
    if (!text) return;
    let node = document.querySelector('[data-msg-id="' + id + '"]');
    if (!node) {
      node = document.createElement('div');
      node.className = 'msg ' + role;
      node.dataset.msgId = id;
      el('log').appendChild(node);
    }
    node.textContent = text;
    el('log').scrollTop = el('log').scrollHeight;
  };

  function setupEnvironmentHints() {
    if (hasRealtimeMic()) return;
    el('clipLabel').style.display = 'inline-flex';
    el('startBtn').textContent = '🔊 接通语音对讲';
    const onHttps = location.protocol === 'https:';
    const canUpgradeHttps = !onHttps && Boolean(BOOT.httpsCallUrl);
    if (canUpgradeHttps || isWechat) {
      el('httpsBanner').dataset.visible = 'true';
      el('httpsHint').textContent = onHttps
        ? '当前内置浏览器未开放常驻麦克风：可直接使用下方「🎙️ 录音说」或手机键盘🎤语音听写与智能体实时语音对讲，或点右上角 ⋯ 用系统默认浏览器（Safari）打开开启全双工免提通话。'
        : isWechat
          ? '当前为微信内置 HTTP 页面：您可直接使用下方「🎙️ 录音说」或手机键盘🎤语音输入听智能体实时开口回话；若需全自动免提对讲，请点右上角 ⋯ 用默认浏览器（Safari）打开后切换 HTTPS 专线。'
          : '当前 HTTP 地址受浏览器安全策略限制，无法常驻免提拾音：点击下方切至 HTTPS 专线即可开启全双工免提通话。';
      if (canUpgradeHttps) {
        el('httpsJumpBtn').href = BOOT.httpsCallUrl;
        el('httpsJumpBtn').style.display = 'inline-flex';
      }
      if (!onHttps && BOOT.caCertUrl) {
        el('caCertBtn').href = BOOT.caCertUrl;
        el('caCertBtn').style.display = 'inline-flex';
      }
    }
  }
  setupEnvironmentHints();

  function ensureAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && AC) audioCtx = new AC();
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function arrayBufferToBase64(buf) {
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function encodeWav(chunks, sampleRate) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const pcm = new Int16Array(total);
    let off = 0;
    for (const c of chunks) {
      for (let i = 0; i < c.length; i++) {
        const s = Math.max(-1, Math.min(1, c[i]));
        pcm[off++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    }
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    new Uint8Array(buf, 44).set(new Uint8Array(pcm.buffer));
    return arrayBufferToBase64(buf);
  }

  function b64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  async function drainAudio(seq) {
    if (playing) return;
    playing = true;
    el('avatar').dataset.speaking = 'true';
    try {
      while (active && seq === playbackSeq && playQueue.length > 0) {
        const item = await playQueue.shift();
        if (!item || seq !== playbackSeq || !active) continue;
        ensureAudioContext();
        if (audioCtx && audioCtx.decodeAudioData) {
          try {
            const decoded = await audioCtx.decodeAudioData(item.buf.slice(0));
            const lead = Math.round(decoded.sampleRate * 0.18);
            const padded = audioCtx.createBuffer(decoded.numberOfChannels, decoded.length + lead, decoded.sampleRate);
            for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
              padded.getChannelData(ch).set(decoded.getChannelData(ch), lead);
            }
            await new Promise(res => {
              const src = audioCtx.createBufferSource();
              src.buffer = padded;
              src.connect(audioCtx.destination);
              src.onended = res;
              src.start();
            });
            continue;
          } catch {}
        }
        await new Promise(res => {
          const url = URL.createObjectURL(new Blob([item.buf], { type: item.mime || 'audio/mpeg' }));
          const a = new Audio(url);
          a.onended = () => { URL.revokeObjectURL(url); res(); };
          a.onerror = () => { URL.revokeObjectURL(url); res(); };
          a.play().catch(res);
        });
      }
    } finally {
      playing = false;
      el('avatar').dataset.speaking = 'false';
      if (active && !inSpeech && !pttDown) {
        setPhase(!micStream ? '已接通：点击「🎙️ 录音说」或在下方发话' : (mode === 'ptt' ? '按住按钮说话' : '正在聆听…'));
      }
    }
  }

  async function readSse(res, signal, onEvent) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split(/\r?\n\r?\n/);
        buf = parts.pop() || '';
        for (const block of parts) {
          let ev = 'message', dataLines = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length) {
            try { onEvent(ev, JSON.parse(dataLines.join('\n'))); } catch {}
          }
        }
      }
    } finally { reader.releaseLock(); }
  }

  function updateTaskUi(task) {
    const bar = el('taskBar');
    if (!task || !task.task) { bar.dataset.visible = 'false'; return; }
    bar.dataset.visible = 'true';
    el('taskTitle').textContent = (task.status === 'running' ? '⏳ 后台办差中' : task.status === 'failed' ? '⚠ 后台执行异常' : '✅ 后台办差已完成') + ' · ' + task.task;
    el('taskStep').textContent = task.stepLabel || '';
  }

  function ensureActiveSession() {
    ensureAudioContext();
    if (!active) {
      active = true;
      startTs = Date.now();
      el('idleRow').style.display = 'none';
      el('activeRow').style.display = 'flex';
      if (!micStream) {
        el('modeBtn').style.display = 'none';
        el('muteBtn').style.display = 'none';
      } else {
        el('modeBtn').style.display = '';
        el('muteBtn').style.display = '';
      }
      clearInterval(timerId);
      timerId = setInterval(() => {
        const s = Math.floor((Date.now() - startTs) / 1000);
        el('timer').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
      }, 1000);
    }
    if (!eventsRunning) startEventsStream();
  }

  function startEventsStream() {
    eventsRunning = true;
    eventsAbort?.abort();
    eventsAbort = new AbortController();
    const sig = eventsAbort.signal;
    fetch('/marshal/voice/warmup', {
      method: 'POST', headers: headers(), body: JSON.stringify({ agentKey: BOOT.agentKey }),
    }).catch(() => {});
    fetch('/marshal/voice/capabilities', { headers: headers() })
      .then(r => r.ok ? r.json() : null)
      .then(caps => {
        if (caps?.stt?.available && !caps?.stt?.ready) {
          fetch('/marshal/voice/prepare', { method: 'POST', headers: headers(), body: '{}' }).catch(() => {});
        }
      })
      .catch(() => {});

    (async () => {
      while (active && !sig.aborted) {
        try {
          const res = await fetch('/marshal/voice/events?' + new URLSearchParams({ agentKey: BOOT.agentKey, ticket: BOOT.ticket, ...(resolvedDeviceId ? { deviceId: resolvedDeviceId } : {}) }), { headers: headers(), signal: sig });
          if (res.ok && res.body) {
            await readSse(res, sig, (ev, data) => {
              if (ev === 'task-status') updateTaskUi(data);
              else if (ev === 'callback-sentence' && data?.text) {
                appendLog('cb-' + data.taskId, 'agent', data.text);
              } else if (ev === 'callback-audio' && data?.audioBase64) {
                playQueue.push(Promise.resolve({ buf: b64ToArrayBuffer(data.audioBase64), mime: data.mime }));
                setPhase(BOOT.agentName + ' 正在主动回禀…');
                drainAudio(playbackSeq);
              } else if (ev === 'callback-done' && data?.text) {
                appendLog('cb-' + data.taskId, 'agent', data.text);
                history = [...history.slice(-10), { role: 'assistant', text: data.text }];
              }
            });
          }
        } catch {}
        await new Promise(r => setTimeout(r, 1500));
      }
      eventsRunning = false;
    })();
  }

  async function runSpokenTurn(userText, ctrl, mySeq) {
    const turnId = String(Date.now());
    appendLog('u-' + turnId, 'user', userText);
    setPhase(BOOT.agentName + ' 正在思考…');

    const slots = new Map();
    const slotOf = idx => {
      if (!slots.has(idx)) {
        let resolve; const p = new Promise(r => { resolve = r; });
        slots.set(idx, { p, resolve });
      }
      return slots.get(idx);
    };

    const turnRes = await fetch('/marshal/voice/turn', {
      method: 'POST', headers: headers(), signal: ctrl.signal,
      body: JSON.stringify({ agentKey: BOOT.agentKey, text: userText, history, inlineTts: true }),
    });
    if (!turnRes.ok || !turnRes.body) {
      setPhase('通话请求失败 (' + turnRes.status + ')');
      return;
    }
    let replyText = '';
    await readSse(turnRes, ctrl.signal, (ev, data) => {
      if (ev === 'delta' && data?.text) {
        replyText += data.text;
        appendLog('a-' + turnId, 'agent', replyText);
      } else if (ev === 'sentence') {
        const s = slotOf(data.index ?? 0);
        playQueue.push(s.p);
        setPhase(BOOT.agentName + ' 正在回答…');
        drainAudio(mySeq);
      } else if (ev === 'audio' && data?.audioBase64) {
        slotOf(data.index ?? 0).resolve({ buf: b64ToArrayBuffer(data.audioBase64), mime: data.mime });
      } else if (ev === 'audio-error') {
        slotOf(data.index ?? 0).resolve(null);
      } else if (ev === 'task-status') {
        updateTaskUi(data);
      } else if (ev === 'done') {
        const finalTxt = (data?.text || replyText).trim();
        if (finalTxt) {
          appendLog('a-' + turnId, 'agent', finalTxt);
          history = [...history.slice(-10), { role: 'user', text: userText }, { role: 'assistant', text: finalTxt }];
        }
        for (const s of slots.values()) s.resolve(null);
      }
    });
  }

  async function submitAudioBase64(audioB64, mimeType) {
    ensureActiveSession();
    turnAbort?.abort();
    const ctrl = new AbortController();
    turnAbort = ctrl;
    const mySeq = ++playbackSeq;
    playQueue = [];
    setPhase('正在识别语音…');
    try {
      const sttRes = await fetch('/marshal/voice/transcribe', {
        method: 'POST', headers: headers(), signal: ctrl.signal,
        body: JSON.stringify({ audioBase64: audioB64, mime: mimeType || 'audio/wav' }),
      });
      const stt = await sttRes.json();
      const userText = (stt?.text || '').trim();
      if (!userText) {
        setPhase(!micStream ? '未听清，请再录一次或输入文字' : (mode === 'ptt' ? '按住按钮说话' : '正在聆听…'));
        return;
      }
      await runSpokenTurn(userText, ctrl, mySeq);
    } catch {
      if (!ctrl.signal.aborted) setPhase('网络波动，请重试');
    }
  }

  async function submitUtterance(chunks) {
    if (!active || chunks.length < 2) return;
    const wavB64 = encodeWav(chunks, (audioCtx && audioCtx.sampleRate) || 16000);
    await submitAudioBase64(wavB64, 'audio/wav');
  }

  async function submitTypedText() {
    const inp = el('textInput');
    const txt = (inp.value || '').trim();
    if (!txt) return;
    inp.value = '';
    ensureActiveSession();
    turnAbort?.abort();
    const ctrl = new AbortController();
    turnAbort = ctrl;
    const mySeq = ++playbackSeq;
    playQueue = [];
    try {
      await runSpokenTurn(txt, ctrl, mySeq);
    } catch {
      if (!ctrl.signal.aborted) setPhase('网络波动，请重试');
    }
  }

  async function startCall() {
    ensureAudioContext();
    if (!hasRealtimeMic()) {
      ensureActiveSession();
      setPhase('已接通语音播报：点「🎙️ 录音说」或在下方发话');
      return;
    }
    try {
      setPhase('正在申请麦克风…');
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const src = audioCtx.createMediaStreamSource(micStream);
      procNode = audioCtx.createScriptProcessor(2048, 1, 1);
      const zero = audioCtx.createGain();
      zero.gain.value = 0;
      src.connect(procNode);
      procNode.connect(zero);
      zero.connect(audioCtx.destination);

      ensureActiveSession();
      setPhase('正在聆听（直接开口即可）…');

      procNode.onaudioprocess = ev => {
        if (!active || muted) { el('meter').style.width = '0%'; return; }
        const ch = ev.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
        const rms = Math.sqrt(sum / ch.length);
        el('meter').style.width = Math.min(100, Math.round(rms * 420)) + '%';
        const copy = new Float32Array(ch);

        if (mode === 'ptt') {
          if (pttDown) speechChunks.push(copy);
          return;
        }
        if (rms > 0.022) {
          if (!inSpeech) {
            inSpeech = true;
            playbackSeq += 1; playQueue = []; turnAbort?.abort();
            speechChunks = [...preRoll];
            setPhase('正在听您说…');
          }
          silenceFrames = 0;
          speechChunks.push(copy);
        } else if (inSpeech) {
          speechChunks.push(copy);
          silenceFrames += 1;
          if (silenceFrames >= 8) {
            const captured = speechChunks;
            inSpeech = false; speechChunks = []; silenceFrames = 0;
            submitUtterance(captured);
          }
        } else {
          preRoll.push(copy);
          if (preRoll.length > 4) preRoll.shift();
        }
      };
    } catch (err) {
      el('clipLabel').style.display = 'inline-flex';
      ensureActiveSession();
      setPhase('免提麦克风未授权，已切换「🎙️ 录音说 / 文字听语音」模式');
    }
  }

  function stopCall() {
    active = false;
    eventsRunning = false;
    clearInterval(timerId);
    eventsAbort?.abort();
    turnAbort?.abort();
    try { procNode?.disconnect(); } catch {}
    try { micStream?.getTracks().forEach(t => t.stop()); } catch {}
    micStream = null;
    procNode = null;
    el('activeRow').style.display = 'none';
    el('pttBtn').dataset.visible = 'false';
    el('idleRow').style.display = 'flex';
    setPhase('通话已结束');
  }

  el('startBtn').onclick = startCall;
  el('endBtn').onclick = stopCall;
  el('sendTextBtn').onclick = submitTypedText;
  el('textInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitTypedText();
    }
  });
  el('clipInput').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    ensureAudioContext();
    const buf = await file.arrayBuffer();
    await submitAudioBase64(arrayBufferToBase64(buf), file.type || 'audio/mp4');
  });

  el('muteBtn').onclick = () => {
    muted = !muted;
    if (micStream) micStream.getAudioTracks().forEach(t => { t.enabled = !muted; });
    el('muteBtn').textContent = muted ? '取消静音' : '静音';
  };
  el('modeBtn').onclick = () => {
    mode = mode === 'vad' ? 'ptt' : 'vad';
    inSpeech = false; speechChunks = [];
    el('pttBtn').dataset.visible = mode === 'ptt' ? 'true' : 'false';
    el('modeBtn').textContent = mode === 'ptt' ? '切回免提' : '切换按住说';
    setPhase(mode === 'ptt' ? '按住上方按钮说话' : '正在聆听…');
  };
  const pttStart = e => {
    e.preventDefault();
    if (!active || mode !== 'ptt') return;
    pttDown = true; speechChunks = []; playbackSeq += 1; playQueue = []; turnAbort?.abort();
    el('pttBtn').dataset.active = 'true';
    setPhase('正在录音，松开发送…');
  };
  const pttEnd = e => {
    e.preventDefault();
    if (!pttDown) return;
    pttDown = false;
    el('pttBtn').dataset.active = 'false';
    const captured = speechChunks; speechChunks = [];
    submitUtterance(captured);
  };
  el('pttBtn').addEventListener('pointerdown', pttStart);
  el('pttBtn').addEventListener('pointerup', pttEnd);
  el('pttBtn').addEventListener('pointercancel', pttEnd);
})();
</script>
</body>
</html>`;
}
