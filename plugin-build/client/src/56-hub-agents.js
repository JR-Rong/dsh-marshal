    const MV_HUB_AGENT_TOPICS = [...MV_HUB_TASK_TOPICS, 'agents.changed', 'groups.changed', 'im.changed'];
    async function mvHubAgentDirectory(signal) {
      const overview = await MV_HUB_OVERVIEW(signal);
      const rows = overview.agents?.items ?? [];
      const counts = {};
      // Bound concurrency: each directory member may have a separate task list.
      for (let index = 0; index < rows.length && !signal.aborted; index += 6) {
        await Promise.all(rows.slice(index, index + 6).map(async agent => {
          try {
            const result = await fetchJson('marshal/agent-tasks?' + new URLSearchParams({ agentKey: agent.agentKey }), undefined, true, signal);
            const tasks = result.tasks ?? [];
            counts[agent.agentKey] = { total: tasks.length, done: tasks.filter(task => task.status === 'done').length };
          } catch { /* Keep the directory usable if one member's task list is unavailable. */ }
        }));
      }
      return { overview, counts };
    }
    const MV_HUB_AGENT_READS = {
      directory: mvHubAgentDirectory, devices: MV_HUB_DEVICES,
      rosters: signal => fetchJson('marshal/rosters/state', undefined, true, signal),
      workspaces: MV_HUB_KANBAN_READS.workspaces,
      library: signal => loadAgentLibrary(signal, true),
      im: signal => fetchJson('marshal/im/state', undefined, true, signal).catch(() => null),
    };

    function MarshalHubAgentsView({ marshalContext, onOpenChats, onOpenMemory, openSession, mvOpenDirect, onStartVoice, initialSubTab = 'pool' }) {
      const [data, refresh, patchSnapshot] = mvUseHubSnapshot(MV_HUB_AGENT_TOPICS, MV_HUB_AGENT_READS);
      const action = mvUseHubAction(refresh);
      const [sub, setSub] = React.useState(initialSubTab);
      const [drawer, setDrawer] = React.useState(false);
      const [workspaceId, setWorkspace] = React.useState('');
      const [draft, setDraft] = React.useState(null);
      const [creating, setCreating] = React.useState(false);
      const [newAgent, setNewAgent] = React.useState({ name: '', brief: '', model: '', permission: 'workspace-write' });
      const [voiceHubOpen, setVoiceHubOpen] = React.useState(false);
      const [imHubOpen, setImHubOpen] = React.useState(false);
      const [voiceCaps, setVoiceCaps] = React.useState(null);
      const [customDraft, setCustomDraft] = React.useState({
        enabled: false, protocol: 'openai-speech', endpoint: '', apiKey: '', clearApiKey: false,
        hasApiKey: false, apiKeyPreview: '', model: '', defaultVoice: '', voices: [],
      });
      const [editingVoiceKey, setEditingVoiceKey] = React.useState('');
      const [editingImKey, setEditingImKey] = React.useState('');
      const [agentVoiceDraft, setAgentVoiceDraft] = React.useState({ provider: 'edge', voice: '', rate: '1', pitch: '0' });
      const [voiceNotice, setVoiceNotice] = React.useState('');
      const [previewBusy, setPreviewBusy] = React.useState(false);
      const previewAudioRef = React.useRef(null);
      const stopVoicePreview = () => {
        if (!previewAudioRef.current) return;
        try {
          previewAudioRef.current.source?.stop?.();
          previewAudioRef.current.source?.disconnect?.();
          previewAudioRef.current.ctx?.close?.();
          previewAudioRef.current.audio?.pause?.();
          if (previewAudioRef.current.url && typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(previewAudioRef.current.url);
        } catch {}
        previewAudioRef.current = null;
      };
      React.useEffect(() => () => stopVoicePreview(), []);
      const loadVoiceMeta = async signal => {
        const [caps, cfg] = await Promise.all([
          fetchJson('marshal/voice/capabilities', undefined, true, signal),
          fetchJson('marshal/voice/config', undefined, true, signal),
        ]);
        if (signal?.aborted) return;
        setVoiceCaps(caps);
        const ct = cfg?.customTts ?? {};
        setCustomDraft({
          enabled: Boolean(ct.enabled),
          protocol: ct.protocol === 'marshal-json' ? 'marshal-json' : 'openai-speech',
          endpoint: ct.endpoint || '',
          apiKey: '',
          clearApiKey: false,
          hasApiKey: Boolean(ct.hasApiKey),
          apiKeyPreview: ct.apiKeyPreview || '',
          model: ct.model || '',
          defaultVoice: ct.defaultVoice || '',
          voices: Array.isArray(ct.voices) ? ct.voices.map(v => ({ id: v.id || '', label: v.label || '', refAudio: v.refAudio || '' })) : [],
        });
      };
      const playVoicePreview = async ({ provider, voice, rate, pitch, agentKey, sampleName }) => {
        stopVoicePreview();
        setPreviewBusy(true);
        setVoiceNotice('正在合成试听音频…');
        try {
          const res = await mvVoiceAuthFetch('marshal/voice/tts', {
            text: '皇上万福金安，我是' + (sampleName || '您的专属幕僚') + '，随时听候差遣。',
            ...(agentKey ? { agentKey } : {}),
            ...(provider ? { provider } : {}),
            ...(voice ? { voice } : {}),
            rate: Number(rate) || 1,
            pitch: Number(pitch) || 0,
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => null);
            throw new Error(errJson?.message || ('HTTP ' + res.status));
          }
          const blob = await res.blob();
          const AudioCtxCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
          if (AudioCtxCtor && typeof blob.arrayBuffer === 'function') {
            const ctx = new AudioCtxCtor();
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') await ctx.resume().catch(() => {});
            const decoded = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
            const padded = typeof mvPrependLeadInBuffer === 'function' ? mvPrependLeadInBuffer(ctx, decoded, 0.24) : decoded;
            const source = ctx.createBufferSource();
            source.buffer = padded;
            source.connect(ctx.destination);
            previewAudioRef.current = { ctx, source };
            source.onended = () => {
              try { void ctx.close?.(); } catch {}
              if (previewAudioRef.current?.source === source) previewAudioRef.current = null;
            };
            source.start((ctx.currentTime || 0) + 0.02);
          } else if (typeof URL?.createObjectURL === 'function' && typeof globalThis.Audio === 'function') {
            const url = URL.createObjectURL(blob);
            const audio = new globalThis.Audio(url);
            previewAudioRef.current = { audio, url };
            const cleanup = () => {
              try { URL.revokeObjectURL(url); } catch {}
              if (previewAudioRef.current?.url === url) previewAudioRef.current = null;
            };
            audio.onended = cleanup;
            audio.onerror = cleanup;
            await audio.play();
          }
          setVoiceNotice('正在播放试听音色');
        } catch (err) {
          setVoiceNotice('试听失败：' + (err?.message || String(err)));
        } finally {
          setPreviewBusy(false);
        }
      };
      const overview = data.directory?.overview;
      const workspaces = (data.workspaces?.workspaces ?? data.library?.workspaces ?? []).filter(row => !isPseudoAgentWorkspace(row));
      const workspace = workspaceId || (workspaces.length === 1 ? workspaces[0].id : '');
      const saved = data.rosters?.rosters?.[workspace];
      const roster = draft ?? saved ?? {};
      const library = new Map((data.library?.agents ?? []).map(member => [member.squadId + '/' + member.id, member]));
      const teams = new Map();
      const agents = (overview?.agents?.items ?? []).map(agent => {
        const id = agent.teamId + '/' + agent.agentId;
        const local = library.get(id);
        const teamName = local?.teamName || agent.teamName || agent.teamId;
        const member = { ...local, ...agent, global: agent.global || local?.global,
          teamGlobal: isAgentTeam({ name: teamName }), rosterId: id, teamName };
        if (!teams.has(agent.teamId)) teams.set(agent.teamId, { name: member.teamName, members: [] });
        teams.get(agent.teamId).members.push(member);
        return member;
      });
      const candidates = agents.filter(agent => agent.global || agent.teamGlobal || !agent.workspaceId || agent.workspaceId === workspace);
      const options = candidates.map(agent => [agent.rosterId, agent.name || agent.agentId]);
      const devices = new Map();
      const deviceStatus = data.devices;
      const host = overview?.host;
      for (const row of deviceStatus?.devices ?? []) {
        const id = row?.deviceId || row?.id;
        if (id) devices.set(id, { ...devices.get(id), ...row, deviceId: id });
      }
      const localId = host?.deviceId || deviceStatus?.deviceId;
      if (localId) devices.set(localId, { ...devices.get(localId), ...host, deviceId: localId, online: true });
      const save = () => action.run(async signal => {
        const result = await fetchJson('marshal/rosters/save', { workspaceId: workspace,
          leaderId: roster.leaderId || undefined, coderId: roster.coderId || undefined, reviewerId: roster.reviewerId || undefined,
          members: roster.members ?? [] }, true, signal);
        if (!signal.aborted) {
          if (result.rosters) patchSnapshot({ rosters: result });
          setDraft(null); action.setNotice('已保存工作区默认阵容');
        }
      });
      return h('section', { className: 'mv-scope mv-room', 'aria-label': '智能体与集群' },
        h('header', { className: 'mv-actions mv-agents-top' }, h('h2', { className: 'mv-copy mv-voice-title' }, '智能体与集群'),
          h(MvButton, { icon: 'plus', label: creating ? '收起新建' : '新建智能体', onClick: () => { setSub('pool'); setCreating(v => !v); } }),
          h(MvButton, { icon: 'chat', label: '发起群聊', onClick: () => { window.dispatchEvent(new CustomEvent('marshal:tab', { detail: 'groups' })); } }),
          onOpenChats && h(MvButton, { label: '单聊与历史', onClick: onOpenChats }),
          h(MvButton, {
            label: voiceHubOpen ? '收起音色接口' : '音色与克隆接口',
            'aria-expanded': voiceHubOpen,
            onClick: () => {
              const next = !voiceHubOpen;
              setVoiceHubOpen(next);
              setVoiceNotice('');
              if (next) action.run(signal => loadVoiceMeta(signal));
            },
          }),
          h(MvButton, {
            label: imHubOpen ? '收起微信/飞书' : '微信与飞书',
            'aria-expanded': imHubOpen,
            onClick: () => setImHubOpen(v => !v),
          }),
          h(MvButton, { label: '设备节点', 'aria-expanded': drawer, onClick: () => setDrawer(true) })),
        imHubOpen && h(MarshalImChannelsCard, { agents }),
        voiceHubOpen && (() => {
          const localVoiceProvider = (voiceCaps?.tts?.providers ?? []).find(p => p.id === 'local');
          return h('section', { className: 'mv-agent-card mv-stack', 'aria-label': '音色与克隆接口' },
            h('strong', null, 'T3 自定义与声音克隆接口（兼容 CosyVoice / Fish Audio / SiliconFlow / GPT-SoVITS）'),
            h('div', { className: 'mv-actions' },
              h('label', { className: 'mv-line' },
                h('input', {
                  type: 'checkbox',
                  checked: customDraft.enabled,
                  onChange: e => setCustomDraft(prev => ({ ...prev, enabled: e.target.checked })),
                }),
                '启用 T3 自定义 / 克隆音色接口'),
              h('select', {
                'aria-label': 'T3 接口协议',
                value: customDraft.protocol,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setCustomDraft(prev => ({ ...prev, protocol: e.target.value })),
              },
                h('option', { value: 'openai-speech' }, 'OpenAI 兼容 (/v1/audio/speech · CosyVoice / SiliconFlow / Fish Audio)'),
                h('option', { value: 'marshal-json' }, 'Marshal JSON Webhook (POST {text, voice, rate, pitch, refAudio})'))),
            h('input', {
              'aria-label': 'T3 接口地址',
              value: customDraft.endpoint,
              placeholder: '接口 URL（如 http://127.0.0.1:9880/v1/audio/speech 或云端推理端点）',
              style: uiInput,
              onChange: e => setCustomDraft(prev => ({ ...prev, endpoint: e.target.value })),
            }),
            h('div', { className: 'mv-actions' },
              h('input', {
                type: 'password',
                'aria-label': 'T3 接口密钥',
                value: customDraft.apiKey,
                placeholder: customDraft.hasApiKey ? ('已配置密钥 (' + customDraft.apiKeyPreview + ')，留空保持不变') : 'API Key（本地服务可留空）',
                style: { ...uiInput, flex: 1 },
                onChange: e => setCustomDraft(prev => ({ ...prev, apiKey: e.target.value, clearApiKey: false })),
              }),
              customDraft.hasApiKey && h('label', { className: 'mv-line' },
                h('input', {
                  type: 'checkbox',
                  checked: customDraft.clearApiKey,
                  onChange: e => setCustomDraft(prev => ({ ...prev, clearApiKey: e.target.checked, apiKey: '' })),
                }),
                '清空已存密钥')),
            h('div', { className: 'mv-actions' },
              h('input', {
                'aria-label': 'T3 模型名称',
                value: customDraft.model,
                placeholder: '模型名称（如 FunAudioLLM/CosyVoice2-0.5B，可留空）',
                style: { ...uiInput, flex: 1 },
                onChange: e => setCustomDraft(prev => ({ ...prev, model: e.target.value })),
              }),
              h('input', {
                'aria-label': 'T3 默认音色',
                value: customDraft.defaultVoice,
                placeholder: '默认克隆音色 ID / Speaker',
                style: { ...uiInput, flex: 1 },
                onChange: e => setCustomDraft(prev => ({ ...prev, defaultVoice: e.target.value })),
              })),
            h('div', { className: 'mv-stack' },
              h('span', { className: 'mv-muted' }, '预设克隆音色条目（配置后可在任意智能体卡片或通话中直接选用）：'),
              customDraft.voices.map((item, idx) => h('div', { key: idx, className: 'mv-actions' },
                h('input', {
                  'aria-label': '克隆音色ID-' + idx,
                  value: item.id,
                  placeholder: '音色 ID（必填）',
                  style: { ...uiInput, flex: 1 },
                  onChange: e => setCustomDraft(prev => ({
                    ...prev,
                    voices: prev.voices.map((row, i) => (i === idx ? { ...row, id: e.target.value } : row)),
                  })),
                }),
                h('input', {
                  'aria-label': '克隆音色名称-' + idx,
                  value: item.label,
                  placeholder: '显示名称（如：丞相复刻音色）',
                  style: { ...uiInput, flex: 1 },
                  onChange: e => setCustomDraft(prev => ({
                    ...prev,
                    voices: prev.voices.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row)),
                  })),
                }),
                h('input', {
                  'aria-label': '克隆参考音频-' + idx,
                  value: item.refAudio || '',
                  placeholder: '参考音频路径或 URL（可选）',
                  style: { ...uiInput, flex: 1 },
                  onChange: e => setCustomDraft(prev => ({
                    ...prev,
                    voices: prev.voices.map((row, i) => (i === idx ? { ...row, refAudio: e.target.value } : row)),
                  })),
                }),
                h(MvButton, {
                  label: '移除',
                  onClick: () => setCustomDraft(prev => ({ ...prev, voices: prev.voices.filter((_, i) => i !== idx) })),
                }))),
              h('div', { className: 'mv-actions' },
                h(MvButton, {
                  label: '添加克隆音色',
                  onClick: () => setCustomDraft(prev => ({ ...prev, voices: [...prev.voices, { id: '', label: '', refAudio: '' }] })),
                }),
                h(MvButton, {
                  label: action.busy ? '保存中…' : '保存 T3 接口',
                  disabled: action.busy,
                  onClick: () => action.run(async signal => {
                    await fetchJson('marshal/voice/custom-config', {
                      enabled: customDraft.enabled || Boolean(customDraft.endpoint.trim()),
                      protocol: customDraft.protocol,
                      endpoint: customDraft.endpoint.trim(),
                      ...(customDraft.clearApiKey ? { clearApiKey: true } : (customDraft.apiKey.trim() ? { apiKey: customDraft.apiKey.trim() } : {})),
                      model: customDraft.model.trim(),
                      defaultVoice: customDraft.defaultVoice.trim(),
                      voices: customDraft.voices.filter(v => v.id.trim()),
                    }, true, signal);
                    await loadVoiceMeta(signal);
                    if (!signal.aborted) setVoiceNotice('已保存 T3 自定义 / 克隆音色接口配置');
                  }),
                }),
                h(MvButton, {
                  label: previewBusy ? '合成中…' : '试听 T3 接口',
                  disabled: previewBusy || (!customDraft.endpoint.trim() && !(voiceCaps?.tts?.providers ?? []).some(p => p.id === 'custom' && p.ready)),
                  onClick: () => playVoicePreview({
                    provider: 'custom',
                    voice: customDraft.defaultVoice.trim() || customDraft.voices.find(v => v.id.trim())?.id || '',
                    rate: '1',
                    pitch: '0',
                    sampleName: '自定义克隆音色',
                  }),
                }))),
            h('div', { className: 'mv-stack' },
              h('strong', null, 'T2 本地离线神经模型包（sherpa-onnx / piper）'),
              h('span', { className: 'mv-muted' }, localVoiceProvider?.ready
                ? ('已就绪：引擎 ' + (localVoiceProvider.engine || 'onnx') + '，已发现 ' + (localVoiceProvider.voices?.length || 0) + ' 款离线模型（目录：' + (localVoiceProvider.modelDir || '~/.dsh-marshal/voice/models') + '）')
                : ('未检测到本地模型：可将解压后的模型包文件夹或 .onnx + tokens.txt 放入 ' + (localVoiceProvider?.modelDir || '~/.dsh-marshal/voice/models')))),
            voiceNotice && h('p', { role: 'status', className: 'mv-muted' }, voiceNotice));
        })(),
        creating && h('section', { className: 'mv-agent-card mv-stack', 'aria-label': '新建智能体' },
          h('strong', null, '新建独立智能体（无需绑定代码工作区，自带专属长期记忆）'),
          h('input', { value: newAgent.name, placeholder: '智能体名称（例如：架构师、独立审查员）', style: uiInput,
            onChange: e => setNewAgent(prev => ({ ...prev, name: e.target.value })) }),
          h('textarea', { rows: 3, value: newAgent.brief, placeholder: '角色职责与人设说明（系统提示词）…', style: uiInput,
            onChange: e => setNewAgent(prev => ({ ...prev, brief: e.target.value })) }),
          h('div', { className: 'mv-actions' },
            h('input', { value: newAgent.model, placeholder: '指定模型（留空跟随默认，如 deepseek-account/deepseek-flash）', style: { ...uiInput, flex: 1 },
              onChange: e => setNewAgent(prev => ({ ...prev, model: e.target.value })) }),
            h('select', { 'aria-label': '默认权限', value: newAgent.permission, style: { ...uiInput, width: 'auto' },
              onChange: e => setNewAgent(prev => ({ ...prev, permission: e.target.value })) },
              h('option', { value: 'read-only' }, '只读'),
              h('option', { value: 'workspace-write' }, '工作区读写'),
              h('option', { value: 'danger-full-access' }, '完全访问')),
            h(MvButton, {
              label: action.busy ? '创建中…' : '确认创建',
              disabled: action.busy || !newAgent.name.trim(),
              onClick: () => action.run(async signal => {
                const name = newAgent.name.trim();
                const suffix = Math.random().toString(36).slice(2, 8);
                const created = await fetchJson('dsh-agents/api/team', { team: { name: 'marshal-agent:' + name.replace(/\s+/g, '-').slice(0, 40) + '-' + suffix } }, false, signal);
                const memberDraft = {
                  name,
                  ...(newAgent.brief.trim() ? { brief: newAgent.brief.trim() } : {}),
                  ...(newAgent.model.trim() ? { model: newAgent.model.trim() } : {}),
                  ...(newAgent.permission ? { permission: newAgent.permission } : {}),
                };
                await fetchJson('dsh-agents/api/member', { teamId: created.team.id, member: memberDraft }, false, signal);
                setNewAgent({ name: '', brief: '', model: '', permission: 'workspace-write' });
                setCreating(false);
                try { window.dispatchEvent(new CustomEvent('marshal:agents-changed')); } catch {}
                refresh();
              }),
            }))),
        h('div', { className: 'mv-actions mv-agents-tabs', role: 'group', 'aria-label': '智能体与集群分类' },
          h(MvButton, { label: 'Agent 总部', 'aria-pressed': sub === 'office', onClick: () => setSub('office') }),
          h(MvButton, { label: '智能体团队', 'aria-pressed': sub === 'pool', onClick: () => setSub('pool') }),
          h(MvButton, { label: '工作区默认阵容', 'aria-pressed': sub === 'rosters', onClick: () => setSub('rosters') })),
        data.loading && h('p', { role: 'status' }, '正在读取智能体与集群…'),
        data.error && h('div', { role: 'alert' }, data.error, h(MvButton, { label: '刷新', onClick: refresh })),
        sub === 'office' ? h(MvOffice, { data, sessions: marshalContext?.sessions ?? mvService(marshalContext, 'sessions'), onDirect: mvOpenDirect, onMemory: onOpenMemory, refresh })
        : sub === 'rosters' ? h('section', { className: 'mv-stack', 'aria-label': '工作区默认阵容' },
          mvHubSelect('阵容工作区', workspace, workspaces.map(row => [row.id, row.name || row.title || row.id]), value => {
            setWorkspace(value); setDraft(null); action.setNotice('');
          }, action.busy, '选择工作区'),
          workspace && h('div', { className: 'mv-stack' },
            Object.entries(MV_HUB_ROLE_LABELS).map(([id, label]) => h('div', { key: id }, mvHubSelect('默认 ' + label, roster[id + 'Id'] || '', options,
              value => setDraft({ ...roster, [id + 'Id']: value }), action.busy, '不指定'))),
            h('fieldset', { className: 'mv-mini mv-actions' }, h('legend', null, '默认成员'),
              options.map(([id, name]) => h('label', { key: id, className: 'mv-line' }, h('input', { type: 'checkbox',
                checked: (roster.members ?? []).includes(id), disabled: action.busy,
                onChange: e => setDraft({ ...roster, members: e.target.checked ? [...(roster.members ?? []), id] : (roster.members ?? []).filter(value => value !== id) }) }), name))),
            h('div', null, h(MvButton, { label: '保存工作区默认阵容', disabled: action.busy || !data.rosters, onClick: save })),
            action.notice && h('p', { role: 'status' }, action.notice)))
          : h('div', { className: 'mv-stack' },
            !data.loading && teams.size === 0 && h('p', { className: 'mv-muted' }, '暂无可用智能体'),
            [...teams].map(([id, team]) => h('section', { key: id, 'aria-label': team.name },
              h('h3', { className: 'mv-voice-title' }, team.name), team.members.map(agent => {
                const counts = data.directory?.counts?.[agent.agentKey];
                const vp = agent.voiceProfile;
                const vpTag = vp ? ('音色：' + (vp.voice || vp.provider || '默认')
                  + (vp.rate && vp.rate !== 1 ? ' · ' + vp.rate + 'x' : '')
                  + (vp.pitch ? ' · ' + (vp.pitch > 0 ? '+' + vp.pitch : vp.pitch) + 'Hz' : '')) : '';
                const voiceEditing = editingVoiceKey === agent.agentKey;
                const imEditing = editingImKey === agent.agentKey;
                const wxBotsAll = mvExtractWechatBots(data.im?.wechat);
                const fsBotsAll = Array.isArray(data.im?.feishu?.bots) ? data.im.feishu.bots : [];
                const myWxBot = wxBotsAll.find(b => b.agentKey === agent.agentKey || (!b.agentKey && agent.isPrimary));
                const myFsBot = fsBotsAll.find(b => b.agentKey === agent.agentKey || (!b.agentKey && agent.isPrimary));
                const activeProviderObj = (voiceCaps?.tts?.providers ?? []).find(p => p.id === agentVoiceDraft.provider);
                const activeVoices = activeProviderObj?.voices ?? [];
                return h('article', { className: 'mv-agent-card', key: agent.agentKey },
                  h('strong', null, agent.name || agent.agentId),
                  h('div', { className: 'mv-actions' }, h('span', { className: 'mv-model' }, agent.model || '默认模型'),
                    h('span', { className: 'mv-model' }, TASK_PERMISSION_LABELS[agent.permission] || agent.permission || '默认权限'),
                    vpTag && h('span', { className: 'mv-model' }, vpTag),
                    myWxBot && h('span', { className: 'mv-model' }, '微信：' + (myWxBot.state === 'online' ? '● 在线' : '○ 未连接')),
                    myFsBot && h('span', { className: 'mv-model' }, '飞书：' + (myFsBot.state === 'online' ? '● 在线' : '○ 未连接')),
                    h('span', { className: 'mv-muted' }, '1:1 任务：' + (counts ? counts.done + ' / ' + counts.total + ' 已完成' : '未获取'))),
                  h('div', { className: 'mv-actions' },
                    h(MvButton, { label: '1:1 原生对话', disabled: !mvOpenDirect, onClick: () => mvOpenDirect(agent) }),
                    h(MvButton, { icon: 'phone', label: '语音通话', iconOnly: true, disabled: !onStartVoice, onClick: () => onStartVoice(agent) }),
                    h(MvButton, {
                      label: imEditing ? '收起微信/飞书' : '配置微信/飞书',
                      'aria-expanded': imEditing,
                      onClick: () => setEditingImKey(imEditing ? '' : agent.agentKey),
                    }),
                    h(MvButton, {
                      label: voiceEditing ? '收起音色' : '配置音色',
                      'aria-expanded': voiceEditing,
                      onClick: () => {
                        if (voiceEditing) { setEditingVoiceKey(''); return; }
                        setEditingVoiceKey(agent.agentKey);
                        setVoiceNotice('');
                        setAgentVoiceDraft({
                          provider: vp?.provider || 'edge',
                          voice: vp?.voice || '',
                          rate: String(vp?.rate ?? 1),
                          pitch: String(vp?.pitch ?? 0),
                        });
                        if (!voiceCaps) action.run(signal => loadVoiceMeta(signal));
                      },
                    }),
                    h(MvButton, { label: '私有记忆', onClick: () => onOpenMemory(agent.agentId) }),
                    agent.sessionId && openSession && h(MvButton, { label: '最近执行会话', onClick: () => openSession(agent.sessionId) })),
                  imEditing && h(MarshalAgentImInlinePanel, { agent, imState: data.im, onRefreshIm: refresh }),
                  voiceEditing && h('div', { className: 'mv-stack', 'aria-label': '角色专属音色设置' },
                    h('div', { className: 'mv-actions' },
                      h('select', {
                        'aria-label': '角色语音引擎',
                        value: agentVoiceDraft.provider,
                        style: { ...uiInput, width: 'auto' },
                        onChange: e => {
                          const nextProv = e.target.value;
                          const provItem = (voiceCaps?.tts?.providers ?? []).find(p => p.id === nextProv);
                          const firstVoice = provItem?.voices?.[0]?.id || '';
                          setAgentVoiceDraft(prev => ({ ...prev, provider: nextProv, voice: firstVoice }));
                        },
                      },
                        h('option', { value: 'edge' }, '内置神经音色（T1）'),
                        h('option', { value: 'custom' }, '自定义 / 克隆接口（T3）'),
                        h('option', { value: 'local' }, '本地离线模型（T2）'),
                        h('option', { value: 'system' }, '系统兜底语音（T0）')),
                      activeVoices.length > 0 && h('select', {
                        'aria-label': '角色专属音色',
                        value: agentVoiceDraft.voice,
                        style: { ...uiInput, width: 'auto', minWidth: 180 },
                        onChange: e => setAgentVoiceDraft(prev => ({ ...prev, voice: e.target.value })),
                      },
                        h('option', { value: '' }, '默认音色'),
                        activeVoices.map(v => h('option', { key: v.id, value: v.id }, v.label || v.id))),
                      (agentVoiceDraft.provider === 'custom' || activeVoices.length === 0) && h('input', {
                        'aria-label': '自定义音色标识',
                        value: agentVoiceDraft.voice,
                        placeholder: agentVoiceDraft.provider === 'custom' ? '输入克隆音色 ID（留空用默认）' : '音色标识（可留空）',
                        style: { ...uiInput, width: 200 },
                        onChange: e => setAgentVoiceDraft(prev => ({ ...prev, voice: e.target.value })),
                      }),
                      h('select', {
                        'aria-label': '角色语速',
                        value: agentVoiceDraft.rate,
                        style: { ...uiInput, width: 'auto' },
                        onChange: e => setAgentVoiceDraft(prev => ({ ...prev, rate: e.target.value })),
                      },
                        h('option', { value: '0.85' }, '语速 0.85x'),
                        h('option', { value: '1' }, '语速 1.0x'),
                        h('option', { value: '1.12' }, '语速 1.12x'),
                        h('option', { value: '1.25' }, '语速 1.25x')),
                      h('select', {
                        'aria-label': '角色音调',
                        value: agentVoiceDraft.pitch,
                        style: { ...uiInput, width: 'auto' },
                        onChange: e => setAgentVoiceDraft(prev => ({ ...prev, pitch: e.target.value })),
                      },
                        h('option', { value: '-10' }, '低沉 -10Hz'),
                        h('option', { value: '-5' }, '偏低 -5Hz'),
                        h('option', { value: '0' }, '标准 0Hz'),
                        h('option', { value: '5' }, '清亮 +5Hz'),
                        h('option', { value: '10' }, '高亢 +10Hz'))),
                    h('div', { className: 'mv-actions' },
                      h(MvButton, {
                        label: previewBusy ? '合成中…' : '试听',
                        disabled: previewBusy,
                        onClick: () => playVoicePreview({
                          provider: agentVoiceDraft.provider,
                          voice: agentVoiceDraft.voice,
                          rate: agentVoiceDraft.rate,
                          pitch: agentVoiceDraft.pitch,
                          agentKey: agent.agentKey,
                          sampleName: agent.name || agent.agentId,
                        }),
                      }),
                      h(MvButton, {
                        label: action.busy ? '保存中…' : '保存角色音色',
                        disabled: action.busy,
                        onClick: () => action.run(async signal => {
                          await fetchJson('marshal/voice/agent-profile', {
                            agentKey: agent.agentKey,
                            provider: agentVoiceDraft.provider,
                            voice: agentVoiceDraft.voice.trim(),
                            rate: Number(agentVoiceDraft.rate) || 1,
                            pitch: Number(agentVoiceDraft.pitch) || 0,
                          }, true, signal);
                          if (!signal.aborted) {
                            setVoiceNotice('已保存 ' + (agent.name || agent.agentId) + ' 的专属音色');
                            refresh();
                          }
                        }),
                      }),
                      vp && h(MvButton, {
                        label: '恢复默认',
                        disabled: action.busy,
                        onClick: () => action.run(async signal => {
                          await fetchJson('marshal/voice/agent-profile', { agentKey: agent.agentKey, reset: true }, true, signal);
                          if (!signal.aborted) {
                            setAgentVoiceDraft({ provider: 'edge', voice: '', rate: '1', pitch: '0' });
                            setVoiceNotice('已恢复默认音色');
                            refresh();
                          }
                        }),
                      }),
                      voiceNotice && h('span', { role: 'status', className: 'mv-muted' }, voiceNotice))));
              })))),
        h(DeviceStatusDrawer, { open: drawer, onClose: () => setDrawer(false), status: { ...deviceStatus, deviceId: localId, devices: [...devices.values()] },
          onRefresh: refresh, onOpenRemote: () => { window.dispatchEvent(new CustomEvent('marshal:tab', { detail: 'remote' })); } }));
    }
