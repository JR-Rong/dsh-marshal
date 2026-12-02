# dsh-marshal vNext 体验统一与「智能体—工作区」解耦重构方案

日期：2026-12-01
状态：设计已对齐，待分阶段实施
基线：`feat/desktop-vnext-ui@6a8d6e2`（0.2.0-agent-groups.51）

---

## 1. 重构背景与核心目标

当前版本在演进过程中，为了绕开 DSH 原生会话输入框强制要求绑定宿主工作区（Host Workspace）的限制，给每个智能体自动创建并注册了 `~/.dsh-marshal/agents/<name>` 伪工作区，再在前端多处通过 `isPseudoAgentWorkspace` 过滤隐藏；同时桌面端与手机端分裂出了五六种不同的会话与导航形态，普通工作区会话与主智能体互不相通，导致「找人（Agent）」与「进项目（Workspace）」严重拧巴。

本次重构回归**「人 · 地 · 事」正交解耦**，对齐 **ChatGPT Dot（桌面左栏常驻主 Agent + 下方纯净真实工作区）** 与 **Grok Bot（多角色具名团队 + 透明协作 + 手机端随时找人/看工单/查记忆）** 的一致体验：

1. **Agent（人）与 Workspace（地）彻底解耦**：
   - 创建与对话智能体默认**不进入、不绑定任何代码项目**，彻底废除注册 `Agent · *` 伪宿主工作区。
   - 智能体私有记忆严格跟随 `agentId`（`~/.dsh-marshal/memory/agents/<agentId>/memory.db`），跨会话、跨项目连续不串味。
2. **每台设备 1 个「驻机主 Agent」统管全机会话 + 可展开「专职 Agent」随时单聊**：
   - 每台设备固定拥有 1 个置顶「驻机主 Agent」（保留一键 1:1 单聊 + 📞 语音通话按钮）。
   - 该设备上所有未指定专职 Agent 的工作区会话（DSH 原生会话、外部 Codex / Claude 会话）**自动归入驻机主 Agent 名下**，既可在主对话统筹询问，也可一键穿透进具体会话看实时流/Diff 并继续指导。
   - 用户创建的所有其他专职 Agent 在可展开列表中随时可点开 **1:1 单聊**，也可自由勾选**自主拉群**或派入**工单群**。
3. **收敛为且仅保留 3 种协作形态**：
   - **① Agent 1:1 单聊**（驻机主 Agent / 专职 Agent，默认不绑项目，由 Marshal 自有对话视图承载）
   - **② 多 Agent 群聊**（本机或跨机自由选人拉群讨论）
   - **③ 结构化工单与工单群**（明确挂载真实 Workspace 的多角色开发/审查闭环）
4. **桌面端与手机端心智完全统一**：
   - 桌面端保留 DSH 原生左侧工作区栏（100% 纯净真实代码仓库），上方为驻机主 Agent 置顶卡 + 可折叠的「智能体 / 群聊 / 工单群」。
   - 手机端收敛为 **「智能体 | 工单 | 记忆 | 设备/设置」** 四大主 Tab，打开即见各设备主 Agent 与专职 Agent 状态（类 Grok Bot），完整支持穿透指导远端会话、自主拉群、工单群协作与 3D 记忆星系查看/审批。

---

## 2. 架构关键接缝与技术决策

### 2.1 为什么 1:1 单聊不再需要伪工作区？
- **根因验证**：DSH 后端 `session/create` 在不传 `workspaceId` 时原生支持在默认目录创建无工作区归属的合法会话，且 `sessionController.prompt` / `follow` 可正常收发流式消息；此前报错仅因跳入了宿主原生的 `uiWorkspace.openSession` 编辑器组件。
- **新方案**：桌面端点击主 Agent 或专职 Agent 时，在 `MarshalDesktopPanel` 内直接嵌入 **DSH 官方原生聊天界面（`SessionProvider` + `conversation.content({ variant: 'embedded', phase: 'active', hero: false })` + `native.js` 会话桥）**，外层配以顶栏（模型/推理级联选择器、附件、📞 语音通话与「名下活跃会话」抽屉），既保留 100% 官方聊天体验，又彻底脱离 `uiWorkspace` 工作区绑定检查，实现 0 假工作区。当用户点击下方真实工作区会话（或从主 Agent 的「名下会话」穿透看代码现场）时，仍调用 `uiWorkspace.openSession` 打开完整的顶层代码工作区视图。

### 2.2 全机会话归属（Session Attribution）规则
对单台节点上的任意会话 `S`：
1. 若 `S` 属于工单执行或群聊内部成员回合 → 归属对应**工单 / 群聊**，不混入单聊列表；
2. 若 `S` 在 `ledger.runs` 中绑定了某个专职 Agent 的 `purpose: 'direct'` → 归属该**专职 Agent** 的 1:1 会话；
3. 其余所有会话（用户在 DSH 原生工作区新建的会话、终端运行的 Codex / Claude 会话） → **自动归入本机「驻机主 Agent」的 `managedSessions`（名下活跃/历史工作会话）**，携带工作区名称、引擎标签（DSH/Codex/Claude）、运行与待审批状态。

### 2.3 三层记忆保障闭环
| 场景 | 注入的记忆层 | 自动沉淀去向 |
| :--- | :--- | :--- |
| **Agent 1:1 纯单聊**（无项目） | `Global` + `Agent(<agentId>)` | 提炼写入 `agents/<agentId>/memory.db`（杜绝旧 `team.workspaceId` 伪工作区污染） |
| **专职 Agent 执行项目/工单** | `Global` + `Agent(<agentId>)` + `Workspace(<workspaceId>)` | 项目交接写 `Workspace` 库，角色经验写该 `Agent` 库 |
| **原生工作区普通会话**（归属主 Agent） | `Global` + `Agent(<primaryAgentId>)` + `Workspace(<workspaceId>)` | 项目细节写 `Workspace` 库；回合完成后的**任务级进展摘要**同步记入本机 `primaryAgentId` 记忆库 |

---

## 3. 分阶段实施计划（P1 → P5）

### P1：拆解「伪工作区」历史包袱 & 驻机主 Agent 契约（后端基础层）
- **涉及文件**：
  - `plugin-build/lib/src/groups/mount.js`
  - `plugin-build/lib/src/groups/workspace-identity.js`
  - `plugin-build/lib/src/dsh-agents/index.js`
- **改动清单**：
  - [ ] 停止在 1:1 启动链路创建/注册 `~/.dsh-marshal/agents/*` 宿主工作区；提供幂等清理函数，从 `workspaceRegistry` 移除历史遗留的 `Agent · *` 伪工作区条目（不删用户磁盘历史文件）。
  - [ ] `directSessions` 移除 `hosted.has(run.sessionId)` 限制，允许无 `workspaceId` 的 1:1 常驻会话直接作为智能体主会话返回。
  - [ ] 确立每台设备的 `primaryAgent` 标识规则（继承现有首个主智能体如「丞相」及其 `agentId` 记忆库；空台账设备自动初始化默认驻机主 Agent），创建/编辑专职 Agent 时 `workspaceId` 改为完全可选（默认空）。

### P2：全机会话归属主 Agent + 记忆三层修复 + Hub 协议扩展
- **涉及文件**：
  - `plugin-build/lib/src/groups/mount.js`
  - `plugin-build/lib/src/memory/agent-memory.js`
  - `plugin-build/lib/src/hub/api.js`、`plugin-build/lib/src/node/link.js`
- **改动清单**：
  - [ ] 新增/扩展节点智能体概览接口（返回 `primaryAgent`、`specialistAgents`、每个 Agent 的 1:1 `directSession` 状态、以及归入 `primaryAgent` 名下的全机工作区 `managedSessions` 清单）。
  - [ ] 修复 `resolveMemoryIdentity`：1:1 无项目会话不再回退读取伪 `team.workspaceId`；未绑定专职 Agent 的原生工作区会话自动关联本机 `primaryAgentId`，并在自动摘要时将任务级进展沉淀至主 Agent 记忆库。
  - [ ] 扩展 Hub `/marshal/api/roster` 与单聊唤醒/记忆接口：向手机端同步完整的设备主 Agent + 专职 Agent 状态、支持手机端按 `agentId` 直接打开/唤醒 1:1 单聊会话、以及读取/审批全局待确认记忆提案。

### P3：桌面端重构（ChatGPT Dot 式左栏 + 内置 1:1 单聊视图）
- **涉及文件**：
  - `plugin-build/client/src/00-core-bootstrap.js`
  - `plugin-build/client/src/15-sidebar-left.js`
  - `plugin-build/client/src/24-agent-rightbar.js`
  - `plugin-build/client/src/25-agent-chats.js`
  - `plugin-build/client/src/56-hub-agents.js`
  - `plugin-build/client/src/70-plugin-register.js`
- **改动清单**：
  - [ ] 升级 `25-agent-chats.js` 为完整的 **Marshal 1:1 实时对话视图**（流式消息、工具调用折叠卡、模型/推理切换、附件上传、📞 语音按钮、以及右侧/顶栏「名下会话与任务」抽屉）。
  - [ ] 左栏顶部保留「驻机主 Agent」一键单聊 + 📞 语音按钮 + 名下活跃会话角标；下方可折叠区整理为 **「智能体（可展开单聊 + 新建）」「群聊（+ 自主选人拉群）」「工单群」** 三组；原生工作区侧边栏恢复 100% 纯净代码项目。
  - [ ] 简化 `56-hub-agents.js` 智能体创建/编辑表单（去除强制工作区绑定），清理前端冗余的 `mvEnsureAgentWorkspace` 调用。

### P4：手机端重构（Grok Bot 式多 Agent 中心 + 工单群 + 记忆星系）
- **涉及文件**：
  - `mobile/src/app.ts`
  - `mobile/src/lib/marshal.ts`
  - `mobile/src/styles.css`
  - `mobile/scripts/ui-smoke.mjs`、`mobile/scripts/ui-pr7.mjs`
- **改动清单**：
  - [ ] 底部主导航重排为 **「智能体 | 工单 | 记忆 | 设置」** 4 个一级 Tab。
  - [ ] **「智能体」首页**：
    - 置顶展示各在线设备的「驻机主 Agent」卡片（带 📞 语音按钮、运行中/待审批工作区会话计数）；点击进入 1:1 主对话，顶栏可展开「名下工作会话 (N)」一键穿透查看远端具体会话进度、代码 Diff/产物、审批卡片并继续发送指令指导。
    - 下方展示所有「专职智能体」卡片（实时状态 + 点击直接 1:1 单聊 + 新建智能体）与「多智能体群聊」（支持自由勾选多个 Agent 自主拉群）。
  - [ ] **「工单」Tab**：看板状态筛选 + 工单群直达（查看多角色协作流、Diff 审阅、权限放行与验收）。
  - [ ] **「记忆」Tab**：独立一级入口，支持 3D 记忆星系与列表视图，按「全局 / 指定 Agent / 指定工作区」切换查看，并支持手机端审批全局记忆提案。

### P5：双机（本机 + 局域网 Mac mini `rjrm4`）与手机端全链路验收
- **测试拓扑**：本机开发节点 + 局域网测试节点 `rjrm4.local` + Hub + 移动端（Playwright E2E + iOS 构建校验）。
- **验收标准**：
  - [ ] 单元测试与构建：`plugin-build` 全量测试、客户端构建、`mobile` Vitest 与 Playwright UI 套件零报错通过。
  - [ ] `rjrm4` 实机验证：安装新版插件后，DSH 原生工作区列表无任何 `Agent · *` 伪工作区；驻机主 Agent 与新建专职 Agent 均可在不绑工作区下直接 1:1 流式对话、调用记忆并跨会话召回。
  - [ ] 跨设备与手机端验证：在 `rjrm4` 的真实工作区启动会话，手机端可在 `rjrm4` 驻机主 Agent 下看到该活跃会话、穿透查看实时进度与产物并追发指导指令；手机端可随时找不同专职 Agent 单聊、自主拉群、进入工单群及查看对应 Agent 记忆。
