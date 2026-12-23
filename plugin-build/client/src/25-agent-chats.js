    function parseDirectSseFrame(raw, onFrame) {
      let event = 'message';
      const dataLines = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') dataLines.push(value);
      }
      if (event !== 'frame' || !dataLines.length) return;
      try { onFrame(JSON.parse(dataLines.join('\n'))); } catch { /* ignore malformed frame */ }
    }

    function streamDirectSessionFrames(sessionId, signal, onFrame, onReconnected) {
      const delays = [1000, 2000, 5000];
      let retry = 0;
      let timer;
      let refreshedOnce = false;
      let rejectedProof;
      let everConnected = false;

      const clearTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
      signal.addEventListener('abort', clearTimer, { once: true });

      const loop = async () => {
        while (!signal.aborted) {
          let openedAt;
          try {
            const proof = rejectedProof !== undefined
              ? await ensureMemorySession(rejectedProof, signal)
              : (nativeMemory ? await ensureMemorySession(undefined, signal) : (memoryProof() ?? await ensureMemorySession(undefined, signal)));
            rejectedProof = undefined;
            if (signal.aborted) return;
            const url = new URL('marshal/agents/direct-session/stream?' + new URLSearchParams({ sessionId }), document.baseURI);
            const response = await fetch(url, {
              headers: {
                accept: 'text/event-stream',
                ...(typeof proof === 'string' ? { 'x-marshal-csrf': proof } : proof),
              },
              credentials: 'same-origin',
              signal,
            });
            if (signal.aborted) { void response.body?.cancel().catch(() => {}); return; }
            if (!response.ok) {
              void response.body?.cancel().catch(() => {});
              if (marshalAuthDenied(response.status) && !refreshedOnce) {
                refreshedOnce = true;
                rejectedProof = proof;
                if (nativeMemory && desktopMemorySession === proof) desktopMemorySession = undefined;
                continue;
              }
              if (marshalAuthDenied(response.status)) return;
            } else if (response.body) {
              refreshedOnce = false;
              openedAt = Date.now();
              if (everConnected) onReconnected?.();
              everConnected = true;
              const reader = response.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';
              try {
                while (!signal.aborted) {
                  const { value, done } = await reader.read();
                  if (done || signal.aborted) break;
                  buffer += decoder.decode(value, { stream: true });
                  const chunks = buffer.split(/\r?\n\r?\n/);
                  buffer = chunks.pop();
                  for (const chunk of chunks) {
                    if (signal.aborted) break;
                    parseDirectSseFrame(chunk, onFrame);
                  }
                  if (buffer.length > 1_048_576) break;
                }
              } finally {
                void reader.cancel().catch(() => {});
                reader.releaseLock();
              }
            }
          } catch (err) {
            if (signal.aborted || marshalAuthDenied(err?.status)) return;
          }
          if (signal.aborted) return;
          if (openedAt !== undefined && Date.now() - openedAt >= 30_000) retry = 0;
          const wait = delays[Math.min(retry++, delays.length - 1)];
          await new Promise(resolve => {
            timer = setTimeout(() => { timer = undefined; resolve(); }, wait);
            signal.addEventListener('abort', resolve, { once: true });
          });
        }
      };

      void loop();
    }

    function MarshalAgentEmbeddedPane({ agent, initialSessionId = '', marshalContext, SessionProvider, renderSlot,
      openSession, onStartVoice, onOpenMemory, onShowHistory, historyItems = [] }) {
      const [sessionInfo, setSessionInfo] = React.useState(null);
      const [binding, setBinding] = React.useState(null);
      const [isNativeDirect, setIsNativeDirect] = React.useState(false);
      const [loading, setLoading] = React.useState(true);
      const [error, setError] = React.useState('');
      const [catalog, setCatalog] = React.useState(null);
      const [selection, setSelection] = React.useState({ model: '', reasoning: '' });
      const [drawerOpen, setDrawerOpen] = React.useState(Boolean(agent?.isPrimary));
      const [steerDrafts, setSteerDrafts] = React.useState({});
      const [steerBusyId, setSteerBusyId] = React.useState('');
      const [steerNotice, setSteerNotice] = React.useState('');
      const bridgeRef = React.useRef(null);
      const selectionRef = React.useRef(selection);
      selectionRef.current = selection;

      const agentKey = agent?.agentKey || (agent?.squadId && agent?.id ? agent.squadId + '/' + agent.id : agent?.teamId && agent?.agentId ? agent.teamId + '/' + agent.agentId : '');

      const openTargetSession = React.useCallback(async (opts = {}) => {
        if (!agentKey) return;
        setLoading(true);
        setError('');
        try {
          const opened = await fetchJson('marshal/agents/direct-open', {
            agentKey,
            ...(opts.forceNew ? { forceNew: true } : {}),
          }, true);
          const chosenId = opts.overrideSessionId || opened?.mainSession?.id || opened?.mainSession?.sessionId;
          if (opened?.created && typeof marshalContext?.sessions?.refresh === 'function') {
            void Promise.resolve(marshalContext.sessions.refresh()).catch(() => {});
          }
          setSessionInfo({
            sessionId: chosenId,
            isPrimary: Boolean(opened?.agent?.isPrimary ?? agent?.isPrimary),
            managedSessions: Array.isArray(opened?.managedSessions) ? opened.managedSessions : [],
            subSessions: Array.isArray(opened?.subSessions) ? opened.subSessions : [],
          });
        } catch (err) {
          setError(err?.message || '无法打开智能体 1:1 会话');
        } finally {
          setLoading(false);
        }
      }, [agentKey, agent?.isPrimary]);

      React.useEffect(() => {
        void openTargetSession({ overrideSessionId: initialSessionId || '' });
      }, [openTargetSession, initialSessionId]);

      React.useEffect(() => {
        const sid = sessionInfo?.sessionId;
        const sessionsSvc = marshalContext?.sessions;
        if (!sid || (typeof sessionsSvc?.retain !== 'function' && typeof sessionsSvc?.retainAgentScope !== 'function')) return undefined;
        // Bind directly to the real local DSH session when available so native
        // file/image upload (+ menu, drag-drop, clipboard paste), attachment
        // rendering, slash commands, and composer model controls all work.
        // DSH 0.3.0+ gates BoundConversation transcript history on retainedFacets.conversation > 0.
        let directRef = null;
        let openedByRetain = false;
        try {
          const scopeCandidate = typeof sessionsSvc.retainAgentScope === 'function'
            ? sessionsSvc.retainAgentScope(sid)
            : null;
          if (typeof sessionsSvc.retain === 'function') {
            try {
              const retained = sessionsSvc.retain(sid, { source: 'marshalDirect', facets: { conversation: true } });
              if (retained?.binding?.session) {
                directRef = retained;
                openedByRetain = true;
                scopeCandidate?.release?.();
              } else {
                retained?.release?.();
              }
            } catch { /* fall back to scopeCandidate */ }
          }
          if (!directRef && scopeCandidate) {
            if (typeof scopeCandidate?.binding?.session?.open === 'function') {
              directRef = scopeCandidate;
            } else {
              scopeCandidate?.release?.();
            }
          }
        } catch { /* fall back to synthetic bridge */ }
        if (directRef) {
          setIsNativeDirect(true);
          setBinding(directRef);
          if (!openedByRetain) {
            void Promise.resolve(directRef.binding.session.open()).catch(() => {});
          } else {
            directRef.ready?.catch?.(() => {});
          }
          return () => {
            try { directRef.release?.(); } catch {}
            setBinding(null);
            setIsNativeDirect(false);
          };
        }
        setIsNativeDirect(false);
        let disposed = false;
        let historyFrames = [];
        let liveFrames = [];
        let turnOpen = false;
        let promptEpoch = 0;
        let promptPending = false;
        const abort = new AbortController();
        const target = { deviceId: 'local', agent: 'dsh', sessionId: sid };
        let bridge;
        try {
          bridge = createSessionBridge(marshalContext, target, async (op, args) => {
            if (op === 'prompt') {
              promptEpoch += 1;
              promptPending = true;
              try {
                const sel = selectionRef.current;
                const options = (sel.model || sel.reasoning) ? {
                  ...(sel.model ? { model: sel.model } : {}),
                  ...(sel.reasoning ? { reasoning: sel.reasoning } : {}),
                } : undefined;
                const res = await fetchJson('marshal/agents/direct-session/prompt', {
                  sessionId: sid,
                  text: args.text,
                  requestId: args.requestId,
                  ...(Array.isArray(args.images) && args.images.length ? { images: args.images } : {}),
                  ...(options ? { options } : {}),
                }, true);
                return { ok: Boolean(res?.ok), status: res?.status || 'accepted' };
              } finally {
                promptPending = false;
              }
            }
            if (op === 'interrupt') {
              const res = await fetchJson('marshal/agents/direct-session/interrupt', { sessionId: sid }, true);
              return { ok: Boolean(res?.ok) };
            }
            return { ok: false, code: 'unsupported' };
          }, frame => {
            liveFrames.push(frame);
          });
        } catch (err) {
          setError(err?.message || '初始化原生聊天桥失败');
          return undefined;
        }
        bridgeRef.current = bridge;
        setBinding(bridge.reference);
        bridge.availability(true, '');

        const syncHistory = async ({ reconcile = false } = {}) => {
          const epochAtStart = promptEpoch;
          try {
            const data = await fetchJson('marshal/agents/direct-session/history?' + new URLSearchParams({ sessionId: sid, limit: '100' }), undefined, true, abort.signal);
            if (disposed || abort.signal.aborted) return;
            historyFrames = Array.isArray(data?.frames) ? data.frames : [];
            if (reconcile && epochAtStart === promptEpoch && !promptPending && !turnOpen && !data?.running) {
              liveFrames = [];
              bridge.replace(historyFrames);
            } else {
              bridge.replace([...historyFrames, ...liveFrames]);
            }
            bridge.running(Boolean(data?.running || turnOpen));
          } catch { /* keep live stream view */ }
        };

        void syncHistory();

        void fetchJson('marshal/agents/direct-session/controls?' + new URLSearchParams({ sessionId: sid }), undefined, true, abort.signal)
          .then(ctrl => {
            if (disposed || !ctrl) return;
            setCatalog(ctrl);
            if (ctrl.current) setSelection({ model: ctrl.current.model || '', reasoning: ctrl.current.reasoning || '' });
          }).catch(() => {});

        streamDirectSessionFrames(sid, abort.signal, frame => {
          if (disposed) return;
          liveFrames.push(frame);
          bridge.append(frame);
          if (frame?.kind === 'turn.started') {
            turnOpen = true;
            bridge.running(true);
          }
          if (frame?.kind === 'turn.completed') {
            turnOpen = false;
            bridge.running(false);
            void syncHistory({ reconcile: true });
          }
        }, () => {
          if (!disposed) void syncHistory({ reconcile: true });
        });

        return () => {
          disposed = true;
          abort.abort();
          bridge.dispose();
          if (bridgeRef.current === bridge) bridgeRef.current = null;
          setBinding(null);
        };
      }, [sessionInfo?.sessionId, marshalContext]);

      const sendManagedSteer = async targetSid => {
        const text = (steerDrafts[targetSid] || '').trim();
        if (!text || steerBusyId) return;
        setSteerBusyId(targetSid);
        setSteerNotice('');
        try {
          await fetchJson('marshal/agents/direct-session/prompt', { sessionId: targetSid, text }, true);
          setSteerDrafts(prev => ({ ...prev, [targetSid]: '' }));
          setSteerNotice('已将指导发送至该工作区会话');
        } catch (err) {
          setSteerNotice('发送失败：' + (err?.message || err));
        } finally {
          setSteerBusyId('');
        }
      };

      const selectedModel = catalog?.models?.find(m => m.id === (selection.model || catalog?.current?.model));
      const managed = sessionInfo?.managedSessions ?? [];
      const isPrimary = Boolean(sessionInfo?.isPrimary ?? agent?.isPrimary);

      return h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
        h('header', { style: { padding: '10px 16px', borderBottom: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', flexShrink: 0 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 } },
            h(Avatar, { name: agent?.name || '?', size: 30 }),
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                h('strong', { style: { fontSize: 14 } }, agent?.name || '智能体'),
                h('span', { style: { fontSize: 11, padding: '1px 7px', borderRadius: 999, border: '1px solid ' + dswTheme.border, color: dswTheme.muted } },
                  isPrimary ? '驻机主智能体' : '专职智能体')),
              h('div', { style: { fontSize: 11, color: dswTheme.faint } },
                isPrimary ? ('独立记忆 · 自动统管本机 ' + managed.length + ' 个工作区会话') : '独立长期记忆 · 默认不绑定任何代码工作区'))),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            !isNativeDirect && catalog?.models?.length > 0 && h('select', {
              'aria-label': '对话模型',
              value: selection.model,
              style: { ...uiInput, width: 'auto', maxWidth: 210, padding: '4px 8px', fontSize: 12 },
              onChange: e => setSelection({ model: e.target.value, reasoning: '' }),
            },
              h('option', { value: '' }, '默认模型' + (catalog.current?.model ? ' (' + catalog.current.model.split('/').pop() + ')' : '')),
              ...catalog.models.map(m => h('option', { key: m.id, value: m.id }, m.label))),
            !isNativeDirect && selectedModel?.efforts?.length > 0 && h('select', {
              'aria-label': '推理强度',
              value: selection.reasoning,
              style: { ...uiInput, width: 'auto', padding: '4px 8px', fontSize: 12 },
              onChange: e => setSelection(prev => ({ ...prev, reasoning: e.target.value })),
            },
              h('option', { value: '' }, '默认强度'),
              ...selectedModel.efforts.map(ef => h('option', { key: ef, value: ef }, ef))),
            onStartVoice && h(MvButton, { icon: 'phone', label: '语音通话', onClick: () => onStartVoice(agent) }),
            onOpenMemory && h(MvButton, { label: '私有记忆', onClick: () => onOpenMemory(agent.agentId || agent.id) }),
            h(MvButton, { label: '新开单聊', disabled: loading, onClick: () => void openTargetSession({ forceNew: true }) }),
            onShowHistory && h(MvButton, { label: '历史记录', onClick: onShowHistory }),
            h(MvButton, {
              label: isPrimary ? ('名下工作区会话 (' + managed.length + ')') : ('历史切换 (' + historyItems.length + ')'),
              'aria-pressed': drawerOpen,
              onClick: () => setDrawerOpen(v => !v),
            }))),
        error && h('div', { role: 'alert', style: { margin: '8px 16px 0', padding: '8px 12px', borderRadius: 8, fontSize: 12, color: dswTheme.danger, border: '1px solid ' + dswTheme.border } }, error),
        h('div', { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' } },
          h('div', { style: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' } },
            loading && !binding
              ? h('p', { style: { margin: 'auto', color: dswTheme.muted, fontSize: 13 } }, '正在连接 ' + (agent?.name || '智能体') + '…')
              : binding && SessionProvider && renderSlot
                ? h(SessionProvider, { session: binding, key: (sessionInfo?.sessionId || '') + ':' + (binding.sessionId || '') }, renderSlot('marshal.native.body', { canSend: true, reason: '', nativeSession: isNativeDirect }))
                : h('p', { style: { margin: 'auto', color: dswTheme.muted, fontSize: 13 } }, '当前宿主环境未挂载嵌入式对话组件')),
          drawerOpen && h('aside', { 'aria-label': '名下会话与切换', style: { width: 290, flexShrink: 0, borderLeft: '1px solid ' + dswTheme.border, padding: 12, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 } },
            isPrimary && h('section', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                h('strong', { style: { fontSize: 12 } }, '本机工作区会话 (' + managed.length + ')'),
                h('button', { type: 'button', style: { ...uiButton(false), padding: '2px 8px', fontSize: 11 }, onClick: () => void openTargetSession({ overrideSessionId: sessionInfo?.sessionId }) }, '刷新')),
              steerNotice && h('div', { role: 'status', style: { fontSize: 11, color: dswTheme.muted } }, steerNotice),
              managed.length === 0
                ? h('p', { style: { fontSize: 12, color: dswTheme.faint, margin: 0 } }, '当前各代码工作区暂无活跃会话。你在左侧原生工作区开启的会话会自动归入此处统管。')
                : managed.map(ms => h('div', { key: ms.id, style: { border: '1px solid ' + dswTheme.border, borderRadius: 8, padding: 9, display: 'flex', flexDirection: 'column', gap: 6 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                      h('span', { className: ms.running ? 'mv-online' : 'mv-muted' }, h(MvIcon, { name: 'dot', size: 10 })),
                      h('span', { style: { fontSize: 12, fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: ms.title }, ms.title)),
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11, color: dswTheme.faint } },
                      h('span', null, (ms.workspaceTitle || '默认目录') + (ms.running ? ' · 运行中' : '')),
                      openSession && h('button', { type: 'button', style: { ...uiButton(false), padding: '2px 7px', fontSize: 11 }, onClick: () => openSession(ms.id) }, '进入现场')),
                    h('div', { style: { display: 'flex', gap: 4 } },
                      h('input', {
                        value: steerDrafts[ms.id] || '',
                        placeholder: '直接追发指导…',
                        style: { ...uiInput, flex: 1, padding: '4px 7px', fontSize: 11 },
                        onChange: e => setSteerDrafts(prev => ({ ...prev, [ms.id]: e.target.value })),
                        onKeyDown: e => { if (e.key === 'Enter') void sendManagedSteer(ms.id); },
                      }),
                      h('button', { type: 'button', disabled: steerBusyId === ms.id || !(steerDrafts[ms.id] || '').trim(),
                        style: { ...uiButton(true), padding: '4px 8px', fontSize: 11 }, onClick: () => void sendManagedSteer(ms.id) }, '发送'))))),
            historyItems.length > 0 && h('section', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('strong', { style: { fontSize: 12 } }, '该智能体历史单聊'),
              ...historyItems.slice(0, 12).map(item => h('button', {
                key: item.sessionId,
                type: 'button',
                style: { ...uiButton(item.sessionId === sessionInfo?.sessionId), textAlign: 'left', padding: '6px 9px', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 },
                onClick: () => setSessionInfo(prev => ({ ...(prev || {}), sessionId: item.sessionId })),
              },
                h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title || '单聊会话'),
                h('span', { style: { fontSize: 10, opacity: 0.7 } }, formatSessionTime(item.updatedAt || item.createdAt))))))));
    }

    function AgentDirectChatsView({ openSession, mvOpenDirect, onOpenAgents, onOpenMemory, onStartVoice,
      marshalContext, SessionProvider, renderSlot, initialAgentId = '', initialAgent = null }) {
      const [library, setLibrary] = React.useState(null);
      const [sessions, setSessions] = React.useState([]);
      const [selectedAgentId, setSelectedAgentId] = React.useState(initialAgentId || 'all');
      const [search, setSearch] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [renamingId, setRenamingId] = React.useState('');
      const [renameDraft, setRenameDraft] = React.useState('');
      const [summarizingId, setSummarizingId] = React.useState('');
      const [mode, setMode] = React.useState('chat');
      const [pickedSessionId, setPickedSessionId] = React.useState('');

      const load = async () => {
        const [libRes, sessRes] = await Promise.allSettled([
          loadAgentLibrary(),
          fetchJson('marshal/agents/sessions'),
        ]);
        if (libRes.status === 'fulfilled') setLibrary(libRes.value);
        if (sessRes.status === 'fulfilled') setSessions(Array.isArray(sessRes.value?.sessions) ? sessRes.value.sessions : []);
        const err = sessRes.status === 'rejected' ? sessRes.reason : (libRes.status === 'rejected' ? libRes.reason : null);
        setError(err ? friendlyError(err, '智能体单聊') : '');
      };
      React.useEffect(() => { void load(); }, []);
      React.useEffect(() => {
        if (initialAgentId) { setSelectedAgentId(initialAgentId); setMode('chat'); setPickedSessionId(''); }
      }, [initialAgentId]);

      const agents = library?.agents ?? [];
      const foundAgent = selectedAgentId !== 'all' ? agents.find(a => a.id === selectedAgentId) : undefined;
      const fallbackAgent = selectedAgentId !== 'all' && initialAgent && (initialAgent.agentId === selectedAgentId || initialAgent.id === selectedAgentId) ? initialAgent : undefined;
      const selectedAgent = (foundAgent || fallbackAgent)
        ? { ...fallbackAgent, ...foundAgent, isPrimary: Boolean(foundAgent?.isPrimary || fallbackAgent?.isPrimary) }
        : undefined;
      const canEmbedOfficial = Boolean(selectedAgent && SessionProvider && renderSlot && (typeof marshalContext?.sessions?.retain === 'function' || typeof marshalContext?.sessions?.retainAgentScope === 'function'));
      const countForAgent = agent => sessions.filter(s => s.memberId === agent.id || (s.teamId === agent.squadId && s.agentName === agent.name)).length;

      const filtered = React.useMemo(() => {
        const q = search.trim().toLowerCase();
        return sessions.filter(item => {
          if (selectedAgent) {
            const match = item.memberId === selectedAgent.id || (item.teamId === selectedAgent.squadId && item.agentName === selectedAgent.name);
            if (!match) return false;
          }
          if (q) {
            const hay = [item.title, item.agentName, item.sessionId].filter(Boolean).join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
      }, [sessions, selectedAgent, search]);

      const saveRename = async sessionId => {
        if (!sessionId) return;
        setError('');
        try {
          await fetchJson('marshal/agents/sessions/rename', { sessionId, title: renameDraft.trim() });
          setRenamingId('');
          setRenameDraft('');
          await load();
        }
        catch (e) { setError('重命名失败：' + (e.message || e)); }
      };
      const summarizeTitle = async sessionId => {
        if (!sessionId || summarizingId) return;
        setSummarizingId(sessionId);
        setError('');
        try {
          await fetchJson('marshal/agents/sessions/summarize', { sessionId, clearCustom: true });
          await load();
        }
        catch (e) { setError('总结标题失败：' + (e.message || e)); }
        finally { setSummarizingId(''); }
      };
      const startNewChat = async agent => {
        if (!agent || busy) return;
        setBusy(true);
        setError('');
        try {
          const data = await fetchJson('dsh-agents/api/run', { teamId: agent.squadId ?? agent.teamId, memberId: agent.id ?? agent.agentId, purpose: 'direct' })
            .catch(() => fetchJson('dsh-agents/api/run', { teamId: agent.squadId ?? agent.teamId, memberId: agent.id ?? agent.agentId }));
          const sessionId = data?.run?.sessionId;
          if (!sessionId) throw new Error('未能创建会话');
          await load();
          if (canEmbedOfficial) { setPickedSessionId(sessionId); setMode('chat'); }
          else if (openSession) openSession(sessionId);
        }
        catch (e) { setError('新建单聊失败：' + (e.message || e)); }
        finally { setBusy(false); }
      };

      return h('div', { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' } },
        h('aside', { style: { width: 210, flexShrink: 0, borderRight: '1px solid ' + dswTheme.border, overflow: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { style: { fontSize: 11, color: dswTheme.faint, padding: '4px 8px', fontWeight: 600 } }, '按智能体筛选'),
          h('button', {
            type: 'button',
            style: { ...tabStyle(selectedAgentId === 'all'), textAlign: 'left', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px' },
            onClick: () => { setSelectedAgentId('all'); setMode('history'); },
          }, h('span', null, '全部历史单聊'), h('span', { style: { fontSize: 11, opacity: .65 } }, String(sessions.length))),
          agents.map(agent => h('button', {
            key: agent.id, type: 'button',
            style: { ...tabStyle(selectedAgentId === agent.id), textAlign: 'left', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px' },
            onClick: () => { setSelectedAgentId(agent.id); setMode('chat'); setPickedSessionId(''); },
          },
            h(Avatar, { name: agent.name, size: 22 }),
            h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, agent.name),
            h('span', { style: { fontSize: 11, opacity: .65 } }, String(countForAgent(agent)))))),
        canEmbedOfficial && mode === 'chat'
          ? h(MarshalAgentEmbeddedPane, {
              key: (selectedAgent.id ?? selectedAgent.agentId ?? selectedAgent.agentKey) + ':' + (pickedSessionId || 'main'),
              agent: selectedAgent,
              initialSessionId: pickedSessionId,
              marshalContext,
              SessionProvider,
              renderSlot,
              openSession,
              onStartVoice,
              onOpenMemory,
              onShowHistory: () => setMode('history'),
              historyItems: filtered,
            })
          : h('div', { style: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' } },
          h('div', { style: { padding: '12px 16px', borderBottom: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 14, fontWeight: 600 } }, selectedAgent ? selectedAgent.name + ' · 单聊历史' : '全部智能体单聊历史'),
            h('input', { value: search, onChange: event => setSearch(event.target.value), placeholder: '搜索历史会话标题或智能体…', style: { ...uiInput, width: 220, marginLeft: 'auto' } }),
            canEmbedOfficial && h('button', { type: 'button', style: uiButton(true), onClick: () => setMode('chat') }, '返回实时对话'),
            !canEmbedOfficial && selectedAgent && mvOpenDirect && h(mvDirectLink, { key: selectedAgent.id, agent: selectedAgent, open: mvOpenDirect }),
            selectedAgent && h('button', { type: 'button', disabled: busy, style: uiButton(false), onClick: () => { void startNewChat(selectedAgent); } }, busy ? '创建中…' : '＋ 新建单聊'),
            h('button', { type: 'button', style: uiButton(false), onClick: () => { void load(); } }, '刷新')),
          error && h('div', { style: { padding: '8px 16px', color: dswTheme.danger, fontSize: 12 } }, error),
          h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 8 } },
            filtered.length === 0
              ? h(EmptyState, {
                title: selectedAgent ? '还没有与「' + selectedAgent.name + '」的闲聊记录' : '暂无历史单聊会话',
                hint: '点上方“＋ 新建闲聊”即可开启一段独立对话，所有历史对话都会永久留在这里。',
                action: selectedAgent ? '＋ 新建闲聊' : '管理智能体',
                onAction: () => { if (selectedAgent) void startNewChat(selectedAgent); else onOpenAgents && onOpenAgents(); },
              })
              : filtered.map(item => h('div', {
                key: item.sessionId,
                style: { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, border: '1px solid ' + dswTheme.border, background: dswTheme.layer, cursor: renamingId === item.sessionId ? 'default' : 'pointer' },
                onClick: () => {
                  if (renamingId === item.sessionId) return;
                  if (canEmbedOfficial) { setPickedSessionId(item.sessionId); setMode('chat'); }
                  else if (openSession) openSession(item.sessionId);
                },
              },
                h(Avatar, { name: item.agentName || '?', size: 30 }),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  renamingId === item.sessionId
                    ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' }, onClick: e => e.stopPropagation() },
                        h('input', {
                          value: renameDraft,
                          autoFocus: true,
                          placeholder: '输入新标题（留空恢复自动标题）',
                          style: { ...uiInput, flex: 1, padding: '4px 8px', fontSize: 12 },
                          onChange: e => setRenameDraft(e.target.value),
                          onKeyDown: e => { if (e.key === 'Enter') void saveRename(item.sessionId); if (e.key === 'Escape') setRenamingId(''); },
                        }),
                        h('button', { type: 'button', style: { ...uiButton(true), padding: '4px 9px', fontSize: 11 }, onClick: () => { void saveRename(item.sessionId); } }, '保存'),
                        h('button', { type: 'button', style: { ...uiButton(false), padding: '4px 8px', fontSize: 11 }, onClick: () => setRenamingId('') }, '取消'))
                    : h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                        h('span', { style: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: item.title }, item.title || '历史会话'),
                        item.titleSource === 'custom' && h('span', { style: { fontSize: 10, color: dswTheme.faint, border: '1px solid ' + dswTheme.border, borderRadius: 999, padding: '1px 6px', flexShrink: 0 } }, '已重命名'),
                        item.titleSource === 'auto' && h('span', { style: { fontSize: 10, color: dswTheme.faint, border: '1px solid ' + dswTheme.border, borderRadius: 999, padding: '1px 6px', flexShrink: 0 } }, '自动总结'),
                        item.archived && h('span', { style: { fontSize: 10, color: dswTheme.faint, border: '1px solid ' + dswTheme.border, borderRadius: 999, padding: '1px 6px', flexShrink: 0 } }, '已归档'),
                        item.legacyReadOnly && h('span', { title: '原独立工作区已迁出清壳，仅作历史查阅；继续对话请点「新建闲聊」', style: { fontSize: 10, color: '#f59e0b', border: '1px solid color-mix(in srgb, #f59e0b 45%, transparent)', background: 'color-mix(in srgb, #f59e0b 10%, transparent)', borderRadius: 999, padding: '1px 6px', flexShrink: 0 } }, '历史只读')),
                  h('div', { style: { fontSize: 11, color: dswTheme.faint, marginTop: 3 } },
                    [item.agentName || '智能体', formatSessionTime(item.updatedAt || item.createdAt), item.sessionId.slice(0, 8)].filter(Boolean).join(' · '))),
                renamingId !== item.sessionId && h('div', { style: { display: 'flex', gap: 6, flexShrink: 0 }, onClick: e => e.stopPropagation() },
                  h('button', { type: 'button', title: '手动重命名', style: { ...uiButton(false), padding: '5px 8px', fontSize: 11 }, onClick: () => { setRenamingId(item.sessionId); setRenameDraft(item.title || ''); } }, '重命名'),
                  h('button', { type: 'button', title: '根据会话首句重新总结标题', disabled: summarizingId === item.sessionId, style: { ...uiButton(false), padding: '5px 8px', fontSize: 11 }, onClick: () => { void summarizeTitle(item.sessionId); } }, summarizingId === item.sessionId ? '总结中…' : '自动总结'),
                  h('button', { type: 'button', style: { ...uiButton(false), padding: '5px 10px', fontSize: 11 }, onClick: () => openSession && openSession(item.sessionId) }, '打开')))))));
    }

    function pairingErrorText(code, status) {
      if (code === 'account-required') return '请先在 DeepSeek Harness 中登录账号后再生成配对码。';
      if (code === 'account-mismatch') return '当前 DSH 账号与云端 Hub 不匹配，请核对登录账号。';
      if (code === 'rate-limited') return '配对码申请过于频繁，请稍后再试。';
      if (code === 'hub-not-configured') return '当前为本机独立模式，未配置云端 Hub。';
      if (status === 404) return '本机插件尚未加载手机配对接口，请重启一次 DSH Desktop 后重试。';
      return '暂时无法从云端 Hub 获取手机配对码，请检查 Hub 连接后重试。';
    }

    function DeviceStatusDrawer({ open, onClose, status, onRefresh, onOpenRemote }) {
      const [copied, setCopied] = React.useState(false);
      const [pairOpen, setPairOpen] = React.useState(false);
      const [pairBusy, setPairBusy] = React.useState(false);
      const [pairError, setPairError] = React.useState('');
      const [pairing, setPairing] = React.useState(null);
      const [pairLeft, setPairLeft] = React.useState(0);
      const [pairCopied, setPairCopied] = React.useState(false);
      const pairAbort = React.useRef(null);
      const pairTimers = React.useRef({ tick: null, rotate: null });
      const pairCodeRef = React.useRef('');

      const clearPairTimers = () => {
        if (pairTimers.current.tick) { clearTimeout(pairTimers.current.tick); pairTimers.current.tick = null; }
        if (pairTimers.current.rotate) { clearTimeout(pairTimers.current.rotate); pairTimers.current.rotate = null; }
      };

      const stopPairing = () => {
        clearPairTimers();
        pairAbort.current?.abort();
        pairAbort.current = null;
        pairCodeRef.current = '';
        setPairOpen(false);
        setPairBusy(false);
        setPairError('');
        setPairing(null);
        setPairLeft(0);
      };

      const requestPairing = async replaceCode => {
        clearPairTimers();
        pairAbort.current?.abort();
        const ctrl = new AbortController();
        pairAbort.current = ctrl;
        setPairOpen(true);
        setPairBusy(true);
        setPairError('');
        try {
          const response = await fetch(new URL('marshal/account/pairing', document.baseURI), {
            method: 'POST',
            credentials: 'same-origin',
            signal: ctrl.signal,
            headers: { 'content-type': 'application/json', 'x-marshal-account': '1' },
            body: JSON.stringify(replaceCode ? { replace: replaceCode } : {}),
          });
          const data = await response.json().catch(() => ({}));
          if (ctrl.signal.aborted) return;
          if (!response.ok || !data?.ok || typeof data.svg !== 'string' || !data.svg.trim().startsWith('<svg') || typeof data.url !== 'string' || !data.url.startsWith('marshal://pair?') || typeof data.expiresAt !== 'number') {
            setPairError(pairingErrorText(data?.code, response.status));
            setPairBusy(false);
            return;
          }
          pairCodeRef.current = data.code || '';
          setPairing({
            code: data.code || '',
            url: data.url,
            expiresAt: data.expiresAt,
            imgSrc: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data.svg),
          });
          setPairBusy(false);
          const scheduleTick = () => {
            if (ctrl.signal.aborted) return;
            const left = Math.max(0, Math.round((data.expiresAt - Date.now()) / 1000));
            setPairLeft(left);
            if (left > 0) pairTimers.current.tick = setTimeout(scheduleTick, 1000);
          };
          scheduleTick();
          const rotateDelay = Math.max(1000, data.expiresAt - Date.now() - 5000);
          pairTimers.current.rotate = setTimeout(() => {
            if (!ctrl.signal.aborted) void requestPairing(data.code || '');
          }, rotateDelay);
        } catch (error) {
          if (ctrl.signal.aborted) return;
          setPairError(pairingErrorText(error?.code));
          setPairBusy(false);
        }
      };

      React.useEffect(() => {
        if (!open) stopPairing();
        return () => {
          clearPairTimers();
          pairAbort.current?.abort();
          pairAbort.current = null;
        };
      }, [open]);

      if (!open) return null;
      const devices = Array.isArray(status?.devices) ? status.devices : [];
      const onlineCount = devices.filter(d => d && d.online !== false).length;
      const copyUrl = () => {
        if (!status?.dashboardUrl) return;
        try { navigator.clipboard?.writeText(status.dashboardUrl); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch {}
      };
      const copyPairUrl = () => {
        if (!pairing?.url) return;
        try { navigator.clipboard?.writeText(pairing.url); setPairCopied(true); setTimeout(() => setPairCopied(false), 1800); } catch {}
      };
      return h('div', {
        style: { position: 'fixed', inset: 0, zIndex: 40, background: 'rgba(0,0,0,.35)', display: 'flex', justifyContent: 'flex-end' },
        onClick: onClose,
      },
        h('aside', {
          'aria-label': '设备与手机状态',
          style: { width: 380, maxWidth: '92vw', height: '100%', background: 'var(--dsw-alias-bg-base, #14161a)', color: dswTheme.text, borderLeft: '1px solid ' + dswTheme.border2, display: 'flex', flexDirection: 'column', boxShadow: '-8px 0 28px rgba(0,0,0,.28)' },
          onClick: event => event.stopPropagation(),
        },
          h('div', { style: { padding: '14px 18px', borderBottom: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
            h('div', { style: { fontSize: 15, fontWeight: 600 } }, '设备与手机'),
            h('button', { type: 'button', style: uiButton(false), onClick: onClose }, '关闭')),
          h('div', { style: { flex: 1, overflow: 'auto', padding: 16, display: 'grid', gap: 14, alignContent: 'start' } },
            h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid ' + dswTheme.border, background: dswTheme.layer, display: 'grid', gap: 6 } },
              h('div', { style: { fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 } },
                h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: status?.hubOnline ? '#10b981' : status?.hubConfigured ? '#f59e0b' : '#9ca3af' } }),
                status?.hubOnline ? 'Hub 已在线连接' : status?.hubConfigured ? 'Hub 连接中断' : '本机独立模式（未配置 Hub）'),
              status?.deviceId && h('div', { style: { fontSize: 11, color: dswTheme.dim } }, '本机标识：' + status.deviceId),
              status?.error && h('div', { style: { fontSize: 11, color: dswTheme.danger } }, status.error)),
            h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid ' + dswTheme.border, background: dswTheme.layer, display: 'grid', gap: 10 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                h('div', { style: { fontSize: 12, fontWeight: 600 } }, '手机 App 扫码配对'),
                pairOpen
                  ? h('button', { type: 'button', style: uiButton(false), onClick: stopPairing }, '收起')
                  : h('button', { type: 'button', style: uiButton(true), disabled: pairBusy, onClick: () => void requestPairing() }, '显示配对二维码')),
              !pairOpen && h('div', { style: { fontSize: 11, color: dswTheme.dim, lineHeight: 1.5 } },
                '打开手机 Marshal App，点击「扫码连接」直接扫描此处二维码。60 秒一次性配对码，到期前自动更换。'),
              pairOpen && h('div', { style: { display: 'grid', gap: 10, justifyItems: 'center', textAlign: 'center' } },
                pairError && h('div', { role: 'alert', style: { fontSize: 11, color: dswTheme.danger, width: '100%', textAlign: 'left' } }, pairError),
                pairing?.imgSrc && h('div', { style: { background: '#ffffff', padding: 12, borderRadius: 12, display: 'inline-flex', boxShadow: '0 2px 10px rgba(0,0,0,.18)' } },
                  h('img', { src: pairing.imgSrc, alt: '手机配对二维码', width: 220, height: 220, style: { display: 'block', width: 220, height: 220 } })),
                h('div', { role: 'status', style: { fontSize: 11, color: dswTheme.dim } },
                  pairBusy ? '正在向云端 Hub 领取配对码…'
                    : pairing ? (pairLeft > 0 ? '剩余 ' + pairLeft + ' 秒，到期前 5 秒自动更换' : '正在自动更换新配对码…')
                      : '点击下方按钮重新生成配对码'),
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' } },
                  h('button', { type: 'button', style: uiButton(false), disabled: pairBusy, onClick: () => void requestPairing(pairCodeRef.current) }, '立即换码'),
                  pairing?.url && h('button', { type: 'button', style: uiButton(false), onClick: copyPairUrl }, pairCopied ? '已复制配对链接' : '复制配对链接')))),
            h('div', { style: { display: 'grid', gap: 8 } },
              h('div', { style: { fontSize: 12, fontWeight: 600, color: dswTheme.dim } }, '在线设备（' + onlineCount + ' / ' + devices.length + '）'),
              devices.length === 0
                ? h('div', { style: { fontSize: 12, color: dswTheme.faint } }, '当前仅本机可用，连接云端 Hub 后可管理多台电脑与手机。')
                : devices.map(dev => h('div', { key: dev.deviceId || dev.id || dev.name, style: { padding: '9px 12px', borderRadius: 8, border: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                  h('div', { style: { minWidth: 0 } },
                    h('div', { style: { fontSize: 13, fontWeight: 500 } }, dev.name || dev.deviceName || dev.deviceId || dev.id),
                    h('div', { style: { fontSize: 11, color: dswTheme.faint } }, [dev.deviceId || dev.id, dev.platform].filter(Boolean).join(' · '))),
                  h('span', { style: { fontSize: 11, color: dev.online === false ? dswTheme.faint : '#10b981' } }, dev.online === false ? '离线' : '● 在线')))),
            status?.dashboardUrl && h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid ' + dswTheme.border, background: dswTheme.layer, display: 'grid', gap: 8 } },
              h('div', { style: { fontSize: 12, fontWeight: 600 } }, '云端 Hub 地址'),
              h('div', { style: { fontSize: 11, color: dswTheme.dim, wordBreak: 'break-all' } }, status.dashboardUrl),
              h('div', { style: { fontSize: 11, color: dswTheme.faint } }, 'DSH 账号模式下请直接用上方二维码配对手机，或点击下方「打开远端设备会话」在插件内自动免密登录。'),
              h('div', { style: { display: 'flex', gap: 8 } },
                h('button', { type: 'button', style: uiButton(false), onClick: copyUrl }, copied ? '已复制链接' : '复制地址'))),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', style: uiButton(true), onClick: () => { onClose(); onOpenRemote(); } }, '打开远端设备会话 →'),
              h('button', { type: 'button', style: uiButton(false), onClick: onRefresh }, '重新连接')))));
    }

    class MarshalErrorBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      componentDidUpdate(prevProps) { if (prevProps.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }); }
      render() {
        if (this.state.error) {
          return h('div', { style: { flex: 1, padding: 28, display: 'grid', gap: 10, alignContent: 'center', justifyItems: 'center', textAlign: 'center' } },
            h('div', { style: { fontSize: 14, fontWeight: 600, color: dswTheme.danger } }, '页面渲染异常'),
            h('div', { style: { fontSize: 12, color: dswTheme.dim, maxWidth: 420, wordBreak: 'break-word' } }, String(this.state.error?.message || this.state.error)),
            h('button', { type: 'button', style: uiButton(false), onClick: () => this.setState({ error: null }) }, '重新加载页面'));
        }
        return this.props.children;
      }
    }

