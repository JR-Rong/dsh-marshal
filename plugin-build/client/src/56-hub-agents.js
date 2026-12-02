    const MV_HUB_AGENT_TOPICS = [...MV_HUB_TASK_TOPICS, 'agents.changed', 'groups.changed'];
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
    };

    function MarshalHubAgentsView({ onOpenChats, onOpenMemory, openSession, mvOpenDirect, onStartVoice, initialSubTab = 'pool' }) {
      const [data, refresh, patchSnapshot] = mvUseHubSnapshot(MV_HUB_AGENT_TOPICS, MV_HUB_AGENT_READS);
      const action = mvUseHubAction(refresh);
      const [sub, setSub] = React.useState(initialSubTab);
      const [drawer, setDrawer] = React.useState(false);
      const [workspaceId, setWorkspace] = React.useState('');
      const [draft, setDraft] = React.useState(null);
      const [creating, setCreating] = React.useState(false);
      const [newAgent, setNewAgent] = React.useState({ name: '', brief: '', model: '', permission: 'workspace-write' });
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
        h('header', { className: 'mv-actions' }, h('h2', { className: 'mv-copy mv-voice-title' }, '智能体与集群'),
          h(MvButton, { icon: 'plus', label: creating ? '收起新建' : '新建智能体', onClick: () => { setSub('pool'); setCreating(v => !v); } }),
          h(MvButton, { icon: 'chat', label: '发起群聊', onClick: () => { window.dispatchEvent(new CustomEvent('marshal:tab', { detail: 'groups' })); } }),
          onOpenChats && h(MvButton, { label: '单聊与历史', onClick: onOpenChats }),
          h(MvButton, { label: '设备节点', 'aria-expanded': drawer, onClick: () => setDrawer(true) })),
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
        h('div', { className: 'mv-actions', role: 'group', 'aria-label': '智能体与集群分类' },
          h(MvButton, { label: '智能体团队', 'aria-pressed': sub !== 'rosters', onClick: () => setSub('pool') }),
          h(MvButton, { label: '工作区默认阵容', 'aria-pressed': sub === 'rosters', onClick: () => setSub('rosters') })),
        data.loading && h('p', { role: 'status' }, '正在读取智能体与集群…'),
        data.error && h('div', { role: 'alert' }, data.error, h(MvButton, { label: '刷新', onClick: refresh })),
        sub === 'rosters' ? h('section', { className: 'mv-stack', 'aria-label': '工作区默认阵容' },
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
                return h('article', { className: 'mv-agent-card', key: agent.agentKey },
                  h('strong', null, agent.name || agent.agentId),
                  h('div', { className: 'mv-actions' }, h('span', { className: 'mv-model' }, agent.model || '默认模型'),
                    h('span', { className: 'mv-model' }, TASK_PERMISSION_LABELS[agent.permission] || agent.permission || '默认权限'),
                    h('span', { className: 'mv-muted' }, '1:1 任务：' + (counts ? counts.done + ' / ' + counts.total + ' 已完成' : '未获取'))),
                  h('div', { className: 'mv-actions' },
                    h(MvButton, { label: '1:1 原生对话', disabled: !mvOpenDirect, onClick: () => mvOpenDirect(agent) }),
                    h(MvButton, { icon: 'phone', label: '语音通话', iconOnly: true, disabled: !onStartVoice, onClick: () => onStartVoice(agent) }),
                    h(MvButton, { label: '私有记忆', onClick: () => onOpenMemory(agent.agentId) }),
                    agent.sessionId && openSession && h(MvButton, { label: '最近执行会话', onClick: () => openSession(agent.sessionId) })));
              })))),
        h(DeviceStatusDrawer, { open: drawer, onClose: () => setDrawer(false), status: { ...deviceStatus, deviceId: localId, devices: [...devices.values()] },
          onRefresh: refresh, onOpenRemote: () => { window.dispatchEvent(new CustomEvent('marshal:tab', { detail: 'remote' })); } }));
    }
