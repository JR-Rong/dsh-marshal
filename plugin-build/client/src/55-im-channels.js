    function mvImStateLabel(st) {
      return st === 'online' ? '● 在线直连中'
        : st === 'connecting' ? '● 正在连接…'
        : st === 'reconnecting' ? '● 断线重连中…'
        : st === 'paused' ? '● 凭证已过期（请重新扫码）'
        : st === 'error' ? '● 连接异常'
        : '○ 未连接';
    }

    function mvExtractWechatBots(wx) {
      if (!wx || typeof wx !== 'object') return [];
      if (Array.isArray(wx.bots)) return wx.bots;
      if (wx.bound) {
        return [{
          id: 'wechat-primary',
          name: '微信 · ' + (wx.defaultAgentName || '丞相'),
          accountId: wx.accountId || '',
          userId: wx.userId || '',
          agentKey: wx.defaultAgentKey || '',
          agentName: wx.defaultAgentName || '丞相',
          voiceReplyMode: wx.voiceReplyMode || 'auto',
          state: wx.state || 'disconnected',
          error: wx.error || '',
          bound: true,
          enabled: wx.enabled !== false,
        }];
      }
      return [];
    }

    function MarshalAgentImInlinePanel({ agent, imState, onRefreshIm }) {
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [verifyCode, setVerifyCode] = React.useState('');
      const [bindOwnerMode, setBindOwnerMode] = React.useState('self');
      const [fsDomain, setFsDomain] = React.useState('feishu');
      const [manualOpen, setManualOpen] = React.useState(false);
      const [fsDraft, setFsDraft] = React.useState({ name: '', appId: '', appSecret: '', voiceReplyMode: 'auto' });

      const agentKey = agent?.agentKey || (agent?.teamId + '/' + agent?.agentId) || '';
      const agentName = agent?.name || agent?.agentId || '智能体';
      const wx = imState?.wechat || {};
      const fs = imState?.feishu || { bots: [], provision: {} };
      const wxBots = mvExtractWechatBots(wx);
      const fsBots = Array.isArray(fs.bots) ? fs.bots : [];
      const myWxBots = wxBots.filter(b => b.agentKey === agentKey || (!b.agentKey && agent?.isPrimary));
      const myFsBots = fsBots.filter(b => b.agentKey === agentKey || (!b.agentKey && agent?.isPrimary));
      const wxLogin = wx.provision || wx.login || {};
      const fsProv = fs.provision || {};
      const isMyWxLogin = wxLogin.phase && wxLogin.phase !== 'idle' && (!wxLogin.agentKey || wxLogin.agentKey === agentKey);
      const isMyFsProv = fsProv.phase && fsProv.phase !== 'idle' && (!fsProv.agentKey || fsProv.agentKey === agentKey);
      const svgSrc = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

      const run = async (fn, okMsg = '') => {
        setBusy(true); setError(''); if (okMsg) setNotice('');
        try {
          await fn();
          if (okMsg) setNotice(okMsg);
          if (onRefreshIm) onRefreshIm();
        } catch (err) {
          setError(err?.message || String(err));
        } finally {
          setBusy(false);
        }
      };

      return h('div', { className: 'mv-stack', 'aria-label': '智能体专属微信与飞书设置', style: { padding: '10px 12px', borderRadius: 8, border: '1px solid ' + dswTheme.border } },
        h('div', { className: 'mv-line', style: { justifyContent: 'space-between' } },
          h('strong', null, '「' + agentName + '」专属微信 & 飞书机器人绑定'),
          h('span', { className: 'mv-muted', style: { fontSize: 12 } }, '每个智能体可独立绑定自己的微信和飞书机器人，私聊消息直达本尊会话')),
        error && h('div', { className: 'mv-danger', role: 'alert' }, error),
        notice && h('div', { className: 'mv-muted', role: 'status' }, notice),

        /* Per-agent WeChat block */
        h('div', { className: 'mv-stack', style: { gap: 6, padding: '8px 10px', borderRadius: 6, border: '1px solid ' + dswTheme.border } },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mv-line' },
              h('strong', null, '专属微信机器人'),
              myWxBots.length > 0
                ? h('span', { className: myWxBots[0].state === 'online' ? 'mv-online' : 'mv-muted' }, mvImStateLabel(myWxBots[0].state) + (myWxBots[0].accountId ? ' (' + myWxBots[0].accountId + ')' : ''))
                : h('span', { className: 'mv-muted' }, '○ 未绑定')),
            h('div', { className: 'mv-actions' },
              h('select', {
                'aria-label': '角色微信绑定账号归属',
                value: bindOwnerMode,
                style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                onChange: e => setBindOwnerMode(e.target.value),
              },
                h('option', { value: 'self' }, '机主本人微信号'),
                h('option', { value: 'other' }, '其他微信号（需机主实名授权）')),
              myWxBots.length === 0 && h(MvButton, {
                label: isMyWxLogin && (wxLogin.phase === 'realname' || wxLogin.phase === 'qr' || wxLogin.phase === 'scanned') ? '刷新微信二维码' : ('微信扫码绑定' + agentName),
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/wechat/qr-start', { agentKey, name: '微信 · ' + agentName, bindOwnerMode }, true)),
              }),
              isMyWxLogin && (wxLogin.phase === 'realname' || wxLogin.phase === 'qr' || wxLogin.phase === 'scanned' || wxLogin.phase === 'verifycode') && h(MvButton, {
                label: '取消微信扫码',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/wechat/qr-cancel', {}, true)),
              }))),
          ...myWxBots.map(bot => h('div', { key: bot.id, className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mv-line' },
              h('span', null, bot.name || ('微信 · ' + agentName)),
              bot.error && h('span', { className: 'mv-danger', style: { fontSize: 12 } }, bot.error)),
            h('div', { className: 'mv-actions' },
              h('select', {
                'aria-label': '角色微信语音模式-' + bot.id,
                value: bot.voiceReplyMode || 'auto',
                style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                onChange: e => void run(() => fetchJson('marshal/im/wechat/bot-save', { id: bot.id, voiceReplyMode: e.target.value }, true), '已更新微信语音回复模式'),
              },
                h('option', { value: 'auto' }, '智能跟随语音'),
                h('option', { value: 'always' }, '始终附带语音'),
                h('option', { value: 'off' }, '仅文字')),
              h(MvButton, {
                label: '发微信测试',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/test-send', { channel: 'wechat', botId: bot.id, agentKey, includeCallLink: true }, true), '已发送微信测试问候与通话专线'),
              }),
              h(MvButton, {
                label: '换绑微信',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/wechat/qr-start', { botId: bot.id, agentKey, name: bot.name, bindOwnerMode }, true)),
              }),
              h(MvButton, {
                label: '解绑微信',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/wechat/unbind', { botId: bot.id }, true), '已解绑该智能体的微信机器人'),
              })))),
          isMyWxLogin && (wxLogin.qrSvg || wxLogin.message) && h('div', { className: 'mv-stack', style: { alignItems: 'flex-start', paddingTop: 4 } },
            wxLogin.phase === 'realname' && h('strong', { style: { fontSize: 12 } }, '第 1 / 2 步 · 机主实名授权码'),
            wxLogin.message && h('div', { className: wxLogin.phase === 'error' ? 'mv-danger' : 'mv-muted' }, wxLogin.message),
            wxLogin.qrSvg && h('img', {
              alt: '微信绑定二维码',
              src: svgSrc(wxLogin.qrSvg),
              style: { width: 176, height: 176, background: '#fff', padding: 8, borderRadius: 10 },
            }),
            wxLogin.phase === 'verifycode' && h('div', { className: 'mv-actions' },
              h('input', {
                'aria-label': '微信配对验证码',
                value: verifyCode,
                placeholder: '输入手机微信显示的验证码',
                style: { ...uiInput, width: 190 },
                onChange: e => setVerifyCode(e.target.value),
              }),
              h(MvButton, {
                label: '提交验证码',
                disabled: busy || !verifyCode.trim(),
                onClick: () => void run(async () => {
                  await fetchJson('marshal/im/wechat/verify-code', { code: verifyCode.trim() }, true);
                  setVerifyCode('');
                }, '验证码已提交'),
              })))),

        /* Per-agent Feishu block */
        h('div', { className: 'mv-stack', style: { gap: 6, padding: '8px 10px', borderRadius: 6, border: '1px solid ' + dswTheme.border } },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mv-line' },
              h('strong', null, '专属飞书机器人'),
              myFsBots.length > 0
                ? h('span', { className: myFsBots[0].state === 'online' ? 'mv-online' : 'mv-muted' }, mvImStateLabel(myFsBots[0].state) + ' (' + myFsBots[0].appId + ')')
                : h('span', { className: 'mv-muted' }, '○ 未绑定')),
            h('div', { className: 'mv-actions' },
              h('select', {
                'aria-label': '角色飞书平台-' + agentKey,
                value: fsDomain,
                style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                onChange: e => setFsDomain(e.target.value),
              },
                h('option', { value: 'feishu' }, '飞书 (feishu.cn)'),
                h('option', { value: 'lark' }, 'Lark (larksuite.com)')),
              h(MvButton, {
                label: isMyFsProv && fsProv.phase === 'waiting' ? '重新生成飞书二维码' : '飞书扫码创建机器人',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/feishu/qr-start', { domain: fsDomain, agentKey, ...(myFsBots[0]?.id ? { botId: myFsBots[0].id } : {}) }, true)),
              }),
              isMyFsProv && fsProv.phase === 'waiting' && h(MvButton, {
                label: '取消飞书扫码',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/feishu/qr-cancel', {}, true)),
              }),
              h(MvButton, {
                label: manualOpen ? '收起手动密钥' : '填入已有飞书应用',
                onClick: () => setManualOpen(v => !v),
              }))),
          ...myFsBots.map(bot => h('div', { key: bot.id, className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mv-line' },
              h('span', null, bot.name + ' (' + bot.appId + ')'),
              bot.error && h('span', { className: 'mv-danger', style: { fontSize: 12 } }, bot.error)),
            h('div', { className: 'mv-actions' },
              h('select', {
                'aria-label': '角色飞书语音模式-' + bot.id,
                value: bot.voiceReplyMode || 'auto',
                style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                onChange: e => void run(() => fetchJson('marshal/im/feishu/bot-save', { id: bot.id, appId: bot.appId, voiceReplyMode: e.target.value }, true), '已更新飞书语音回复模式'),
              },
                h('option', { value: 'auto' }, '智能跟随语音'),
                h('option', { value: 'always' }, '始终附带语音'),
                h('option', { value: 'off' }, '仅文字')),
              h(MvButton, {
                label: '发飞书测试',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/test-send', { channel: 'feishu', botId: bot.id, agentKey, includeCallLink: true }, true), '已发送飞书测试卡片与通话按钮'),
              }),
              h(MvButton, {
                label: '移除飞书',
                disabled: busy,
                onClick: () => void run(() => fetchJson('marshal/im/feishu/bot-delete', { id: bot.id }, true), '已移除该智能体的飞书机器人'),
              })))),
          isMyFsProv && (fsProv.qrSvg || fsProv.message) && h('div', { className: 'mv-stack', style: { alignItems: 'flex-start', paddingTop: 4 } },
            fsProv.message && h('div', { className: 'mv-muted' }, fsProv.message),
            fsProv.qrSvg && h('img', {
              alt: '飞书一键创建机器人二维码',
              src: svgSrc(fsProv.qrSvg),
              style: { width: 176, height: 176, background: '#fff', padding: 8, borderRadius: 10 },
            })),
          manualOpen && h('div', { className: 'mv-actions' },
            h('input', {
              'aria-label': '角色飞书机器人名称',
              value: fsDraft.name,
              placeholder: '备注名（默认：飞书 · ' + agentName + '）',
              style: { ...uiInput, width: 180 },
              onChange: e => setFsDraft(p => ({ ...p, name: e.target.value })),
            }),
            h('input', {
              'aria-label': '角色飞书 App ID',
              value: fsDraft.appId,
              placeholder: 'App ID (cli_...)',
              style: { ...uiInput, flex: 1 },
              onChange: e => setFsDraft(p => ({ ...p, appId: e.target.value })),
            }),
            h('input', {
              type: 'password',
              'aria-label': '角色飞书 App Secret',
              value: fsDraft.appSecret,
              placeholder: 'App Secret',
              style: { ...uiInput, flex: 1 },
              onChange: e => setFsDraft(p => ({ ...p, appSecret: e.target.value })),
            }),
            h(MvButton, {
              label: '保存并连接飞书',
              disabled: busy || !fsDraft.appId.trim() || !fsDraft.appSecret.trim(),
              onClick: () => void run(async () => {
                await fetchJson('marshal/im/feishu/bot-save', {
                  ...(myFsBots[0]?.id ? { id: myFsBots[0].id } : {}),
                  name: fsDraft.name.trim() || ('飞书 · ' + agentName),
                  domain: fsDomain,
                  appId: fsDraft.appId.trim(),
                  appSecret: fsDraft.appSecret.trim(),
                  agentKey,
                  voiceReplyMode: fsDraft.voiceReplyMode,
                }, true);
                setFsDraft({ name: '', appId: '', appSecret: '', voiceReplyMode: 'auto' });
                setManualOpen(false);
              }, '已为「' + agentName + '」保存并启动飞书机器人'),
            }))));
    }

    function MarshalImChannelsCard({ agents = [] }) {
      const [imState, setImState] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [verifyCode, setVerifyCode] = React.useState('');
      const [publicUrlDraft, setPublicUrlDraft] = React.useState('');
      const publicUrlTouchedRef = React.useRef(false);
      const [wechatQrAgentKey, setWechatQrAgentKey] = React.useState('');
      const [wechatBindOwnerMode, setWechatBindOwnerMode] = React.useState('self');
      const [feishuQrAgentKey, setFeishuQrAgentKey] = React.useState('');
      const [feishuQrDomain, setFeishuQrDomain] = React.useState('feishu');
      const [manualOpen, setManualOpen] = React.useState(false);
      const [botDraft, setBotDraft] = React.useState({
        name: '', domain: 'feishu', appId: '', appSecret: '', agentKey: '', voiceReplyMode: 'auto', groupRequireMention: true,
      });

      const loadImState = async signal => {
        try {
          const res = await fetchJson('marshal/im/state', undefined, true, signal);
          if (!signal?.aborted && res) {
            setImState(res);
            if (!publicUrlTouchedRef.current) setPublicUrlDraft(res.publicBaseUrl || '');
          }
        } catch (err) {
          if (!signal?.aborted) setError(err?.message || '读取微信/飞书通道状态失败');
        }
      };

      React.useEffect(() => {
        const refresh = createVisibleMarshalRefresh(signal => loadImState(signal));
        const off = subscribeMarshalEvents(['ready', 'im.changed', 'agents.changed'], refresh.request, { initial: true, debounceMs: 80 });
        return () => { off(); refresh.dispose(); };
      }, []);

      const runImAction = async (fn, okText = '') => {
        setBusy(true); setError(''); if (okText) setNotice('');
        try {
          await fn();
          if (okText) setNotice(okText);
          await loadImState();
        } catch (err) {
          setError(err?.message || String(err));
        } finally {
          setBusy(false);
        }
      };

      const rosterOptions = (imState?.agents?.length ? imState.agents : agents.map(a => ({
        agentKey: a.agentKey || (a.teamId + '/' + a.agentId),
        name: a.name || a.agentId,
        isPrimary: Boolean(a.isPrimary),
      })));
      const wx = imState?.wechat || {};
      const wxBots = mvExtractWechatBots(wx);
      const fs = imState?.feishu || { bots: [], provision: {} };
      const wxLogin = wx.provision || wx.login || {};
      const fsProv = fs.provision || {};
      const svgSrc = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

      const selectedWxTarget = rosterOptions.find(a => a.agentKey === wechatQrAgentKey)
        || rosterOptions.find(a => a.isPrimary)
        || rosterOptions[0]
        || { agentKey: '', name: '丞相' };
      const selectedWxName = selectedWxTarget?.name || '丞相';
      const onlineWxCount = wxBots.filter(b => b.state === 'online').length;

      return h('section', { className: 'mv-agent-card mv-stack', 'aria-label': '微信与飞书直连通道' },
        h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('strong', null, '微信 & 飞书原生多智能体通道（支持每个智能体独立绑定专属微信与飞书机器人 · 免公网 IP）'),
            h('div', { className: 'mv-muted', style: { fontSize: 12, marginTop: 2 } },
              '每个智能体均可拥有自己的微信和飞书机器人（也可在下方各智能体卡片点击「配置微信/飞书」单独绑定）；支持双向文字、图片、文件、专属音色语音与 /call 实时免提通话。')),
          h(MvButton, { label: '刷新状态', disabled: busy, onClick: () => void loadImState() })),

        error && h('div', { className: 'mv-danger', role: 'alert' }, error),
        notice && h('div', { className: 'mv-muted', role: 'status' }, notice),

        /* 1. WeChat Multi-Bot Official iLink Card */
        h('div', { className: 'mv-agent-card mv-stack', 'aria-label': '微信官方通道' },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', null,
              h('div', { className: 'mv-line' },
                h('strong', null, '1. 个人微信多机器人通道（腾讯官方 iLink 扫码网关 · 支持每个智能体独立绑定）'),
                h('span', { className: onlineWxCount > 0 ? 'mv-online' : 'mv-muted' },
                  wxBots.length > 0 ? ('已绑定 ' + wxBots.length + ' 个微信机器人 · 在线 ' + onlineWxCount + ' 个') : '○ 尚未绑定微信机器人')),
              h('div', { className: 'mv-muted', style: { fontSize: 12 } },
                '选择目标智能体后点击扫码即可接入专属微信机器人；绑定非机主本人的第二个微信号时请选「其他微信号（需机主实名授权）」，若开启系统代理请将 weixin.qq.com 与 weixin110.qq.com 设为直连。')),
            h('div', { className: 'mv-actions' },
              h('select', {
                'aria-label': '微信扫码绑定智能体',
                value: wechatQrAgentKey,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setWechatQrAgentKey(e.target.value),
              },
                h('option', { value: '' }, '绑定至：主智能体（丞相）'),
                ...rosterOptions.map(a => {
                  const hasWx = wxBots.some(b => b.agentKey === a.agentKey);
                  return h('option', { key: a.agentKey, value: a.agentKey },
                    '绑定至：' + a.name + (a.isPrimary ? '（主）' : '') + (hasWx ? ' [已绑微信]' : ''));
                })),
              h('select', {
                'aria-label': '微信绑定账号归属',
                value: wechatBindOwnerMode,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setWechatBindOwnerMode(e.target.value),
              },
                h('option', { value: 'self' }, '机主本人微信号'),
                h('option', { value: 'other' }, '其他微信号（需机主实名授权）')),
              h(MvButton, {
                label: (wxLogin.phase === 'realname' || wxLogin.phase === 'qr' || wxLogin.phase === 'scanned') ? '刷新微信二维码' : ('微信扫码绑定' + selectedWxName),
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-start', {
                  agentKey: wechatQrAgentKey || selectedWxTarget?.agentKey || '',
                  name: '微信 · ' + selectedWxName,
                  bindOwnerMode: wechatBindOwnerMode,
                }, true)),
              }),
              (wxLogin.phase === 'realname' || wxLogin.phase === 'qr' || wxLogin.phase === 'scanned' || wxLogin.phase === 'verifycode') && h(MvButton, {
                label: '取消扫码',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-cancel', {}, true)),
              }))),

          (wxLogin.qrSvg || wxLogin.message) && wxLogin.phase && wxLogin.phase !== 'idle' && h('div', { className: 'mv-stack', style: { alignItems: 'flex-start', padding: '8px 0' } },
            wxLogin.phase === 'realname' && h('strong', { style: { fontSize: 12 } }, '第 1 / 2 步 · 机主实名授权码'),
            wxLogin.message && h('div', { className: wxLogin.phase === 'error' ? 'mv-danger' : 'mv-muted' }, wxLogin.message),
            wxLogin.qrSvg && h('img', {
              alt: '微信绑定二维码',
              src: svgSrc(wxLogin.qrSvg),
              style: { width: 184, height: 184, background: '#fff', padding: 8, borderRadius: 10 },
            }),
            wxLogin.phase === 'verifycode' && h('div', { className: 'mv-actions' },
              h('input', {
                'aria-label': '微信配对验证码',
                value: verifyCode,
                placeholder: '输入手机微信显示的验证码',
                style: { ...uiInput, width: 200 },
                onChange: e => setVerifyCode(e.target.value),
              }),
              h(MvButton, {
                label: '提交验证码',
                disabled: busy || !verifyCode.trim(),
                onClick: () => void runImAction(async () => {
                  await fetchJson('marshal/im/wechat/verify-code', { code: verifyCode.trim() }, true);
                  setVerifyCode('');
                }, '验证码已提交'),
              }))),

          wxBots.length > 0
            ? h('div', { className: 'mv-stack' },
                ...wxBots.map(bot => h('div', {
                  key: bot.id,
                  style: { padding: '8px 12px', borderRadius: 8, border: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
                },
                  h('div', { className: 'mv-stack', style: { gap: 2 } },
                    h('div', { className: 'mv-line' },
                      h('strong', null, bot.name || ('微信 · ' + (bot.agentName || '丞相'))),
                      bot.accountId && h('span', { className: 'mv-muted' }, '(' + bot.accountId + ')'),
                      h('span', { className: bot.state === 'online' ? 'mv-online' : 'mv-muted' }, mvImStateLabel(bot.state)),
                      h('span', { className: 'mv-muted' }, '· 直连：' + (bot.agentName || '丞相'))),
                    bot.error && h('div', { className: 'mv-danger', style: { fontSize: 12 } }, bot.error)),
                  h('div', { className: 'mv-actions' },
                    h('select', {
                      'aria-label': '修改微信机器人绑定-' + bot.id,
                      value: bot.agentKey || '',
                      style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                      onChange: e => {
                        const nextAgent = rosterOptions.find(a => a.agentKey === e.target.value);
                        void runImAction(() => fetchJson('marshal/im/wechat/bot-save', {
                          id: bot.id,
                          agentKey: e.target.value,
                          ...(nextAgent?.name ? { name: '微信 · ' + nextAgent.name } : {}),
                        }, true), '已更新该微信机器人绑定的智能体');
                      },
                    },
                      ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, '直连：' + a.name + (a.isPrimary ? '（主）' : '')))),
                    h('select', {
                      'aria-label': '修改微信语音模式-' + bot.id,
                      value: bot.voiceReplyMode || 'auto',
                      style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                      onChange: e => void runImAction(() => fetchJson('marshal/im/wechat/bot-save', { id: bot.id, voiceReplyMode: e.target.value }, true), '已更新该微信机器人的语音回复模式'),
                    },
                      h('option', { value: 'auto' }, '语音：智能跟随'),
                      h('option', { value: 'always' }, '语音：始终回复'),
                      h('option', { value: 'off' }, '语音：仅文字')),
                    h(MvButton, {
                      label: '发测试消息',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/test-send', { channel: 'wechat', botId: bot.id, agentKey: bot.agentKey, includeCallLink: true }, true), '已向微信发送测试问候与实时通话专线'),
                    }),
                    h(MvButton, {
                      label: '重新扫码',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-start', { botId: bot.id, agentKey: bot.agentKey, name: bot.name, bindOwnerMode: wechatBindOwnerMode }, true)),
                    }),
                    h(MvButton, {
                      label: '解绑',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/unbind', { botId: bot.id }, true), '已解绑该微信机器人'),
                    })))))
            : h('div', { className: 'mv-muted', style: { fontSize: 12 } }, '尚未绑定微信机器人。在上方选择任意智能体并点击「微信扫码绑定…」即可为该智能体接入专属微信机器人。')),

        /* 2. Feishu / Lark Multi-Bot Card */
        h('div', { className: 'mv-agent-card mv-stack', 'aria-label': '飞书官方通道' },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', null,
              h('strong', null, '2. 飞书 / Lark 多机器人通道（官方 WebSocket 长连接 · 支持每个智能体独立绑定）'),
              h('div', { className: 'mv-muted', style: { fontSize: 12 } },
                '可一键用飞书扫码为任意智能体自动创建专属机器人，或填入已有自建应用 App ID / Secret；为多位智能体各绑一个机器人后拉进同一飞书群即可 @谁谁回。')),
            h('div', { className: 'mv-actions' },
              h(MvButton, {
                label: manualOpen ? '收起手动配置' : '手动添加已有飞书应用',
                onClick: () => setManualOpen(v => !v),
              }))),

          h('div', { className: 'mv-actions' },
            h('select', {
              'aria-label': '飞书扫码绑定智能体',
              value: feishuQrAgentKey,
              style: { ...uiInput, width: 'auto' },
              onChange: e => setFeishuQrAgentKey(e.target.value),
            },
              h('option', { value: '' }, '绑定至：主智能体（丞相）'),
              ...rosterOptions.map(a => {
                const hasFs = (fs.bots || []).some(b => b.agentKey === a.agentKey);
                return h('option', { key: a.agentKey, value: a.agentKey },
                  '绑定至：' + a.name + (a.isPrimary ? '（主）' : '') + (hasFs ? ' [已绑飞书]' : ''));
              })),
            h('select', {
              'aria-label': '飞书扫码平台',
              value: feishuQrDomain,
              style: { ...uiInput, width: 'auto' },
              onChange: e => setFeishuQrDomain(e.target.value),
            },
              h('option', { value: 'feishu' }, '飞书 (feishu.cn)'),
              h('option', { value: 'lark' }, 'Lark 国际版 (larksuite.com)')),
            h(MvButton, {
              label: fsProv.phase === 'waiting' ? '重新生成飞书二维码' : '飞书扫码一键创建机器人',
              disabled: busy,
              onClick: () => void runImAction(() => fetchJson('marshal/im/feishu/qr-start', { domain: feishuQrDomain, agentKey: feishuQrAgentKey }, true)),
            }),
            fsProv.phase === 'waiting' && h(MvButton, {
              label: '取消飞书扫码',
              disabled: busy,
              onClick: () => void runImAction(() => fetchJson('marshal/im/feishu/qr-cancel', {}, true)),
            })),

          (fsProv.qrSvg || fsProv.message) && fsProv.phase && fsProv.phase !== 'idle' && h('div', { className: 'mv-stack', style: { alignItems: 'flex-start', padding: '8px 0' } },
            fsProv.message && h('div', { className: 'mv-muted' }, fsProv.message),
            fsProv.qrSvg && h('img', {
              alt: '飞书一键创建机器人二维码',
              src: svgSrc(fsProv.qrSvg),
              style: { width: 184, height: 184, background: '#fff', padding: 8, borderRadius: 10 },
            })),

          manualOpen && h('div', { className: 'mv-stack', style: { padding: 10, borderRadius: 8, border: '1px solid ' + dswTheme.border } },
            h('div', { className: 'mv-actions' },
              h('input', {
                'aria-label': '飞书机器人名称',
                value: botDraft.name,
                placeholder: '备注名称（如：调度官 · 丞相）',
                style: { ...uiInput, flex: 1 },
                onChange: e => setBotDraft(p => ({ ...p, name: e.target.value })),
              }),
              h('select', {
                'aria-label': '飞书手动平台',
                value: botDraft.domain,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setBotDraft(p => ({ ...p, domain: e.target.value })),
              },
                h('option', { value: 'feishu' }, '飞书 (feishu.cn)'),
                h('option', { value: 'lark' }, 'Lark (larksuite.com)')),
              h('select', {
                'aria-label': '飞书手动绑定智能体',
                value: botDraft.agentKey,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setBotDraft(p => ({ ...p, agentKey: e.target.value })),
              },
                h('option', { value: '' }, '默认主智能体（丞相）'),
                ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, a.name)))),
            h('div', { className: 'mv-actions' },
              h('input', {
                'aria-label': '飞书 App ID',
                value: botDraft.appId,
                placeholder: '飞书应用 App ID（如 cli_a6...）',
                style: { ...uiInput, flex: 1 },
                onChange: e => setBotDraft(p => ({ ...p, appId: e.target.value })),
              }),
              h('input', {
                type: 'password',
                'aria-label': '飞书 App Secret',
                value: botDraft.appSecret,
                placeholder: '飞书应用 App Secret',
                style: { ...uiInput, flex: 1 },
                onChange: e => setBotDraft(p => ({ ...p, appSecret: e.target.value })),
              }),
              h('select', {
                'aria-label': '飞书语音模式',
                value: botDraft.voiceReplyMode,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setBotDraft(p => ({ ...p, voiceReplyMode: e.target.value })),
              },
                h('option', { value: 'auto' }, '智能跟随语音'),
                h('option', { value: 'always' }, '始终回复语音条'),
                h('option', { value: 'off' }, '仅文字')),
              h(MvButton, {
                label: '保存并连接飞书机器人',
                disabled: busy || !botDraft.appId.trim() || !botDraft.appSecret.trim(),
                onClick: () => void runImAction(async () => {
                  await fetchJson('marshal/im/feishu/bot-save', botDraft, true);
                  setBotDraft({ name: '', domain: 'feishu', appId: '', appSecret: '', agentKey: '', voiceReplyMode: 'auto', groupRequireMention: true });
                  setManualOpen(false);
                }, '飞书机器人已保存并启动 WebSocket 长连接'),
              }))),

          fs.bots?.length > 0
            ? h('div', { className: 'mv-stack' },
                ...fs.bots.map(bot => h('div', {
                  key: bot.id,
                  style: { padding: '8px 12px', borderRadius: 8, border: '1px solid ' + dswTheme.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
                },
                  h('div', { className: 'mv-stack', style: { gap: 2 } },
                    h('div', { className: 'mv-line' },
                      h('strong', null, bot.name),
                      h('span', { className: 'mv-muted' }, '(' + bot.appId + ')'),
                      h('span', { className: bot.state === 'online' ? 'mv-online' : 'mv-muted' }, mvImStateLabel(bot.state)),
                      h('span', { className: 'mv-muted' }, '· 直连：' + bot.agentName)),
                    bot.error && h('div', { className: 'mv-danger', style: { fontSize: 12 } }, bot.error)),
                  h('div', { className: 'mv-actions' },
                    h('select', {
                      'aria-label': '修改飞书机器人绑定-' + bot.id,
                      value: bot.agentKey,
                      style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                      onChange: e => void runImAction(() => fetchJson('marshal/im/feishu/bot-save', { id: bot.id, appId: bot.appId, agentKey: e.target.value, voiceReplyMode: bot.voiceReplyMode, domain: bot.domain, name: bot.name }, true), '已更新该飞书机器人绑定的智能体'),
                    },
                      ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, '直连：' + a.name + (a.isPrimary ? '（主）' : '')))),
                    h('select', {
                      'aria-label': '修改飞书语音模式-' + bot.id,
                      value: bot.voiceReplyMode || 'auto',
                      style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                      onChange: e => void runImAction(() => fetchJson('marshal/im/feishu/bot-save', { id: bot.id, appId: bot.appId, voiceReplyMode: e.target.value }, true), '已更新该飞书机器人的语音回复模式'),
                    },
                      h('option', { value: 'auto' }, '语音：智能跟随'),
                      h('option', { value: 'always' }, '语音：始终回复'),
                      h('option', { value: 'off' }, '语音：仅文字')),
                    h(MvButton, {
                      label: '发测试卡片',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/test-send', { channel: 'feishu', botId: bot.id, agentKey: bot.agentKey, includeCallLink: true }, true), '已发送飞书测试卡片与实时通话按钮'),
                    }),
                    h(MvButton, {
                      label: '移除',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/feishu/bot-delete', { id: bot.id }, true), '已移除该飞书机器人'),
                    })))))
            : h('div', { className: 'mv-muted', style: { fontSize: 12 } }, '尚未配置飞书机器人。点击上方「飞书扫码一键创建机器人」即可免填密钥自动完成创建与长连接接入。')),

        /* 3. Voice Call Reachable URL Config */
        h('div', { className: 'mv-actions' },
          h('span', { className: 'mv-muted', style: { fontSize: 12 } },
            '微信/飞书一键实时语音通话专线（当前默认基址：' + (imState?.resolvedCallBaseUrl || '')
            + (imState?.hubBaseUrl ? (imState.hubVoiceTunnelConnected ? ' · 公网 Hub 隧道已连通' : ' · 公网 Hub 隧道连接中') : '')
            + '）：'),
          h('input', {
            'aria-label': '实时通话公网基址',
            value: publicUrlDraft,
            placeholder: imState?.hubBaseUrl ? ('留空默认走公网 HTTPS Hub：' + imState.hubBaseUrl) : '选填：公网 HTTPS 地址（留空自动回退本地网关）',
            style: { ...uiInput, flex: 1, minWidth: 240 },
            onChange: e => { publicUrlTouchedRef.current = true; setPublicUrlDraft(e.target.value); },
          }),
          h(MvButton, {
            label: '保存通话地址',
            disabled: busy,
            onClick: () => void runImAction(async () => {
              await fetchJson('marshal/im/config', { publicBaseUrl: publicUrlDraft.trim() }, true);
              publicUrlTouchedRef.current = false;
            }, '已更新实时语音通话基址'),
          })));
    }
