    function MarshalImChannelsCard({ agents = [] }) {
      const [imState, setImState] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [verifyCode, setVerifyCode] = React.useState('');
      const [publicUrlDraft, setPublicUrlDraft] = React.useState('');
      const publicUrlTouchedRef = React.useRef(false);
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
      const fs = imState?.feishu || { bots: [], provision: {} };
      const wxLogin = wx.login || {};
      const fsProv = fs.provision || {};
      const svgSrc = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

      const stateLabel = st => st === 'online' ? '● 在线直连中'
        : st === 'connecting' ? '● 正在连接…'
        : st === 'reconnecting' ? '● 断线重连中…'
        : st === 'paused' ? '● 凭证已过期（请重新扫码）'
        : st === 'error' ? '● 连接异常'
        : '○ 未连接';

      return h('section', { className: 'mv-agent-card mv-stack', 'aria-label': '微信与飞书直连通道' },
        h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
          h('div', null,
            h('strong', null, '微信 & 飞书原生多智能体通道（100% 直连本机丞相与众尚书本尊 · 免公网 IP）'),
            h('div', { className: 'mv-muted', style: { fontSize: 12, marginTop: 2 } },
              '支持双向文字、图片、文件、原生语音气泡（SenseVoice 听语音 + 各智能体专属音色回语音），发送 /call 或说“打个电话”一键拉起实时免提通话。')),
          h(MvButton, { label: '刷新状态', disabled: busy, onClick: () => void loadImState() })),

        error && h('div', { className: 'mv-danger', role: 'alert' }, error),
        notice && h('div', { className: 'mv-muted', role: 'status' }, notice),

        /* 1. WeChat Official iLink Card */
        h('div', { className: 'mv-agent-card mv-stack', 'aria-label': '微信官方通道' },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mv-line' },
              h('strong', null, '1. 个人微信通道（腾讯官方 iLink 扫码网关）'),
              h('span', { className: wx.state === 'online' ? 'mv-online' : 'mv-muted' }, wx.bound ? (stateLabel(wx.state) + ' · 默认直连：' + (wx.defaultAgentName || '丞相')) : '○ 未扫码绑定')),
            h('div', { className: 'mv-actions' },
              !wx.bound && h(MvButton, {
                label: wxLogin.phase === 'qr' || wxLogin.phase === 'scanned' ? '刷新微信二维码' : '微信扫码绑定丞相',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-start', {}, true)),
              }),
              (wxLogin.phase === 'qr' || wxLogin.phase === 'scanned' || wxLogin.phase === 'verifycode') && h(MvButton, {
                label: '取消扫码',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-cancel', {}, true)),
              }),
              wx.bound && h(MvButton, {
                label: '发微信测试消息',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/test-send', { channel: 'wechat', includeCallLink: true }, true), '已向您的微信发送测试问候与实时通话专线（若尚未在微信发过首条消息，请先在微信向机器人发一句“你好”激活窗口）'),
              }),
              wx.bound && h(MvButton, {
                label: '重新扫码',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/qr-start', {}, true)),
              }),
              wx.bound && h(MvButton, {
                label: '解绑微信',
                disabled: busy,
                onClick: () => void runImAction(() => fetchJson('marshal/im/wechat/unbind', {}, true), '已解绑微信通道'),
              }))),

          wx.error && h('div', { className: 'mv-danger' }, wx.error),

          (wxLogin.qrSvg || wxLogin.message) && wxLogin.phase !== 'idle' && h('div', { className: 'mv-stack', style: { alignItems: 'flex-start', padding: '8px 0' } },
            wxLogin.message && h('div', { className: 'mv-muted' }, wxLogin.message),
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

          h('div', { className: 'mv-actions' },
            h('label', { className: 'mv-line' },
              h('span', { className: 'mv-muted' }, '默认直连智能体：'),
              h('select', {
                'aria-label': '微信默认智能体',
                value: wx.defaultAgentKey || '',
                style: { ...uiInput, width: 'auto' },
                onChange: e => void runImAction(() => fetchJson('marshal/im/config', { wechat: { defaultAgentKey: e.target.value } }, true), '已更新微信默认直连智能体'),
              },
                ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, a.name + (a.isPrimary ? '（驻机主智能体）' : ''))))),
            h('label', { className: 'mv-line' },
              h('span', { className: 'mv-muted' }, '语音条回复：'),
              h('select', {
                'aria-label': '微信语音回复模式',
                value: wx.voiceReplyMode || 'auto',
                style: { ...uiInput, width: 'auto' },
                onChange: e => void runImAction(() => fetchJson('marshal/im/config', { wechat: { voiceReplyMode: e.target.value } }, true), '已更新微信语音回复模式'),
              },
                h('option', { value: 'auto' }, '智能跟随（发语音或要求语音即回专属音色语音）'),
                h('option', { value: 'always' }, '始终附带专属音色语音音频'),
                h('option', { value: 'off' }, '仅回复文字'))),
            h('span', { className: 'mv-muted', style: { fontSize: 12 } }, '微信内可发 /agents 看名册、@尚书名 点名，或发 /call 打电话'))),

        /* 2. Feishu / Lark Multi-Bot Card */
        h('div', { className: 'mv-agent-card mv-stack', 'aria-label': '飞书官方通道' },
          h('div', { className: 'mv-actions', style: { justifyContent: 'space-between' } },
            h('div', null,
              h('strong', null, '2. 飞书 / Lark 通道（官方 WebSocket 长连接 · 支持多机器人分别绑定丞相与六部尚书）'),
              h('div', { className: 'mv-muted', style: { fontSize: 12 } },
                '可一键用飞书扫码自动创建机器人，或填入已有自建应用 App ID / Secret；为多位尚书各绑一个机器人后拉进同一飞书群即可 @谁谁回。')),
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
              ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, '绑定至：' + a.name + (a.isPrimary ? '（主）' : '')))),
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
                'aria-label': '飞书语音回复模式',
                value: botDraft.voiceReplyMode,
                style: { ...uiInput, width: 'auto' },
                onChange: e => setBotDraft(p => ({ ...p, voiceReplyMode: e.target.value })),
              },
                h('option', { value: 'auto' }, '发语音即回 Opus 语音气泡'),
                h('option', { value: 'always' }, '始终附带 Opus 语音气泡'),
                h('option', { value: 'off' }, '仅文字卡片')),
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
                      h('span', null, stateLabel(bot.state)),
                      h('span', { className: 'mv-muted' }, '· 直连：' + bot.agentName)),
                    bot.error && h('div', { className: 'mv-danger', style: { fontSize: 12 } }, bot.error)),
                  h('div', { className: 'mv-actions' },
                    h('select', {
                      'aria-label': '修改飞书机器人绑定-' + bot.id,
                      value: bot.agentKey,
                      style: { ...uiInput, width: 'auto', fontSize: 12, padding: '3px 7px' },
                      onChange: e => void runImAction(() => fetchJson('marshal/im/feishu/bot-save', { id: bot.id, appId: bot.appId, agentKey: e.target.value, voiceReplyMode: bot.voiceReplyMode, domain: bot.domain, name: bot.name }, true), '已更新该飞书机器人绑定的智能体'),
                    },
                      ...rosterOptions.map(a => h('option', { key: a.agentKey, value: a.agentKey }, '直连：' + a.name))),
                    h(MvButton, {
                      label: '发测试卡片',
                      disabled: busy,
                      onClick: () => void runImAction(() => fetchJson('marshal/im/test-send', { channel: 'feishu', botId: bot.id, includeCallLink: true }, true), '已发送飞书测试卡片与实时通话按钮'),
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
