/**
 * DSH remote-bridge workbench: the agent-first mobile surface.
 *
 * Full-screen overlay independent of the Hub views. The bridge token stays in
 * the keychain or encrypted storage. Tabs: agents,
 * sessions, task board, groups (Hub), memory (not yet served remotely).
 */
import { BridgeClient, bridgeHost, classifyPairing, pairBridge, parsePairPayload, stripBridgeToken } from '../lib/bridge.ts'
import { pasteText } from '../lib/native.ts'
import { openQrScanner } from '../lib/scanner.ts'
import type { BridgeDevice, BridgePresetRow, BridgeRunRow, BridgeSessionRow, BridgeSquadRow, BridgeTaskRow } from '../lib/bridge.ts'
import { readBridgeRecord, writeBridgeRecord } from '../lib/storage.ts'

let activeWorkbench: Workbench | null = null

type Tab = 'agents' | 'sessions' | 'board' | 'groups' | 'memory'

interface WorkbenchOptions {
  onClose: () => void
  requestUnpair: () => Promise<boolean>
  onOpenHubGroups: () => void
  onOpenHubMemory?: () => void
  onHubPairLink?: (raw: string) => void
  onUnifiedPairLink?: (raw: string) => void
}

interface StoredBridge extends BridgeDevice {}

interface UiMessage {
  role: 'user' | 'assistant' | 'reason'
  text: string
  at: number
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = String(value)
    else if (key === 'text') node.textContent = String(value)
    else if (key === 'html') node.innerHTML = String(value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
    else if (key === 'value' && node instanceof HTMLInputElement) node.value = String(value)
    else node.setAttribute(key, String(value))
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    node.append(child)
  }
  return node
}

let bridgeCache: StoredBridge | null = null

function parseStored(raw: string | null): StoredBridge | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<StoredBridge>
    if (typeof value.url !== 'string' || typeof value.deviceToken !== 'string' || typeof value.deviceId !== 'string') return null
    return { url: stripBridgeToken(value.url), deviceToken: value.deviceToken, deviceId: value.deviceId }
  } catch {
    return null
  }
}

export async function loadBridgeDevice(): Promise<StoredBridge | null> {
  bridgeCache = parseStored(await readBridgeRecord())
  return bridgeCache
}

function readStored(): StoredBridge | null {
  return bridgeCache
}

async function store(device: StoredBridge): Promise<void> {
  await writeBridgeRecord(JSON.stringify(device))
  bridgeCache = device
}

export async function clearBridgeDevice(): Promise<void> {
  bridgeCache = null
  await writeBridgeRecord(null)
}

/** 桥令牌只进钥匙串 / 加密存储，不进 localStorage。 */
export async function saveBridgeDevice(device: BridgeDevice): Promise<void> {
  await store({ url: stripBridgeToken(device.url), deviceToken: device.deviceToken, deviceId: device.deviceId })
}

function prettyAgentName(name: string | undefined): string {
  const raw = (name ?? '未命名智能体').trim()
  return raw.replace(/^marshal-agent:/, '').replace(/-[a-z0-9]{6}$/i, '') || raw
}

function formatWhen(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const date = new Date(at)
  const now = Date.now()
  if (now - at < 86_400_000) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const record = item as { type?: unknown; text?: unknown }
    if (typeof record.text === 'string' && record.text !== '') parts.push(record.text)
  }
  return parts.join('\n')
}

function messagesOfSnapshot(snapshot: unknown): UiMessage[] {
  const root = snapshot as { turns?: unknown } | null
  if (!root || !Array.isArray(root.turns)) return []
  const result: UiMessage[] = []
  for (const turn of root.turns) {
    if (!turn || typeof turn !== 'object') continue
    const entries = (turn as { entries?: unknown }).entries
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as { type?: unknown; time?: unknown; data?: unknown }
      const type = typeof record.type === 'string' ? record.type : ''
      const data = (record.data ?? {}) as Record<string, unknown>
      const at = typeof record.time === 'number' ? record.time : 0
      if (type === 'user/message') {
        const text = textOfContent(data.content)
        if (text) result.push({ role: 'user', text, at })
        continue
      }
      if (type === 'assistant/message') {
        const message = (data.message ?? {}) as { content?: unknown }
        if (Array.isArray(message.content)) {
          for (const item of message.content) {
            if (!item || typeof item !== 'object') continue
            const part = item as { type?: unknown; text?: unknown }
            const text = typeof part.text === 'string' ? part.text : ''
            if (!text) continue
            result.push({ role: part.type === 'reasoning' ? 'reason' : 'assistant', text, at })
          }
        }
      }
    }
  }
  return result.slice(-240)
}

export function hasStoredBridge(): boolean {
  return readStored() !== null
}

export function closeBridgeWorkbench(): boolean {
  if (!activeWorkbench) return false
  activeWorkbench.close()
  return true
}

export function openBridgeWorkbench(options: WorkbenchOptions): void {
  closeBridgeWorkbench()
  const overlay = h('div', { id: 'bridge-workbench', class: 'bw' })
  document.body.appendChild(overlay)
  const workbench = new Workbench(overlay, options)
  activeWorkbench = workbench
  void workbench.start()
}

class Workbench {
  readonly #root: HTMLElement
  readonly #options: WorkbenchOptions
  #device: StoredBridge | null = null
  #client: BridgeClient | null = null
  #tab: Tab = 'agents'
  #loading = false
  #error = ''
  #status = ''
  #sessions: BridgeSessionRow[] = []
  #presets: BridgePresetRow[] = []
  #squads: BridgeSquadRow[] = []
  #runs: BridgeRunRow[] = []
  #tasks: BridgeTaskRow[] = []
  #agentId: string | null = null
  #sessionId: string | null = null
  #messages: UiMessage[] = []
  #drafts = new Map<string, string>()
  #snapshotRevision = 0
  #sessionError = ''
  #reading = false
  #sending = false
  #reloadTimer: ReturnType<typeof setTimeout> | null = null

  constructor(root: HTMLElement, options: WorkbenchOptions) {
    this.#root = root
    this.#options = options
  }

  async start(): Promise<void> {
    this.#device = await loadBridgeDevice()
    if (!this.#root.isConnected) return
    this.render()
    if (this.#device) await this.connect()
  }

  async connect(): Promise<void> {
    const device = this.#device
    if (!device || !this.#root.isConnected) return
    this.#client?.close()
    this.#client = null
    this.#loading = true
    this.#error = ''
    this.#status = '正在连接…'
    this.render()
    const client = new BridgeClient(device, (event) => this.onEvent(event))
    this.#client = client
    try {
      await client.connect()
      const [state, sessions, presets, board] = await Promise.all([
        client.squadsState(),
        client.listSessions(200),
        client.presets(),
        client.board(),
      ])
      if (this.#client !== client) return
      this.#squads = state.squads
      this.#runs = state.runs
      this.#sessions = sessions
      this.#presets = presets
      this.#tasks = board.tasks
      this.#status = '已连接 · ' + sessions.length + ' 会话 · ' + board.tasks.length + ' 任务'
    } catch (error) {
      if (this.#client !== client) return
      client.close()
      this.#status = '连接失败'
      this.#error = error instanceof Error ? error.message : '连接远程桥失败'
      this.#client = null
    }
    this.#loading = false
    this.render()
    if (this.#client && this.#sessionId) await this.reloadSnapshot()
  }

  onEvent(event: { method: string }): void {
    if (event.method === 'session.delta' && this.#sessionId) {
      if (this.#reloadTimer) clearTimeout(this.#reloadTimer)
      this.#reloadTimer = setTimeout(() => { void this.reloadSnapshot() }, 1200)
    }
  }

  async requestUnpair(): Promise<void> {
    if (await this.#options.requestUnpair() && this.#root.isConnected) this.unpair()
  }

  header(): HTMLElement {
    const title = this.#device ? 'DSH 工作台' : '配对 DSH'
    const subtitle = this.#status || (this.#device ? '远程桥 · ' + bridgeHost(this.#device.url) : '智能体 / 会话 / 任务看板')
    const actions: HTMLElement[] = []
    if (this.#client) actions.push(h('button', { text: '刷新', disabled: this.#loading || this.#sending, onclick: () => { void this.connect() } }))
    if (this.#device) actions.push(h('button', { text: '解除', class: 'danger', onclick: () => { void this.requestUnpair() } }))
    actions.push(h('button', { text: '关闭', onclick: () => this.close() }))
    return h('div', { class: 'bw-head' },
      h('div', { class: 'bw-title' }, h('strong', { text: title }), h('span', { text: subtitle })),
      ...actions,
    )
  }

  nav(): HTMLElement {
    if (!this.#device || this.#loading || this.#error) return h('div')
    const items: { id: Tab; label: string }[] = [
      { id: 'agents', label: '智能体' },
      { id: 'sessions', label: '会话' },
      { id: 'board', label: '任务' },
      { id: 'groups', label: '群聊' },
      { id: 'memory', label: '记忆' },
    ]
    return h('div', { class: 'bw-nav' }, ...items.map((item) => h('button', {
      class: item.id === this.#tab ? 'active' : '', 'aria-pressed': String(item.id === this.#tab),
      onclick: () => { this.#tab = item.id; this.#agentId = null; this.#sessionId = null; this.render() },
    }, h('span', { text: item.label }))))
  }

  render(): void {
    if (!this.#root.isConnected) return
    const draft = this.#root.querySelector('textarea:focus')
    const focus = draft instanceof HTMLTextAreaElement && draft.closest('.bw-compose')
      ? [draft.selectionStart, draft.selectionEnd] : null
    const main = h('div', { class: 'bw-main' }, ...this.main())
    this.#root.replaceChildren(this.header(), main, this.nav())
    if (this.#sessionId) {
      const input = main.querySelector<HTMLTextAreaElement>('.bw-compose textarea')
      if (input && focus) {
        input.focus({ preventScroll: true })
        input.setSelectionRange(focus[0], focus[1])
      }
      main.scrollTop = main.scrollHeight
    }
  }

  main(): (Node | string)[] {
    if (!this.#device) return this.pairing()
    if (this.#loading) return [h('div', { class: 'bw-empty', text: '正在连接远程桥…' })]
    if (this.#error) {
      return [
        h('div', { class: 'bw-card' }, h('h3', { text: '远程桥连接失败' }), h('p', { text: this.#error }),
          h('button', { class: 'bw-btn primary block', text: '重试', onclick: () => { void this.connect() } }),
          h('button', { class: 'bw-btn block', text: '重新配对', onclick: () => { void this.requestUnpair() } }),
        ),
      ]
    }
    switch (this.#tab) {
      case 'agents': return this.agentsView()
      case 'sessions': return this.sessionsView()
      case 'board': return this.boardView()
      case 'groups': return this.groupsView()
      case 'memory': return this.memoryView()
    }
  }

  pairing(): (Node | string)[] {
    const input = h('textarea', { placeholder: '粘贴电脑上的配对链接', 'aria-label': '工作台配对链接',
      'aria-describedby': 'bw-link-status', autocomplete: 'off', spellcheck: 'false' })
    const feedback = h('p', { id: 'bw-link-status', role: 'status', 'aria-live': 'polite' })
    const report = (message: string, error = true) => {
      feedback.className = error ? 'bw-error' : 'bw-status'
      feedback.textContent = message
      input.setAttribute('aria-invalid', String(error))
      if (message) feedback.scrollIntoView({ block: 'nearest' })
    }
    input.addEventListener('input', () => report('', false))
    const paste = h('button', { class: 'bw-btn block', text: '从剪贴板粘贴', onclick: async () => {
      try {
        const text = await pasteText()
        if (!text.trim()) { report('剪贴板里没有配对链接，请手动粘贴。'); return }
        input.value = text
        report('已粘贴，点按「连接」继续。', false)
      } catch { report('剪贴板不可用，请手动粘贴。') }
    } })
    const connect = h('button', { class: 'bw-btn primary block', text: '连接', onclick: () => {
      void this.applyScanned(input.value, report)
    } })
    return [
      h('div', { class: 'bw-pair' },
        h('div', { class: 'bw-card bw-pair-hero' },
          h('h3', { text: '配对 DSH 工作台' }),
          h('p', { text: '请在电脑的「跨设备」页面打开配对码。' }),
          h('button', { class: 'bw-btn primary block', text: '扫码配对', onclick: () => this.scanPair() }),
          h('p', { class: 'bw-hint', text: '支持调度中心和 DSH 工作台的配对码。' }),
          this.#error ? h('div', { class: 'bw-error', role: 'alert', text: this.#error }) : null,
          h('details', { class: 'bw-manual' }, h('summary', { text: '手动粘贴配对链接' }), input, paste, feedback, connect),
        ),
      ),
    ]
  }

  scanPair(): void {
    openQrScanner({ onResult: (text) => { void this.applyScanned(text) } })
  }

  async applyScanned(text: string, report?: (message: string, error?: boolean) => void): Promise<void> {
    if (this.#loading || !this.#root.isConnected) return
    const raw = text.trim()
    const kind = classifyPairing(raw)
    if (kind === 'unified' || kind === 'hub') {
      this.close()
      if (kind === 'unified') this.#options.onUnifiedPairLink?.(raw)
      else this.#options.onHubPairLink?.(raw)
      return
    }
    const fail = (message: string) => {
      this.#status = ''
      if (report) report(message)
      else { this.#error = message; this.render() }
    }
    if (kind !== 'bridge') {
      fail(raw ? '配对链接无效，请重新复制或扫码。' : '请先粘贴配对链接。')
      return
    }
    this.#loading = true
    const buttons = this.#root.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>('.bw-main button, .bw-main textarea')
    buttons.forEach(button => { button.disabled = true })
    if (report) report('正在配对…', false)
    else this.#root.querySelector('.bw-hint')?.replaceChildren('正在配对…')
    try {
      const device = await pairBridge(parsePairPayload(raw))
      if (!this.#root.isConnected) return
      await store(device)
      this.#device = device
      await this.connect()
    } catch {
      buttons.forEach(button => { button.disabled = false })
      this.#loading = false
      fail('配对失败，请确认电脑和手机在同一网络，并使用最新配对码。')
    }
  }

  agentsView(): (Node | string)[] {
    if (this.#agentId) return this.agentDetail()
    const nodes: (Node | string)[] = []
    if (this.#presets.length) {
      nodes.push(h('div', { class: 'bw-tabs' }, ...this.#presets.map((preset) => h('span', { class: 'bw-chip', text: preset.name ?? preset.id }))))
    }
    const runCount = new Map<string, number>()
    for (const run of this.#runs) runCount.set(run.squadId, (runCount.get(run.squadId) ?? 0) + 1)
    for (const squad of this.#squads) {
      const count = runCount.get(squad.id) ?? 0
      nodes.push(h('button', { class: 'bw-card', style: 'text-align:left;width:100%', onclick: () => { this.#agentId = squad.id; this.render() } },
        h('h3', { text: prettyAgentName(squad.name), title: squad.name ?? '' }),
        h('p', { text: squad.description ?? '（无描述）' }),
        h('div', { class: 'bw-meta' },
          h('span', { class: 'bw-chip', text: count + ' 次运行' }),
          h('span', { text: (squad.members?.length ?? 0) + ' 名成员' }),
        ),
      ))
    }
    if (!nodes.length) nodes.push(h('div', { class: 'bw-empty', text: '远程桥没有返回智能体。' }))
    return nodes
  }

  agentDetail(): (Node | string)[] {
    const squad = this.#squads.find((item) => item.id === this.#agentId)
    if (!squad) return [h('div', { class: 'bw-empty', text: '智能体不存在' })]
    const runs = this.#runs.filter((run) => run.squadId === squad.id).sort((a, b) => b.createdAt - a.createdAt)
    const byId = new Map(this.#sessions.map((session) => [session.id, session]))
    const nodes: (Node | string)[] = [
      h('button', { class: 'bw-back', text: '‹ 智能体', onclick: () => { this.#agentId = null; this.render() } }),
      h('div', { class: 'bw-agent-head' },
        h('div', {}, h('h3', { text: prettyAgentName(squad.name), title: squad.name ?? '' }), h('p', { text: squad.description ?? '' })),
      ),
    ]
    if (squad.members?.length) {
      nodes.push(h('div', { class: 'bw-card' }, h('h3', { text: '成员' }),
        ...squad.members.map((member) => h('div', { class: 'bw-row' },
          h('div', { class: 'bw-row-main' }, h('strong', { text: member.name }), h('small', { text: member.preset ?? member.model ?? '' })),
        )),
      ))
    }
    if (!runs.length) {
      nodes.push(h('div', { class: 'bw-empty', text: '这个智能体还没有运行记录。' }))
    } else {
      nodes.push(h('h3', { text: '运行记录' }))
      for (const run of runs) {
        const session = byId.get(run.sessionId)
        nodes.push(h('button', { class: 'bw-row', style: 'text-align:left;width:100%', onclick: () => { void this.openSession(run.sessionId) } },
          h('div', { class: 'bw-row-main' }, h('strong', { text: session?.title ?? run.sessionId }), h('small', { text: run.kind === 'squad' ? '整队运行' : '成员运行' })),
          h('div', { class: 'bw-row-side', text: ({ running: '运行中', settled: '已完成', failed: '失败' })[run.status] ?? run.status }),
        ))
      }
    }
    return nodes
  }

  sessionsView(): (Node | string)[] {
    if (this.#sessionId) return this.sessionDetail()
    const nodes: (Node | string)[] = []
    const sorted = [...this.#sessions].sort((a, b) => b.updatedAt - a.updatedAt)
    for (const session of sorted) {
      nodes.push(h('button', { class: 'bw-row', style: 'text-align:left;width:100%', onclick: () => { void this.openSession(session.id) } },
        h('div', { class: 'bw-row-main' },
          h('strong', { text: session.title || '未命名会话' }),
          h('small', { text: [session.agentRunning ? '正在运行' : '', session.cwd ?? ''].filter(Boolean).join(' · ') }),
        ),
        h('div', { class: 'bw-row-side', text: formatWhen(session.updatedAt) }),
      ))
    }
    if (!nodes.length) nodes.push(h('div', { class: 'bw-empty', text: '暂无会话。' }))
    return nodes
  }

  async openSession(id: string): Promise<void> {
    this.#tab = 'sessions'
    this.#sessionId = id
    this.#messages = []
    this.#sessionError = ''
    this.#reading = true
    this.render()
    await this.reloadSnapshot()
  }

  async reloadSnapshot(): Promise<void> {
    const id = this.#sessionId
    const client = this.#client
    if (!id || !client) return
    const revision = ++this.#snapshotRevision
    const current = () => this.#client === client && this.#sessionId === id && this.#snapshotRevision === revision
    try {
      const snapshot = await client.snapshot(id)
      if (!current()) return
      this.#messages = messagesOfSnapshot(snapshot)
      this.#sessionError = ''
    } catch (error) {
      if (!current()) return
      this.#sessionError = error instanceof Error ? error.message : '读取会话失败'
    }
    this.#reading = false
    this.render()
  }

  sessionDetail(): (Node | string)[] {
    const session = this.#sessions.find((item) => item.id === this.#sessionId)
    const messages = this.#messages.map((message) => h('div', { class: 'bw-msg ' + message.role },
      h('span', { class: 'bw-role', text: message.role === 'user' ? '我' : message.role === 'reason' ? '思考' : 'DSH' }),
      message.text,
    ))
    const id = this.#sessionId!
    const input = h('textarea', { placeholder: '给这个会话发消息…', 'aria-label': '会话消息', rows: 1 })
    input.value = this.#drafts.get(id) ?? ''
    const send = h('button', { class: 'bw-btn primary', text: this.#sending ? '发送中…' : '发送',
      disabled: this.#sending || !input.value.trim(), onclick: () => { void this.send(input) } })
    input.addEventListener('input', () => {
      this.#drafts.set(id, input.value)
      send.disabled = this.#sending || !input.value.trim()
    })
    return [
      h('button', { class: 'bw-back', text: '‹ 会话', onclick: () => { this.#sessionId = null; this.#messages = []; this.render() } }),
      h('div', { class: 'bw-card' }, h('h3', { text: session?.title ?? '会话' }), h('p', { text: (session?.cwd ?? '') + (session?.agentRunning ? ' · 正在运行' : '') })),
      h('div', { class: 'bw-messages' }, ...(messages.length ? messages : [h('div', { class: 'bw-empty',
        text: this.#reading ? '正在读取会话内容…' : '暂无消息' })])),
      ...(this.#sessionError ? [h('div', { class: 'bw-error', role: 'alert', text: this.#sessionError })] : []),
      h('div', { class: 'bw-compose' }, input, send),
    ]
  }

  async send(input: HTMLTextAreaElement): Promise<void> {
    const client = this.#client
    const id = this.#sessionId
    const text = input.value.trim()
    if (!client || !id || !text || this.#sending) return
    this.#sending = true
    this.#sessionError = ''
    this.#drafts.delete(id)
    this.render()
    try {
      await client.prompt(id, text)
      await new Promise((resolve) => setTimeout(resolve, 1200))
      if (client === this.#client && id === this.#sessionId) await this.reloadSnapshot()
    } catch (error) {
      if (client !== this.#client) return
      if (!this.#drafts.has(id)) this.#drafts.set(id, text)
      if (this.#sessionId === id) this.#sessionError = error instanceof Error ? error.message : '发送失败，请核对会话记录。'
    } finally {
      if (client === this.#client) {
        this.#sending = false
        this.render()
      }
    }
  }

  boardView(): (Node | string)[] {
    const order = ['backlog', 'todo', 'running', 'done', 'failed']
    const labels: Record<string, string> = { backlog: '待办', todo: '待处理', running: '进行中', done: '完成', failed: '失败' }
    const groups = new Map<string, BridgeTaskRow[]>()
    for (const task of this.#tasks) {
      const key = String(task.column ?? task.status ?? 'todo')
      const list = groups.get(key) ?? []
      list.push(task)
      groups.set(key, list)
    }
    const keys = [...order.filter((key) => groups.has(key)), ...[...groups.keys()].filter((key) => !order.includes(key))]
    const columns = keys.map((key) => h('div', { class: 'bw-col' },
      h('h4', {}, h('span', { text: labels[key] ?? key }), h('span', { text: String(groups.get(key)?.length ?? 0) })),
      ...(groups.get(key) ?? []).map((task) => h('div', { class: 'bw-task' },
        h('strong', { text: String(task.title ?? task.id) }),
        h('p', { text: String(task.description ?? '') }),
      )),
    ))
    if (!columns.length) return [h('div', { class: 'bw-empty', text: '任务看板为空。' })]
    return [h('div', { class: 'bw-board' }, ...columns)]
  }

  groupsView(): (Node | string)[] {
    return [
      h('div', { class: 'bw-card' },
        h('h3', { text: '群聊通过调度中心同步' }),
        h('p', { text: '返回调度官，查看群聊或发起新的讨论。' }),
        h('button', { class: 'bw-btn primary block', text: '回调度官群聊', onclick: () => { this.close(); this.#options.onOpenHubGroups() } }),
      ),
    ]
  }

  memoryView(): (Node | string)[] {
    return [
      h('div', { class: 'bw-card' },
        h('h3', { text: '在调度官中查看记忆' }),
        h('p', { text: '返回调度官，查看电脑已授权的记忆。' }),
        this.#options.onOpenHubMemory ? h('button', { class: 'bw-btn primary block', text: '回调度官记忆',
          onclick: () => { this.close(); this.#options.onOpenHubMemory?.() } }) : null,
      ),
    ]
  }

  unpair(): void {
    void clearBridgeDevice()
    this.#device = null
    this.#client?.close()
    this.#client = null
    this.#drafts.clear()
    this.#messages = []
    this.#sessionId = null
    this.#agentId = null
    this.#loading = false
    this.#sending = false
    this.#presets = []
    this.#sessions = []
    this.#squads = []
    this.#runs = []
    this.#tasks = []
    this.#status = ''
    this.#error = ''
    this.#tab = 'agents'
    this.render()
  }

  close(): void {
    if (activeWorkbench === this) activeWorkbench = null
    if (this.#reloadTimer) clearTimeout(this.#reloadTimer)
    this.#client?.close()
    this.#client = null
    this.#root.remove()
    this.#options.onClose()
  }
}
