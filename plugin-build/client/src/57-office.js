    // Keep the original directory entry for native navigation. A task's session
    // and a member's direct session can have different owners.
    // A persistent run is the lifetime of a resident agent, not an active turn.
    function mvOfficeRunning(snapshot, sessionId, sessions) {
      if (!sessionId) return false;
      if (snapshot?.phase === 'ready' && snapshot.ids?.includes(sessionId) && snapshot.byId?.[sessionId]) {
        return Boolean(snapshot.byId[sessionId].running);
      }
      const live = sessions?.binding?.(sessionId)?.session?.getSnapshot?.();
      if (live?.openState === 'open' && !live.removed) return Boolean(live.running);
      return undefined;
    }

    function mvOfficeTeam(data, snapshot, sessions) {
      const items = data.directory?.overview?.agents?.items ?? [];
      const seen = new Set();
      return items.filter(row => {
        if (!row.agentKey || seen.has(row.agentKey)) return false;
        seen.add(row.agentKey);
        return true;
      }).sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary))).map((agent, i) => {
        const running = mvOfficeRunning(snapshot, agent.directSessionId, sessions);
        const workspaces = data.directory?.overview?.managedSessions?.items ?? [];
        const managed = agent.isPrimary && workspaces.some(s => mvOfficeRunning(snapshot, s.id || s.sessionId, sessions) ?? s.running);
        const mode = data.error ? 'away'
          : running || managed || (!workspaces.length && agent.managedRunningCount > 0) ? 'work'
          : ['waiting', 'pending-approval'].includes(agent.status) ? 'wait'
          : running === undefined ? 'away' : 'idle';
        const label = { away: '状态未确认', work: '工作中', wait: '待处理', idle: '空闲' }[mode];
        return { agent, key: agent.agentKey, seat: i + 1, mode, label, name: agent.name || agent.agentId };
      });
    }

    async function mvOfficeAssign(agentKey, text, signal, sessions) {
      const owner = await fetchJson('marshal/agents/direct-open', { agentKey }, true, signal);
      const sessionId = mvSessionId(owner?.mainSession);
      if (signal.aborted || owner?.agentKey !== agentKey || !sessionId) throw Error('无法确认专属会话，请重新打开员工面板。');
      const running = mvOfficeRunning(sessions?.list?.getSnapshot?.(), sessionId, sessions);
      if (running ?? (owner.mainSession.running || owner.mainSession.status === 'running')) throw Error('正在执行任务，请稍后再试。');
      const receipt = await fetchJson('marshal/agents/direct-session/prompt', {
        sessionId, text: text.trim(), requestId: crypto.randomUUID(),
      }, true, signal);
      if (!receipt?.ok || receipt.status !== 'accepted') throw Error('未收到派活回执。');
    }

    function mvOfficeColumns(width, height, people) {
      if (people >= 9 && width >= 880 && width >= height * 1.4) return 5;
      if (people >= 7 && width >= 600 && width >= height) return 4;
      return 3;
    }

    function MvOffice({ data, sessions, onDirect, onMemory, refresh }) {
      const list = sessions?.list;
      const [snapshot, setSnapshot] = React.useState(() => list?.getSnapshot?.());
      React.useEffect(() => {
        const update = () => setSnapshot(list?.getSnapshot?.());
        const dispose = list?.subscribe?.(update);
        update();
        return dispose;
      }, [list]);
      const team = mvOfficeTeam(data, snapshot, sessions);
      const [floor, setFloor] = React.useState(0);
      const [selected, select] = React.useState('');
      const [focus, setFocus] = React.useState(-1);
      const [faces, setFaces] = React.useState({});
      const [failed, setFailed] = React.useState(false);
      const [drafts, setDrafts] = React.useState({});
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const stage = React.useRef(null);
      const details = React.useRef(null);
      const scene = React.useRef(null);
      const pending = React.useRef(null);
      const floors = Math.ceil(team.length / 12);
      const current = Math.max(0, Math.min(floors - 1, floor));
      const members = team.slice(current * 12, current * 12 + 12);
      const signature = JSON.stringify(members.map(row => [row.key, row.seat]));
      const activeMembers = React.useRef(members);
      const active = team.find(row => row.key === selected);
      const visiting = members[focus];
      const working = team.filter(p => p.mode === 'work').length;
      const counts = active && data.directory?.counts?.[active.key];
      const draft = drafts[selected] || '';
      React.useEffect(() => () => pending.current?.abort(), []);
      React.useLayoutEffect(() => {
        // When stacked, reveal the inspector without focusing the editor or moving the wide layout.
        const panel = details.current;
        if (panel && stage.current && panel.getBoundingClientRect().top >= stage.current.getBoundingClientRect().bottom) {
          panel.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        }
      }, [selected]);
      React.useEffect(() => {
        activeMembers.current = members;
        scene.current?.updateActivity(members);
      }, [signature, members.map(row => row.mode).join(',')]);
      React.useEffect(() => {
        if (!stage.current || !members.length) return;
        const root = stage.current;
        const pins = [...root.querySelectorAll('.office-pin')];
        // The host can switch appearance independently of the OS while this tab stays mounted.
        let dark, columns;
        let visitingIndex = -1;
        const changeFocus = index => { visitingIndex = index; setFocus(index); };
        const syncAppearance = () => {
          const next = getComputedStyle(root).colorScheme === 'dark';
          const across = mvOfficeColumns(root.clientWidth, root.clientHeight, members.length);
          if (dark === next && columns === across) return;
          columns = across;
          dark = next;
          scene.current?.dispose();
          scene.current = null;
          const looks = {};
          try {
            setFailed(false);
            const actors = activeMembers.current.map((person, i) => ({ person, pin: pins[i] }));
            scene.current = mvOfficeEngine().mountOfficeScene(root, actors, dark, (i, url) => {
              looks[members[i].key] = url;
            }, changeFocus, () => setFailed(true), columns);
            const previous = visitingIndex;
            for (let i = 0; i <= previous; i++) scene.current.patrol();
            setFaces(previous => ({ ...previous, ...looks }));
          } catch { setFailed(true); }
        };
        setFocus(-1);
        syncAppearance();
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        media.addEventListener('change', syncAppearance);
        const size = new ResizeObserver(syncAppearance);
        size.observe(root);
        const observer = new MutationObserver(syncAppearance);
        for (let el = root.parentElement; el; el = el.parentElement) {
          observer.observe(el, { attributes: true, attributeFilter: [
            'class', 'style', 'data-theme', 'data-ds-dark-theme', 'data-ds-light-theme', 'data-ds-theme-source',
          ] });
        }
        return () => {
          media.removeEventListener('change', syncAppearance);
          observer.disconnect();
          size.disconnect();
          scene.current?.dispose();
          scene.current = null;
        };
      }, [signature]);
      const choose = key => {
        if (pending.current) return;
        setNotice('');
        select(key);
      };
      const assign = async () => {
        if (!active || !draft.trim() || active.mode !== 'idle' || pending.current) return;
        const request = pending.current = new AbortController();
        setBusy(true);
        setNotice('');
        try {
          await mvOfficeAssign(active.key, draft, request.signal, sessions);
          if (request.signal.aborted) return;
          setDrafts(previous => ({ ...previous, [active.key]: '' }));
          setNotice('已派活，可进入对话查看进度。');
          refresh?.();
        } catch {
          if (!request.signal.aborted) setNotice('未确认送达，请先在对话中核对。');
        } finally {
          if (!request.signal.aborted) { setBusy(false); pending.current = null; }
        }
      };
      const face = p => h('span', { className: 'mv-office-face', 'aria-hidden': true,
        style: faces[p.key] ? { backgroundImage: 'url(' + faces[p.key] + ')' } : {} }, !faces[p.key] && p.name?.slice(0, 1));
      const state = p => h('span', { className: 'mv-office-state', 'data-mode': p.mode }, p.label);
      const seat = p => '工位 ' + String(p.seat).padStart(2, '0');
      if (!team.length) return data.loading || data.error ? null : h(EmptyState, {
        title: h('span', { style: { fontSize: 17 } }, '团队里还没有智能体'),
        hint: '点击上方「新建智能体」添加第一位成员。',
        action: refresh && h('span', { className: 'mv-line', style: { color: 'var(--dsw-alias-marshal-accent)' } },
          h(MvIcon, { name: 'refresh' }), '刷新团队'),
        onAction: refresh,
      });
      return h('div', { className: 'mv-office' },
        h('div', { className: 'mv-office-grid' },
          h('div', { className: 'office-stage', ref: stage, 'aria-label': '三维办公室' },
            failed && h('p', { role: 'status' }, '三维场景暂不可用，请从团队名单打开会话。'),
            ...members.map(p => h('button', { key: p.key, type: 'button', className: 'office-pin', hidden: true,
              'aria-label': seat(p) + ' ' + p.name + ' ' + p.label, 'aria-pressed': selected === p.key,
              title: p.name + ' · 单击看详情，按住可拖动', 'data-mode': p.mode, onClick: () => choose(p.key) },
              h('span', null, h('b', null, p.name), h('small')))),
            !failed && h('div', { className: 'office-controls', role: 'group', 'aria-label': '办公室视角' },
              floors > 1 && h('button', { type: 'button', 'aria-label': '切换楼层', onClick: () => setFloor((current + 1) % floors) }, (current + 1) + ' / ' + floors + ' 层'),
              h('button', { type: 'button', className: 'office-overview', 'aria-pressed': focus < 0, onClick: () => scene.current?.overview() }, '全景'),
              h('button', { type: 'button', className: 'office-patrol', 'aria-pressed': focus >= 0, onClick: () => scene.current?.patrol() }, '巡查')),
            visiting && h('button', { type: 'button', className: 'mv-office-focus', onClick: () => choose(visiting.key) },
              face(visiting), h('strong', null, visiting.name), state(visiting))),
          h('aside', { className: 'mv-office-directory' },
            h('header', null, h('strong', null, '我的团队'), h('span', null, team.length + ' 名成员'),
              h('b', { 'data-mode': working ? 'work' : undefined }, working + ' 工作中')),
            active && h('section', { className: 'mv-office-details', ref: details, 'aria-label': active.name },
              h('div', { className: 'mv-line' }, face(active),
                h('div', { className: 'mv-office-name' },
                  h('div', { className: 'mv-actions' }, h('strong', null, active.name), state(active)),
                  h('small', null, [seat(active), active.agent.teamName, active.agent.model?.split('/').pop()].filter(Boolean).join(' · '))),
                h('button', { type: 'button', 'aria-label': '关闭员工面板', onClick: () => choose(''), disabled: busy }, h(MvIcon, { name: 'close' }))),
              active.agent.brief && h('p', null, active.agent.brief),
              counts && h('small', null, '已完成 ' + counts.done + ' / ' + counts.total + ' 项任务'),
              h('textarea', { rows: 3, value: draft, 'aria-label': '任务内容', disabled: busy, placeholder: '输入任务内容…',
                onChange: e => setDrafts({ ...drafts, [active.key]: e.target.value }) }),
              h('div', { className: 'mv-actions mv-office-actions' },
                h('button', { className: 'office-chat', type: 'button', disabled: busy || !onDirect,
                  onClick: async () => {
                    const message = await onDirect(active.agent);
                    if (typeof message === 'string') setNotice(message);
                  } }, '进入对话'),
                onMemory && h('button', { type: 'button', disabled: busy, onClick: () => onMemory(active.agent.agentId, 'agent') }, '记忆'),
                h('button', { type: 'button', className: 'mv-office-send', disabled: busy || !draft.trim() || active.mode !== 'idle', onClick: assign }, busy ? '派活中…' : '派活')),
              notice && h('p', { role: 'status' }, notice)),
            h('div', { className: 'mv-office-people' },
              ...team.map(p => h('button', { type: 'button', key: p.key, className: 'office-person', onClick: () => choose(p.key),
                'aria-pressed': selected === p.key }, face(p),
                h('span', { className: 'mv-office-name' }, h('strong', null, p.name),
                  h('small', null, [seat(p), p.agent.model?.split('/').pop() || p.agent.teamName].filter(Boolean).join(' · '))),
                state(p)))))));
    }
