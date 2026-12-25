import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { phoneTokenDigest, sha256Hex, type DeviceRecord, type DeviceStore } from './devices.ts'
import { qrSvg } from './qr.ts'

export const PAIRING_TTL_MS = 60_000
export const MAX_OPEN_CODES = 8
export const PHONE_PREFIX = 'mph1.'
export const NODE_PREFIX = 'mnd1.'
const ALLOWED_DECISION = new Set(['accept', 'decline', 'cancel'])

export interface TaskCard {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly status: 'todo' | 'doing' | 'done'
  readonly revision: number
  readonly deviceId: string
}

export interface TaskCommand {
  readonly id: string
  readonly deviceId: string
  readonly action: 'create' | 'edit' | 'move' | 'delete'
  readonly baseRevision: number
  readonly title?: string
  readonly detail?: string
  readonly status?: TaskCard['status']
  readonly taskId?: string
}

export interface TaskReceipt {
  readonly id: string
  readonly deviceId: string
  readonly action: TaskCommand['action']
  readonly state: 'queued' | 'applied' | 'rejected' | 'unconfirmed'
  readonly code?: 'conflict' | 'unsupported' | 'unavailable' | 'expired'
}

interface PendingTask {
  readonly command: TaskCommand
  readonly phoneId: string
  readonly expiresAt: number
}

export interface MemoryEntry {
  readonly id: string
  readonly deviceId: string
  readonly layer: 'private' | 'workspace' | 'global'
  readonly agent: string
  readonly text: string
  readonly title?: string
  readonly kind?: string
  readonly clarity?: string
  readonly importance?: number
  readonly pinned?: boolean
  readonly pending?: boolean
  readonly status?: string
  readonly tags?: string[]
  readonly cue?: string
  readonly sourceSession?: string
}

export interface MemoryDecisionCommand {
  readonly id: string
  readonly deviceId: string
  readonly proposalId: string
  readonly decision: 'approve' | 'reject'
}

export interface RosterAgent {
  readonly deviceId: string
  readonly id: string
  readonly name: string
  readonly agentId?: string
  readonly isPrimary?: boolean
  readonly model?: string
  readonly permission?: string
  readonly brief?: string
  readonly directSessionId?: string
  readonly status?: string
  readonly managedCount?: number
  readonly managedRunningCount?: number
  readonly managedSessionIds?: string[]
  readonly excludedSessionIds?: string[]
  readonly sessionWorkspaces?: Record<string, string>
}

export type PhoneAuth =
  | { readonly ok: true; readonly phone: DeviceRecord }
  | { readonly ok: false; readonly code: 'unauthorized' | 'revoked' | 'cross-account' }

export type NodeAuth =
  | { readonly ok: true; readonly device: DeviceRecord }
  | { readonly ok: false; readonly code: 'unauthorized' | 'revoked' }

export function parseBearer(header: string | undefined): { kind: 'phone' | 'node'; token: string } | undefined {
  if (!header) return undefined
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (!match?.[1]) return undefined
  const value = match[1]
  if (value.startsWith(PHONE_PREFIX)) return { kind: 'phone', token: value.slice(PHONE_PREFIX.length) }
  if (value.startsWith(NODE_PREFIX)) return { kind: 'node', token: value.slice(NODE_PREFIX.length) }
  return undefined
}

export interface PendingDecisionCard {
  readonly approval: boolean
  readonly allowedIds: ReadonlySet<string>
}

/** 审批只允许 accept、decline、cancel 这三个 id。其它 id 一律拒绝。提问没有 approval，不受这道限制。 */
export function onceDecisionIds(card: unknown): PendingDecisionCard | null {
  if (typeof card !== 'object' || card === null) return null
  const record = card as Record<string, unknown>
  const approval = typeof record.approval === 'object' && record.approval !== null
    ? record.approval as Record<string, unknown>
    : undefined
  if (!approval) return { approval: false, allowedIds: new Set() }
  const allowedIds = new Set<string>()
  if (Array.isArray(approval.decisions)) {
    for (const raw of approval.decisions) {
      if (typeof raw !== 'object' || raw === null) continue
      const id = (raw as { id?: unknown }).id
      if (typeof id === 'string' && ALLOWED_DECISION.has(id)) allowedIds.add(id)
    }
  }
  return { approval: true, allowedIds }
}

/** 审批必须对上 Hub 已经见过的卡片，并且只能选卡片上的非持久决定。提问不受这道限制。 */
export function phoneAnswerAllowed(args: unknown, card: PendingDecisionCard | undefined): boolean {
  if (!card) return false
  if (!card.approval) return true
  if (card.allowedIds.size === 0) return false
  if (typeof args !== 'object' || args === null || !Array.isArray((args as { answers?: unknown }).answers)) return false
  return (args as { answers: unknown[] }).answers.every((answer) => {
    if (typeof answer !== 'object' || answer === null) return false
    const row = answer as { id?: unknown; selectedOptionIds?: unknown }
    const selected = Array.isArray(row.selectedOptionIds)
      ? row.selectedOptionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []
    const ids = selected.length > 0 ? selected : (typeof row.id === 'string' ? [row.id] : [])
    return ids.length > 0 && ids.every((id) => card.allowedIds.has(id))
  })
}

export function controllerCommandAllowed(op: string, args: unknown, card?: PendingDecisionCard): boolean {
  const allowed = new Set(['prompt', 'answer', 'interrupt', 'create', 'fork', 'observe', 'cancel', 'controls', 'upload'])
  if (!allowed.has(op)) return false
  if (op !== 'answer') return true
  return phoneAnswerAllowed(args, card)
}

function digest(value: string): string {
  return phoneTokenDigest(value)
}

function nodeDigest(value: string): string {
  return sha256Hex(value)
}

export function createPhoneHub(options: {
  now?: () => number
  ownerHash?: string
  store: DeviceStore
  findNode?: (digest: string) => DeviceRecord | undefined
  nodeConnection?: (id: string) => string | undefined
  accountOwnerForNode?: (device: DeviceRecord) => string | undefined
}) {
  const now = options.now ?? Date.now
  const codes = new Map<string, { accountHash: string; expiresAt: number }>()
  const tasks = new Map<string, TaskCard[]>()
  const queued = new Map<string, PendingTask[]>()
  const receipts = new Map<string, Map<string, TaskReceipt>>()
  const memory = new Map<string, {
    entries: MemoryEntry[]; connectionId: string; accountHash: string; policyRevision: number; expiresAt: number
  }>()
  const memoryDecisions = new Map<string, Array<{ cmd: MemoryDecisionCommand; expiresAt: number }>>()
  const roster = new Map<string, RosterAgent[]>()
  const streams = new Map<string, Set<() => void>>()
  const boardRevision = new Map<string, number>()
  const boardConnection = new Map<string, string>()
  const watched = new Map<string, Set<string>>()
  const MAX_WATCHED = 32
  const MAX_COMMANDS = 32
  const MAX_RECEIPTS = 64
  const COMMAND_TTL_MS = 2 * 60_000
  const MEMORY_TTL_MS = 45_000
  const MAX_CARDS = 64
  const CARD_TTL_MS = 15 * 60_000
  const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/
  const cardFile = join(dirname(options.store.file), 'pending-cards.json')
  const pendingCards = new Map<string, { card: PendingDecisionCard; expiresAt: number }>()
  const loadCards = (): void => {
    let raw = ''
    try { raw = readFileSync(cardFile, 'utf8') } catch { return }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return }
    if (!Array.isArray(parsed)) return
    const at = now()
    for (const row of parsed) {
      if (typeof row !== 'object' || row === null) continue
      const item = row as { requestId?: unknown; approval?: unknown; allowedIds?: unknown; expiresAt?: unknown }
      if (typeof item.requestId !== 'string' || typeof item.expiresAt !== 'number' || item.expiresAt <= at) continue
      const allowedIds = new Set<string>()
      if (Array.isArray(item.allowedIds)) {
        for (const id of item.allowedIds) if (typeof id === 'string' && id) allowedIds.add(id)
      }
      pendingCards.set(item.requestId, {
        card: { approval: item.approval === true, allowedIds },
        expiresAt: item.expiresAt,
      })
    }
  }
  const saveCards = (): void => {
    const at = now()
    const rows = [...pendingCards.entries()]
      .filter(([, item]) => item.expiresAt > at)
      .map(([requestId, item]) => ({
        requestId,
        approval: item.card.approval,
        allowedIds: [...item.card.allowedIds],
        expiresAt: item.expiresAt,
      }))
    try { writeFileSync(cardFile, JSON.stringify(rows), { mode: 0o600 }) } catch { /* 卡片缓存写失败不影响应答 */ }
  }
  loadCards()

  const purgeCodes = (): void => {
    const at = now()
    for (const [code, item] of codes) if (item.expiresAt <= at) codes.delete(code)
    while (codes.size > MAX_OPEN_CODES) {
      const oldest = codes.keys().next().value
      if (oldest === undefined) break
      codes.delete(oldest)
    }
  }

  function authenticate(token: string): PhoneAuth {
    if (!token) return { ok: false, code: 'unauthorized' }
    const row = options.store.findByTokenDigest(digest(token))
    if (!row || row.role !== 'phone') return { ok: false, code: 'unauthorized' }
    if (row.revoked) return { ok: false, code: 'revoked' }
    if (options.ownerHash && row.accountHash && row.accountHash !== options.ownerHash) return { ok: false, code: 'cross-account' }
    return { ok: true, phone: row }
  }

  function authenticateNode(token: string): NodeAuth {
    if (!token) return { ok: false, code: 'unauthorized' }
    const row = options.findNode?.(nodeDigest(token))
    if (!row || row.role === 'phone') return { ok: false, code: 'unauthorized' }
    if (row.revoked) return { ok: false, code: 'revoked' }
    return { ok: true, device: row }
  }

  function recordReceipt(pending: PendingTask, state: TaskReceipt['state'], code?: TaskReceipt['code']): void {
    const { id, deviceId, action } = pending.command
    const history = receipts.get(pending.phoneId) ?? new Map<string, TaskReceipt>()
    history.delete(id)
    history.set(id, { id, deviceId, action, state, ...(code === undefined ? {} : { code }) })
    if (history.size > MAX_RECEIPTS) {
      const oldest = history.keys().next().value
      if (oldest !== undefined) history.delete(oldest)
    }
    receipts.set(pending.phoneId, history)
  }

  function currentQueue(deviceId: string): PendingTask[] {
    const queue = queued.get(deviceId) ?? []
    if (queue.length === 0) return queue
    const at = now()
    const active = queue.filter((pending) => {
      if (pending.expiresAt > at) return true
      recordReceipt(pending, 'unconfirmed', 'expired')
      return false
    })
    if (active.length === 0) queued.delete(deviceId)
    else if (active.length !== queue.length) queued.set(deviceId, active)
    return active
  }

  function memoryGrant(id: string) {
    const device = options.store.findById(id)
    const connectionId = options.nodeConnection?.(id)
    if (!device || !connectionId || device.revoked || device.role === 'phone' || !device.allowContent
      || options.store.isRecoveryRequired(id)) return undefined
    const accountHash = options.accountOwnerForNode?.(device) ?? device.accountHash ?? options.ownerHash
    if (!accountHash) return undefined
    return { device, connectionId, accountHash }
  }

  return {
    authenticate,
    authenticateNode,
    issuePairing(accountHash: string, hubOrigin: string, replace?: string) {
      purgeCodes()
      if (options.ownerHash && accountHash !== options.ownerHash) {
        throw Object.assign(new Error('cross-account'), { code: 'cross-account' })
      }
      // 刷新二维码时作废同一账号尚未使用的旧码，只留即将显示的这一张。
      if (replace) {
        const previous = codes.get(replace)
        if (previous?.accountHash === accountHash) {
          for (const [code, item] of codes) if (item.accountHash === accountHash) codes.delete(code)
        }
      }
      while (codes.size >= MAX_OPEN_CODES) {
        const oldest = codes.keys().next().value
        if (oldest === undefined) break
        codes.delete(oldest)
      }
      const code = randomBytes(16).toString('base64url')
      const expiresAt = now() + PAIRING_TTL_MS
      codes.set(code, { accountHash, expiresAt })
      const url = 'marshal://pair?code=' + encodeURIComponent(code) + '&hub=' + encodeURIComponent(hubOrigin)
      return { code, expiresAt, url, svg: qrSvg(url) }
    },
    redeem(code: string, name: string, installationId: string) {
      purgeCodes()
      const found = codes.get(code)
      codes.delete(code)
      if (!found || found.expiresAt <= now()) throw Object.assign(new Error('unknown'), { code: 'unknown' })
      if (options.ownerHash && found.accountHash !== options.ownerHash) {
        throw Object.assign(new Error('cross-account'), { code: 'cross-account' })
      }
      const created = options.store.enrollPhone({ name, accountHash: found.accountHash, installationId })
      const open = streams.get(created.record.id)
      streams.delete(created.record.id)
      open?.forEach((close) => close())
      return created
    },
    revoke(id: string) {
      options.store.revoke(id)
      receipts.delete(id)
      for (const [deviceId, queue] of queued) {
        const active = queue.filter(pending => pending.phoneId !== id)
        if (active.length === 0) queued.delete(deviceId)
        else if (active.length !== queue.length) queued.set(deviceId, active)
      }
      const open = streams.get(id)
      streams.delete(id)
      open?.forEach((close) => close())
    },
    rememberCard(requestId: string, card: PendingDecisionCard, expiresAt?: number): boolean {
      const at = now()
      for (const [id, item] of pendingCards) if (item.expiresAt <= at) pendingCards.delete(id)
      const expiry = typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : at + CARD_TTL_MS
      if (!(expiry > at)) {
        if (pendingCards.delete(requestId)) saveCards()
        return false
      }
      if (!pendingCards.has(requestId) && pendingCards.size >= MAX_CARDS) return false
      pendingCards.set(requestId, { card, expiresAt: expiry })
      saveCards()
      return true
    },
    forgetCard(requestId: string) {
      if (!pendingCards.delete(requestId)) return
      saveCards()
    },
    cardFor(requestId: string) {
      const found = pendingCards.get(requestId)
      if (!found) return undefined
      if (found.expiresAt <= now()) {
        pendingCards.delete(requestId)
        saveCards()
        return undefined
      }
      return found.card
    },
    revisions() {
      return Object.fromEntries(boardRevision)
    },
    unwatch(auth: PhoneAuth, key: string) {
      if (!auth.ok) return
      watched.get(auth.phone.id)?.delete(key)
    },
    watch(auth: PhoneAuth, key: string) {
      if (!auth.ok || !key) return
      const set = watched.get(auth.phone.id) ?? new Set<string>()
      if (!set.has(key) && set.size >= MAX_WATCHED) return
      set.add(key)
      watched.set(auth.phone.id, set)
    },
    watchedBy(phoneId: string) {
      return watched.get(phoneId) ?? new Set<string>()
    },
    seen(phoneId: string) {
      options.store.touchPhone(phoneId, now())
    },
    attachStream(phoneId: string, close: () => void) {
      const set = streams.get(phoneId) ?? new Set<() => void>()
      set.add(close)
      streams.set(phoneId, set)
      options.store.touchPhone(phoneId, now())
      return () => { set.delete(close); if (set.size === 0) streams.delete(phoneId) }
    },
    listPhones() {
      const at = now()
      return options.store.phones().map((phone) => ({
        id: phone.id,
        name: phone.name,
        online: (streams.get(phone.id)?.size ?? 0) > 0
          || (typeof phone.lastSeen === 'number' && at - phone.lastSeen < 45_000),
      }))
    },
    tasksFor(deviceId?: string) {
      if (deviceId) return tasks.get(deviceId) ?? []
      return [...tasks.values()].flat()
    },
    commandsFor(deviceId: string) {
      return currentQueue(deviceId).map(pending => pending.command)
    },
    receiptsFor(auth: PhoneAuth) {
      if (!auth.ok) return []
      for (const deviceId of queued.keys()) currentQueue(deviceId)
      return [...(receipts.get(auth.phone.id)?.values() ?? [])].reverse()
    },
    writeTasks(auth: PhoneAuth | NodeAuth, body: Record<string, unknown>): {
      tasks: TaskCard[]; conflict: boolean; commandId?: string
    } {
      if (!auth.ok) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' })
      if ('device' in auth) {
        const deviceId = auth.device.id
        const connectionId = options.nodeConnection?.(deviceId)
        const connectionChanged = connectionId !== undefined && boardConnection.get(deviceId) !== undefined && boardConnection.get(deviceId) !== connectionId
        const head = connectionChanged ? undefined : boardRevision.get(deviceId)
        const revision = boardRevisionOf(body.revision)
        // A failed read leaves the last snapshot intact. An actual empty snapshot still replaces it.
        if (body.read === true && Array.isArray(body.tasks) && (head === undefined || (revision !== undefined && revision >= head))) {
          if (connectionId !== undefined) boardConnection.set(deviceId, connectionId)
          if (revision !== undefined) boardRevision.set(deviceId, revision)
          else if (connectionChanged) boardRevision.delete(deviceId)
          tasks.set(deviceId, normalizeTasks(body.tasks, deviceId, revision))
        }
        const outcomes = new Map<string, TaskReceipt['code']>()
        if (Array.isArray(body.applied)) {
          for (const id of body.applied) if (typeof id === 'string') outcomes.set(id, undefined)
        }
        if (Array.isArray(body.rejected)) {
          for (const item of body.rejected) {
            if (typeof item !== 'object' || item === null || typeof item.id !== 'string') continue
            const code = item.code
            outcomes.set(item.id, code === 'unsupported' || code === 'conflict' ? code : 'unavailable')
          }
        }
        const remaining = currentQueue(deviceId).filter((pending) => {
          const { id } = pending.command
          if (!outcomes.has(id)) return true
          const code = outcomes.get(id)
          recordReceipt(pending, code === undefined ? 'applied' : code === 'unavailable' ? 'unconfirmed' : 'rejected', code)
          return false
        })
        if (remaining.length === 0) queued.delete(deviceId)
        else queued.set(deviceId, remaining)
        return { tasks: tasks.get(deviceId) ?? [], conflict: false }
      }
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId : ''
      if (!DEVICE_ID.test(deviceId)) throw Object.assign(new Error('invalid'), { code: 'invalid' })
      const current = tasks.get(deviceId) ?? []
      const base = boardRevisionOf(body.baseRevision)
      if (base === undefined || base !== boardRevision.get(deviceId)) return { tasks: current, conflict: true }
      const action = body.action
      if (action !== 'create' && action !== 'edit' && action !== 'move' && action !== 'delete') {
        throw Object.assign(new Error('unsupported'), { code: 'unsupported' })
      }
      const command: TaskCommand = {
        id: randomBytes(16).toString('hex'),
        deviceId,
        action,
        baseRevision: base,
        ...(typeof body.title === 'string' ? { title: body.title.slice(0, 120) } : {}),
        ...(typeof body.taskId === 'string' ? { taskId: body.taskId } : {}),
        ...(body.status === 'todo' || body.status === 'doing' || body.status === 'done' ? { status: body.status } : {}),
      }
      const queue = currentQueue(deviceId)
      if (queue.length >= MAX_COMMANDS) throw Object.assign(new Error('size-limit'), { code: 'size-limit' })
      const pending = { command, phoneId: auth.phone.id, expiresAt: now() + COMMAND_TTL_MS }
      queued.set(deviceId, [...queue, pending])
      recordReceipt(pending, 'queued')
      return { tasks: current, conflict: false, commandId: command.id }
    },
    readMemory(auth: PhoneAuth) {
      if (!auth.ok) return []
      const at = now()
      const entries: MemoryEntry[] = []
      for (const [id, snapshot] of memory) {
        const grant = memoryGrant(id)
        if (!grant || snapshot.connectionId !== grant.connectionId || snapshot.accountHash !== grant.accountHash
          || snapshot.policyRevision !== grant.device.policyRevision || snapshot.expiresAt <= at) {
          memory.delete(id)
          continue
        }
        if (grant.accountHash !== auth.phone.accountHash) continue
        entries.push(...snapshot.entries)
      }
      return entries
    },
    writeMemory(auth: NodeAuth, snapshot: Record<string, unknown>) {
      if (!auth.ok) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' })
      const id = auth.device.id
      const grant = memoryGrant(id)
      if (!grant || snapshot.code === 'withheld') {
        memory.delete(id)
        return
      }
      const { device, connectionId } = grant
      if (device.tokenDigest !== auth.device.tokenDigest || device.policyRevision !== auth.device.policyRevision
        || snapshot.connectionId !== connectionId || snapshot.policyRevision !== device.policyRevision) return
      if (Array.isArray(snapshot.settledDecisions)) {
        const settled = new Set(snapshot.settledDecisions.filter((x): x is string => typeof x === 'string'))
        const rest = (memoryDecisions.get(id) ?? []).filter(item => item.expiresAt > now() && !settled.has(item.cmd.id))
        if (rest.length === 0) memoryDecisions.delete(id)
        else memoryDecisions.set(id, rest)
      }
      if (snapshot.code === undefined && Array.isArray(snapshot.entries)) {
        memory.set(id, {
          entries: normalizeMemory(snapshot.entries, id), connectionId, accountHash: grant.accountHash,
          policyRevision: device.policyRevision, expiresAt: now() + MEMORY_TTL_MS,
        })
      }
      const pending = (memoryDecisions.get(id) ?? []).filter(item => item.expiresAt > now())
      if (pending.length === 0) memoryDecisions.delete(id)
      else memoryDecisions.set(id, pending)
      return { decisions: pending.map(item => item.cmd) }
    },
    queueMemoryDecision(auth: PhoneAuth, body: Record<string, unknown>) {
      if (!auth.ok) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' })
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
      const proposalId = typeof body.proposalId === 'string' ? body.proposalId.trim() : ''
      const decision = body.decision
      if (!DEVICE_ID.test(deviceId) || !proposalId || proposalId.length > 120 || (decision !== 'approve' && decision !== 'reject')) {
        throw Object.assign(new Error('invalid'), { code: 'invalid' })
      }
      const grant = memoryGrant(deviceId)
      if (!grant || grant.accountHash !== auth.phone.accountHash) {
        throw Object.assign(new Error('forbidden'), { code: 'forbidden' })
      }
      const list = (memoryDecisions.get(deviceId) ?? []).filter(item => item.expiresAt > now())
      if (list.length >= MAX_COMMANDS) throw Object.assign(new Error('size-limit'), { code: 'size-limit' })
      const cmd: MemoryDecisionCommand = { id: randomBytes(12).toString('hex'), deviceId, proposalId, decision }
      memoryDecisions.set(deviceId, [...list, { cmd, expiresAt: now() + COMMAND_TTL_MS }])
      // Optimistically remove the pending proposal from cached Hub snapshot so Mobile UI reflects immediately
      const current = memory.get(deviceId)
      if (current) {
        memory.set(deviceId, { ...current, entries: current.entries.filter(e => !(e.pending && e.id === proposalId)) })
      }
      return { commandId: cmd.id }
    },
    readRoster(deviceId?: string) {
      return deviceId ? (roster.get(deviceId) ?? []) : [...roster.values()].flat()
    },
    writeRoster(auth: NodeAuth, agents: unknown) {
      if (!auth.ok) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' })
      const next = normalizeRoster(agents, auth.device.id)
      roster.set(auth.device.id, next)
      return next
    },
    registerPush(auth: PhoneAuth, target: {
      provider: 'apns' | 'fcm' | 'huawei'
      token: string
      liveToken?: string
      liveTokens?: Readonly<Record<string, string>>
    }) {
      if (!auth.ok || !target.token) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' })
      options.store.setPhonePush(auth.phone.id, target)
    },
  }
}

function boardRevisionOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function normalizeTasks(raw: unknown, deviceId: string, boardRevision: number | undefined): TaskCard[] {
  if (!Array.isArray(raw)) return []
  const cards: TaskCard[] = []
  for (const row of raw) {
    if (typeof row !== 'object' || row === null) continue
    const item = row as Record<string, unknown>
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || !item.title.trim()) continue
    cards.push({
      id: item.id.slice(0, 80),
      deviceId,
      title: item.title.trim().slice(0, 120),
      detail: (typeof item.detail === 'string' ? item.detail : typeof item.description === 'string' ? item.description : '').slice(0, 2000),
      status: item.status === 'doing' || item.status === 'done' ? item.status : 'todo',
      revision: typeof boardRevision === 'number'
        ? boardRevision
        : (typeof item.revision === 'number' ? item.revision : 0),
    })
  }
  return cards
}

function normalizeMemory(raw: unknown, deviceId: string): MemoryEntry[] {
  if (!Array.isArray(raw)) return []
  const entries: MemoryEntry[] = []
  let used = 0
  for (const row of raw) {
    if (typeof row !== 'object' || row === null) continue
    const item = row as Record<string, unknown>
    if (typeof item.text !== 'string' || !item.text) continue
    const text = item.text.slice(0, 2000)
    used += Buffer.byteLength(text)
    if (used > 24_000) break
    entries.push({
      id: typeof item.id === 'string' ? item.id.slice(0, 80) : 'mem-' + String(entries.length),
      deviceId,
      layer: item.layer === 'workspace' || item.layer === 'global' ? item.layer : 'private',
      agent: typeof item.agent === 'string' ? item.agent.slice(0, 120) : '',
      text,
      ...(typeof item.title === 'string' && item.title ? { title: item.title.slice(0, 120) } : {}),
      ...(typeof item.kind === 'string' && item.kind ? { kind: item.kind.slice(0, 32) } : {}),
      ...(typeof item.clarity === 'string' && item.clarity ? { clarity: item.clarity.slice(0, 32) } : {}),
      ...(typeof item.importance === 'number' && Number.isFinite(item.importance) ? { importance: item.importance } : {}),
      ...(item.pinned === true ? { pinned: true } : {}),
      ...(item.pending === true ? { pending: true } : {}),
      ...(typeof item.status === 'string' && item.status ? { status: item.status.slice(0, 32) } : {}),
      ...(Array.isArray(item.tags) ? { tags: item.tags.filter((t): t is string => typeof t === 'string' && t.length > 0).slice(0, 8).map(t => t.slice(0, 40)) } : {}),
      ...(typeof item.cue === 'string' && item.cue ? { cue: item.cue.slice(0, 160) } : {}),
      ...(typeof item.sourceSession === 'string' && item.sourceSession ? { sourceSession: item.sourceSession.slice(0, 120) } : {}),
    })
  }
  return entries
}

function normalizeRoster(raw: unknown, deviceId: string): RosterAgent[] {
  if (!Array.isArray(raw)) return []
  const agents: RosterAgent[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    if (typeof row !== 'object' || row === null) continue
    const item = row as Record<string, unknown>
    if (typeof item.name !== 'string' || !item.name.trim()) continue
    const id = typeof item.id === 'string' ? item.id : item.agent === 'dsh' ? undefined : item.agent
    if (typeof id !== 'string' || id.trim() === '' || id.length > 120 || seen.has(id)) continue
    seen.add(id)
    const managedSessionIds = Array.isArray(item.managedSessionIds)
      ? item.managedSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 120).slice(0, 50)
      : undefined
    const excludedSessionIds = Array.isArray(item.excludedSessionIds)
      ? item.excludedSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 120).slice(0, 100)
      : undefined
    let sessionWorkspaces: Record<string, string> | undefined
    if (typeof item.sessionWorkspaces === 'object' && item.sessionWorkspaces !== null && !Array.isArray(item.sessionWorkspaces)) {
      const map: Record<string, string> = {}
      let count = 0
      for (const [k, v] of Object.entries(item.sessionWorkspaces as Record<string, unknown>)) {
        if (count >= 60) break
        if (k && k.length <= 120 && typeof v === 'string' && v.trim()) { map[k] = v.trim().slice(0, 80); count++ }
      }
      if (count > 0) sessionWorkspaces = map
    }
    agents.push({
      deviceId,
      id,
      name: item.name.trim().slice(0, 80),
      ...(typeof item.agentId === 'string' && item.agentId ? { agentId: item.agentId.slice(0, 80) } : {}),
      ...(item.isPrimary === true ? { isPrimary: true } : {}),
      ...(typeof item.model === 'string' && item.model ? { model: item.model.slice(0, 120) } : {}),
      ...(typeof item.permission === 'string' && item.permission ? { permission: item.permission.slice(0, 40) } : {}),
      ...(typeof item.brief === 'string' && item.brief ? { brief: item.brief.slice(0, 500) } : {}),
      ...(typeof item.directSessionId === 'string' && item.directSessionId ? { directSessionId: item.directSessionId.slice(0, 120) } : {}),
      ...(typeof item.status === 'string' && item.status ? { status: item.status.slice(0, 32) } : {}),
      ...(typeof item.managedCount === 'number' && Number.isFinite(item.managedCount) ? { managedCount: Math.max(0, Math.floor(item.managedCount)) } : {}),
      ...(typeof item.managedRunningCount === 'number' && Number.isFinite(item.managedRunningCount) ? { managedRunningCount: Math.max(0, Math.floor(item.managedRunningCount)) } : {}),
      ...(managedSessionIds ? { managedSessionIds } : {}),
      ...(excludedSessionIds ? { excludedSessionIds } : {}),
      ...(sessionWorkspaces ? { sessionWorkspaces } : {}),
    })
  }
  return agents
}

/** 到期前 5 秒更换，和桌面「手机连接」弹层用的是同一个提前量。 */
export function pairingRefreshDelay(expiresAt: number, at: number): number {
  return Math.max(1_000, expiresAt - at - 5_000)
}

export function pairingPage(url: string, code: string, expiresAt: number, csrfCookie: string): string {
  const payload = JSON.stringify({ code, expiresAt, url }).replace(/</g, '\\u003c')
  return `<!doctype html><meta charset="utf-8"><title>手机配对</title>
<body style="font-family:sans-serif;background:#151719;color:#edf0f3">
<main><h1>手机配对</h1>
<p>二维码只有 Hub 地址和 60 秒一次性配对码。到期前 5 秒自动更换，旧码立即作废。</p>
<div id="qr">${qrSvg(url)}</div>
<p id="status"></p></main>
<script>
const csrfName = ${JSON.stringify(csrfCookie)};
let current = ${payload};
const status = document.getElementById('status');
const qr = document.getElementById('qr');
function csrf() {
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const item = part.trim();
    if (item.startsWith(csrfName + '=')) return decodeURIComponent(item.slice(csrfName.length + 1));
  }
  return '';
}
function paint() {
  const left = Math.max(0, Math.round((current.expiresAt - Date.now()) / 1000));
  status.textContent = left > 0 ? '剩余 ' + left + ' 秒，到期前 5 秒自动更换' : '正在更换配对码…';
}
async function rotate() {
  const response = await fetch('/marshal/api/pairing', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-marshal-csrf': csrf() },
    body: JSON.stringify({ replace: current.code }),
  });
  if (!response.ok) { status.textContent = '更换失败，请重新打开这个页面'; return; }
  const next = await response.json();
  if (!next || typeof next.url !== 'string' || typeof next.code !== 'string' || typeof next.expiresAt !== 'number') return;
  current = next;
  qr.innerHTML = typeof next.svg === 'string' ? next.svg : '';
  arm();
}
function arm() {
  paint();
  const delay = Math.max(1000, current.expiresAt - Date.now() - 5000);
  setTimeout(() => { rotate().catch(() => { status.textContent = '更换失败，请重新打开这个页面'; }); }, delay);
}
setInterval(paint, 1000);
arm();
</script></body>`
}
