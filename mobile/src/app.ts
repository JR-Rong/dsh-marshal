import { Office, directoryAvatar, employeeSheet } from './lib/office-view.ts'
import { officeTeam, type Employee } from './lib/office-team.ts'
import { MarshalStream } from 'marshal-stream'
import {
  el, clear, append, button, toast, formatTime, type Child,
} from './lib/dom.ts'
import {
  DEFAULT_HUB, consoleUrl, hubLabel, normalizeHubUrl, normalizeToken, makeConfig, CONFIG_VERSION,
  MOBILE_THEMES, type MarshalConfig, type MobileTheme,
} from './lib/config.ts'
import {
  MarshalApi, agentLabel, sessionTitle, sameTarget, can, formatTokens, buildPromptArgs, newIdempotencyKey, decisionIsSafe, parseCards,
  type BoardReceipt, type Capability, type DeviceRow, type InputCard, type RosterEntry, type SessionRow, type Target, type SessionControls,
} from './lib/marshal.ts'
import {
  buildPreviewInput, buildSendPayload, createAccountLoginGuard, extractTicket, loginWithTicket, parseOnboardLink, parsePreview, parseRoom, parseRoomList,
  type DiscussionCatalogItem, type DiscussionRoom, type GroupPreview, type RoomSummary,
} from './lib/account.ts'
import type { AccountSession } from './lib/config.ts'
import { openEventStream, type StreamHandle, type StreamFrame } from './lib/sse.ts'
import { ALL_DEVICES_ID, SESSION_PAGE_SIZE, SESSION_PAGE_STEP } from './lib/sessions.ts'
import {
  acceptEventSeq, extractPayloadText, fetchHistoryAdaptive, historyLoadsForward, initialHistoryLimit,
  TOOL_ARGS_PREVIEW_LIMIT, TOOL_OUTPUT_PREVIEW_LIMIT, truncateWithNotice,
} from './lib/transcript.ts'
import { renderMarkdown, type MarkdownArtifactRef } from './lib/markdown.ts'
import {
  artifactKindLabel, collectSessionArtifacts, extractToolArtifacts, formatBytes, parseArtifactTarget,
  type DiffLine, type ToolArtifactItem,
} from './lib/artifacts.ts'
import { clearBridgeDevice, closeBridgeWorkbench, hasStoredBridge, loadBridgeDevice, openBridgeWorkbench, saveBridgeDevice } from './bridge/workbench.ts'
import { classifyPairing, pairBridge, parsePairPayload, parseUnifiedPairing } from './lib/bridge.ts'
import { closeQrScanner, openQrScanner } from './lib/scanner.ts'
import { ConfigReadError, installationId, readConfig, readPinGuard, writePinGuard, readTheme, writeTheme, writeNodePreference } from './lib/storage.ts'
import { createConnectivity } from './lib/connectivity.ts'
import { createSummaryCapDraft, renderSummaryCap } from './lib/summary-cap.ts'
import { buildMemoryGraph, CLARITY_LABELS, GALAXY_NODE_LIMIT, layoutMemoryGalaxy, MEMORY_KIND_META, MEMORY_LAYERS,
  toGalaxyNodes, type GalaxyNode } from './lib/memory-galaxy.ts'
import { initialGalaxyCamera, mountGalaxyCanvas } from './lib/memory-galaxy-canvas.ts'
import { createLock, pinDelay, verifyPin, isValidPin, type LockRecord } from './lib/lock.ts'
import { decideDeepLink, linkCarriesSecret, parsePairingLink } from './lib/deeplink.ts'
import { livePhaseAfterApproval } from './lib/live.ts'
import { resolveSettingsToken, SETTINGS_TOKEN_PLACEHOLDER } from './lib/settings-token.ts'
import {
  setupChrome, syncStatusBar, inNativeShell, openExternal, vibrate, exitApp,
  watchNetwork, watchDeepLinks, watchBackButton, copyText,
} from './lib/native.ts'
import { computeTabBadges, formatTabBadge, scheduleBoardPoll } from './lib/tab-badges.ts'
import { createPendingInputs, inputTarget, inputTargetKey } from './lib/pending-inputs.ts'
import { APP_TITLE, APP_VERSION, CLIENT_ONLY_NOTE } from './lib/version.ts'

import { filterSessionsByCategory, initialWizardState, moveWizardStep, selectWizardHost, validateWizardState,
  sessionCenterRoute, groupBackCategory, roomRetryId, createGroupRequests, beginCreateAttempt, finishCreateAttempt, canCloseCreateSheet,
  isWelcomeEmpty, isUnconfirmedEmpty, fillWelcomeStarter, shouldTriggerOlderHistory, preserveScrollAnchor,
  pinTranscriptOnResize, dshTurnPrompts, mergeTranscriptSnapshot, appendTranscriptDelta, historyPageProgress, transcriptMessageKey,
  groupConversationSteps, stepSummary, toolIssue,
  EFFORT_META, buildEffortSheetOptions, formatThoughtSummary, sessionModelInfo,
  WELCOME_STARTERS, type HistoryStatus, type SessionCategory, type WizardStep } from './lib/chat-ui.ts'

import { BOARD_STATUS_LABELS, TICKET_TEMPLATES, filterTickets, ticketFilter, ticketStageIndex, parseDiffPreview, reduceTicketNavigation,
  TicketWrites, ticketBackAction, ticketWriteBlocked, ticketWriteKey,
  type Ticket, type TicketRef, type TicketFilter, type TicketNavigation, type TicketWriteState } from './lib/tickets.ts'

type View = 'booting' | 'setup' | 'lock' | 'home' | 'sessions' | 'session' | 'controls' | 'groups' | 'groupRoom' | 'ticketGroup' | 'groupNew' | 'settings' | 'board' | 'agents' | 'memory'

type Role = 'user' | 'assistant' | 'reason' | 'tool' | 'system'

interface Message {
  id: string
  role: Role
  text: string
  open: boolean
  at: number
  endedAt?: number
  snapshotText?: string
  snapshotPrefix?: string
  streamText?: string
  completed?: boolean
  turnId?: string
  toolIssue?: string
  toolTitle?: string
  toolArgs?: string
  artifacts?: ToolArtifactItem[]
  failed?: boolean
  retryKey?: string
}

interface PendingAttachment {
  key: string
  name: string
  mime: string
  size: number
  status: 'uploading' | 'ready' | 'error'
  attachmentId?: string
  error?: string
}

interface UiState {
  view: View
  config: MarshalConfig | null
  api: MarshalApi | null
  devices: DeviceRow[]
  sessions: SessionRow[]
  deviceId: string | null
  session: SessionRow | null
  capability: Capability | undefined
  controls: SessionControls | null
  modelChoice: string
  effortChoice: string
  attachments: PendingAttachment[]
  uploading: boolean
  running: boolean
  messages: Message[]
  busy: boolean
  statusText: string
  online: boolean
  historyCursor: string | null
  account: AccountSession | null
  accountBusy: boolean
  pendingDeepLink: string | null
  roomList: RoomSummary[]
  catalog: DiscussionCatalogItem[]
  room: DiscussionRoom | null
  groupBusy: boolean
  groupError: string
  groupDraft: string
  groupTitle: string
  groupText: string
  groupSelected: string[]
  groupPreview: GroupPreview | null
  roomsError: string
  rooms: Record<string, unknown>[]
  lockPurpose: 'unlock' | 'set-new' | 'set-confirm' | 'disable'
  pinDraft: string
  pinError: string
}

const state: UiState = {
  view: 'booting',
  config: null,
  api: null,
  devices: [],
  sessions: [],
  deviceId: null,
  session: null,
  capability: undefined,
  controls: null,
  modelChoice: '',
  effortChoice: '',
  attachments: [],
  uploading: false,
  running: false,
  messages: [],
  busy: false,
  statusText: '',
  online: true,
  historyCursor: null,
  account: null,
  accountBusy: false,
  pendingDeepLink: null,
  roomList: [],
  catalog: [],
  room: null,
  groupBusy: false,
  groupError: '',
  groupDraft: '',
  groupTitle: '',
  groupText: '',
  groupSelected: [],
  groupPreview: null,
  roomsError: '',
  rooms: [],
  lockPurpose: 'unlock',
  pinDraft: '',
  pinError: '',
}

let stream: StreamHandle | null = null
let subscriptionId: string | null = null
let lastSeq = 0
let lastNodeEpoch: unknown
let pendingInputs = createPendingInputs()
let inputRecovery = 0
let disposeBack: (() => void) | null = null
let draft = ''

const rootNode = (): HTMLElement => {
  const node = document.getElementById('app')
  if (!node) throw new Error('缺少 #app 容器')
  return node
}

const TAB_ITEMS = [
  { view: 'sessions', label: '智能体', icon: 'agents' },
  { view: 'board', label: '工单', icon: 'board' },
  { view: 'memory', label: '记忆', icon: 'orbit' },
  { view: 'home', label: '节点', icon: 'monitor' },
] as const

const TAB_VIEWS: ReadonlySet<View> = new Set(TAB_ITEMS.map((item) => item.view))

function tabIcon(kind: string): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('ui-icon')
  const paths: Record<string, string> = {
    list: 'M4 6h.01M4 12h.01M4 18h.01M8 6h12M8 12h12M8 18h12',
    refresh: 'M19.8 9a8.1 8.1 0 1 0 .1 5.6M20 4.1V9h-4.9',
    search: 'M17 10.5a6.8 6.8 0 1 1-13.6 0 6.8 6.8 0 0 1 13.6 0ZM15.2 15.3l5.4 5.3',
    more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
    folder: 'M2.5 6a2 2 0 0 1 2-2h5l2.4 2.5h7.6a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2ZM3 10h18',
    scan: 'M4 9V6a2 2 0 0 1 2-2h3m6 0h3a2 2 0 0 1 2 2v3m0 6v3a2 2 0 0 1-2 2h-3m-6 0H6a2 2 0 0 1-2-2v-3M3 12h18',
    settings: 'M9.5 4.2 10.3 2h3.4l.8 2.2 2 .9 2.2-.9 2.3 2.6-1 2.1.8 2.1L23 12l-.6 3.3-2.4.3-1.2 1.8.4 2.3-3 1.7-1.8-1.5-2.3.2-1.4 1.9-3.3-1 .1-2.4-1.6-1.5-2.4.1-1.2-3.1 1.8-1.6.1-2.3L2.8 8.4 4.5 5.5l2.3.4ZM15.7 12a3.7 3.7 0 1 1-7.4 0 3.7 3.7 0 1 1 7.4 0Z',
    monitor: 'M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 17v3m-4 0h8',
    cloud: 'M7 18.5a5 5 0 0 1-.7-9.9 6.4 6.4 0 0 1 12.4 1.3A4.4 4.4 0 0 1 18 18.5Z',
    orbit: 'M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM3 14.5C1 8 6.8 2.2 13.3 3m7.7 6.5C23 16 17.2 21.8 10.7 21M19.8 5.4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM8.2 18.6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
    plus: 'M12 5v14 M5 12h14',
    down: 'm6 9 6 6 6-6',
    thought: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z',
    send: 'M12 20V4 M5 11l7-7 7 7',
    stop: 'M7 7h10v10H7Z',
    terminal: 'M3 5h18v14H3Z M7 9l3 3-3 3 M13 15h4',
    copy: 'M8 8h12v13H8Z M16 4H4v13',
    device: 'M8 3.5h8a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z M10.5 17.5h3',
    chat: 'M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v6A2.5 2.5 0 0 1 17 15H9l-4.5 3.5v-12Z',
    board: 'M7 3h10a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM7.5 8l1 1 2-2M13 8h3.5m-9 6 1 1 2-2m2.5 1h3.5',
    agents: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1Z M3 13a3 3 0 0 0 0-6 M21 13a3 3 0 0 0 0-6',
  }
  const path = document.createElementNS(SVG_NS, 'path')
  if (kind === 'more') path.setAttribute('stroke-width', '3.4')
  path.setAttribute('d', paths[kind] ?? paths.device)
  svg.append(path)
  return svg
}

function tabBar(): HTMLElement {
  const badges = computeTabBadges(boardTasks, pendingInputs.waitingCounts(), state.online && !hubUnavailable)
  return el('nav', { class: 'tabbar', 'aria-label': '主导航' },
    ...TAB_ITEMS.map(({ view, label, icon }) => {
      const active = view === state.view
        || (view === 'sessions' && (state.view === 'groups' || state.view === 'ticketGroup' || state.view === 'session' || state.view === 'groupRoom' || state.view === 'groupNew' || state.view === 'agents'))
      const count = view === 'board' ? badges.board : view === 'sessions' ? badges.sessions : 0
      const offline = view === 'home' && badges.home
      return el('button', {
        type: 'button', class: 'tab-item' + (active ? ' active' : ''),
        'aria-current': active ? 'page' : undefined,
        'aria-label': label + (offline ? '，离线' : count ? `，${count} 项${view === 'board' ? '待确认或进行中' : '待回答'}` : ''),
        onClick: () => { vibrate(); switchTab(view) },
      },
      el('span', { class: 'tab-symbol' }, tabIcon(icon),
        count ? el('span', { class: 'tab-badge', 'aria-hidden': 'true', text: formatTabBadge(count) }) : null,
        offline ? el('span', { class: 'tab-badge offline', 'aria-hidden': 'true' }) : null,
      ),
      el('span', { class: 'tab-label', text: label }))
    }),
  )
}

function refreshTabBar(): void {
  rootNode().querySelector('.tabbar')?.replaceWith(tabBar())
}

function switchTab(view: View): void {
  if (view === state.view) return
  if (state.view === 'ticketGroup') {
    ticketGroupOpen++
    ticketNav = reduceTicketNavigation(ticketNav, { type: 'close' })
    state.room = null
    groupRequests.invalidate()
  }
  if (view === 'home') { state.view = 'home'; render(); void refreshDevices(); return }
  if (view === 'sessions') {
    showSessionCategory(sessionCategory)
    return
  }
  if (view === 'board') { state.view = 'board'; render(); void loadBoard(); return }
  if (view === 'memory') { state.view = 'memory'; render(); void loadMemory(); return }
  if (view === 'agents') {
    state.view = 'agents'
    render()
    if (agentsSegment === 'memory') void loadMemory()
    else void refreshDevices()
  }
}

function render(prependHistory = false): void {
  clearTimeout(connectivityExpiry)
  clearTimeout(connectivityRefresh)
  if (state.view !== 'home') { privacyConfirming = false; sliderDragging = false }
  if (office && !showingOffice()) { office.dispose(); office = undefined }
  disposeGalaxy?.()
  disposeGalaxy = undefined
  if (composerSheet && (state.view !== 'session' || composerSheet.session !== sessionGeneration)) composerSheet.close()
  if (chatSheet && state.view !== chatSheet.view) chatSheet.dismiss()
  if (appConfirmation && (appLocked() || state.view !== appConfirmation.view)) appConfirmation.cancel()
  if (state.view !== 'groupRoom' && state.view !== 'ticketGroup') stopGroupPoll()
  if (!showingMemory()) { clearTimeout(memoryPoll); memoryLoad++ }
  const app = rootNode()
  const segment = document.activeElement
  const searchCaret = segment instanceof HTMLInputElement && segment.matches('.agent-search input')
    ? [segment.selectionStart, segment.selectionEnd] as const : null
  const segmentGroup = segment?.matches('[aria-pressed="true"]') && app.contains(segment)
    ? segment.closest('[role="group"]')?.getAttribute('aria-label') : null
  const previous = state.view === 'session' && renderedSession === sessionGeneration
    ? app.querySelector<HTMLElement>('.transcript') : null
  const prevTop = previous?.scrollTop ?? 0
  const prevHeight = previous?.scrollHeight ?? 0
  const followBottom = previous && prevHeight - previous.clientHeight - prevTop <= 24
  const anchor = prependHistory && previous ? [...previous.querySelectorAll<HTMLElement>('[data-msg]')]
    .find(node => node.getBoundingClientRect().bottom > previous.getBoundingClientRect().top) : null
  const anchorY = anchor && previous ? anchor.getBoundingClientRect().top - previous.getBoundingClientRect().top : 0
  const activeInput = previous && app.querySelector<HTMLInputElement>('.session-composer input[type="text"]')
  const selection = activeInput && activeInput === document.activeElement
    ? [activeInput.selectionStart, activeInput.selectionEnd] as const : null
  transcriptObserver?.disconnect()
  transcriptObserver = undefined
  const routeChanged = !app.classList.contains('screen-' + state.view)
  // Removing even a reused stage releases the WebView's pointer capture in the
  // middle of a drag. Replace its siblings in place on Hub updates.
  let stage = office ? app.querySelector<HTMLElement>(':scope > .office-stage') : null
  if (stage) {
    for (const node of [...app.childNodes]) if (node !== stage) node.remove()
  } else clear(app)
  if (routeChanged) window.scrollTo(0, 0)
  const withTabs = TAB_VIEWS.has(state.view) || state.view === 'ticketGroup' || state.view === 'groups'
  app.className = 'app screen-' + state.view + (withTabs ? ' has-tabs' : '')
  app.classList.toggle('office-home', showingOffice())
  app.insertBefore(el('p', { id: 'config-read-error', class: 'banner warn', role: 'status', hidden: !configReadError, text: configReadError }), stage)
  for (const child of screenChildren()) {
    // 浏览器 append(null) 会渲染出 "null" 字样，必须先过滤空槽位。
    if (child === null || child === undefined || child === false) continue
    if (child === stage) stage = null
    else if (stage) stage.before(child as Node)
    else app.append(child as Node)
  }
  stage?.remove()
  const transcript = state.view === 'session' ? app.querySelector<HTMLElement>('.transcript') : null
  if (transcript) {
    const nextAnchor = anchor && [...transcript.querySelectorAll<HTMLElement>('[data-msg]')]
      .find(node => node.dataset.msg === anchor.dataset.msg)
    transcript.scrollTop = prependHistory && previous
      ? nextAnchor ? nextAnchor.getBoundingClientRect().top - transcript.getBoundingClientRect().top - anchorY
        : preserveScrollAnchor(prevHeight, transcript.scrollHeight, prevTop)
      : !previous || followBottom ? transcript.scrollHeight : prevTop
    bindHistoryScroll(transcript)
    renderedSession = sessionGeneration
    if (selection) {
      const input = app.querySelector<HTMLInputElement>('.session-composer input[type="text"]')
      input?.focus({ preventScroll: true })
      input?.setSelectionRange(...selection)
    }
  }
  if (withTabs) app.append(tabBar())
  if (searchCaret) {
    const input = app.querySelector<HTMLInputElement>('.agent-search input')
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(...searchCaret)
  }
  if (segmentGroup) [...app.querySelectorAll('[role="group"]')].find(group => group.getAttribute('aria-label') === segmentGroup)
    ?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
  if (state.view === 'board') { refreshTicketList(); updateTicketSheet() }
  scheduleConnectivityExpiry()
}

function screenChildren(): Child[] {
  switch (state.view) {
    case 'booting': return [brand(), configReadError
      ? button('重试读取本机配置', () => { void start() }, { class: 'primary block' })
      : el('p', { class: 'empty', text: '正在读取本机配置…' })]
    case 'setup': return setupView()
    case 'lock': return lockView()
    case 'home': return homeView()
    case 'sessions': return sessionsView()
    case 'session': return sessionView()
    case 'controls': return controlsView()
    case 'groups': return groupsView()
    case 'groupRoom': return groupRoomView()
    case 'ticketGroup': return ticketGroupView()
    case 'groupNew': return groupNewView()
    case 'settings': return settingsView()
    case 'board': return boardView()
    case 'agents': return agentsView()
    case 'memory': return memoryView()
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 直接复用仓库 plugin-build/icon.svg 的品牌标记：Marshal 蓝底 + 三阶信号条 + 顶灯。 */
function logoMark(): HTMLElement {
  const wrap = el('span', { class: 'mark', 'aria-hidden': 'true' })
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 64 64')
  const rect = document.createElementNS(SVG_NS, 'rect')
  rect.setAttribute('width', '64')
  rect.setAttribute('height', '64')
  rect.setAttribute('rx', '15')
  rect.setAttribute('fill', '#1F6FEB')
  const bars = document.createElementNS(SVG_NS, 'path')
  bars.setAttribute('d', 'M16 42h32M20 34h24M24 26h16')
  bars.setAttribute('stroke', '#FFFFFF')
  bars.setAttribute('stroke-width', '4')
  bars.setAttribute('stroke-linecap', 'round')
  const beacon = document.createElementNS(SVG_NS, 'circle')
  beacon.setAttribute('cx', '32')
  beacon.setAttribute('cy', '17')
  beacon.setAttribute('r', '4')
  beacon.setAttribute('fill', '#FFFFFF')
  svg.append(rect, bars, beacon)
  wrap.append(svg)
  return wrap
}

function brand(): HTMLElement {
  return el('div', { class: 'brand' },
    logoMark(),
    el('h1', { text: '调度官' }),
  )
}

const THEME_LABELS: Record<MobileTheme, string> = {
  system: '跟随系统', deepseek: 'DeepSeek 蓝', white: '纯粹白', dark: '曜石黑', codex: 'Codex 紫',
}
let mobileTheme: MobileTheme = 'system'

function applyTheme(theme: MobileTheme): void {
  mobileTheme = theme
  document.documentElement.dataset.theme = theme
  syncStatusBar()
}

function themeCard(): HTMLElement {
  const choices = el('div', { class: 'theme-options', role: 'group', 'aria-label': '外观主题' })
  const labels: Record<MobileTheme, string> = { system: '自动', deepseek: '蓝色', white: '浅色', dark: '深色', codex: '紫色' }
  const current = el('span', { text: THEME_LABELS[mobileTheme] })
  for (const theme of MOBILE_THEMES) {
    choices.append(el('button', { type: 'button', 'data-choice': theme, 'aria-label': THEME_LABELS[theme],
      'aria-pressed': String(mobileTheme === theme), onClick: () => {
      if (mobileTheme === theme) return
      applyTheme(theme)
      current.textContent = THEME_LABELS[theme]
      for (const node of choices.querySelectorAll('button')) {
        node.setAttribute('aria-pressed', String(node.dataset.choice === theme))
      }
      void writeTheme(theme).catch(error => {
        reportConfigReadError(error)
        toast('外观预览已应用，但未能保存', 'error')
      })
    } }, el('span', { class: 'theme-swatch', 'aria-hidden': 'true' }), labels[theme]))
  }
  return el('section', { class: 'card appearance' }, el('h2', {}, '外观', current), choices)
}

function topbar(title: string, subtitle: string | HTMLElement, actions: Child[], back?: HTMLButtonElement): HTMLElement {
  return el('div', { class: 'topbar' + (back ? ' has-back' : '') },
    back ?? null,
    el('div', { class: 'title' },
      el('strong', { text: title }),
      typeof subtitle === 'string' ? el('span', { text: subtitle }) : subtitle,
    ),
    el('div', { class: 'actions' }, ...actions),
  )
}

function backChevron(): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'M14.5 5.5 8 12l6.5 6.5')
  svg.append(path)
  return svg
}

/** iOS 导航栏返回：左侧圆形 chevron，语义标签「返回」。 */
function backButton(to: View | (() => void)): HTMLButtonElement {
  const node = button('', typeof to === 'function' ? to : () => { state.view = to; render() }, { class: 'back-button', 'aria-label': '返回' })
  node.append(backChevron())
  return node
}

/* ------------------------------ 启动 ------------------------------ */

export async function start(): Promise<void> {
  state.view = 'booting'
  configReadError = ''
  applyTheme(readTheme())
  state.online = navigator.onLine
  render()
  void setupChrome()
  const stored = await readConfig()
  if (stored.status === 'error') {
    configReadError = stored.error.message
    render()
    return
  }
  const config = stored.status === 'ok' ? stored.config : null
  applyTheme(readTheme(config))
  state.config = config
  state.account = config?.account && config.account.expiresAt > Date.now() ? config.account : null
  function onNetwork(online: boolean): void {
    const reconnected = online && !state.online
    state.online = online
    if (!online) {
      connectivity.invalidate()
      state.statusText = '连接状态未确认。'
    }
    redrawConnectivity()
    if (reconnected && state.api && !appLocked()) {
      void refreshDevices()
      void recoverPendingInputs(state.api)
      void loadBoard(true)
    }
  }
  let networkDispose: (() => void) | undefined
  let networkGeneration = 0
  const onForeground = () => {
    if (document.hidden || connectivityPaused) return
    if (showingConnectivity()) {
      redrawConnectivity()
      void refreshDevices()
    }
    scheduleBoardRefresh()
  }
  const bindNetwork = async () => {
    const generation = ++networkGeneration
    document.addEventListener('visibilitychange', onForeground)
    const dispose = await watchNetwork(online => {
      if (generation === networkGeneration) onNetwork(online)
    })
    if (generation === networkGeneration) networkDispose = dispose
    else dispose()
  }
  window.addEventListener('pagehide', () => {
    networkGeneration++
    networkDispose?.()
    networkDispose = undefined
    document.removeEventListener('visibilitychange', onForeground)
    connectivityPaused = true
    connectivity.invalidate()
    clearTimeout(connectivityExpiry)
    clearTimeout(connectivityRefresh)
  })
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return
    connectivityPaused = false
    const wasOnline = state.online
    onNetwork(navigator.onLine)
    void bindNetwork()
    if (wasOnline && state.online) void refreshDevices()
  })
  // A stalled native network bridge must not block setup or the lock screen.
  void bindNetwork()
  if (!config) {
    state.view = 'setup'
    render()
  } else if (config.lock) {
    state.view = 'lock'
    render()
  } else {
    await enterApp()
  }
  await loadBridgeDevice()
  void watchForegroundLock()
  // 局域网工作台默认关闭，也不盖在锁屏上。
  if (config?.lanBridge && !config.lock && state.view !== 'lock') {
    setTimeout(() => { if (hasStoredBridge()) openDshWorkbench() }, 250)
  }
  await watchDeepLinks((url) => { void handleDeepLink(url) })
  await registerBackButton()
  window.addEventListener('pageshow', (event) => { if (event.persisted) void registerBackButton() })
}

async function registerBackButton(): Promise<void> {
  disposeBack?.()
  disposeBack = await watchBackButton(() => {
    if (appConfirmation) { appConfirmation.cancel(); return true }
    if (closeQrScanner() || closeBridgeWorkbench()) return true
    if (state.view === 'lock') { cancelPin(); return true }
    if (dismissPreview()) return true
    if (composerSheet) { composerSheet.close(); return true }
    if (chatSheet) { chatSheet.close(); return true }
    if (state.view === 'groupRoom' || state.view === 'groupNew') { returnToGroups(); return true }
    const ticketBack = ticketBackAction(Boolean(rootNode().querySelector('.ticket-sheet[open]')), state.view === 'ticketGroup')
    if (ticketBack === 'close-sheet') { closeTicketSheet(); return true }
    if (ticketBack === 'return-to-ticket') { returnToTicket(); return true }
    const parent: Partial<Record<View, View>> = {
      settings: 'home', sessions: 'home', session: 'sessions', controls: 'session', groups: groupsParent, memory: 'home',
    }
    const to = parent[state.view]
    if (to) { state.view = to; render(); return true }
    if (state.view === 'setup') { void exitApp(); return true }
    void exitApp()
    return true
  })
}

async function enterApp(): Promise<void> {
  const config = state.config
  if (!config) { state.view = 'setup'; render(); return }
  closeMainStream()
  subscriptionId = null
  resetGroups()
  state.api = new MarshalApi(config)
  roster = []
  state.session = null
  sessionGeneration++
  olderRequest = null
  pendingInputs = createPendingInputs()
  state.devices = []
  state.sessions = []
  state.deviceId = null
  sessionAgentFilter = ''
  sessionLimit = SESSION_PAGE_SIZE
  hubUnavailable = false
  connectivity.stream('reset')
  resetTicketBoard()
  agentsSegment = 'members'
  boardTasks = []
  boardRevisions = {}
  boardReceipts = []
  memoryEntries = []
  memoryMember = null
  memoryLayer = 'all'
  memoryMode = 'galaxy'
  selectedMemory = ''
  Object.assign(galaxyCamera, initialGalaxyCamera())
  state.view = 'sessions'
  state.statusText = '正在连接…'
  if (sessionCategory !== 'single') showSessionCategory(sessionCategory)
  else render()
  await Promise.all([refreshDevices(), loadBoard()])
  if (state.view === 'sessions' && sessionCategory === 'single' && !state.deviceId) openDefaultDeviceScope()
  void recoverPendingInputs(state.api)
  await openStream()
  void registerDevicePush()
}

async function registerDevicePush(): Promise<void> {
  const api = phoneApi()
  if (!api) return
  try {
    const events = MarshalStream as unknown as { addListener(name: string, cb: () => void): Promise<unknown>; pushToken?: () => Promise<{ ok?: boolean; provider?: string; token?: string; liveToken?: string; liveTokens?: Record<string, string> }> }
    if (!pushListening) {
      pushListening = true
      await events.addListener('pushToken', () => { void registerDevicePush() })
      await events.addListener('liveToken', () => { void registerDevicePush() })
    }
    const token = await events.pushToken?.()
    if (!token || token.ok !== true || !token.token || (token.provider !== 'apns' && token.provider !== 'fcm' && token.provider !== 'huawei')) return
    await api.registerPush(token.provider, token.token, token.liveToken, token.provider === 'apns' ? token.liveTokens ?? {} : undefined)
  } catch { /* 浏览器预览没有推送插件 */ }
}

let pushListening = false

async function showLive(title: string, phase: string, session = phase, end = false): Promise<void> {
  try {
    const native = MarshalStream as unknown as { startLiveActivity?: (options: { title: string; phase: string; session: string; end: boolean }) => Promise<void> }
    await native.startLiveActivity?.({ title, phase, session, end })
  } catch { /* 浏览器没有 Live Activity */ }
}

let mainStreamGeneration = 0
function closeMainStream(): void {
  mainStreamGeneration++
  stream?.close()
  stream = null
  connectivity.stream('close')
}

async function openStream(): Promise<void> {
  const api = state.api
  if (!api || !api.token) return
  const generation = ++mainStreamGeneration
  const current = () => state.api === api && generation === mainStreamGeneration
  const onError = (message: string) => {
    if (!current()) return
    connectivity.stream('error')
    state.statusText = '事件流断开：' + message
    redrawConnectivity()
  }
  try {
    const opened = await openEventStream({
      url: api.streamUrl(),
      token: api.token,
      onFrame: (frame) => { if (current()) void onFrame(frame) },
      onOpen: () => {
        if (!current()) return
        connectivity.stream('open')
        state.statusText = '正在检查连接状态…'
        redrawConnectivity()
        void refreshDevices()
      },
      onError,
    })
    if (current()) stream = opened
    else opened.close()
  } catch {
    onError('未能开启事件流')
  }
}

const connectivity = createConnectivity()
let connectivityExpiry: ReturnType<typeof setTimeout> | undefined
let connectivityRefresh: ReturnType<typeof setTimeout> | undefined
let connectivityPaused = false
let privacyConfirming = false
let sliderDragging = false
function showingConnectivity(): boolean {
  return showingOffice() || state.view === 'home' || (state.view === 'agents' && agentsSegment === 'members')
}

function redrawConnectivity(): void {
  if (connectivityPaused) return
  if (showingConnectivity()) {
    if (showingOffice() && document.activeElement?.tagName === 'SELECT' && rootNode().contains(document.activeElement)) {
      scheduleConnectivityExpiry()
      return
    }
    if (state.view === 'home' && state.config && (privacyConfirming || sliderDragging || document.activeElement?.id === 'summary-cap')) {
      const card = rootNode().querySelector<HTMLElement>('#node-topology-card')
      if (card) {
        card.replaceWith(nodeTopologyCard(state.config))
        scheduleConnectivityExpiry()
        refreshTabBar()
        return
      }
    }
    render()
    const memberStatus = activeMemberStatus
    if (memberStatus) memberStatus.node.textContent = memberHostText(memberStatus.member)
  } else if (state.view === 'sessions' && sessionCategory === 'single' && !chatSheet && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'SELECT') {
    render()
  } else if (state.view === 'board') { refreshTicketList(); updateTicketSheet(); refreshTabBar() }
  else refreshTabBar()
}

function scheduleConnectivityExpiry(): void {
  clearTimeout(connectivityExpiry)
  clearTimeout(connectivityRefresh)
  if (!showingConnectivity() || connectivityPaused || document.hidden) return
  const now = Date.now()
  const { expiry } = connectivity.snapshot(now)
  if (Number.isFinite(expiry)) {
    const remaining = Math.max(0, expiry - now)
    connectivityExpiry = setTimeout(redrawConnectivity, remaining)
  }
  // A transient failed probe invalidates both timestamps. The visible office
  // still needs a retry even though there is no longer an expiry deadline.
  if (state.online && state.api && (Number.isFinite(expiry) || showingOffice())) {
    const refreshDelay = Math.max(1_000, Math.min(30_000, expiry - now - 5_000))
    connectivityRefresh = setTimeout(() => {
      if (showingConnectivity() && !connectivityPaused && !document.hidden && state.online && state.api) {
        void refreshDevices()
      }
    }, refreshDelay)
  }
}

async function refreshDevices(): Promise<void> {
  const api = state.api
  if (!api || !state.online || connectivityPaused) return
  const probe = connectivity.beginProbe()
  const result = await api.devices()
  if (state.api !== api || !connectivity.accepts(probe)) return
  if (!result.ok) {
    connectivity.invalidate()
    hubUnavailable = true
    state.statusText = result.message
    if (result.error === 'unauthorized') { state.view = 'setup'; render(); return }
    redrawConnectivity()
    return
  }
  hubUnavailable = false
  connectivity.devices(Date.now())
  state.devices = result.data
  state.statusText = ''
  redrawConnectivity()
  const named = await api.roster()
  if (state.api !== api || !connectivity.accepts(probe)) return
  roster = named.ok ? named.data : roster
  connectivity.roster(named.ok ? Date.now() : null)
  if (state.view === 'sessions' && !state.deviceId) {
    if (openDefaultDeviceScope()) return
    render()
    return
  }
  redrawConnectivity()
}

function openDefaultDeviceScope(): boolean {
  if (state.devices.length > 1) {
    void openAllDevices()
    return true
  }
  const first = state.devices.find((entry) => !entry.stale) ?? state.devices[0]
  if (first) {
    void openDevice(first)
    return true
  }
  return false
}

async function openAllDevices(): Promise<void> {
  const api = state.api
  if (!api) return
  sessionCategory = 'single'
  sessionAgentFilter = ''
  sessionLimit = SESSION_PAGE_SIZE
  state.deviceId = ALL_DEVICES_ID
  state.sessions = []
  state.view = 'sessions'
  state.statusText = '读取会话…'
  render()
  const result = await api.sessions('')
  if (state.api !== api || state.deviceId !== ALL_DEVICES_ID) return
  if (result.ok) state.sessions = result.data
  if (state.view === 'sessions') {
    state.statusText = result.ok ? '' : result.message
    render()
  }
}

async function openDevice(device: DeviceRow): Promise<void> {
  const api = state.api
  if (!api) return
  sessionCategory = 'single'
  sessionAgentFilter = ''
  sessionLimit = SESSION_PAGE_SIZE
  state.deviceId = device.id
  state.sessions = []
  state.view = 'sessions'
  state.statusText = '读取会话…'
  render()
  const result = await api.sessions(device.id)
  if (state.api !== api || state.deviceId !== device.id) return
  if (result.ok) state.sessions = result.data
  if (state.view === 'sessions') {
    state.statusText = result.ok ? '' : result.message
    render()
  }
}

/* ------------------------------ 会话 ------------------------------ */

let historyStatus: HistoryStatus = 'loading'
let historyItemCount = 0
let historyError = ''
let historyRequest = 0
let sessionHistoryLimit = 20
let olderRequest: object | null = null
let sessionGeneration = 0
let renderedSession = -1
let reachedHistoryStart = false
let historyPageNotice = ''
const visitedHistoryCursors = new Set<string>()
const transcriptChunks = new Map<string, Map<number, string>>()
const expandedMessages = new Set<string>()
const historyScrollPositions = new WeakMap<HTMLElement, number>()
let transcriptObserver: ResizeObserver | undefined
let composerSheet: { session: number; close: () => void; refreshModels?: () => void } | null = null
let controlsBusy = false
let controlsError = ''
let receivedLiveCapability = false
let receivedLiveRunning = false
let liveTurnId: string | undefined

async function openSession(deviceId: string, row: SessionRow, assignment = ''): Promise<void> {
  const api = state.api
  if (!api) return
  const previous = state.session
  if (previous) {
    void api.unsubscribe(targetOf(previous), subscriptionId)
    void api.unwatchSession(targetOf(previous))
  }
  const opened = state.session = { ...row, deviceId }
  state.capability = row.capability
  state.running = row.running
  receivedLiveCapability = false
  receivedLiveRunning = false
  liveTurnId = undefined
  state.messages = []
  state.historyCursor = null
  historyStatus = 'loading'
  historyItemCount = 0
  sessionHistoryLimit = initialHistoryLimit(row.agent)
  historyRequest++
  sessionGeneration++
  olderRequest = null
  reachedHistoryStart = false
  historyPageNotice = ''
  visitedHistoryCursors.clear()
  transcriptChunks.clear()
  expandedMessages.clear()
  state.controls = null
  controlsBusy = false
  state.modelChoice = ''
  state.effortChoice = ''
  state.attachments = []
  state.uploading = false
  state.busy = false
  lastSeq = 0
  lastNodeEpoch = undefined
  draft = ''
  state.view = 'session'
  state.statusText = '正在订阅…'
  // 独立读取目录，历史分页、订阅和待答卡片不应阻塞模型选择。
  void refreshControls()
  render()

  const target = targetOf(state.session)
  void api.watchSession(target)
  // Only the explicit 派活 action supplies text. Use the normal send path and its retry key.
  if (assignment) { draft = assignment; void sendPrompt() }
  const subscribed = await api.subscribe(target)
  if (state.api !== api || state.session !== opened) {
    if (subscribed.ok) void api.unsubscribe(target, subscribed.data)
    return
  }
  subscriptionId = subscribed.ok ? subscribed.data : null

  await Promise.all([
    reloadTranscript(),
    loadPendingInputs(api, target),
  ])
  if (state.api !== api || state.session !== opened) return
  // 能力文档以 sessions 列表为准，读一次刷新。
  const sessions = await api.sessions(deviceId)
  if (state.api !== api || state.session !== opened) return
  if (sessions.ok) {
    if (state.deviceId === deviceId) {
      state.sessions = sessions.data
    } else if (state.deviceId === ALL_DEVICES_ID) {
      state.sessions = [
        ...state.sessions.filter((item) => item.deviceId !== deviceId),
        ...sessions.data,
      ]
    }
    const fresh = sessions.data.find((item) => item.agent === row.agent && item.sessionId === row.sessionId)
    if (fresh) {
      state.session = { ...fresh, deviceId: row.deviceId || deviceId }
      if (!receivedLiveCapability) state.capability = fresh.capability
      if (!receivedLiveRunning) state.running = fresh.running
    }
  }
  render()
}

function targetOf(row: SessionRow): Target {
  return { deviceId: row.deviceId, agent: row.agent, sessionId: row.sessionId }
}

export function historyToMessage(item: { kind: string; payload?: Record<string, unknown>; seq?: number; ts?: number }): Message | null {
  const payload = item.payload ?? {}
  const at = typeof item.ts === 'number' ? item.ts : Date.now()
  const stableId = payload.itemId ?? (item.kind.startsWith('tool.') ? payload.callId : payload.turnId)
  const id = typeof stableId === 'string' ? stableId : 'seq-' + String(item.seq ?? Math.random())
  const text = typeof payload.text === 'string' ? payload.text : ''
  switch (item.kind) {
    case 'user.message': return { id, role: 'user', text, open: false, at }
    case 'message.delta': return text ? { id, role: 'assistant', text, open: false, at } : null
    case 'message.completed': return text ? { id, role: 'assistant', text, open: false, at, completed: true } : null
    case 'reasoning.delta': return text ? { id, role: 'reason', text, open: false, at } : null
    case 'tool.started': {
      const title = String(payload.name ?? payload.tool ?? '工具调用')
      const args = payload.arguments !== undefined
        ? truncateWithNotice(extractPayloadText(payload.arguments), TOOL_ARGS_PREVIEW_LIMIT)
        : ''
      const artifacts = extractToolArtifacts(title, payload.arguments)
      return {
        id, role: 'tool',
        text: args ? `开始：${title}\n参数：\n${args}` : '开始：' + title,
        toolTitle: title,
        toolArgs: args || undefined,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        open: false, at,
      }
    }
    case 'tool.output': {
      const output = extractPayloadText(payload.text ?? payload.output ?? payload.content)
      if (!output) return null
      return {
        id, role: 'tool',
        text: truncateWithNotice(output, TOOL_OUTPUT_PREVIEW_LIMIT),
        toolTitle: String(payload.name ?? payload.tool ?? '工具结果'),
        open: false, at,
      }
    }
    case 'tool.completed': {
      const raw = extractPayloadText(payload.text ?? payload.output ?? payload.content)
      const isChunk = Number(payload.chunkIndex) > 0
      const issue = toolIssue(payload)
      const prefix = isChunk ? '' : (issue ?? '完成') + '：'
      const body = isChunk ? raw : truncateWithNotice(raw, TOOL_OUTPUT_PREVIEW_LIMIT)
      return {
        id, role: 'tool',
        text: prefix + body,
        toolIssue: issue,
        toolTitle: String(payload.name ?? payload.tool ?? '工具结果'),
        open: false, at, completed: true,
      }
    }
    case 'turn.completed': {
      const status = payload.state ?? 'completed'
      if (status === 'completed') return null
      const label = status === 'failed' ? '本轮回复失败' : status === 'interrupted' ? '已停止生成' : '本轮结束（' + String(status) + '）'
      return { id, role: 'system', text: label, open: false, at }
    }
    default: return null
  }
}

function historyMessages(items: Parameters<typeof historyToMessage>[0][]): Message[] {
  const messages = new Map<string, Message>()
  let turnId: string | undefined
  for (const item of items) {
    if (item.kind === 'turn.started' || item.kind === 'turn.completed') {
      turnId = item.kind === 'turn.started' && typeof item.payload?.turnId === 'string' ? item.payload.turnId : undefined
    }
    const message = historyToMessage(item)
    if (!message) continue
    const key = transcriptMessageKey(message)
    const previous = messages.get(key)
    message.turnId = previous?.turnId ?? turnId
    if (previous && (item.kind === 'reasoning.delta' || item.kind === 'message.delta' || item.kind === 'tool.output'
      || ((item.kind === 'user.message' || item.kind === 'message.completed' || item.kind === 'tool.completed') && Number(item.payload?.chunkIndex) > 0))) {
      if (item.kind === 'tool.output') {
        const joined = previous.text.startsWith('开始：')
          ? previous.text + '\n\n输出：\n' + message.text
          : previous.text + message.text
        previous.text = truncateWithNotice(joined, TOOL_OUTPUT_PREVIEW_LIMIT + TOOL_ARGS_PREVIEW_LIMIT)
      } else if (item.kind === 'tool.completed') {
        previous.text = truncateWithNotice(previous.text + message.text, TOOL_OUTPUT_PREVIEW_LIMIT + TOOL_ARGS_PREVIEW_LIMIT)
      } else {
        previous.text += message.text
      }
      if (message.role === 'reason' && typeof item.ts === 'number') previous.endedAt = item.ts
    } else {
      if (previous) message.at = previous.at
      if (previous?.toolTitle && message.toolTitle === '工具结果') message.toolTitle = previous.toolTitle
      if (previous?.artifacts?.length && !message.artifacts?.length) {
        message.artifacts = previous.artifacts
      }
      if (previous?.toolArgs && item.kind === 'tool.completed') {
        message.toolArgs = previous.toolArgs
        message.text = `参数：\n${previous.toolArgs}\n\n${message.text}`
      }
      messages.set(key, message)
    }
  }
  return [...messages.values()]
}

async function loadPendingInputs(api: MarshalApi, target: Target, isCurrent?: () => boolean): Promise<boolean> {
  const commit = pendingInputs.beginSnapshot(target)
  const result = await api.inputs(target)
  if (state.api !== api || (isCurrent && !isCurrent())) return false
  commit(result.ok ? result.data : undefined)
  refreshPendingInputs(target)
  return result.ok || result.error !== 'unauthorized'
}

function refreshPendingInputs(target?: Target): void {
  if (target && showingOffice() && office?.team.some(p => p.member.deviceId === target.deviceId &&
    target.agent === 'dsh' && p.member.directSessionId === target.sessionId)) render()
  else if (target && state.view === 'session' && state.session && sameTarget(target, state.session)) render()
  else refreshTabBar()
}

async function recoverPendingInputs(api: MarshalApi): Promise<void> {
  const recovery = ++inputRecovery
  const current = () => state.api === api && recovery === inputRecovery && !appLocked()
  const known = pendingInputs.knownTargets()
  const result = await api.sessions()
  if (!current() || !result.ok) return
  const targets = new Set(result.data.map(inputTargetKey))
  for (const target of known) {
    if (!targets.has(inputTargetKey(target))) {
      pendingInputs.remove(target)
      refreshPendingInputs(target)
    }
  }
  // Limit simultaneous RPCs even on installations with a large session index.
  // Older Hubs accept only operator credentials on /inputs. Never retry with
  // another credential or clear the live cache on denial.
  let next = 0
  if (api.token.startsWith('mph1.') && result.data.length) {
    if (!await loadPendingInputs(api, targetOf(result.data[next++]), current)) return
  }
  await Promise.all(Array.from({ length: Math.min(4, result.data.length - next) }, async () => {
    while (current() && next < result.data.length) await loadPendingInputs(api, targetOf(result.data[next++]), current)
  }))
}

// Older DSH nodes forward the reply but omit desktop user/message events.
// Give live echoes priority, then read one small window for this session only.
async function recoverDesktopPrompt(api: MarshalApi, target: Target, turnId: string): Promise<void> {
  const generation = sessionGeneration
  const epoch = lastNodeEpoch
  const lastUser = () => state.messages.filter(message => message.role === 'user').at(-1)?.id
  const previous = lastUser()
  const current = () => state.api === api && generation === sessionGeneration && epoch === lastNodeEpoch
    && state.view === 'session' && state.session && sameTarget(state.session, target) && !appLocked()
    && lastUser() === previous
  await new Promise(resolve => setTimeout(resolve, 450))
  if (!current()) return
  const result = await api.history(target, 6)
  if (!current() || !result.ok) return
  const items = result.data.items.filter(item => sameTarget(item, target))
  const prompts = historyMessages(dshTurnPrompts(items, turnId)).filter(message => message.text)
  if (!prompts.length) return
  state.messages = mergeTranscriptSnapshot(prompts, state.messages)
  render()
}

async function onFrame(frame: StreamFrame): Promise<void> {
  if (frame.event === 'reset') {
    if (state.api && !appLocked()) void recoverPendingInputs(state.api)
    if (state.view === 'session') void reloadTranscript()
    await refreshDevices()
    return
  }
  const event = frame.data as Record<string, unknown> | null
  if (!event || typeof event !== 'object') return
  if (typeof event.deviceId !== 'string') return
  const target = state.session ? targetOf(state.session) : null
  const kind = typeof event.kind === 'string' ? event.kind : ''
  const payload = (typeof event.payload === 'object' && event.payload !== null ? event.payload : {}) as Record<string, unknown>

  const eventTarget = inputTarget(event)
  if (eventTarget && kind === 'session.removed') {
    pendingInputs.remove(eventTarget)
    refreshPendingInputs(eventTarget)
  }
  if (eventTarget && (kind === 'input.requested' || kind === 'input.resolved')) {
    const requestId = payload.requestId
    if (typeof requestId !== 'string' || !requestId) return
    const card = kind === 'input.requested' ? parseCards([payload])[0] : undefined
    if (kind === 'input.requested' && !card) return
    pendingInputs.update(eventTarget, requestId, card)
    if (target && sameTarget(target, eventTarget)) {
      if (card?.approval) void showLive('待审批', 'approval', eventTarget.sessionId)
      if (!card) {
        const phase = livePhaseAfterApproval(state.running)
        void showLive(phase.title, phase.phase, eventTarget.sessionId, phase.end)
      }
    }
    refreshPendingInputs(eventTarget)
    return
  }
  if (kind === 'session.updated' || kind === 'session.removed' ||
      (showingOffice() && (kind === 'turn.started' || kind === 'turn.completed'))) {
    if (state.view === 'sessions' && (state.deviceId === ALL_DEVICES_ID || state.deviceId === event.deviceId)) {
      const api = state.api
      const deviceId = state.deviceId
      if (api && deviceId) {
        const read = ++sessionEventRead
        const result = await api.sessions(deviceId === ALL_DEVICES_ID ? '' : deviceId)
        if (read !== sessionEventRead || state.api !== api || state.deviceId !== deviceId || state.view !== 'sessions') return
        if (result.ok) { state.sessions = result.data; render() }
      }
    }
    return
  }
  if (!target) return
  if (event.deviceId !== target.deviceId || event.agent !== target.agent || event.sessionId !== target.sessionId) return
  if (event.nodeEpoch !== lastNodeEpoch) {
    lastNodeEpoch = event.nodeEpoch
    liveTurnId = undefined
    lastSeq = 0
    transcriptChunks.clear()
  }
  const seq = acceptEventSeq(lastSeq, event.seq)
  if (!seq.accept) return
  lastSeq = seq.lastSeq
  const ts = typeof event.ts === 'number' ? event.ts : undefined
  const transcriptEvent = { kind, payload, ts, seq: typeof event.seq === 'number' ? event.seq : undefined }
  const chunkKeyId = typeof payload.itemId === 'string' ? payload.itemId : typeof payload.callId === 'string' ? payload.callId : undefined
  if ((kind === 'user.message' || kind === 'message.completed' || kind === 'tool.completed' || kind === 'tool.output')
    && chunkKeyId && typeof payload.text === 'string'
    && typeof payload.chunkCount === 'number' && payload.chunkCount > 1
    && typeof payload.chunkIndex === 'number' && payload.chunkIndex >= 0 && payload.chunkIndex < payload.chunkCount) {
    const key = `${kind}:${chunkKeyId}`
    const parts = payload.chunkIndex === 0 ? new Map<number, string>() : transcriptChunks.get(key)
    if (!parts) return
    parts.set(payload.chunkIndex, payload.text)
    if (parts.size < payload.chunkCount) { transcriptChunks.set(key, parts); return }
    transcriptChunks.delete(key)
    transcriptEvent.payload = {
      ...payload,
      chunkIndex: 0,
      text: [...parts.entries()].sort(([a], [b]) => a - b).map(([, part]) => part).join(''),
    }
  }
  switch (kind) {
    case 'capability.changed':
      receivedLiveCapability = true
      state.capability = payload as unknown as Capability
      if (state.view === 'session') render()
      return
    case 'message.delta':
    case 'reasoning.delta': {
      const text = typeof payload.text === 'string' ? payload.text : ''
      if (!text) return
      const id = typeof payload.itemId === 'string' ? payload.itemId : 'seq-' + String(event.seq ?? 'd')
      appendDelta(id, kind === 'reasoning.delta' ? 'reason' : 'assistant', text, ts ?? Date.now())
      return
    }
    case 'message.completed': {
      const message = historyToMessage(transcriptEvent)
      if (message) {
        const current = state.messages.find(entry => transcriptMessageKey(entry) === transcriptMessageKey(message))
        message.completed = true
        if (current) Object.assign(current, message, { at: current.at, snapshotText: undefined, streamText: undefined })
        else state.messages = mergeTranscriptSnapshot([message], state.messages)
      }
      closeOpenMessages()
      if (state.view === 'session') render()
      return
    }
    case 'turn.started':
    case 'turn.completed': {
      receivedLiveRunning = true
      const running = state.running = kind === 'turn.started'
      liveTurnId = running && typeof payload.turnId === 'string' ? payload.turnId : undefined
      const indexed = state.sessions.find(s => sameTarget(s, target))
      if (indexed) indexed.running = running
      if (running && target.agent === 'dsh' && state.view === 'session' && state.api
        && typeof payload.turnId === 'string' && state.messages.at(-1)?.role !== 'user') {
        void recoverDesktopPrompt(state.api, target, payload.turnId)
      }
      if (!running) {
        closeOpenMessages()
        const notice = historyToMessage(transcriptEvent)
        if (notice) state.messages = mergeTranscriptSnapshot([notice], state.messages)
      }
      void showLive(running ? '运行中' : '已结束', running ? 'run-start' : 'run-finish', target.sessionId ?? 'run', !running)
      if (state.view === 'session') render()
      return
    }
    case 'tool.started':
    case 'tool.output':
    case 'tool.completed':
    case 'user.message': {
      const message = historyToMessage(transcriptEvent)
      if (!message || !message.text) return
      if (message.role === 'tool') {
        message.turnId = liveTurnId
        const current = state.messages.find(entry => transcriptMessageKey(entry) === transcriptMessageKey(message))
        if (current) {
          if (kind === 'tool.output') {
            if (!current.completed) {
              const joined = current.text.startsWith('开始：')
                ? current.text + '\n\n输出：\n' + message.text
                : current.text + message.text
              current.text = truncateWithNotice(joined, TOOL_OUTPUT_PREVIEW_LIMIT + TOOL_ARGS_PREVIEW_LIMIT)
            }
          } else if (message.completed) {
            current.text = current.toolArgs ? `参数：\n${current.toolArgs}\n\n${message.text}` : message.text
            current.toolIssue = message.toolIssue
            current.completed = true
          } else if (!current.completed) {
            current.text = message.text
            if (message.toolArgs) current.toolArgs = message.toolArgs
            if (message.artifacts?.length) current.artifacts = message.artifacts
          }
          if (message.toolTitle && message.toolTitle !== '工具结果') current.toolTitle = message.toolTitle
        } else state.messages = mergeTranscriptSnapshot([message], state.messages, { liveEvent: true })
      } else state.messages = mergeTranscriptSnapshot([message], state.messages, { liveEvent: true })
      if (state.view === 'session') render()
      return
    }
    default: return
  }
}

function appendDelta(id: string, role: Role, text: string, at: number): void {
  const existing = state.messages.find((m) => m.id === id && m.role === role)
  if (existing) {
    if (existing.completed) return
    Object.assign(existing, appendTranscriptDelta(existing, text))
  } else {
    state.messages = mergeTranscriptSnapshot([{ id, role, text, open: true, at, streamText: text, turnId: liveTurnId }], state.messages)
  }
  if (state.view !== 'session') return
  const transcript = rootNode().querySelector<HTMLElement>('.transcript')
  const key = transcriptMessageKey({ id, role })
  const node = existing && transcript && [...transcript.querySelectorAll<HTMLElement>('[data-msg]')]
    .find(entry => entry.dataset.msg === key)
  // Collapsed groups build their contents on demand from the latest messages.
  if (existing && role === 'reason' && !node) return
  const body = node && node.querySelector('.msg-body')
  if (body && existing && transcript && node?.classList.contains('streaming')) {
    const follow = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 24
    if (existing.role === 'assistant') {
      body.replaceChildren(renderMarkdown(existing.text, markdownOptions))
    } else {
      body.textContent = existing.text
    }
    if (follow) transcript.scrollTop = transcript.scrollHeight
  } else render()
}

function closeOpenMessages(): void {
  const now = Date.now()
  for (const message of state.messages) {
    if (message.open) message.endedAt = now
    message.open = false
  }
}

async function reloadTranscript(): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session) return
  const request = ++historyRequest
  const generation = sessionGeneration
  const current = () => request === historyRequest && generation === sessionGeneration && state.api === api
  olderRequest = null
  historyStatus = 'loading'
  state.statusText = ''
  if (state.view === 'session') render()
  const { result, usedLimit } = await fetchHistoryAdaptive(
    (limit) => api.history(targetOf(session), limit),
    sessionHistoryLimit,
    current,
  )
  if (!current()) return
  sessionHistoryLimit = usedLimit
  if (result.ok) {
    historyItemCount = result.data.items.length
    state.messages = mergeTranscriptSnapshot(historyMessages(result.data.items), state.messages)
    state.historyCursor = result.data.nextCursor ?? null
    visitedHistoryCursors.clear()
    historyPageNotice = ''
    reachedHistoryStart = result.data.completeness === 'complete' && !state.historyCursor && state.messages.length > 0
  }
  const unconfirmedEmpty = result.ok && state.messages.length === 0
    && isUnconfirmedEmpty(result.data.completeness, historyItemCount, Boolean(state.historyCursor))
  historyStatus = result.ok && !unconfirmedEmpty ? 'ready' : 'error'
  historyError = !result.ok ? result.message : unconfirmedEmpty ? '暂时无法确认会话历史。' : ''
  if (state.view === 'session') render()
}

function bindHistoryScroll(transcript: HTMLElement): void {
  historyScrollPositions.set(transcript, transcript.scrollTop)
  if (typeof ResizeObserver !== 'undefined') {
    let height = transcript.clientHeight
    transcriptObserver = new ResizeObserver(() => {
      if (!transcript.isConnected) return
      const next = transcript.clientHeight
      if (pinTranscriptOnResize(height, next, transcript.scrollHeight, transcript.scrollTop)) {
        transcript.scrollTop = transcript.scrollHeight
        historyScrollPositions.set(transcript, transcript.scrollTop)
      }
      height = next
    })
    transcriptObserver.observe(transcript)
  }
  let touchY: number | undefined
  const check = (gesture: { prevScrollTop?: number; deltaY?: number; touchPullDy?: number }) => {
    if (historyLoadsForward(state.session?.agent)) return
    if (!transcript.isConnected || !shouldTriggerOlderHistory({ ...gesture, scrollTop: transcript.scrollTop,
      loading: olderRequest !== null || historyStatus === 'loading', hasCursor: Boolean(state.historyCursor) })) return
    touchY = undefined
    void loadOlder()
  }
  transcript.addEventListener('scroll', () => {
    const prevScrollTop = historyScrollPositions.get(transcript)
    historyScrollPositions.set(transcript, transcript.scrollTop)
    check({ prevScrollTop })
  }, { passive: true })
  transcript.addEventListener('wheel', event => check({ deltaY: event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? transcript.clientHeight : 1) }), { passive: true })
  transcript.addEventListener('touchstart', event => { touchY = event.touches[0]?.clientY }, { passive: true })
  transcript.addEventListener('touchmove', event => {
    if (touchY !== undefined && event.touches.length === 1) check({ touchPullDy: event.touches[0]!.clientY - touchY })
  }, { passive: true })
}

async function loadOlder(): Promise<void> {
  const api = state.api
  const session = state.session
  const cursor = state.historyCursor
  if (!api || !session || !cursor || olderRequest || historyStatus === 'loading' || state.view !== 'session') return
  const forward = historyLoadsForward(session.agent)
  const request = olderRequest = {}
  const generation = sessionGeneration
  const current = () => olderRequest === request && generation === sessionGeneration && state.api === api
  const indicator = rootNode().querySelector('.history-indicator')
  if (indicator) indicator.textContent = forward ? '正在同步后续对话…' : '正在同步更早对话…'
  const loadMore = rootNode().querySelector<HTMLButtonElement>('.history-load-more')
  if (loadMore) loadMore.disabled = true
  let inserted = false
  try {
    const { result, usedLimit } = await fetchHistoryAdaptive(
      (limit) => api.history(targetOf(session), limit, cursor),
      sessionHistoryLimit,
      current,
    )
    if (!current()) return
    sessionHistoryLimit = usedLimit
    if (!result.ok) {
      if (state.view === 'session') toast(result.message, 'error')
      return
    }
    const pageItems = historyMessages(result.data.items)
    state.messages = mergeTranscriptSnapshot(pageItems, state.messages, { prepend: !forward })
    const progress = historyPageProgress(cursor, result.data.nextCursor, result.data.completeness, visitedHistoryCursors)
    visitedHistoryCursors.add(cursor)
    state.historyCursor = progress.cursor
    reachedHistoryStart = progress.reachedStart
    historyPageNotice = progress.notice
    inserted = !forward
  } finally {
    if (current()) {
      olderRequest = null
      if (state.view === 'session') render(inserted)
    }
  }
}

async function sendPrompt(reuseKey?: string): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session || state.busy) return
  const generation = sessionGeneration
  const rawText = draft.trim()
  if (state.attachments.some((entry) => entry.status === 'uploading')) {
    toast('附件还在上传，请稍候', 'error')
    return
  }
  const readyAttachments = state.attachments.filter((entry) => entry.status === 'ready' && entry.attachmentId)
  const attachmentIds = readyAttachments.map((entry) => entry.attachmentId as string)
  if (!rawText && attachmentIds.length === 0) return
  const text = rawText || '请查看附件。'
  const displayText = rawText || ('[附件] ' + readyAttachments.map((entry) => entry.name).join('、'))
  const options = {
    ...(state.modelChoice ? { model: state.modelChoice } : {}),
    ...(state.effortChoice ? { reasoning: state.effortChoice } : {}),
  }
  const args = buildPromptArgs(text, options, attachmentIds)
  const pending: Message = {
    id: 'local-' + newIdempotencyKey(), role: 'user', text: displayText, open: false, at: Date.now(),
    retryKey: reuseKey || newIdempotencyKey(),
  }
  draft = ''
  state.busy = true
  state.messages.push(pending)
  render()
  const result = await api.command('prompt', targetOf(session), args, pending.retryKey)
  if (generation !== sessionGeneration || state.api !== api) return
  state.busy = false
  const entry = state.messages.find(message => message.id === pending.id)
  // A remote echo (live or snapshot) confirms the send even if its RPC failed.
  if (!result.ok && entry) {
    entry.failed = true
    if (!draft && rawText) draft = rawText
    toast(result.message, 'error')
    render()
    return
  }
  if (entry) { entry.failed = false; entry.retryKey = undefined }
  state.attachments = []
  state.uploading = false
  render()
}

/* ------------------------------ 全功能：模型 / 附件 / 忽略 ------------------------------ */

function updateAttachment(key: string, patch: Partial<PendingAttachment>): void {
  state.attachments = state.attachments.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry))
}

function removeAttachment(key: string): void {
  state.attachments = state.attachments.filter((entry) => entry.key !== key)
  state.uploading = state.attachments.some((entry) => entry.status === 'uploading')
  render()
}

async function handleFiles(files: FileList | File[] | null): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session || !files || files.length === 0) return
  const generation = sessionGeneration
  const current = () => generation === sessionGeneration && state.api === api
  const room = 8 - state.attachments.length
  if (room <= 0) {
    toast('最多 8 个附件', 'error')
    return
  }
  for (const file of Array.from(files).slice(0, room)) {
    if (file.size > 10 * 1024 * 1024) {
      toast(file.name + ' 超过 10 MB', 'error')
      continue
    }
    const key = 'a-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
    const mime = file.type || 'application/octet-stream'
    state.attachments = [...state.attachments, { key, name: file.name, mime, size: file.size, status: 'uploading' }]
    state.uploading = true
    render()
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!current()) return
      const result = await api.upload(targetOf(session), { name: file.name, mime, bytes })
      if (!current()) return
      if (result.ok) {
        updateAttachment(key, { status: 'ready', attachmentId: result.data.attachmentId })
      } else {
        updateAttachment(key, { status: 'error', error: result.message })
        toast(result.message, 'error')
      }
    } catch (error) {
      if (!current()) return
      updateAttachment(key, { status: 'error', error: error instanceof Error ? error.message : '上传失败' })
      toast('附件上传失败', 'error')
    }
    state.uploading = state.attachments.some((entry) => entry.status === 'uploading')
    render()
  }
}

function shortModelLabel(label: string): string {
  const short = label.split('·').pop()?.trim()
  return short && short.length > 0 ? short : label
}

function effortLabel(effort: string): string {
  return Object.hasOwn(EFFORT_META, effort) ? EFFORT_META[effort]!.label : effort
}

async function refreshControls(notify = false): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session || controlsBusy) return
  const generation = sessionGeneration
  controlsBusy = true
  controlsError = ''
  if (notify) {
    render()
    composerSheet?.refreshModels?.()
  }
  const result = await api.controls(targetOf(session))
  if (generation !== sessionGeneration || state.api !== api) return
  controlsBusy = false
  state.controls = result.ok ? result.data : null
  controlsError = !result.ok ? result.message : result.data.models.length ? '' : '主机未提供可选模型。'
  const selected = state.modelChoice || state.controls?.current.model
  const model = state.controls?.models.find(entry => entry.id === selected)
  if (!model) state.modelChoice = ''
  if (!model?.efforts.includes(state.effortChoice)) state.effortChoice = ''
  if (state.view === 'session' || state.view === 'controls') {
    render()
    composerSheet?.refreshModels?.()
    if (notify && !controlsError && state.view === 'controls') toast('模型列表已刷新')
  }
}

function openControls(): void {
  state.view = 'controls'
  void refreshControls()
  render()
}

async function cancelCard(card: InputCard): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session) return
  if (!can(state.capability, 'cancel')) {
    toast('当前会话不支持忽略待答', 'error')
    return
  }
  const result = await api.cancelRequest(targetOf(session), card.requestId)
  if (!result.ok) {
    toast(result.message, 'error')
    return
  }
  if (state.api !== api) return
  pendingInputs.update(targetOf(session), card.requestId)
  toast('已忽略该请求')
  refreshPendingInputs(targetOf(session))
}

let answering = false
async function answerCard(card: InputCard, answers: Array<{ id: string; selectedOptionIds: string[]; text?: string }>): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session || answering) return
  answering = true
  const result = await api.command('answer', targetOf(session), { requestId: card.requestId, answers })
  answering = false
  if (!result.ok) { toast(result.message, 'error'); return }
  if (state.api !== api) return
  pendingInputs.update(targetOf(session), card.requestId)
  toast('已提交')
  refreshPendingInputs(targetOf(session))
}

async function interrupt(): Promise<void> {
  const api = state.api
  const session = state.session
  if (!api || !session) return
  const epoch = state.capability?.runtimeEpoch
  if (typeof epoch !== 'string' || !can(state.capability, 'interrupt')) {
    toast('当前会话不支持远端中断', 'error')
    return
  }
  const result = await api.command('interrupt', targetOf(session), { runtimeEpoch: epoch })
  if (!result.ok) toast(result.message, 'error')
}

/* ------------------------------ 视图 ------------------------------ */

function setupView(): Child[] {
  const hubInput = el('input', {
    id: 'setup-hub', type: 'url', inputmode: 'url', autocomplete: 'url',
    placeholder: DEFAULT_HUB || 'https://hub.example.com',
    value: state.config?.hubUrl ?? DEFAULT_HUB,
  }) as HTMLInputElement
  const tokenInput = el('input', {
    id: 'setup-token', type: 'password', autocomplete: 'off', placeholder: '输入管理令牌',
    value: state.config?.token ?? '',
  }) as HTMLInputElement
  const result = el('p', { class: 'empty', role: 'status', text: '令牌保存在本机的安全存储中。' })

  const test = button('先测试连接', () => { void testSetup(hubInput, tokenInput, result) }, { class: 'block' })
  const save = button('保存并进入', () => { void saveSetup(hubInput, tokenInput, result) }, { class: 'primary block' })
  const pairInput = el('input', {
    id: 'setup-link', type: 'text', autocomplete: 'off',
    placeholder: 'marshal://pair?…',
  }) as HTMLInputElement

  const manual = el('details', { class: 'manual' },
    el('summary', {}, '手动配置', tabIcon('down')),
    el('div', { class: 'card' },
      el('h2', { text: '连接调度中心' }),
      el('div', { class: 'form' },
        el('div', { class: 'field' }, el('label', { for: 'setup-hub', text: 'Hub 地址' }), hubInput),
        el('div', { class: 'field' },
          el('label', { for: 'setup-token', text: '管理令牌' }),
          tokenInput,
        ),
        el('div', { class: 'field' },
          el('label', { for: 'setup-link', text: '配对链接（可选）' }),
          pairInput,
        ),
        button('一键导入配对链接', () => {
          void (async () => {
            const raw = pairInput.value.trim()
            if (!raw) { result.textContent = '请粘贴配对链接'; return }
            result.textContent = '正在按配对链接配置…'
            await handleDeepLink(raw)
          })()
        }, { class: 'block' }),
        test, save, result,
      ),
    ),
    button('打开 DSH 工作台（手动输入）', openDshWorkbench, { class: 'block' }),
  )

  manual.addEventListener('toggle', () => {
    if (manual.open) manual.scrollIntoView({ block: 'start' })
    else window.scrollTo(0, 0)
  })

  // A decorative pairing diagram; the inset symbol is deliberately not a real code.
  const diagram = document.createElementNS(SVG_NS, 'svg')
  diagram.setAttribute('viewBox', '0 0 240 164')
  diagram.setAttribute('aria-hidden', 'true')
  const draw = (d: string, className = '') => {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    if (className) path.setAttribute('class', className)
    diagram.append(path)
  }
  draw('M81 113h36l5 19H76z', 'tint')
  draw('M63 133h72')
  draw('M32 18h134q12 0 12 12v73q0 12-12 12H32q-12 0-12-12V30q0-12 12-12Z', 'glass')
  draw('M20 98h158m-80 8h2')
  draw('M82 40h14v14H82z M103 40h14v14h-14z M82 61h14v14H82z M103 61h5v6h9 M103 73h4 M117 75v-2 M89 47h.1 M110 47h.1 M89 68h.1', 'code')
  draw('M164 48h43q12 0 12 12v80q0 12-12 12h-43q-12 0-12-12V60q0-12 12-12Z', 'phone')
  draw('M179 57h13 M176 143h19')
  draw('M167 89v-8h8 M196 81h8v8 M204 109v8h-8 M175 117h-8v-8')
  draw('M178 91h5v5h-5z M188 91h5v5h-5z M178 101h5v5h-5z M188 101v5h5', 'mini')
  draw('M162 99h47', 'scan-line')
  const scan = button('扫码配对', scanPairing, { class: 'primary block scan-button' })
  const symbol = document.createElementNS(SVG_NS, 'svg')
  symbol.setAttribute('viewBox', '0 0 24 24')
  symbol.setAttribute('aria-hidden', 'true')
  const corners = document.createElementNS(SVG_NS, 'path')
  corners.setAttribute('d', 'M3 8V5q0-2 2-2h3 M16 3h3q2 0 2 2v3 M21 16v3q0 2-2 2h-3 M8 21H5q-2 0-2-2v-3 M2 12h20')
  symbol.append(corners)
  scan.prepend(symbol)
  return [
    brand(),
    el('section', { class: 'setup-pair' },
      diagram,
      el('h2', { text: '连接电脑' }),
      el('p', {}, '在电脑上打开「设备与手机」', el('br'), '扫描调度官显示的配对码'),
      scan,
      ...(state.config?.lanBridge && hasStoredBridge() ? [button('打开局域网工作台', openDshWorkbench, { class: 'block' })] : []),
    ),
    manual,
    themeCard(),
  ]
}

function readSetup(hubInput: HTMLInputElement, tokenInput: HTMLInputElement):
  { ok: true; hubUrl: string; token: string } | { ok: false; error: string } {
  const hub = normalizeHubUrl(hubInput.value)
  if (!hub.ok) return { ok: false, error: hub.error }
  const token = normalizeToken(tokenInput.value)
  if (!token.ok) return { ok: false, error: token.error }
  return { ok: true, hubUrl: hub.value, token: token.value }
}

async function testSetup(hubInput: HTMLInputElement, tokenInput: HTMLInputElement, result: HTMLElement): Promise<void> {
  const parsed = readSetup(hubInput, tokenInput)
  if (!parsed.ok) { result.textContent = parsed.error; return }
  result.textContent = '正在连接…'
  const api = new MarshalApi({ hubUrl: parsed.hubUrl, token: parsed.token })
  const devices = await api.devices()
  if (!devices.ok) { result.textContent = devices.message; return }
  result.textContent = '连接成功：' + devices.data.length + ' 台设备。'
}

async function saveSetup(hubInput: HTMLInputElement, tokenInput: HTMLInputElement, result: HTMLElement): Promise<void> {
  const parsed = readSetup(hubInput, tokenInput)
  if (!parsed.ok) { result.textContent = parsed.error; return }
  const previous = state.config
  const hubChanged = previous?.hubUrl !== parsed.hubUrl
  const patch = {
    version: CONFIG_VERSION,
    hubUrl: parsed.hubUrl,
    token: parsed.token,
    ...(hubChanged ? { account: null } : {}),
  }
  let config: MarshalConfig
  try {
    config = await saveConfigPatch(patch, makeConfig({ hubUrl: parsed.hubUrl }))
  } catch (error) {
    result.textContent = '保存失败：' + (error instanceof Error ? error.message : '未知错误')
    return
  }
  adoptConfig(config)
  await enterApp()
}

function openDshWorkbench(): void {
  openBridgeWorkbench({
    onClose: () => { /* 覆盖层自己移除；底层保持原界面 */ },
    requestUnpair: () => confirmInApp('解除配对', '解除这台手机的 DSH 配对？', '解除'),
    onOpenHubMemory: () => {
      if (!phoneApi()) { toast('请先扫描电脑配对码', 'error'); return }
      memoryMember = null
      memoryLayer = 'all'
      switchTab('memory')
    },
    onOpenHubGroups: () => {
      if (!phoneApi()) { toast('请先扫描电脑配对码', 'error'); return }
      openGroups('home')
    },
    onHubPairLink: (raw) => { void handleDeepLink(raw) },
    onUnifiedPairLink: (raw) => { void handleDeepLink(raw) },
  })
}

async function handleScannedPairing(text: string): Promise<void> {
  const raw = text.trim()
  if (!raw || appLocked()) return
  if (linkCarriesSecret(raw) || parseUnifiedPairing(raw)) {
    toast('这个码里有旧令牌，已忽略。请扫电脑上新的配对码。', 'error')
    return
  }
  const kind = classifyPairing(raw)
  if (kind === 'hub') { await handleDeepLink(raw); return }
  if (kind !== 'bridge') {
    toast('这个二维码不是配对链接，请扫「跨设备」页的码', 'error')
    return
  }
  if (!state.config?.lanBridge) {
    toast('局域网工作台默认关闭。要连本机电脑，先到设置里打开。', 'error')
    return
  }
  try {
    const payload = parsePairPayload(raw)
    const device = await pairBridge(payload)
    await saveBridgeDevice(device)
    if (!appLocked()) openDshWorkbench()
  } catch (error) {
    toast(error instanceof Error ? error.message : '配对失败', 'error')
  }
}

function scanPairing(): void {
  openQrScanner({
    onResult: (text) => { void handleScannedPairing(text) },
  })
}

function topologyNode(icon: string, title: string, protocol: string, status: string): HTMLElement {
  return el('li', {}, el('span', { class: 'node-icon' }, tabIcon(icon)),
    el('div', {}, el('strong', { text: title }), el('span', { text: protocol })), el('span', { text: status }))
}

function appLockRow(config: MarshalConfig): HTMLElement {
  return config.lock
    ? el('div', { class: 'row-between' },
      el('div', { class: 'label' }, el('strong', { text: '应用锁' }), el('span', { text: '已开启，启动需 6 位 PIN' })),
      button('关闭', () => { disableLock() }, { class: 'icon-button danger' }))
    : el('div', { class: 'row-between' },
      el('div', { class: 'label' }, el('strong', { text: '应用锁' }), el('span', { text: '使用 6 位 PIN 保护会话' })),
      button('开启', () => { openLockSetup() }, { class: 'icon-button' }))
}

function nodeSecurityCard(config: MarshalConfig): HTMLElement {
  const metadata = config.privacyMode === 'metadata'
  if (metadata) privacyConfirming = false
  const status = el('p', { class: 'node-caption', role: 'status' })
  const cancel = button('取消', () => {
    privacyConfirming = false; cancel.hidden = true; tighten.textContent = '收紧为仅元数据'; tighten.focus()
  }, { hidden: !privacyConfirming })
  const tighten = button(privacyConfirming ? '再次点按确认收紧' : '收紧为仅元数据', () => {
    if (!privacyConfirming) {
      privacyConfirming = true; cancel.hidden = false; tighten.textContent = '再次点按确认收紧'
      return
    }
    tighten.disabled = true; cancel.disabled = true
    void writeNodePreference({ tightenPrivacy: true }).then(saved => {
      privacyConfirming = false
      if (!state.config) return
      state.config = { ...state.config, privacyMode: saved.privacyMode }
      clearConfigReadError()
      memoryEntries = memoryEntries.map(maskMemoryNode)
      if (state.view === 'home' || showingMemory()) render()
    }).catch(error => {
      reportConfigReadError(error)
      tighten.disabled = false; cancel.disabled = false
      status.textContent = '未能保存隐私偏好，请重试。'
    })
  })
  const capNode = renderSummaryCap(summaryCap, config.dailySummaryCapK, value => { sliderDragging = false; void saveSummaryCap(value) })
  const slider = capNode.querySelector<HTMLInputElement>('#summary-cap')
  if (slider) {
    slider.addEventListener('pointerdown', () => { sliderDragging = true })
    slider.addEventListener('touchstart', () => { sliderDragging = true }, { passive: true })
    const finishDrag = () => { sliderDragging = false }
    slider.addEventListener('pointerup', finishDrag)
    slider.addEventListener('pointercancel', finishDrag)
    slider.addEventListener('touchend', finishDrag)
    slider.addEventListener('blur', finishDrag)
  }
  return el('section', { class: 'card' }, el('h2', { text: '安全与隐私' }), appLockRow(config),
    el('div', { class: 'node-preference' },
      el('strong', { text: metadata ? '本机记忆显示：仅元数据' : '本机记忆显示：正文（如已授权）' }),
      el('p', { class: 'node-caption', text: metadata ? '这台手机已隐藏记忆标题和正文。' : '收紧后，这台手机会隐藏记忆标题和正文。手机上无法撤销此操作。' }),
      metadata ? null : el('div', { class: 'node-pref-actions' }, tighten, cancel)),
    capNode, status)
}

const summaryCap = createSummaryCapDraft()

async function saveSummaryCap(value: number): Promise<void> {
  let saved: MarshalConfig | undefined
  const latest = await summaryCap.save(value, async cap => {
    saved = await writeNodePreference({ dailySummaryCapK: cap })
  }, rememberConfigReadError)
  if (!latest || !state.config) return
  if (saved) {
    state.config = { ...state.config, dailySummaryCapK: saved.dailySummaryCapK,
      privacyMode: saved.privacyMode === 'metadata' ? 'metadata' : state.config.privacyMode }
    if (state.config.privacyMode === 'metadata') memoryEntries = memoryEntries.map(maskMemoryNode)
  }
  if (state.view === 'home' || configReadError || (showingMemory() && saved?.privacyMode === 'metadata')) render()
}

let configReadError = ''
function clearConfigReadError(): void {
  configReadError = ''
  const banner = rootNode().querySelector<HTMLElement>('#config-read-error')
  if (banner) banner.hidden = true
}

function rememberConfigReadError(error: unknown): boolean {
  if (!(error instanceof ConfigReadError)) return false
  configReadError = error.message
  memoryEntries = memoryEntries.map(maskMemoryNode)
  return true
}

function reportConfigReadError(error: unknown): void {
  if (!rememberConfigReadError(error)) return
  if (showingMemory()) render()
  else {
    const banner = rootNode().querySelector<HTMLElement>('#config-read-error')
    if (banner) { banner.textContent = configReadError; banner.hidden = false }
  }
}

async function saveConfigPatch(patch: Partial<MarshalConfig>, initialize?: MarshalConfig): Promise<MarshalConfig> {
  try {
    return await accountLogin.save(patch, initialize)
  } catch (error) {
    reportConfigReadError(error)
    throw error
  }
}

function adoptConfig(next: MarshalConfig): void {
  clearConfigReadError()
  const previous = state.config
  next = accountLogin.adopt(next)
  if (previous && (previous.hubUrl !== next.hubUrl || previous.token !== next.token)) {
    resetGroups()
    closeMainStream()
    state.api = null
  }
  state.config = { ...next,
    privacyMode: state.config?.privacyMode === 'metadata' ? 'metadata' : next.privacyMode }
  if (state.config.privacyMode === 'metadata') {
    memoryEntries = memoryEntries.map(maskMemoryNode)
    if (showingMemory()) render()
  }
}

function hostStatusLabel(hubReachable: boolean, device: DeviceRow): string {
  if (!hubReachable) return '状态未确认'
  if (device.syncing) return '同步中'
  return device.stale ? '同步滞后' : '在线'
}

function nodeTopologyCard(config: MarshalConfig): HTMLElement {
  const hubReachable = state.online && connectivity.snapshot(Date.now()).hub
  const syncingCount = state.devices.filter((device) => device.syncing).length
  const hostSummary = !hubReachable
    ? '状态未确认'
    : `${state.devices.length} 台已连${syncingCount > 0 ? `（${syncingCount} 同步中）` : ''}`
  const rows = state.devices.map((device) => el('button', {
    type: 'button', class: 'device-head card-tap',
    'aria-current': device.id === state.deviceId ? 'true' : undefined,
    onClick: () => { vibrate(); void openDevice(device) },
  },
  el('span', { class: 'node-icon host-icon' }, tabIcon('monitor')),
  el('span', { class: 'name' }, device.name, el('small', { text: device.agents.map(agentLabel).join(' · ') || '无可用引擎' })),
  el('span', { class: 'host-status' }, el('span', { class: 'dot' + (hubReachable && !device.stale ? ' online' : '') }), hostStatusLabel(hubReachable, device)),
  el('span', { class: 'chevron', 'aria-hidden': 'true' }),
  ))
  return el('section', { id: 'node-topology-card', class: 'card' },
    el('h2', { text: '连接状态' }),
    el('ol', { class: 'node-topology' },
      topologyNode('device', '这台手机', config.token.startsWith('mph1.') ? '已配对' : '手动连接', state.online ? '网络可用' : '网络离线'),
      topologyNode('cloud', '调度中心', config.hubUrl.startsWith('https:') ? 'TLS + SSE' : '本地 HTTP + SSE',
        hubReachable ? 'Hub 可达' : '状态未确认'),
      topologyNode('monitor', '运行主机', 'WSS', hostSummary),
    ),
    el('p', { class: 'node-caption', text: '手机主动连接电脑，无需开放端口。' }),
    el('h3', { class: 'node-subtitle', text: '我的主机' }),
    el('div', { class: 'node-hosts' }, ...(rows.length ? rows : [el('p', { class: 'empty', text: '暂无可显示的主机' })])),
  )
}

function homeView(): Child[] {
  const config = state.config
  if (!config) { state.view = 'setup'; return setupView() }
  const header = topbar('节点', hubLabel(config.hubUrl), [
    chatIconButton('scan', '扫码连接', scanPairing, { class: 'nav-action' }),
    chatIconButton('settings', '设置', () => { state.view = 'settings'; render() }, { class: 'nav-action' }),
  ])
  const banners: Child[] = []
  if (!state.online) banners.push(el('div', { class: 'banner warn', text: '设备离线：网络恢复后会自动刷新。' }))
  if (state.statusText) banners.push(el('div', { class: 'banner', text: state.statusText }))

  return [
    header,
    ...banners,
    nodeTopologyCard(config),
    themeCard(),
    nodeSecurityCard(config),
    state.config?.lanBridge
      ? el('div', { class: 'card' },
        el('h2', { text: '局域网工作台' }),
        el('p', { class: 'empty', text: '默认关闭。只在和电脑同一网络、并且你打开了这个开关时使用。' }),
        button('进入局域网工作台', openDshWorkbench, { class: 'block' }),
      )
      : null,
    el('div', { class: 'card' },
      el('h2', { text: '协作' }),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' }, el('strong', { text: '群聊' }), el('span', { text: '跨设备智能体讨论与汇总' })),
        button('打开', () => openGroups('home'), { class: 'icon-button' }),
      ),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' }, el('strong', { text: '记忆' }), el('span', { text: '智能体长期记忆 · 只读浏览' })),
        button('打开', () => { memoryEntries = []; state.view = 'memory'; render(); void loadMemory() }, { class: 'icon-button' }),
      ),
    ),
    el('div', { class: 'foot', text: APP_TITLE + '  ' + APP_VERSION }),
  ]
}

function showingMemory(): boolean {
  return state.view === 'memory' || (state.view === 'agents' && agentsSegment === 'memory')
}

function memberConnectivity(member: RosterEntry): string {
  const device = state.devices.find(entry => entry.id === member.deviceId)
  if (!state.online || !connectivity.snapshot(Date.now()).roster || !device) return '状态未确认'
  if (!roster.some(entry => entry.id === member.id && entry.deviceId === member.deviceId)) return '状态未确认'
  if (device.syncing) return '同步中'
  return device.stale ? '同步滞后' : '在线'
}

function memberHostText(member: RosterEntry): string {
  return `运行主机：${deviceName(member.deviceId)} · ${memberConnectivity(member)}`
}

function agentsView(): Child[] {
  const segments = [{ id: 'members', label: '成员与预设' }, { id: 'memory', label: '记忆与星系' }] as const
  const header = topbar('智能体', '跨设备协作', [button('刷新', () => {
    if (showingMemory()) void loadMemory()
    else void refreshDevices()
  }, { class: 'icon-button' })])
  const picker = el('div', { class: 'segments', role: 'group', 'aria-label': '智能体视图' },
    ...segments.map(({ id, label }) => button(label, () => {
      if (agentsSegment === id) return
      agentsSegment = id
      render()
      if (id === 'memory') void loadMemory()
      else void refreshDevices()
    }, { type: 'button', 'aria-pressed': String(agentsSegment === id) })),
  )
  if (showingMemory()) return [header, picker, ...memoryContent()]
  const members = roster.map((item) => {
    const device = state.devices.find(entry => entry.id === item.deviceId)
    const status = memberConnectivity(item)
    const online = status === '在线'
    return el('button', { type: 'button', class: 'row-between roster-member', 'aria-haspopup': 'dialog',
      onClick: event => openMemberSheet(item, event.currentTarget as HTMLElement) },
      el('div', { class: 'roster-main' },
        el('span', { class: 'dot' + (online ? ' online' : '') }),
        el('div', { class: 'label' },
          el('strong', { text: item.name }),
          el('span', { text: device?.name ?? item.deviceId }),
        ),
      ),
      el('span', { class: 'chip' + (online ? ' on' : ''), text: status }),
    )
  })
  return [header, picker, el('section', { class: 'card' },
    el('h2', { text: '智能体花名册' }),
    ...(members.length > 0 ? members : [el('p', { class: 'empty', text: '等待电脑上报智能体花名册。' })]),
  )]
}

let activeMemberStatus: { node: HTMLElement; member: RosterEntry } | undefined
function openMemberSheet(member: RosterEntry, opener: HTMLElement): void {
  if (chatSheet) return
  const dialog = el('dialog', { class: 'ticket-sheet', 'aria-labelledby': 'member-sheet-title' })
  const dismiss = () => {
    activeMemberStatus = undefined
    chatSheet = null
    dialog.close()
    dialog.remove()
    opener.focus()
  }
  chatSheet = { view: state.view, dismiss, close: dismiss }
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss() })
  dialog.addEventListener('click', event => { if (event.target === dialog) dismiss() })
  const hostStatus = el('p', { text: memberHostText(member) })
  activeMemberStatus = { node: hostStatus, member }
  dialog.append(
    el('header', { class: 'ticket-sheet-header' }, el('div', { class: 'row-between' },
      el('h2', { id: 'member-sheet-title', text: member.name }), button('关闭', dismiss))),
    el('div', { class: 'ticket-sheet-body' },
      hostStatus,
      el('p', { text: `智能体：${member.id}` }),
      button('查看该成员的记忆星系', () => {
        dismiss()
        memoryMember = member
        memoryLayer = 'all'
        memoryMode = 'galaxy'
        agentsSegment = 'memory'
        render()
        rootNode().querySelector<HTMLElement>('.segments [aria-pressed="true"]')?.focus({ preventScroll: true })
        void loadMemory()
      }, { class: 'primary block' })),
  )
  document.body.append(dialog)
  dialog.showModal()
}

let agentsSegment: 'members' | 'memory' = 'members'
let hubUnavailable = false
let sessionEventRead = 0
let officeMode = true
let office: Office | undefined
let officeSelection: { key: string; refresh: (p: Employee) => void } | undefined
function showingOffice() { return officeMode && state.view === 'sessions' && sessionCategory === 'single' }
let sessionQuery = ''
let sessionLimit = SESSION_PAGE_SIZE
let sessionAgentFilter = ''
let roster: RosterEntry[] = []
let boardTasks: Ticket[] = []
let boardRevisions: Record<string, number> = {}
let boardReceipts: BoardReceipt[] = []
let boardPoll: ReturnType<typeof setTimeout> | undefined
let boardLoad = 0
let memoryPoll: ReturnType<typeof setTimeout> | undefined
let memoryLoad = 0
let memoryEntries: GalaxyNode[] = []
let memoryMember: RosterEntry | null = null
let memoryLayer: 'all' | GalaxyNode['layer'] = 'all'
let memoryMode: 'galaxy' | 'list' = 'galaxy'
let selectedMemory = ''
const galaxyCamera = initialGalaxyCamera()
let disposeGalaxy: (() => void) | undefined
let groupKey = ''
let groupsParent: 'home' | 'sessions' = 'home'

let sessionCategory: SessionCategory = 'single'
let chatSheet: { view: View; close: () => void; dismiss: () => void } | null = null

function openGroups(from: typeof groupsParent): void {
  showSessionCategory('group', from)
}

function returnToGroups(): void {
  if (state.view !== 'groupRoom' && state.view !== 'groupNew') return
  showSessionCategory(groupBackCategory(state.view, sessionCategory))
}

function setSessionCenterRoute(category: SessionCategory): void {
  const route = sessionCenterRoute(category)
  sessionCategory = route.category
  state.view = route.view
}

function showSessionCategory(category: SessionCategory, from = groupsParent): void {
  groupsParent = from
  setSessionCenterRoute(category)
  render()
  if (category === 'single' && !state.deviceId) {
    openDefaultDeviceScope()
  } else if (category === 'group') {
    void loadRooms()
    if (!boardLoaded) void loadBoard(true)
  }
  else if (category === 'ticketRoom') void loadBoard()
}

function chatSegments<T extends string>(label: string, choices: ReadonlyArray<readonly [T, string]>, selected: T,
  select: (value: T) => void, disabled = false): HTMLElement {
  return el('div', { class: 'chat-segments', role: 'group', 'aria-label': label }, ...choices.map(([value, text]) =>
    button(text, () => select(value), { type: 'button', 'aria-pressed': value === selected, disabled })))
}

function chatCenterHeader(subtitle: string | HTMLElement): Child[] {
  const add = button('', openChatSheet, { class: 'primary ticket-add chat-add', 'aria-label': '新建会话', 'aria-haspopup': 'dialog' })
  add.append(tabIcon('plus'))
  return [topbar('智能体', subtitle, [
    ...(sessionCategory === 'single' ? [button('总部', () => {
      officeMode = true
      render()
      window.scrollTo(0, 0)
    }, { class: 'office-return', 'aria-label': '返回 Agent 总部' })] : []), chatIconButton('refresh', '刷新', () => {
    if (sessionCategory === 'group') { void loadRooms(true); return }
    if (sessionCategory === 'ticketRoom') { void loadBoard(); return }
    void (async () => {
      await refreshDevices()
      if (state.deviceId === ALL_DEVICES_ID) await openAllDevices()
      else {
        const dev = state.devices.find(d => d.id === state.deviceId)
        if (dev) await openDevice(dev)
      }
    })()
  }, { class: 'nav-action' }), add]),
    chatSegments('会话类型', [['single', '单聊'], ['group', '群聊'], ['ticketRoom', '工单群']], sessionCategory, category => {
      if (category === sessionCategory) return
      showSessionCategory(category)
      rootNode().querySelector<HTMLElement>('.chat-segments [aria-pressed="true"]')?.focus()
    })]
}

// Ambiguous receipts can be retried with the same key even after reopening the Sheet.
const unconfirmedCreates = new WeakMap<MarshalApi, Map<string, string>>()

function openChatSheet(): void {
  let sheetKind: 'agent' | 'group' | 'single' = sessionCategory === 'group' ? 'group' : 'agent'
  let wizard = initialWizardState('single')
  let agentDraft = { deviceId: state.devices.find(d => !d.stale && d.agents.includes('dsh'))?.id ?? '', name: '', brief: '', model: '' }
  let attempt = { key: '', busy: false }
  let notice = ''
  const dialog = el('dialog', { class: 'ticket-sheet chat-sheet', 'aria-labelledby': 'chat-sheet-title' })
  const dismiss = () => {
    chatSheet = null
    dialog.close()
    dialog.remove()
    rootNode().querySelector<HTMLElement>('.chat-add')?.focus()
  }
  const close = () => { if (canCloseCreateSheet(attempt)) dismiss() }
  chatSheet = { view: state.view, close, dismiss }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  dialog.addEventListener('click', event => { if (event.target === dialog) close() })

  async function createNewAgent(): Promise<void> {
    const api = state.api
    if (!api || attempt.busy) return
    const name = agentDraft.name.trim()
    if (!agentDraft.deviceId) { notice = '请选择一台支持 DSH 的在线主机。'; draw(); return }
    if (!name) { notice = '请填写智能体名称。'; draw(); return }
    attempt = { key: newIdempotencyKey(), busy: true }
    notice = ''
    draw()
    const result = await api.command('create', { deviceId: agentDraft.deviceId, agent: 'dsh', sessionId: null }, {
      createAgent: {
        name,
        ...(agentDraft.brief.trim() ? { brief: agentDraft.brief.trim() } : {}),
        ...(agentDraft.model.trim() ? { model: agentDraft.model.trim() } : {}),
      },
    }, attempt.key)
    attempt = { key: '', busy: false }
    if (!dialog.open) return
    if (!result.ok) { notice = result.message; draw(); return }
    const receipt = result.data.result as { sessionId?: unknown } | undefined
    const sessionId = typeof receipt?.sessionId === 'string' ? receipt.sessionId : ''
    close()
    await refreshDevices()
    if (sessionId) {
      sessionCategory = 'single'
      void openSession(agentDraft.deviceId, { deviceId: agentDraft.deviceId, agent: 'dsh', sessionId, running: false, updatedAt: Date.now(), title: name })
    } else {
      toast('已创建智能体：' + name)
    }
  }

  function draw(focus?: string): void {
    const busy = attempt.busy
    const modes = chatSegments('新建类型', [['agent', '新建智能体'], ['group', '多智能体群聊'], ['single', '工作区会话']], sheetKind, nextKind => {
      if (nextKind === sheetKind) return
      sheetKind = nextKind
      wizard = initialWizardState(nextKind === 'group' ? 'group' : 'single')
      notice = ''
      draw('.chat-segments [aria-pressed="true"]')
    }, busy)
    const body = el('div', { class: 'ticket-sheet-body' }, modes)
    if (sheetKind === 'agent') {
      const dshHosts = state.devices.filter(d => !d.stale && d.agents.includes('dsh'))
      if (!agentDraft.deviceId && dshHosts[0]) agentDraft.deviceId = dshHosts[0].id
      const hostSel = el('select', { 'aria-label': '所属主机', disabled: busy, onChange: () => { agentDraft.deviceId = hostSel.value } },
        ...dshHosts.map(d => optionNode(d.id, d.name))) as HTMLSelectElement
      hostSel.value = agentDraft.deviceId
      const nameInput = el('input', { type: 'text', placeholder: '智能体名称，如设计顾问', value: agentDraft.name, maxlength: 80, disabled: busy,
        onInput: () => { agentDraft.name = nameInput.value } }) as HTMLInputElement
      const briefInput = el('textarea', { rows: 2, placeholder: '描述它的职责和工作方式', value: agentDraft.brief, maxlength: 2000, disabled: busy,
        onInput: () => { agentDraft.brief = briefInput.value } }) as HTMLTextAreaElement
      const modelInput = el('input', { type: 'text', placeholder: '使用默认模型', value: agentDraft.model, maxlength: 160, disabled: busy,
        onInput: () => { agentDraft.model = modelInput.value } }) as HTMLInputElement
      body.append(
        dshHosts.length === 0
          ? el('p', { class: 'empty', text: '当前暂无在线的 DSH 主机可创建智能体。' })
          : el('div', { class: 'ticket-field' },
              el('label', { text: '运行主机' }), hostSel,
              el('label', { text: '智能体名称' }), nameInput,
              el('label', { text: '人设与职责说明' }), briefInput,
              el('label', { text: '指定模型（可选）' }), modelInput,
              button(busy ? '正在创建…' : '创建并进入单聊', () => { void createNewAgent() }, { class: 'primary block', disabled: busy }),
            ),
      )
    } else if (sheetKind === 'group' || wizard.mode === 'group') {
      const ready = !!phoneApi()
      body.append(button(ready ? '继续选择群成员' : '去设置登录或配对', () => {
        close()
        if (ready) {
          groupsParent = 'sessions'
          openGroupNew()
        } else { state.view = 'settings'; render() }
      }, { class: 'primary block' }))
    } else {
      const { step, deviceId, engineOrAgentId } = wizard
      const hosts = state.devices.filter(device => !device.stale)
      const host = hosts.find(device => device.id === deviceId)
      const title = step === 'host' ? '1. 选择运行主机' : step === 'agent' ? '2. 选择可用引擎或智能体' : '3. 工作目录（可选）'
      const field = el('div', { class: 'ticket-field' }, el('h3', { id: 'chat-wizard-step', tabindex: '-1', text: title }))
      const stepTo = (next: WizardStep) => {
        wizard = moveWizardStep(wizard, next)
        notice = ''
        draw('#chat-wizard-step')
      }
      if (step !== 'host') field.append(el('p', { class: 'notice', text: [host?.name,
        step === 'cwd' ? agentLabel(engineOrAgentId) : ''].filter(Boolean).join(' · ') }))
      if (step !== 'cwd') {
        const choices = step === 'host' ? hosts.map(device => [device.id, device.name] as const)
          : (host?.agents ?? []).map(agent => [agent, agentLabel(agent)] as const)
        if (!choices.length) field.append(el('p', { class: 'empty', text: step === 'host' ? '暂无可用主机。' : '该主机暂无可用引擎或智能体。' }),
          button('重新读取主机', () => { void refreshDevices().then(() => { if (dialog.open) draw('#chat-wizard-step') }) }))
        for (const [id, label] of choices) field.append(button(label, () => {
          if (wizard.mode !== 'single') return
          wizard = step === 'host' ? selectWizardHost(wizard, id) : { ...wizard, engineOrAgentId: id }
          stepTo(step === 'host' ? 'agent' : 'cwd')
        }))
      } else {
        const cwd = el('input', { type: 'text', value: wizard.cwd ?? '', maxlength: 4096, placeholder: '留空使用主机默认目录',
          'aria-label': title, disabled: busy, onInput: () => {
            if (wizard.mode === 'single') wizard = { ...wizard, cwd: cwd.value }
          } })
        field.append(cwd, button(busy ? '正在创建…' : '创建会话', () => { void create() }, { class: 'primary block', disabled: busy }))
      }
      if (step !== 'host') field.append(button('上一步', () => stepTo(step === 'agent' ? 'host' : 'agent'), { disabled: busy }))
      body.append(field)
    }
    body.append(el('p', { role: 'status', text: notice }))
    dialog.replaceChildren(el('header', { class: 'ticket-sheet-header' }, el('div', { class: 'ticket-handle', 'aria-hidden': 'true' }),
      el('div', { class: 'row-between' }, el('h2', { id: 'chat-sheet-title', text: '新建会话' }), button('关闭', close, { disabled: !canCloseCreateSheet(attempt) }))), body)
    if (focus) dialog.querySelector<HTMLElement>(focus)?.focus()
  }

  async function create(): Promise<void> {
    const api = state.api
    if (!api || wizard.mode !== 'single' || attempt.busy) return
    const { deviceId, engineOrAgentId: agent, cwd } = wizard
    const error = Object.values(validateWizardState(wizard))[0]
    const host = state.devices.find(device => device.id === deviceId && !device.stale && device.agents.includes(agent))
    if (error || !host) { notice = error ?? '所选主机或引擎当前不可用，请重新选择。'; draw('#chat-wizard-step'); return }
    const signature = JSON.stringify([deviceId, agent, cwd?.trim() ?? ''])
    const keys = unconfirmedCreates.get(api) ?? new Map<string, string>()
    unconfirmedCreates.set(api, keys)
    attempt = beginCreateAttempt(keys, signature, newIdempotencyKey)
    notice = ''
    draw('#chat-wizard-step')
    const result = await api.command('create', { deviceId, agent, sessionId: null }, cwd?.trim() ? { cwd: cwd.trim() } : {}, attempt.key)
    const receipt = result.ok ? result.data.result as { sessionId?: unknown } | undefined : undefined
    const sessionId = receipt?.sessionId
    const created = typeof sessionId === 'string' && sessionId !== ''
    const definiteReject = !result.ok && result.error === 'rejected' && result.code !== 'pending-confirmation' && result.code !== 'outcome-unknown'
    attempt = finishCreateAttempt(keys, signature, attempt, created || definiteReject)
    if (!dialog.open) return
    if (state.api !== api) { dismiss(); return }
    if (!result.ok) { notice = result.message; draw('#chat-wizard-step'); return }
    close()
    if (!created) {
      toast('未收到新会话编号，请在会话列表查看。')
      void openDevice(host)
      return
    }
    sessionCategory = 'single'
    state.deviceId = deviceId
    state.sessions = []
    void openSession(deviceId, { deviceId, agent, sessionId, running: false, updatedAt: Date.now(), blank: true })
  }

  draw()
  document.body.append(dialog)
  dialog.showModal()
}

let openingAgentId = ''
const managedFoldState = new Map<string, boolean>()

async function openRosterAgentChat(member: RosterEntry, assignment = ''): Promise<void> {
  const api = state.api
  if (!api || openingAgentId) return
  if (member.directSessionId) {
    const existing = state.sessions.find(s => s.deviceId === member.deviceId && s.agent === 'dsh' && s.sessionId === member.directSessionId)
    void openSession(member.deviceId, existing ? { ...existing, title: member.name } : {
      deviceId: member.deviceId,
      agent: 'dsh',
      sessionId: member.directSessionId,
      running: member.status === 'running',
      updatedAt: Date.now(),
      title: member.name,
    }, assignment)
    return
  }
  const dev = state.devices.find(d => d.id === member.deviceId)
  if (!dev || !dev.agents.includes('dsh')) {
    const fallback = state.sessions.find(s => s.deviceId === member.deviceId && s.agent === member.id)
    if (fallback) { void openSession(member.deviceId, fallback, assignment); return }
    toast('该主机暂不支持直接唤醒此智能体会话', 'error')
    return
  }
  openingAgentId = member.id
  const generation = sessionGeneration
  render()
  const result = await api.command('create', { deviceId: member.deviceId, agent: 'dsh', sessionId: null }, {
    rosterAgentId: member.id,
  }, newIdempotencyKey())
  openingAgentId = ''
  if (api !== state.api || state.view !== 'sessions' || generation !== sessionGeneration || appLocked()) return
  if (!result.ok) { toast(result.message, 'error'); render(); return }
  const receipt = result.data.result as { sessionId?: unknown } | undefined
  const sessionId = typeof receipt?.sessionId === 'string' ? receipt.sessionId : ''
  if (!sessionId) { toast('未能唤醒智能体会话，请稍后重试', 'error'); render(); return }
  member.directSessionId = sessionId
  void openSession(member.deviceId, {
    deviceId: member.deviceId,
    agent: 'dsh',
    sessionId,
    running: false,
    updatedAt: Date.now(),
    title: member.name,
  }, assignment)
}

function managedSessionsForDevice(devId: string): { primary?: RosterEntry; specialists: RosterEntry[]; managedRows: SessionRow[]; wsMap: Record<string, string> } {
  const devRoster = roster.filter(r => r.deviceId === devId)
  const devObj = state.devices.find(d => d.id === devId)
  const dshMembers = devRoster.filter(r => r.id.includes('/') || r.isPrimary || devObj?.agents.includes('dsh'))
  const primary = dshMembers.find(r => r.isPrimary) ?? dshMembers[0]
  const specialists = devRoster.filter(r => r !== primary)
  const directIds = new Set(devRoster.map(r => r.directSessionId).filter((x): x is string => Boolean(x)))
  const excludedIds = new Set(primary?.excludedSessionIds ?? [])
  const wsMap = primary?.sessionWorkspaces ?? {}
  const managedRows = state.sessions.filter(row => {
    const rowDev = row.deviceId || (state.deviceId !== ALL_DEVICES_ID ? state.deviceId : '')
    return rowDev === devId && !directIds.has(row.sessionId) && !excludedIds.has(row.sessionId)
  })
  return { primary, specialists, managedRows, wsMap }
}

function agentRow(member: RosterEntry, device: DeviceRow, primary = false): HTMLElement {
  const busy = openingAgentId === member.id
  const running = member.status === 'running'
  const online = state.online && !device.stale && !device.syncing
  const model = member.model?.split('/').pop()
  const detail = [state.deviceId === ALL_DEVICES_ID ? device.name : '', model].filter(Boolean).join(' · ') || device.name
  const name = member.name.trim()
  return el('div', { class: 'agent-row' },
    el('button', {
      type: 'button', class: 'session', disabled: busy,
      onClick: () => { vibrate(); void openRosterAgentChat(member) },
    },
      el('span', { class: 'avatar', 'aria-hidden': 'true' },
        directoryAvatar(member) ?? (primary ? tabIcon('thought') : Array.from(name)[0]?.toUpperCase() || tabIcon('agents')),
        el('span', { class: 'presence' + (online ? ' available' : '') })),
      el('span', { class: 'copy' },
        el('strong', { text: name }),
        el('span', { class: 'agent-meta', text: busy ? '正在连接…' : detail }),
        !primary && member.brief ? el('span', { class: 'agent-brief', text: member.brief.slice(0, 60) }) : null,
      ),
      running || !online ? el('span', { class: 'state' + (running && online ? ' running' : ''),
        text: online ? '运行中' : memberConnectivity(member) }) : null,
    ),
    chatIconButton('orbit', '查看 ' + name + ' 记忆', () => {
      memoryMember = member
      memoryLayer = 'private'
      switchTab('memory')
    }, { class: 'agent-memory' }),
  )
}

function openOfficeDialog(label: string, content: (close: () => void) => HTMLElement): void {
  if (chatSheet || !showingOffice()) return
  const dialog = el('dialog', { class: 'ticket-sheet office-sheet', 'aria-label': label })
  const close = () => {
    officeSelection = undefined
    chatSheet = null
    dialog.close()
    dialog.remove()
  }
  chatSheet = { view: 'sessions', close, dismiss: close }
  dialog.addEventListener('cancel', e => { e.preventDefault(); close() })
  dialog.addEventListener('click', e => { if (e.target === dialog) close() })
  dialog.append(content(close))
  document.body.append(dialog)
  dialog.showModal()
}

function inspectEmployee(key: string) {
  const person = office?.team.find(p => p.key === key)
  if (!person || openingAgentId) return
  vibrate()
  openOfficeDialog(person.member.name, close => {
    const sheet = employeeSheet(person, close, () => {
      close()
      memoryMember = person.member
      memoryLayer = 'private'
      switchTab('memory')
    }, (row, text) => {
      const current = office?.team.find(p => p.key === key)
      const session = row && current?.sessions.find(s => sameTarget(s, row))
      if (!current || (row && !session) || (!row && current.member.directSessionId !== person.member.directSessionId)) {
        close()
        toast('会话已变化，请重新选择')
        return
      }
      if (text && (memberConnectivity(current.member) !== '在线' ||
        (session ? session.running : current.mode === 'wait' || (current.direct?.running ?? current.member.status === 'running')))) {
        sheet.refresh(current)
        return
      }
      close()
      if (session) void openSession(current.member.deviceId, session, text)
      else void openRosterAgentChat(current.member, text)
    })
    sheet.refresh(person)
    officeSelection = { key, refresh: sheet.refresh }
    return sheet.content
  })
}

async function refreshOfficeTeam() {
  if (!state.online) { toast('网络未连接，请稍后重试', 'error'); return }
  const scope = state.deviceId
  toast('正在刷新团队…')
  await refreshDevices()
  if (!showingOffice() || scope !== state.deviceId || hubUnavailable) return
  const device = state.devices.find(d => d.id === scope)
  if (device) await openDevice(device)
  else if (scope === ALL_DEVICES_ID) await openAllDevices()
  if (showingOffice() && !state.statusText && connectivity.snapshot(Date.now()).roster) toast('团队已刷新')
}

function officeMenu() {
  openOfficeDialog('总部操作', close => {
    const item = (label: string, icon: string, action: () => void) => el('button', {
      onClick: () => { close(); action() },
    }, tabIcon(icon), label)
    return el('div', { class: 'office-options' },
      item('新建会话', 'plus', openChatSheet),
      item('群聊', 'agents', () => showSessionCategory('group')),
      item('工单群', 'chat', () => showSessionCategory('ticketRoom')),
      item('刷新团队', 'refresh', refreshOfficeTeam),
      button('取消', close, { class: 'office-close' }))
  })
}

function sessionsView(): Child[] {
  if (sessionCategory !== 'single') return groupsView()
  const isAllDevices = state.deviceId === ALL_DEVICES_ID || !state.deviceId
  const device = isAllDevices ? undefined : state.devices.find(entry => entry.id === state.deviceId)
  const host = el('select', { 'aria-label': '会话列表主机', onChange: () => {
    if (host.value === ALL_DEVICES_ID) { void openAllDevices(); return }
    const selected = state.devices.find(entry => entry.id === host.value)
    if (selected) void openDevice(selected)
  } },
  optionNode(ALL_DEVICES_ID, `全部主机（${state.devices.length} 台）`),
  ...state.devices.map(entry => optionNode(entry.id, entry.name))) as HTMLSelectElement
  host.value = isAllDevices ? ALL_DEVICES_ID : (device?.id ?? ALL_DEVICES_ID)

  const visibleDevices = isAllDevices ? state.devices : (device ? [device] : [])
  const subtitle = isAllDevices ? `全部主机（${state.devices.length} 台）` : (device?.name ?? '暂无运行主机')
  const scope = state.devices.length > 1
    ? el('label', { class: 'host-picker' }, el('span', { text: subtitle }), tabIcon('down'), host)
    : subtitle
  if (showingOffice()) {
    if (!office) window.scrollTo(0, 0)
    office ??= new Office({
      icon: tabIcon, menu: officeMenu, employee: inspectEmployee,
      nodes: () => switchTab('home'), refresh: refreshOfficeTeam,
      list: () => { officeMode = false; render(); window.scrollTo(0, 0) },
      board: () => switchTab('board'),
      ticket: ticket => {
        switchTab('board')
        openTicket(ticket, rootNode().querySelector<HTMLElement>('.tab-item.active')!)
      },
    })
    const team = officeTeam(visibleDevices.map(device => ({ device, ...managedSessionsForDevice(device.id) })),
      state.sessions, memberConnectivity, target => pendingInputs.cards(target))
    const children = office.view(team, scope, boardTasks.filter(t => isAllDevices || t.deviceId === device?.id),
      state.statusText, visibleDevices.length > 0)
    if (officeSelection) {
      const current = team.find(p => p.key === officeSelection?.key)
      if (!current) chatSheet?.dismiss()
      else officeSelection.refresh(current)
    }
    return children
  }

  const updateQuery = (event: Event) => {
    const value = (event.target as HTMLInputElement).value
    if ((event as InputEvent).isComposing || sessionQuery === value) return
    sessionQuery = value
    sessionLimit = SESSION_PAGE_SIZE
    render()
  }
  const search = el('input', {
    type: 'search', placeholder: '搜索智能体或会话', 'aria-label': '搜索智能体或会话', value: sessionQuery,
    onInput: updateQuery,
  }) as HTMLInputElement
  search.addEventListener('compositionend', updateQuery)
  // Re-focus after filtering can leave the field underneath the sticky toolbar.
  search.addEventListener('focus', () => requestAnimationFrame(() => {
    if (document.activeElement === search) search.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }))

  const q = sessionQuery.trim().toLowerCase()
  const primaryCards: Child[] = []
  const specialistCards: Child[] = []

  for (const dev of visibleDevices) {
    const { primary, specialists, managedRows, wsMap } = managedSessionsForDevice(dev.id)
    const filteredManaged = managedRows.filter(row => {
      if (sessionAgentFilter && row.agent !== sessionAgentFilter) return false
      if (!q) return true
      const hay = [sessionTitle(row), row.sessionId, row.agent, dev.name, wsMap[row.sessionId] || ''].join(' ').toLowerCase()
      return hay.includes(q)
    })
    const primaryMatches = !q || Boolean(primary && [primary.name, primary.brief || '', primary.model || '', dev.name].join(' ').toLowerCase().includes(q)) || filteredManaged.length > 0
    if (primaryMatches && (primary || filteredManaged.length > 0)) {
      const runningCount = managedRows.filter(r => r.running).length
      const defaultExpanded = managedRows.length <= 5 || !primary
      const fold = q ? 'search:' + dev.id : dev.id
      const expanded = managedFoldState.get(fold) ?? (q !== '' || defaultExpanded)
      const shownManaged = filteredManaged.slice(0, sessionLimit)
      primaryCards.push(el('section', { class: 'agent-group roster-list', 'aria-label': `驻机主智能体 · ${dev.name}` },
        primary ? agentRow(primary, dev, true) : el('h3', { class: 'agent-title', text: dev.name }),
        managedRows.length > 0
          ? el('div', { class: 'workspace-list' },
              el('button', { type: 'button', class: 'workspace-toggle', 'aria-expanded': String(expanded),
                onClick: () => { managedFoldState.set(fold, !expanded); render() } },
                tabIcon('folder'), el('span', { text: '工作区会话' }),
                el('span', { class: 'workspace-count', text: (runningCount && !q ? runningCount + ' 运行中 · ' : '') + filteredManaged.length }),
                tabIcon('down')),
              expanded ? el('div', { class: 'workspace-sessions' },
                ...shownManaged.map(row => {
                  const wsTitle = wsMap[row.sessionId]
                  const metaParts = [wsTitle || agentLabel(row.agent)]
                  if (wsTitle) metaParts.push(agentLabel(row.agent))
                  metaParts.push(formatTime(row.updatedAt))
                  return el('button', {
                    class: 'session',
                    onClick: () => { vibrate(); void openSession(dev.id, row) },
                  },
                    el('span', { class: 'dot' + (row.running ? ' online' : '') }),
                    el('span', { class: 'copy' },
                      el('strong', { text: sessionTitle(row) }),
                      el('span', { text: metaParts.join(' · ') }),
                    ),
                    row.running ? el('span', { class: 'state running', text: '运行中' }) : null,
                    el('span', { class: 'chevron', 'aria-hidden': 'true' }),
                  )
                }),
                filteredManaged.length > shownManaged.length
                  ? button(`加载更多会话（剩余 ${filteredManaged.length - shownManaged.length} 个）`, () => { sessionLimit += SESSION_PAGE_STEP; render() }, { class: 'block' })
                  : null,
              ) : null,
            )
          : null,
      ))
    }

    for (const sp of specialists) {
      if (q && ![sp.name, sp.brief || '', sp.model || '', dev.name].join(' ').toLowerCase().includes(q)) continue
      specialistCards.push(agentRow(sp, dev))
    }
  }

  return [
    ...chatCenterHeader(scope),
    el('label', { class: 'agent-search' }, tabIcon('search'), search),
    primaryCards.length ? el('h2', { class: 'list-caption', text: '主智能体' }) : null,
    ...primaryCards,
    specialistCards.length ? el('h2', { class: 'list-caption', text: '专职智能体 · ' + specialistCards.length }) : null,
    specialistCards.length ? el('section', { class: 'agent-group roster-list', 'aria-label': '专职智能体' }, ...specialistCards) : null,
    !primaryCards.length && !specialistCards.length
      ? el('div', { class: 'directory-empty', role: 'status' }, tabIcon(q ? 'search' : 'agents'),
        el('p', { text: state.statusText || (q ? '没有匹配的智能体或会话' : '等待主机同步会话…') }))
      : null,
  ]
}

function chatIconButton(icon: string, label: string, action: () => void, props: Parameters<typeof button>[2] = {}): HTMLButtonElement {
  const node = button('', action, { type: 'button', 'aria-label': label, ...props })
  node.append(tabIcon(icon))
  return node
}

async function copyReply(text: string, label = '已复制回复'): Promise<void> {
  try {
    await copyText(text)
    toast(label)
  } catch {
    toast('无法访问剪贴板，可长按内容手动复制', 'error')
  }
}

const markdownOptions = {
  onOpenLink: (url: string) => { void openExternal(url) },
  onCopyCode: (code: string) => { void copyReply(code, '已复制代码') },
  onOpenArtifact: (ref: MarkdownArtifactRef) => {
    const match = collectSessionArtifacts(state.messages).find((item) => item.path === ref.path)
    openArtifactViewer(match ? { ...match, startLine: ref.startLine ?? match.startLine, endLine: ref.endLine ?? match.endLine } : {
      path: ref.path,
      name: parseArtifactTarget(ref.path).name || ref.label,
      kind: ref.kind,
      action: 'ref',
      ...(ref.startLine !== undefined ? { startLine: ref.startLine, endLine: ref.endLine } : {}),
    })
  },
  onOpenImage: (url: string, alt: string) => { openExternalImageViewer(url, alt) },
}

function markdownBodyNode(text: string): HTMLElement {
  const node = el('div', { class: 'msg-body md-body' })
  node.append(renderMarkdown(text, markdownOptions))
  return node
}

function renderDiffView(lines: readonly DiffLine[]): HTMLElement {
  return el('div', { class: 'diff-view' }, ...lines.map((line) => el('div', { class: 'diff-line ' + line.type },
    el('span', { class: 'sign', text: line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ' }),
    el('span', { text: line.text }),
  )))
}

function renderCodeLines(text: string, startLine?: number, endLine?: number): { node: HTMLElement; firstHighlight: HTMLElement | null } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let firstHighlight: HTMLElement | null = null
  const rows = lines.map((line, idx) => {
    const ln = idx + 1
    const hl = startLine !== undefined && ln >= startLine && ln <= (endLine ?? startLine)
    const row = el('div', { class: 'code-line' + (hl ? ' hl' : '') },
      el('span', { class: 'ln', text: String(ln) }),
      el('span', { text: line }),
    )
    if (hl && !firstHighlight) firstHighlight = row
    return row
  })
  return { node: el('div', { class: 'code-lines' }, ...rows), firstHighlight }
}

function actionLabel(action: ToolArtifactItem['action']): string {
  switch (action) {
    case 'edit': return '修改'
    case 'write': return '写入'
    case 'present': return '交付'
    case 'read': return '读取'
    default: return '引用'
  }
}

function toolArtifactCardNode(item: ToolArtifactItem): HTMLElement {
  const stats = item.added !== undefined || item.removed !== undefined
    ? el('span', { class: 'diff-stats' },
      item.added ? el('span', { class: 'diff-stat-add', text: '+' + item.added }) : null,
      item.removed ? el('span', { class: 'diff-stat-del', text: '-' + item.removed }) : null,
    )
    : null
  const head = el('div', { class: 'tool-artifact-head' },
    el('span', { class: 'chip on', text: item.kind === 'image' || item.kind === 'video' ? artifactKindLabel(item.kind) : actionLabel(item.action) }),
    el('span', { class: 'name', text: item.name }),
    stats,
    button(item.kind === 'image' || item.kind === 'video' ? '预览' : '查看', () => openArtifactViewer(item), {
      type: 'button', class: 'tool-artifact-open',
    }),
  )
  const preview = item.diffLines && item.diffLines.length > 0
    ? renderDiffView(item.diffLines.slice(0, 18))
    : null
  return el('div', { class: 'tool-artifact-card' }, head, preview)
}

function openExternalImageViewer(url: string, alt: string): void {
  const dialog = el('dialog', { class: 'artifact-viewer', 'aria-label': alt || '图片预览' })
  const close = () => { dialog.close(); dialog.remove() }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close() })
  let zoomed = false
  const img = el('img', { src: url, alt: alt || '图片' }) as HTMLImageElement
  img.addEventListener('click', () => { zoomed = !zoomed; img.classList.toggle('zoomed', zoomed) })
  dialog.append(
    el('header', { class: 'artifact-viewer-head' },
      el('div', { class: 'artifact-viewer-title' },
        el('strong', { text: alt || '图片预览' }),
        el('span', { text: '轻点图片可切换放大' }),
      ),
      button('关闭', close, { type: 'button', class: 'ghost' }),
    ),
    el('div', { class: 'artifact-viewer-body' }, el('div', { class: 'artifact-image-stage' }, img)),
  )
  document.body.append(dialog)
  dialog.showModal()
}

function openArtifactViewer(item: ToolArtifactItem): void {
  const api = state.api
  const session = state.session
  const dialog = el('dialog', { class: 'artifact-viewer' + (item.kind === 'text' ? ' document-preview' : ''), 'aria-label': item.name })
  let aborted = false
  let objectUrl: string | null = null
  const close = () => {
    aborted = true
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null }
    dialog.close()
    dialog.remove()
  }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close() })
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close() })

  const hasLocalDiff = Boolean((item.diffLines && item.diffLines.length > 0) || item.content !== undefined)
  let mode: 'diff' | 'full' | 'markdown' = hasLocalDiff && item.kind === 'text' ? 'diff' : 'full'
  let remoteState: 'idle' | 'loading' | 'ready' | 'error' = 'idle'
  let remoteError = ''
  let loadedBytes = 0
  let totalBytes = 0
  let remoteData: {
    name: string; mime: string; kind: string; size: number; text?: string; blob?: Blob; truncated?: boolean
  } | null = null

  const subtitle = el('span', { text: item.path })
  const body = el('div', { class: 'artifact-viewer-body' })
  const copyBtn = button('复制', () => {
    const text = mode === 'diff'
      ? item.content ?? item.diffLines?.map((l) => (l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' ') + l.text).join('\n')
      : remoteData?.text
    void copyReply(text ?? item.path, text === undefined ? '已复制路径' : '已复制内容')
  }, { type: 'button', class: 'icon-button' })

  dialog.append(
    el('header', { class: 'artifact-viewer-head' },
      el('div', { class: 'artifact-viewer-title' },
        el('strong', { text: item.name }),
        subtitle,
      ),
      copyBtn,
      button('关闭', close, { type: 'button', class: 'ghost' }),
    ),
    body,
  )
  document.body.append(dialog)
  dialog.showModal()

  const isMarkdownFile = /\.(?:md|mdx)$/i.test(item.name)

  function draw(): void {
    const nodes: Child[] = []
    const tabs: Array<[typeof mode, string]> = []
    copyBtn.textContent = mode === 'diff' || remoteData?.text !== undefined ? '复制' : '复制路径'
    if (hasLocalDiff) tabs.push(['diff', item.action === 'write' ? '本次写入' : '变更 Diff'])
    if (isMarkdownFile && remoteData?.text) tabs.push(['markdown', '渲染视图'])
    tabs.push(['full', item.kind === 'image' || item.kind === 'video' || item.kind === 'audio' ? artifactKindLabel(item.kind) + '预览' : '完整文件'])

    if (tabs.length > 1) {
      nodes.push(chatSegments('预览模式', tabs, mode, (next) => {
        mode = next
        if (next === 'full' && remoteState === 'idle') void fetchRemote()
        draw()
      }))
    }

    if (mode === 'diff' && hasLocalDiff) {
      if (item.diffLines && item.diffLines.length > 0) {
        nodes.push(el('p', { class: 'notice', text: `变更：+${item.added ?? 0} / -${item.removed ?? 0} 行` }))
        nodes.push(renderDiffView(item.diffLines))
      } else if (item.content !== undefined) {
        nodes.push(el('p', { class: 'notice', text: `本次写入（${item.content.split('\n').length} 行）` }))
        nodes.push(renderCodeLines(item.content, item.startLine, item.endLine).node)
      }
      body.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null))
      return
    }

    if (remoteState === 'loading') {
      const pct = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0
      const progressText = totalBytes > 0
        ? `正在从电脑拉取 ${item.name}（${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)} · ${pct}%）…`
        : `正在从电脑拉取 ${item.name}…`
      nodes.push(el('div', { class: 'card' },
        el('p', { class: 'empty', text: progressText }),
        totalBytes > 0 ? el('div', { class: 'artifact-progress' }, el('span', { style: `width: ${pct}%` })) : null,
      ))
      body.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null))
      return
    }

    if (remoteState === 'error') {
      nodes.push(el('div', { class: 'card' },
        el('p', { class: 'banner error', text: remoteError || '无法读取该文件。' }),
        button('重试拉取', () => { void fetchRemote() }, { type: 'button', class: 'block' }),
      ))
      body.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null))
      return
    }

    if (remoteData) {
      subtitle.textContent = `${formatBytes(remoteData.size)} · ${item.path}`
      if (mode === 'markdown' && remoteData.text !== undefined) {
        nodes.push(el('div', { class: 'card' }, markdownBodyNode(remoteData.text)))
      } else if (remoteData.text !== undefined) {
        if (remoteData.truncated) {
          nodes.push(el('p', { class: 'banner warn', text: `文件较大（${formatBytes(remoteData.size)}），已加载前 1.5 MB 供预览。` }))
        }
        const rendered = renderCodeLines(remoteData.text, item.startLine, item.endLine)
        nodes.push(rendered.node)
        body.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null))
        rendered.firstHighlight?.scrollIntoView({ block: 'center' })
        return
      } else if (remoteData.blob) {
        if (!objectUrl) objectUrl = URL.createObjectURL(remoteData.blob)
        if (remoteData.kind === 'image') {
          let zoomed = false
          const img = el('img', { src: objectUrl, alt: remoteData.name }) as HTMLImageElement
          img.addEventListener('click', () => { zoomed = !zoomed; img.classList.toggle('zoomed', zoomed) })
          nodes.push(el('p', { class: 'notice', text: '轻点图片可切换 2× 放大并拖动查看细节' }))
          nodes.push(el('div', { class: 'artifact-image-stage' }, img))
        } else if (remoteData.kind === 'video') {
          const video = document.createElement('video')
          video.className = 'artifact-video'
          video.src = objectUrl
          video.controls = true
          video.playsInline = true
          video.preload = 'metadata'
          nodes.push(video)
        } else if (remoteData.kind === 'audio') {
          const audio = document.createElement('audio')
          audio.className = 'artifact-audio'
          audio.src = objectUrl
          audio.controls = true
          nodes.push(audio)
        } else if (remoteData.kind === 'pdf') {
          const frame = document.createElement('iframe')
          frame.src = objectUrl
          frame.title = remoteData.name
          frame.style.width = '100%'
          frame.style.height = '72dvh'
          frame.style.border = '0'
          frame.style.borderRadius = '12px'
          nodes.push(frame)
        } else {
          nodes.push(el('div', { class: 'card' },
            el('p', { class: 'empty', text: `二进制文件（${remoteData.mime}，${formatBytes(remoteData.size)}），手机端不支持直接渲染。` }),
          ))
        }
      }
    }
    body.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null))
  }

  async function fetchRemote(): Promise<void> {
    if (!api || !session) {
      remoteState = 'error'
      remoteError = '当前未连接到会话主机。'
      draw()
      return
    }
    remoteState = 'loading'
    remoteError = ''
    loadedBytes = 0
    totalBytes = 0
    draw()
    const res = await api.downloadArtifact(targetOf(session), item.path, {
      onProgress: (loaded, total) => {
        if (aborted) return
        loadedBytes = loaded
        totalBytes = total
        draw()
      },
      isAborted: () => aborted,
    })
    if (aborted) return
    if (!res.ok) {
      remoteState = 'error'
      remoteError = res.message
      draw()
      return
    }
    remoteData = res.data
    remoteState = 'ready'
    if (isMarkdownFile && res.data.text !== undefined && mode === 'full') mode = 'markdown'
    draw()
  }

  draw()
  if (mode === 'full') void fetchRemote()
}

function openSessionArtifactsSheet(): void {
  const items = collectSessionArtifacts(state.messages)
  const dialog = el('dialog', { class: 'ticket-sheet composer-sheet', 'aria-labelledby': 'session-artifacts-title' })
  const close = () => { dialog.close(); dialog.remove() }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close() })
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close() })
  const rows = items.map((item) => {
    const meta = [
      item.kind === 'image' || item.kind === 'video' ? artifactKindLabel(item.kind) : actionLabel(item.action),
      item.added !== undefined ? `+${item.added} -${item.removed ?? 0}` : '',
      item.description ?? '',
      item.path,
    ].filter(Boolean).join(' · ')
    return el('button', {
      type: 'button', class: 'session',
      onClick: () => { close(); openArtifactViewer(item) },
    },
    el('span', { class: 'dot' + (item.action === 'edit' || item.action === 'write' ? ' online' : '') }),
    el('span', { class: 'copy' },
      el('strong', { text: item.name }),
      el('span', { text: meta }),
    ),
    el('span', { class: 'chevron', 'aria-hidden': 'true' }),
    )
  })
  dialog.append(el('div', {},
    el('div', { class: 'ticket-sheet-header row-between' },
      el('h2', { id: 'session-artifacts-title', text: `文件与媒体（${items.length}）` }),
      button('关闭', close, { type: 'button', class: 'ghost' }),
    ),
    el('div', { class: 'ticket-sheet-body' },
      ...(rows.length > 0 ? rows : [el('p', { class: 'empty', text: '当前已加载的对话记录中暂无修改文件或媒体。' })]),
    ),
  ))
  document.body.append(dialog)
  dialog.showModal()
}

function conversationRows(messages: Message[]): HTMLElement[] {
  const rows: HTMLElement[] = []
  let previous = 0
  for (const row of groupConversationSteps(messages)) {
    if (Array.isArray(row)) {
      const last = row[row.length - 1]
      rows.push(row.length === 1 ? messageNode(last) : stepGroupNode(row, state.running && last === messages.at(-1)))
      previous = last.at
      continue
    }
    const message = row
    if (message.role === 'user' && message.at - previous >= 5 * 60_000) {
      const date = new Date(message.at)
      if (Number.isFinite(date.getTime())) {
        const today = date.toDateString() === new Date().toDateString()
        const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
        const day = today ? '今天' : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
        rows.push(el('time', { class: 'message-time', datetime: date.toISOString(), text: day + ' ' + time }))
      }
    }
    rows.push(messageNode(message))
    previous = message.at
  }
  return rows
}

function messageDisclosure(keys: string[], icon: string, label: string, panel: HTMLElement, populate?: () => HTMLElement[]) {
  const toggle = button('', () => {
    const transcript = toggle.closest<HTMLElement>('.transcript')
    const top = toggle.getBoundingClientRect().top
    const expand = panel.hidden
    for (const key of keys) {
      if (expand) expandedMessages.add(key)
      else expandedMessages.delete(key)
    }
    update(expand)
    if (transcript) {
      // Keep the tapped header in view even when collapsing a long, scrolled group.
      transcript.scrollTop += toggle.getBoundingClientRect().top - top
      historyScrollPositions.set(transcript, transcript.scrollTop)
    }
  }, { type: 'button', class: 'msg-disclosure' })
  toggle.append(tabIcon(icon), el('span', { class: 'step-label', text: label }),
    el('span', { class: 'chevron', 'aria-hidden': 'true' }))
  function update(expanded: boolean) {
    toggle.setAttribute('aria-expanded', String(expanded))
    panel.hidden = !expanded
    if (populate) panel.replaceChildren(...(expanded ? populate() : []))
  }
  // Splitting a group on failure must not open the individual logs.
  update(populate ? keys.some(key => expandedMessages.has(key)) : expandedMessages.has(keys[0]))
  return toggle
}

function stepGroupNode(steps: Message[], running: boolean): HTMLElement {
  // A history prepend can change the first step, while a live event changes the last.
  const keys = steps.map(step => 'steps:' + transcriptMessageKey(step))
  const panel = el('div', { class: 'step-list' })
  const toggle = messageDisclosure(keys, 'list', stepSummary(steps, running), panel,
    () => steps.map(step => messageNode(step, true)))
  return el('div', { class: 'msg-steps', 'data-msg': keys[0] }, toggle, panel)
}

function messageNode(message: Message, nested = false): HTMLElement {
  const key = transcriptMessageKey(message)
  const cls = 'msg msg-' + message.role + (message.failed ? ' failed' : '') + (message.open ? ' streaming' : '')
  const body = message.role === 'assistant'
    ? markdownBodyNode(message.text)
    : el('div', { class: 'msg-body', text: message.text })
  if (message.role === 'reason' || message.role === 'tool') {
    const isReason = message.role === 'reason'
    const label = isReason ? formatThoughtSummary(message).replace(/ ›$/, '') : message.toolTitle ?? '工具调用'
    const artifactCards = message.artifacts?.length
      ? el('div', { class: 'tool-artifact-list' }, ...message.artifacts.map(toolArtifactCardNode))
      : null
    const panel = !nested && artifactCards ? el('div', {}, artifactCards, body) : body
    // Keep an open single step visible if more steps arrive while it is being read.
    const keys = nested ? [key] : [key, 'steps:' + key]
    const toggle = messageDisclosure(keys, isReason ? 'thought' : 'terminal',
      message.toolIssue ? message.toolIssue + ' · ' + label : label, panel)
    if (message.toolIssue) toggle.classList.add('step-issue')
    return el('div', { class: cls, 'data-msg': key }, toggle, nested ? artifactCards : null, panel)
  }
  const role = message.role === 'assistant' ? agentLabel(state.session?.agent ?? '') : message.role === 'user' ? '我' : '系统'
  return el('div', { class: cls, 'data-msg': key },
    el('div', { class: 'msg-role', text: role }), body,
    message.role === 'assistant' && !message.open ? chatIconButton('copy', '复制回复', () => { void copyReply(message.text) }, { class: 'msg-copy' }) : null,
    message.failed ? button('重试', () => {
      if (state.busy || state.uploading) return
      draft = message.text
      state.messages = state.messages.filter(entry => entry !== message)
      void sendPrompt(message.retryKey)
    }, { class: 'danger' }) : null,
  )
}

function cardNode(card: InputCard): HTMLElement {
  if (card.approval) {
    return el('div', { class: 'card ask' },
      el('h2', { text: '审批：' + card.approval.action }),
      ...(card.approval.detail ? [el('p', { class: 'tool', text: card.approval.detail })] : []),
      el('div', { class: 'choices' },
        ...card.approval.decisions.filter(decisionIsSafe).map((decision) => button(decision.label, () => {
          void answerCard(card, [{ id: decision.id, selectedOptionIds: [] }])
        })),
        can(state.capability, 'cancel')
          ? button('忽略此请求', () => { void cancelCard(card) }, { class: 'ghost' })
          : null,
      ),
    )
  }
  const selections = new Map<string, Set<string>>()
  const questionNodes = (card.questions ?? []).map((question) => {
    const optionButtons = (question.options ?? []).map((option) => {
      const node = button(option.label, () => {
        const picked = new Set(question.multi ? (selections.get(question.id) ?? []) : [])
        if (question.multi && picked.has(option.id)) picked.delete(option.id)
        else picked.add(option.id)
        selections.set(question.id, picked)
        for (const entry of optionButtons) {
          const id = entry.dataset.optionId ?? ''
          entry.classList.toggle('picked', picked.has(id))
          entry.setAttribute('aria-pressed', String(picked.has(id)))
        }
      }, { class: 'choice', 'aria-pressed': 'false' })
      node.dataset.optionId = option.id
      return node
    })
    return el('div', { class: 'question' },
      el('p', { text: question.prompt ?? '请选择' }),
      el('div', { class: 'choices' }, ...optionButtons),
    )
  })
  const freeText = el('textarea', { rows: 2, placeholder: '也可以直接输入回答' }) as HTMLTextAreaElement
  return el('div', { class: 'card ask' },
    el('h2', { text: card.title ?? '需要你回答' }),
    ...questionNodes,
    freeText,
    el('div', { class: 'choices' },
      button('提交', () => {
        const text = freeText.value.trim()
        const answers = (card.questions ?? []).map((question) => ({
          id: question.id,
          selectedOptionIds: Array.from(selections.get(question.id) ?? []),
          ...(text ? { text } : {}),
        }))
        if (answers.length === 0 && text) answers.push({ id: card.requestId, selectedOptionIds: [], text })
        void answerCard(card, answers)
      }, { class: 'primary' }),
      can(state.capability, 'cancel')
        ? button('忽略此请求', () => { void cancelCard(card) }, { class: 'ghost' })
        : null,
    ),
  )
}

function sessionStatChips(): Child[] {
  const counts = state.session?.counts ?? {}
  const rows: Array<[string, number | undefined]> = [
    ['输入', counts.inputTokens],
    ['输出', counts.outputTokens],
    ['缓存读', counts.cacheReadTokens],
  ]
  const chips = rows
    .filter(([, value]) => typeof value === 'number' && value > 0)
    .map(([label, value]) => el('span', { class: 'chip', text: label + ' ' + formatTokens(value) }))
  return chips.length > 0 ? [el('div', { class: 'stat-row' }, ...chips)] : []
}

function optionNode(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option')
  node.value = value
  node.textContent = label
  return node
}

function statRow(label: string, value: number | undefined): HTMLElement | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return el('div', { class: 'row-between' },
    el('div', { class: 'label' }, el('strong', { text: label }), el('span', { text: String(value) })),
    el('span', { class: 'chip', text: formatTokens(value) }),
  )
}

function openComposerSheet(title: string, trigger: string, options: (close: () => void) => Child[]): void {
  if (composerSheet) return
  const dialog = el('dialog', { class: 'ticket-sheet composer-sheet', 'aria-labelledby': 'composer-sheet-title' })
  const close = () => {
    composerSheet = null
    dialog.close()
    dialog.remove()
    rootNode().querySelector<HTMLElement>(`.${trigger}`)?.focus({ preventScroll: true })
  }
  const body = el('div', { class: 'ticket-sheet-body composer-options' }, ...options(close))
  composerSheet = { session: sessionGeneration, close }
  if (trigger === 'composer-model') {
    // 弹层挂在 document.body，页面 render 不会更新其内容。
    composerSheet.refreshModels = () => { clear(body); append(body, options(close)) }
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  dialog.addEventListener('click', event => { if (event.target === dialog) close() })
  dialog.append(el('div', {},
    el('div', { class: 'ticket-sheet-header row-between' },
      el('h2', { id: 'composer-sheet-title', text: title }), button('关闭', close, { class: 'ghost' })),
    body,
  ))
  document.body.append(dialog)
  dialog.showModal()
}

function composerOption(label: string, description: string, badge: string, action: () => void): HTMLButtonElement {
  return el('button', { type: 'button', class: 'composer-option', 'aria-pressed': badge ? true : undefined, onClick: action },
    el('span', { class: 'composer-option-copy' }, el('strong', { text: label }),
      description ? el('span', { text: description }) : null),
    badge ? el('span', { class: 'composer-current', text: badge }) : null,
  )
}

function modelSheetOptions(close: () => void): Child[] {
  if (controlsBusy) return [el('p', { class: 'notice', role: 'status', text: '正在读取模型目录…' })]
  const session = state.session
  if (!session) return []
  const models = state.controls?.models ?? []
  const { id, preset } = sessionModelInfo(session, roster, state.controls, state.modelChoice, state.effortChoice)
  const choose = (model?: SessionControls['models'][number]) => {
    state.modelChoice = model?.id ?? ''
    if (!model?.efforts.includes(state.effortChoice)) state.effortChoice = ''
    close()
    render()
    rootNode().querySelector<HTMLElement>('.composer-model')?.focus({ preventScroll: true })
  }
  return [
    preset ? el('p', { class: 'notice', text: '智能体预设为 ' + preset + '，会话当前模型尚未确认。' }) : null,
    controlsError ? el('p', { class: 'notice', role: 'status', text: controlsError }) : null,
    ...models.map(entry => {
      const label = shortModelLabel(entry.label)
      const duplicate = models.some(other => other.id !== entry.id && shortModelLabel(other.label) === label)
      return composerOption(label, duplicate ? entry.id : '', entry.id === id ? '当前' : '', () => choose(entry))
    }),
    state.modelChoice || state.effortChoice ? button('沿用会话模型', () => choose(), { class: 'ghost' }) : null,
    models.length ? null : button('重新读取模型', () => { void refreshControls(true) }, { class: 'ghost' }),
  ]
}

function sessionView(): Child[] {
  const session = state.session
  if (!session) { state.view = 'sessions'; return sessionsView() }
  const generation = sessionGeneration
  const cards = pendingInputs.cards(session)
  const empty = !historyPageNotice && isWelcomeEmpty(historyStatus, historyItemCount, state.messages.length, Boolean(state.historyCursor))
  const pendingOnly = empty && cards.length > 0
  const member = session.agent === 'dsh' ? roster.find(row =>
    row.deviceId === session.deviceId && row.directSessionId === session.sessionId) : undefined
  const name = member?.name.trim() || agentLabel(session.agent)
  const profile = el('div', { class: 'session-profile' },
    el('div', {},
      (member && directoryAvatar(member)) || el('span', { class: 'avatar', 'aria-hidden': 'true' },
        member ? Array.from(name)[0]?.toUpperCase() : tabIcon('terminal')),
      el('strong', { text: name }),
      el('small', { text: deviceName(session.deviceId) })))
  const sessionArtifactCount = collectSessionArtifacts(state.messages).length
  const peerManaged = session.deviceId ? managedSessionsForDevice(session.deviceId).managedRows.filter(r => r.sessionId !== session.sessionId) : []
  const openManagedPeersSheet = () => openComposerSheet('工作区会话', 'session-more', close =>
    peerManaged.map(row => composerOption(sessionTitle(row), agentLabel(row.agent) + ' · ' + formatTime(row.updatedAt), row.running ? '运行中' : '指导', () => {
      close()
      void openSession(session.deviceId, row)
    })))
  const openDetails = () => openComposerSheet('会话详情', 'session-more', close => [
    el('div', { class: 'session-summary' },
      el('strong', { text: sessionTitle(session) }),
      el('p', { text: [deviceName(session.deviceId), agentLabel(session.agent)].join(' · ') }),
      ...sessionStatChips()),
    peerManaged.length ? composerOption('工作区会话', peerManaged.length + ' 个其他会话', '',
      () => { close(); openManagedPeersSheet() }) : null,
    sessionArtifactCount ? composerOption('会话文件', sessionArtifactCount + ' 个文件', '',
      () => { close(); openSessionArtifactsSheet() }) : null,
    composerOption('控制项', '模型、权限和统计', '', () => { close(); openControls() }),
  ])
  const header = topbar(sessionTitle(session), agentLabel(session.agent) + ' · ' + (state.running ? '运行中' : '空闲'), [
    chatIconButton('more', '会话详情', openDetails, { class: 'nav-action session-more', 'aria-haspopup': 'dialog' }),
  ], backButton('sessions'))
  const { label, preset, efforts, effort: currentEffort } = sessionModelInfo(session, roster, state.controls, state.modelChoice, state.effortChoice)
  const modelLabel = label ? shortModelLabel(label) : controlsBusy ? '正在读取…' : preset ? '预设 · ' + preset.split('/').pop() : '会话模型'
  const effortActive = Boolean(currentEffort && currentEffort !== 'off')
  const stop = state.running && can(state.capability, 'interrupt')

  const filePickers = [
    { label: '相册图片', description: '', accept: 'image/*', multiple: true },
    { label: '拍照识别', description: '拍摄并作为图片发送', accept: 'image/*', capture: 'environment' },
    { label: '本地文件', description: '分片上传，每个文件最多 10 MB', accept: '*/*', multiple: true },
  ].map(({ label, description, ...attributes }, index) => {
    const input = el('input', { type: 'file', hidden: true, 'data-attachment-picker': index, ...attributes })
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      input.value = ''
      if (generation === sessionGeneration && state.view === 'session') void handleFiles(files)
    })
    return { label, description, input }
  })

  const attachmentChips = state.attachments.length > 0
    ? [el('div', { class: 'attach-row' },
        ...state.attachments.map((entry) => el('span', {
          class: 'attach-chip' + (entry.status === 'error' ? ' error' : ''),
        },
        el('span', {
          text: entry.name + (entry.status === 'uploading' ? ' · 上传中' : entry.status === 'error' ? ' · 失败' : ''),
        }),
        button('×', () => { removeAttachment(entry.key) }, { class: 'chip-x', 'aria-label': '移除 ' + entry.name }),
        )),
      )]
    : []

  const plus = chatIconButton('plus', '添加附件', () => openComposerSheet('添加附件', 'composer-add', close =>
    filePickers.map(({ label, description }, index) => composerOption(label, description, '', () => {
      close()
      rootNode().querySelector<HTMLInputElement>(`[data-attachment-picker="${index}"]`)?.click()
    }))), { class: 'composer-add', 'aria-haspopup': 'dialog', disabled: state.uploading || state.attachments.length >= 8 || state.busy })
  const model = button('', () => openComposerSheet('本次发送模型', 'composer-model', modelSheetOptions),
    { class: 'composer-model', 'aria-haspopup': 'dialog', 'aria-label': `选择模型：${modelLabel}` })
  model.append(el('span', { text: modelLabel }), tabIcon('down'))
  const effort = button('', () => openComposerSheet('深度思考强度', 'composer-effort', close =>
    buildEffortSheetOptions(efforts, currentEffort).map(option => composerOption(option.label, option.description, option.badge, () => {
      state.effortChoice = option.id
      close()
      render()
      rootNode().querySelector<HTMLElement>('.composer-effort')?.focus({ preventScroll: true })
    }))), { class: 'composer-effort' + (effortActive ? ' active' : ''), 'aria-haspopup': 'dialog', disabled: efforts.length === 0 })
  effort.append(tabIcon('thought'), el('span', { text: effortActive ? `思考 · ${effortLabel(currentEffort)}` : '深度思考' }))

  const input = el('input', {
    type: 'text', placeholder: '发消息给 ' + agentLabel(session.agent) + '…', value: draft, 'aria-label': '消息',
    onInput: (event: Event) => { draft = (event.target as HTMLInputElement).value },
  })
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !stop && !state.uploading) {
      event.preventDefault()
      void sendPrompt()
    }
  })
  const send = chatIconButton(stop ? 'stop' : 'send', stop ? '停止生成' : '发送消息', () => {
    if (stop) void interrupt()
    else void sendPrompt()
  }, { class: 'primary composer-action' + (stop ? ' stopping' : ''), disabled: !stop && (state.busy || state.uploading) })

  return [
    header,
    cards.length > 0 ? el('div', { class: 'session-pending' + (pendingOnly ? ' pending-only' : '') },
      pendingOnly ? profile : null, ...cards.map(cardNode)) : null,
    (() => {
      const forward = historyLoadsForward(session.agent)
      const loadMoreBtn = state.historyCursor && !olderRequest && historyStatus !== 'loading'
        ? button(forward ? '加载后续对话' : '加载更早对话', () => { void loadOlder() }, { type: 'button', class: 'history-load-more' })
        : null
      return el('div', { class: 'transcript', tabindex: 0, 'aria-label': reachedHistoryStart ? '对话记录，已加载全部历史' : '对话记录' },
        cards.length ? null : profile,
        el('p', { role: 'status', class: 'history-indicator', text: olderRequest ? (forward ? '正在同步后续对话…' : '正在同步更早对话…') : historyPageNotice }),
        forward ? null : loadMoreBtn,
        ...conversationRows(state.messages),
        forward ? loadMoreBtn : null,
        historyStatus === 'loading' ? el('p', { role: 'status', class: 'notice', text: '正在读取历史…' }) : null,
        historyStatus === 'error' ? el('div', { class: 'card' },
          el('p', { role: 'status', class: 'banner error', text: historyError }),
          button('重试读取历史', () => { void reloadTranscript() }, { class: 'block' })) : null,
        empty && !cards.length ? el('div', { class: 'chat-welcome' },
          el('h2', { text: '开始对话' }),
          ...WELCOME_STARTERS.map(starter => el('button', {
            type: 'button', onClick: () => { draft = fillWelcomeStarter(input, starter) },
          }, starter, tabIcon('send')))) : null,
      )
    })(),
    el('div', { class: 'session-composer' },
      ...attachmentChips,
      el('div', { class: 'composer-line' }, plus, input, send),
      el('div', { class: 'composer-toolbar' }, model, effort),
      ...filePickers.map(picker => picker.input),
    ),
  ]
}

function controlsView(): Child[] {
  const session = state.session
  const capability = state.capability
  const controls = state.controls
  const current = controls?.current ?? {}
  const choice = session && sessionModelInfo(session, roster, controls, state.modelChoice, state.effortChoice)
  const tunables = capability?.tunables ?? []
  const counts = session?.counts ?? {}
  const unavailable = capability?.unavailable
  const unavailableRows: Array<[string, string]> = Array.isArray(unavailable)
    ? unavailable.map((key) => [key, '未开放'])
    : Object.entries(unavailable ?? {})

  return [
    topbar('控制项', session ? sessionTitle(session) : '未选择会话', [
      button('刷新', () => { void refreshControls(true) }, { class: 'icon-button', disabled: controlsBusy }),
    ], backButton('session')),
    el('div', { class: 'card' },
      el('h2', { text: '本次发送' }),
      el('p', { class: 'empty', text: '模型：' + (choice?.id || '沿用会话默认') }),
      choice?.preset ? el('p', { class: 'notice', text: '智能体预设为 ' + choice.preset + '，会话当前模型尚未确认。' }) : null,
      el('p', { class: 'empty', text: '思考强度：' + (choice?.effort ? effortLabel(choice.effort) : '默认') }),
      el('p', { class: 'notice', text: '模型与思考强度按「本次发送」生效；回会话页选择。' }),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '模型目录（' + (controls?.models.length ?? 0) + '）' }),
      ...(controlsBusy || !controls?.models.length
        ? [el('p', { class: 'empty', role: 'status', text: controlsBusy ? '正在读取模型目录…' : controlsError })]
        : [
            ...controls.models.slice(0, 12).map((model) => el('div', { class: 'row-between' },
              el('div', { class: 'label' },
                el('strong', { text: model.label }),
                el('span', { text: model.id + (model.efforts.length > 0 ? ' · ' + model.efforts.map(effortLabel).join(' / ') : '') }),
              ),
              el('span', { class: 'chip' + (model.id === current.model ? ' on' : ''), text: model.id === current.model ? '当前' : '可选' }),
            )),
            ...(controls.models.length > 12
              ? [el('p', { class: 'notice', text: '另有 ' + (controls.models.length - 12) + ' 个模型，可在会话页选择。' })]
              : []),
          ]),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '会话统计' }),
      ...(Object.keys(counts).length === 0
        ? [el('p', { class: 'empty', text: '此会话未上报统计。' })]
        : [
          statRow('输入 token', counts.inputTokens),
          statRow('输出 token', counts.outputTokens),
          statRow('缓存读', counts.cacheReadTokens),
          statRow('缓存写', counts.cacheWriteTokens),
        ].filter((row): row is HTMLElement => row !== null)),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '能力' }),
      el('p', { class: 'empty', text: '操作：' + (capability?.operations ?? []).join(' / ').replace(/^$/, '未知') }),
      el('p', { class: 'empty', text: '写权：' + (capability?.ownership ?? '未知') + ' · 版本 ' + String(capability?.revision ?? '-') }),
      ...(capability?.runtimeEpoch ? [el('p', { class: 'empty', text: '运行时：' + String(capability.runtimeEpoch) })] : []),
      ...(unavailableRows.length > 0
        ? [el('p', { class: 'notice', text: 'Hub 未开放：' + unavailableRows.map(([key, reason]) => key + '（' + reason + '）').join('、') })]
        : []),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '可调项（' + tunables.length + '）' }),
      ...(tunables.length === 0
        ? [el('p', { class: 'empty', text: '此会话未上报可调项。' })]
        : tunables.map((tunable) => el('div', { class: 'row-between' },
          el('div', { class: 'label' },
            el('strong', { text: tunable.id }),
            el('span', { text: [tunable.scope, tunable.effect].filter(Boolean).join(' · ') || '—' }),
          ),
          el('span', { class: 'chip' + (tunable.editable ? ' on' : ''), text: tunable.editable ? '可改' : (tunable.reason ?? '只读') }),
        ))),
    ),
    el('p', { class: 'notice', text: '模型/思考强度走「本次发送」参数；持久可调项被 Hub 标为只读时，手机端不越权。' }),
  ]
}

/* ------------------------------ 群聊（账号 ticket） ------------------------------ */

let groupPoll: ReturnType<typeof setInterval> | null = null
let groupPollGeneration = 0
const groupRequests = createGroupRequests(state, stopGroupPoll)

const withGroupBusy = (work: Parameters<typeof groupRequests.run>[0]) => groupRequests.run(work, render)

function acceptRoom(result: Parameters<typeof groupRequests.accept>[0]): boolean {
  return groupRequests.accept(result, message => {
    if (state.view === 'ticketGroup') ticketGroupError = message
    else state.groupError = message
    render()
  })
}

function stopGroupPoll(): void {
  groupPollGeneration++
  groupStream?.close()
  groupStream = null
  if (groupPoll) { clearInterval(groupPoll); groupPoll = null }
}

let groupStream: StreamHandle | null = null
function startGroupPoll(): void {
  stopGroupPoll()
  const generation = groupPollGeneration
  const api = phoneApi()
  if (api) {
    void openEventStream({
      url: api.discussionStreamUrl(),
      token: api.token,
      id: 'groups',
      onFrame: () => { if (generation === groupPollGeneration) void refreshRoom(true) },
    }).then((handle) => {
      if (generation === groupPollGeneration) groupStream = handle
      else handle.close()
    })
  }
  groupPoll = setInterval(() => {
    if (state.view === 'groupRoom' || state.view === 'ticketGroup') void refreshRoom(true)
  }, 4_000)
}

function groupStateLabel(value: string): string {
  if (value === 'idle') return '空闲'
  if (value === 'running') return '进行中'
  if (value === 'closed') return '已结束'
  if (value === 'stopped') return '已停止'
  return value || '未知'
}

function accountUsable(): boolean {
  return !!state.account && state.account.expiresAt > Date.now()
}

function dismissPreview(): boolean {
  const preview = document.querySelector<HTMLDialogElement>('dialog.artifact-viewer[open], dialog[aria-labelledby="session-artifacts-title"][open]')
  if (!preview) return false
  preview.dispatchEvent(new Event('cancel', { cancelable: true }))
  return true
}

async function watchForegroundLock(): Promise<void> {
  try {
    const { App } = await import('@capacitor/app')
    let away = false
    await App.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) { away = true; return }
      if (!away) return
      away = false
      void registerDevicePush()
      if (!state.config?.lock) return
      closeQrScanner()
      closeBridgeWorkbench()
      dismissPreview()
      resetPin()
      state.view = 'lock'
      render()
    })
  } catch { /* 浏览器预览没有这个事件 */ }
}

function appLocked(): boolean {
  return state.view === 'lock' || (state.view === 'booting' && !!state.config?.lock)
}

let appConfirmation: { view: View; cancel: () => void } | null = null

function confirmInApp(title: string, message: string, label = '继续'): Promise<boolean> {
  if (appConfirmation || chatSheet || appLocked()) return Promise.resolve(false)
  return new Promise(resolve => {
    const dialog = el('dialog', { class: 'ticket-sheet app-alert', 'aria-labelledby': 'app-confirm-title', 'aria-describedby': 'app-confirm-message' })
    const finish = (accepted: boolean) => {
      appConfirmation = null
      dialog.close()
      dialog.remove()
      resolve(accepted && !appLocked())
    }
    const cancel = () => finish(false)
    appConfirmation = { view: state.view, cancel }
    dialog.addEventListener('cancel', event => { event.preventDefault(); cancel() })
    dialog.addEventListener('click', event => { if (event.target === dialog) cancel() })
    dialog.append(
      el('header', { class: 'ticket-sheet-header' },
        el('h2', { id: 'app-confirm-title', text: title })),
      el('div', { class: 'ticket-sheet-body' },
        el('p', { id: 'app-confirm-message', text: message }),
        el('div', { class: 'choices' }, button('取消', cancel, { autofocus: true }),
          button(label, () => finish(true), { class: label === '解除' || label === '清除' ? 'danger' : 'primary' }))),
    )
    document.body.append(dialog)
    dialog.showModal()
  })
}

async function readPinState(): Promise<{ failures: number; until: number }> {
  const raw = await readPinGuard()
  if (!raw) return { failures: 0, until: 0 }
  try {
    const value = JSON.parse(raw) as { failures?: unknown; until?: unknown }
    return {
      failures: typeof value.failures === 'number' ? value.failures : 0,
      until: typeof value.until === 'number' ? value.until : 0,
    }
  } catch {
    return { failures: 0, until: 0 }
  }
}

/**
 * 深链只接受 marshal://pair?code&hub。锁屏时直接丢掉，不排队。
 * 带管理令牌、群聊票或桥令牌的旧链接整段忽略。
 */
async function handleDeepLink(raw: string): Promise<void> {
  if (appLocked()) return
  if (linkCarriesSecret(raw) || parseUnifiedPairing(raw)) {
    toast('这个链接带有旧令牌，已忽略。请扫电脑上新的配对码。', 'error')
    return
  }
  const pairing = parsePairingLink(raw)
  if (pairing?.hubUrl) {
    const decision = decideDeepLink({ url: raw, locked: false, configuredHub: state.config?.hubUrl ?? null })
    if (decision.action === 'invalid') { toast(decision.error, 'error'); return }
    if (decision.action === 'confirm' || decision.action === 'prefill') {
      const host = new URL(decision.action === 'confirm' ? decision.hubUrl : pairing.hubUrl).host
      const prompt = decision.action === 'confirm'
        ? '把 Hub 换成 ' + host + '？已保存的令牌会被清掉。'
        : '连接到 ' + host + ' 并兑换这个配对码？'
      if (!await confirmInApp('确认配对', prompt)) return
    }
    await redeemPairingCode(pairing.hubUrl, pairing.code)
    return
  }
  const parsed = parseOnboardLink(raw)
  if (!parsed?.hub) return
  const decision = decideDeepLink({ url: raw, locked: false, configuredHub: state.config?.hubUrl ?? null })
  if (decision.action === 'invalid') { toast(decision.error, 'error'); return }
  if (decision.action !== 'prefill' && decision.action !== 'confirm' && decision.action !== 'same') return
  if (decision.action === 'confirm') {
    const host = new URL(decision.hubUrl).host
    if (!await confirmInApp('确认配对', '把 Hub 换成 ' + host + '？已保存的令牌会被清掉。')) return
  }
  const hub = decision.action === 'same' ? state.config?.hubUrl : decision.hubUrl
  if (!hub) return
  const hubChanged = !!state.config && state.config.hubUrl !== hub
  let next: MarshalConfig
  try {
    next = await saveConfigPatch({ hubUrl: hub, ...(hubChanged ? { token: '', account: null } : {}) }, makeConfig({ hubUrl: hub }))
  } catch { toast('配对信息保存失败', 'error'); return }
  adoptConfig(next)
  state.view = next.token ? state.view : 'setup'
  render()
  toast(hubChanged ? '已更换 Hub，请重新配对' : '已填入 Hub 地址')
  return
}

async function redeemPairingCode(hubUrl: string, code: string): Promise<void> {
  if (state.config?.hubUrl !== hubUrl) accountLogin.invalidate()
  let response: Response
  try {
    response = await fetch(hubUrl + '/marshal/api/pairing/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code, name: '我的手机', installationId: await installationId() }),
    })
  } catch {
    toast('连不上 Hub', 'error')
    return
  }
  if (!response.ok) { toast('配对码无效或已过期，请扫电脑上最新的码', 'error'); return }
  const body = await response.json() as { credential?: unknown }
  if (typeof body.credential !== 'string' || !body.credential.startsWith('mph1.')) {
    toast('Hub 没有返回手机凭证', 'error')
    return
  }
  const previous = state.config
  const patch = {
    hubUrl,
    token: body.credential,
    ...(previous && previous.hubUrl !== hubUrl ? { account: null } : {}),
  }
  let next: MarshalConfig
  try { next = await saveConfigPatch(patch, makeConfig({ hubUrl })) } catch { toast('凭证保存失败', 'error'); return }
  adoptConfig(next)
  toast('配对完成')
  if (!appLocked()) await enterApp()
}

const accountLogin = createAccountLoginGuard(state)

async function loginTicket(ticket: string): Promise<boolean> {
  const config = state.config
  if (!config) { toast('请先配置 Hub 地址', 'error'); return false }
  if (state.accountBusy) return false
  const { current, persist } = accountLogin.begin(config.hubUrl)
  state.accountBusy = true
  if (state.view === 'settings') render()
  try {
    const result = await loginWithTicket(config.hubUrl, ticket)
    if (!current()) return false
    if (!result.ok) { toast(result.message, 'error'); return false }
    const saved = await persist(result.data)
    if (!saved || !current()) return false
    adoptConfig(saved)
    resetGroups()
    state.account = result.data
    toast('群聊账号已登录')
    openGroups('home')
    return true
  } catch (error) {
    if (current()) reportConfigReadError(error)
    return false
  } finally {
    if (current()) {
      state.accountBusy = false
      if (state.view === 'settings') render()
    }
  }
}

async function logoutAccount(): Promise<void> {
  const logout = accountLogin.logout()
  resetGroups()
  render()
  await logout.catch(reportConfigReadError)
  toast('已退出群聊账号')
}

function phoneApi(): MarshalApi | null {
  const api = state.api
  return api && api.token.startsWith('mph1.') ? api : null
}

async function loadBoard(quiet = false): Promise<void> {
  clearTimeout(boardPoll)
  const api = phoneApi()
  if (!api || appLocked()) return
  const load = ++boardLoad
  const result = await api.board()
  if (load !== boardLoad || state.api !== api || appLocked()) return
  if (result.ok) {
    boardTasks = result.data.tasks
    boardRevisions = result.data.revisions
    boardReceipts = result.data.receipts
    ticketWrites.refreshed()
    boardError = ''
  } else if (!quiet || !boardTasks.length) boardError = result.message
  boardLoaded = true
  boardPoll = scheduleBoardPoll(boardReceipts.some(receipt => receipt.state === 'queued'),
    () => state.api === api && !appLocked() && state.view !== 'setup' && !document.hidden && state.online,
    () => { void loadBoard(true) }, setTimeout)
  if (state.view === 'groups' || showingOffice()) render()
  if (state.view === 'board') {
    refreshTicketList()
    if (!quiet || !rootNode().querySelector('.modal-drawer :is(input, textarea, select):focus')) updateTicketSheet()
  }
  refreshTabBar()
}

function scheduleBoardRefresh(): void {
  clearTimeout(boardPoll)
  if (!phoneApi() || appLocked() || state.view === 'setup' || document.hidden || !state.online) return
  void loadBoard(true)
}

const BOARD_RECEIPT_ACTION = { create: '新建', edit: '修改', move: '移动', delete: '删除' }
const BOARD_RECEIPT_STATE = { queued: '等待回执', applied: '已应用', rejected: '已拒绝', unconfirmed: '结果未确认' }
const BOARD_RECEIPT_REASON: Record<string, string> = {
  conflict: '看板修订冲突', unsupported: '电脑未启用该操作',
  unavailable: '电脑未返回有效修订', expired: '未在时限内收到回执',
}
const TICKET_STAGES = ['设计拆分', '隔离编码', '交叉审查', '机主验收']
const TICKET_FILTERS = { all: '全部', attention: '待确认', running: '执行中', done: '已验收' } as const

let ticketNav: TicketNavigation = { view: 'list' }
let boardFilter: TicketFilter = 'all'
let boardQuery = ''
let boardLoaded = false
let boardError = ''
let ticketGroupError = ''
let ticketGroupOpen = 0
let ticketReturnFocus: HTMLElement | null = null
interface TicketDraft {
  notice: string
  editTitle?: string
  editRevision?: number
  editCommandId?: string
  deleteRevision?: number
}
interface CreateTicketDraft extends TicketDraft {
  deviceId: string
  template: string
  title: string
  detail: string
  commandId?: string
}
let ticketDraft: TicketDraft = { notice: '' }
let createTicketDraft: CreateTicketDraft | null = null
const ticketWrites = new TicketWrites()
const ticketKey = (ticket: TicketRef) => ticketWriteKey(ticket.deviceId, ticket.id)
const boardReceipt = (id?: string) => boardReceipts.find(row => row.id === id)
const deviceName = (id: string) => state.devices.find(device => device.id === id)?.name ?? id
const rev = (revision: number | undefined) => el('span', { class: 'ticket-revision', text: `rev #${revision ?? '—'}` })

function resetTicketBoard(): void {
  ticketNav = { view: 'list' }
  ticketDraft = { notice: '' }
  createTicketDraft = null
  ticketReturnFocus = null
  ticketWrites.clear()
  boardLoaded = false
  boardError = boardQuery = ''
  boardFilter = 'all'
}

function selectedTicket(): Ticket | undefined {
  const nav = ticketNav
  return nav.view === 'list' ? undefined : boardTasks.find(task => ticketKey(task) === ticketKey(nav.ticket))
}

function receiptLabel(commandId?: string, deviceId?: string): string {
  const receipt = boardReceipt(commandId)
  if (!receipt) {
    // Server receipts do not expose task IDs. Label a device-level fallback explicitly.
    const latest = !commandId && boardReceipts.find(row => row.deviceId === deviceId)
    if (latest) return '本机最近操作：' + receiptLabel(latest.id)
    return commandId ? '未找到回执。请核对当前看板再操作。' : '暂无回执'
  }
  const reason = receipt.code && BOARD_RECEIPT_REASON[receipt.code]
  return `${BOARD_RECEIPT_ACTION[receipt.action]} · ${BOARD_RECEIPT_STATE[receipt.state]}${reason ? `（${reason}）` : ''}`
}

function writeStatus(write?: TicketWriteState, deviceId?: string): string {
  if (write?.phase === 'submitting') return '正在提交…'
  if (write?.phase === 'refreshing') return [write.notice, '请同步看板以核对结果。'].filter(Boolean).join(' ')
  return write?.notice || receiptLabel(write?.commandId, deviceId)
}

function retryTicketSync(write?: TicketWriteState): HTMLElement | null {
  return write?.phase === 'refreshing'
    ? button('同步看板', () => { void loadBoard() }, { id: 'ticket-sync', type: 'button' }) : null
}

async function writeBoard(
  draft: TicketDraft,
  body: { deviceId: string; baseRevision: number; action: BoardReceipt['action']; taskId?: string; [key: string]: unknown },
  onAccepted: (commandId?: string) => void,
): Promise<void> {
  const api = phoneApi()
  if (!api) return
  const key = ticketWriteKey(body.deviceId, body.taskId)
  if (boardRevisions[body.deviceId] !== body.baseRevision) {
    draft.notice = '看板修订已更新，请核对后重试。'
    draft.deleteRevision = undefined
    updateTicketSheet(true)
    return
  }
  const attempt = ticketWrites.begin(key, boardReceipt(ticketWrites.get(key)?.commandId)?.state)
  if (!attempt) return
  draft.notice = ''
  updateTicketSheet(true)
  const result = await api.boardWrite(body)
  if (state.api !== api) return
  ticketWrites.finish(key, attempt, result.ok
    ? { commandId: result.data.commandId, notice: result.data.commandId ? undefined : '未收到回执编号。请核对当前看板。' }
    : { notice: result.error === 'conflict' ? '看板已被别的修改抢先，请核对后再改。'
      : (result.code && BOARD_RECEIPT_REASON[result.code]) || result.message })
  if (result.ok) {
    onAccepted(result.data.commandId)
  }
  updateTicketSheet()
  await loadBoard(true)
}

function boardHost(): string {
  const selected = state.deviceId && state.deviceId !== ALL_DEVICES_ID ? state.deviceId : null
  const id = selected && boardRevisions[selected] !== undefined ? selected
    : Object.keys(boardRevisions)[0] ?? selected ?? state.devices[0]?.id
  return id || ''
}

function refreshTicketList(): void {
  const list = rootNode().querySelector('.ticket-list')
  if (!list) return
  const ids = Object.keys(boardRevisions)
  const host = boardHost()
  const summary = rootNode().querySelector('.ticket-summary')
  const rows = filterTickets(boardTasks, boardFilter, boardQuery)
  const source = ids.length > 1 ? `${ids.length} 台主机` : host ? deviceName(host) : '暂无主机'
  if (summary) summary.textContent = boardLoaded ? `${rows.length} 项工单 · ${source}` : source
  const focusedKey = (document.activeElement as HTMLElement | null)?.dataset.ticketKey
  list.replaceChildren()
  if (!phoneApi()) list.append(el('p', { class: 'banner', text: '请在节点页扫描电脑配对码，以管理工单。' }))
  else if (!state.online) list.append(el('p', { class: 'banner', text: '当前离线，显示最近同步的工单。' }))
  if (boardError) list.append(el('div', { class: 'banner error' }, el('p', { text: boardError }), button('重试', () => { void loadBoard() })))
  for (const task of rows) {
    const status = BOARD_STATUS_LABELS[task.status] ?? task.status
    const card = el('button', { type: 'button', class: 'ticket-card', 'data-ticket-key': ticketKey(task),
      'aria-label': `${task.title}，${status}，${deviceName(task.deviceId)}，修订 ${task.revision}，工单详情 / 工单群`,
      onClick: () => openTicket(task, card) },
      el('span', { class: `ticket-symbol ${ticketFilter(task.status) ?? ''}`, 'aria-hidden': 'true' }),
      el('span', { class: 'ticket-copy' },
        el('strong', { text: task.title }),
        el('small', { text: [status, ids.length > 1 ? deviceName(task.deviceId) : '', task.id].filter(Boolean).join(' · ') })),
      backChevron())
    list.append(card)
    if (focusedKey === ticketKey(task)) card.focus({ preventScroll: true })
  }
  if (phoneApi() && !rows.length && !boardError) list.append(el('p', { class: 'empty', text:
    !boardLoaded ? '正在读取工单…' : boardTasks.length ? '没有符合条件的工单。' : '暂无工单。' }))
}

function boardView(): Child[] {
  const create = button('', () => openCreateTicket(create), { class: 'primary ticket-add', 'aria-label': '新建编排工单' })
  create.append(tabIcon('plus'))
  const search = el('input', { type: 'search', value: boardQuery, placeholder: '搜索工单', 'aria-label': '搜索工单',
    onInput: () => { boardQuery = search.value; refreshTicketList() } })
  const filters = el('div', { class: 'ticket-filters', role: 'group', 'aria-label': '筛选工单' },
    ...(Object.keys(TICKET_FILTERS) as TicketFilter[]).map(key => {
      const item = button(TICKET_FILTERS[key], () => {
        boardFilter = key
        filters.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
        item.setAttribute('aria-pressed', 'true')
        item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        refreshTicketList()
      }, { 'aria-pressed': key === boardFilter })
      return item
    }))
  const header = topbar('工单', '', [create])
  header.querySelector('.title span')?.classList.add('ticket-summary')
  return [header, el('label', { class: 'ticket-search' }, tabIcon('search'), search), filters,
    el('section', { class: 'ticket-list', 'aria-label': '工单列表' })]
}

function openTicket(task: Ticket, trigger: HTMLElement): void {
  ticketReturnFocus = trigger
  ticketDraft = { notice: '' }
  ticketNav = reduceTicketNavigation(ticketNav, { type: 'open', ticket: { deviceId: task.deviceId, id: task.id } })
  updateTicketSheet()
}

function openCreateTicket(trigger: HTMLElement): void {
  ticketReturnFocus = trigger
  const host = boardHost()
  createTicketDraft = { deviceId: boardRevisions[host] === undefined ? Object.keys(boardRevisions)[0] ?? '' : host,
    template: TICKET_TEMPLATES[0].id, title: '', detail: '', notice: '' }
  updateTicketSheet()
}

function closeTicketSheet(): void {
  ticketNav = reduceTicketNavigation(ticketNav, { type: 'close' })
  createTicketDraft = null
  const dialog = rootNode().querySelector<HTMLDialogElement>('.ticket-sheet')
  dialog?.close()
  dialog?.remove()
  if (ticketReturnFocus?.isConnected) ticketReturnFocus.focus()
  else {
    const key = ticketReturnFocus?.dataset.ticketKey
    const card = Array.from(rootNode().querySelectorAll<HTMLElement>('.ticket-card')).find(node => node.dataset.ticketKey === key)
    const fallback = card ?? rootNode().querySelector<HTMLElement>('.ticket-add')
    fallback?.focus()
  }
  ticketReturnFocus = null
}

let sheetSnapshot = ''
function updateTicketSheet(force = false): void {
  if (state.view !== 'board' || (!createTicketDraft && ticketNav.view !== 'detail')) return
  const task = selectedTicket()
  const create = createTicketDraft
  const deviceId = create?.deviceId ?? (ticketNav.view !== 'list' ? ticketNav.ticket.deviceId : '')
  const write = ticketWrites.get(ticketWriteKey(deviceId, create || ticketNav.view === 'list' ? undefined : ticketNav.ticket.id))
  const receipt = boardReceipt(write?.commandId)
  const snapshot = JSON.stringify(create ? [boardRevisions, state.devices.map(d => d.name), write, receipt]
    : [task, boardRevisions[deviceId], deviceName(deviceId), write, receipt, writeStatus(write, deviceId)])
  let dialog = rootNode().querySelector<HTMLDialogElement>('.ticket-sheet')
  if (dialog && !force && snapshot === sheetSnapshot) return
  sheetSnapshot = snapshot
  const active = dialog?.contains(document.activeElement) ? document.activeElement as HTMLElement : null
  const selection = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] : null
  const scroll = dialog?.scrollTop ?? 0
  if (!dialog) {
    dialog = el('dialog', { class: 'ticket-sheet', 'aria-labelledby': 'ticket-sheet-title' })
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeTicketSheet() })
    dialog.addEventListener('click', event => { if (event.target === dialog) closeTicketSheet() })
    rootNode().append(dialog)
  }
  dialog.replaceChildren(
    el('header', { class: 'ticket-sheet-header' }, el('div', { class: 'ticket-handle', 'aria-hidden': 'true' }),
      el('div', { class: 'row-between' }, el('h2', { id: 'ticket-sheet-title', text: create ? '新建编排工单' : '工单详情' }),
        button('关闭', closeTicketSheet, { id: 'ticket-sheet-close', autofocus: true }))),
    create ? createTicketForm(create, write) : ticketDetails(task, write),
  )
  if (!dialog.open) dialog.showModal()
  else if (active) {
    const next = active.id ? document.getElementById(active.id) : null
    const focus = next && !(next as HTMLInputElement).disabled ? next : dialog.querySelector<HTMLElement>('#ticket-sheet-close')
    focus?.focus({ preventScroll: true })
    if (selection && (focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement)) focus.setSelectionRange(selection[0], selection[1])
  }
  dialog.scrollTop = scroll
}

function createTicketForm(draft: CreateTicketDraft, write?: TicketWriteState): HTMLElement {
  const revision = boardRevisions[draft.deviceId]
  const disabled = ticketWriteBlocked(write, boardReceipt(write?.commandId)?.state)
    || boardReceipt(draft.commandId)?.state === 'applied'
  const device = el('select', { id: 'ticket-device', disabled: write?.phase === 'submitting', onChange: () => {
    draft.deviceId = device.value; draft.commandId = undefined; draft.notice = ''; updateTicketSheet(true)
  } },
    ...Object.keys(boardRevisions).map(id => el('option', { value: id, text: deviceName(id) })))
  device.value = draft.deviceId
  const template = el('select', { id: 'ticket-template', disabled, onChange: () => { draft.template = template.value } },
    ...TICKET_TEMPLATES.map(item => el('option', { value: item.id, text: `${item.label} · ${item.roles}` })))
  template.value = draft.template
  const title = el('input', { id: 'ticket-title', type: 'text', value: draft.title, required: true, maxlength: 120, disabled, onInput: () => { draft.title = title.value } })
  const detail = el('textarea', { id: 'ticket-description', value: draft.detail, maxlength: 2000, disabled, onInput: () => { draft.detail = detail.value } })
  const field = (label: string, control: HTMLElement) => el('label', { class: 'ticket-field' }, label, control)
  return el('form', { class: 'ticket-sheet-body', onSubmit: event => {
    event.preventDefault()
    if (disabled || revision === undefined || !draft.title.trim()) return
    void writeBoard(draft, { action: 'create', deviceId: draft.deviceId, baseRevision: revision,
      template: draft.template, title: draft.title.trim(), detail: draft.detail.trim() }, id => { draft.commandId = id })
  } }, field('目标设备', device), rev(revision), field('编排模板', template), field('工单标题', title), field('需求描述', detail),
  el('p', { class: 'notice', text: '当前看板仅同步标题，不保存模板或需求描述，也不会自动建群。' }),
  el('p', { role: 'status', text: draft.notice || (write ? writeStatus(write) : revision === undefined ? '等待设备上报看板修订。' : '') }),
  retryTicketSync(write),
  el('button', { type: 'submit', class: 'primary', disabled: disabled || revision === undefined, text: '创建工单' }))
}

function ticketDetails(task: Ticket | undefined, write?: TicketWriteState): HTMLElement {
  const draft = ticketDraft
  const ref = ticketNav.view === 'list' ? undefined : ticketNav.ticket
  const receipt = boardReceipt(write?.commandId)
  const status = draft.notice || writeStatus(write, ref?.deviceId)
  if (!task) return el('div', { class: 'ticket-sheet-body' }, el('p', { text: '该工单已不在当前看板。' }), el('p', { role: 'status', text: status }))
  const revision = boardRevisions[task.deviceId]
  const blocked = revision === undefined || ticketWriteBlocked(write, receipt?.state)
  const send = (action: 'move' | 'edit' | 'delete', fields: Record<string, unknown> = {}) => {
    if (blocked || revision === undefined) return
    void writeBoard(draft, { ...fields, action, deviceId: task.deviceId, taskId: task.id, baseRevision: revision }, id => {
      if (action === 'edit') draft.editCommandId = id
      draft.deleteRevision = undefined
    })
  }
  const stage = ticketStageIndex(task.status)
  const preview = parseDiffPreview(task.detail)
  const diff = el('pre', { class: 'ticket-diff', tabindex: '0', 'aria-label': '补丁预览' })
  for (const [index, line] of preview.lines.entries()) {
    if (index) diff.append('\n')
    diff.append(el('span', { class: `diff-${line.type}`, text: line.text }))
  }
  if (draft.editCommandId && receipt && receipt.id === draft.editCommandId && receipt.state !== 'queued') {
    if (receipt.state === 'applied') draft.editTitle = undefined
    draft.editCommandId = undefined
  }
  const editing = draft.editTitle !== undefined
  const deleting = draft.deleteRevision !== undefined && draft.deleteRevision === revision
  const title = el('input', { id: 'ticket-edit-title', type: 'text', value: draft.editTitle, maxlength: 120, required: true,
    disabled: blocked, 'aria-label': '新工单标题', onInput: () => { draft.editTitle = title.value } })
  return el('div', { class: 'ticket-sheet-body' },
    el('h3', { text: task.title }), el('div', { class: 'ticket-meta' }, `${deviceName(task.deviceId)} · ${task.id} · `, rev(task.revision)),
    el('ol', { class: 'ticket-stages', 'aria-label': '执行阶段' }, ...TICKET_STAGES.map((label, index) =>
      el('li', { class: index <= stage ? 'reached' : '', 'aria-current': index === stage ? 'step' : undefined, text: label }))),
    el('section', {}, el('h3', { text: '需求详情' }), el('p', { class: 'ticket-requirements', text: task.detail || '暂无需求描述。' })),
    preview.lines.length || preview.truncated ? el('section', {}, el('h3', { text: '补丁 / Diff 预览' }), diff,
      preview.truncated ? el('p', { class: 'notice', text: '补丁预览已截断。' }) : null) : null,
    el('p', { role: 'status', text: '最近回执 · ' + status }),
    retryTicketSync(write),
    button(task.roomId ? '进入工单群查看各 Agent 讨论 ›' : '查看工单讨论 · 尚未关联群聊 ›',
      () => enterTicketGroup(task), { class: 'ticket-group-link block' }),
    el('footer', { class: 'ticket-sheet-actions' },
      el('p', { class: 'ticket-meta' }, '看板修订 · ', rev(revision)),
      button('确认完成', () => send('move', { status: 'done' }), { id: 'ticket-done', class: 'primary block', disabled: blocked || task.status === 'done' }),
      el('div', { class: 'choices' },
        button('移回进行中', () => send('move', { status: 'doing' }), { id: 'ticket-doing', disabled: blocked }),
        button('移回待办', () => send('move', { status: 'todo' }), { id: 'ticket-todo', disabled: blocked })),
      editing ? el('form', { class: 'ticket-field', onSubmit: event => {
        event.preventDefault()
        const text = draft.editTitle?.trim()
        if (text) send('edit', { title: text })
      } }, title, draft.editRevision !== revision ? el('p', { class: 'notice', text: '看板已更新，请核对当前标题再保存。' }) : null,
      el('div', { class: 'choices' }, el('button', { type: 'submit', id: 'ticket-save', text: draft.editRevision !== revision ? '确认新修订并保存' : '保存标题', disabled: blocked }),
        button('取消编辑', () => { draft.editTitle = undefined; updateTicketSheet(true) }, { type: 'button' }))) :
        button('编辑标题', () => { draft.editTitle = task.title; draft.editRevision = revision; draft.deleteRevision = undefined; updateTicketSheet(true); document.getElementById('ticket-edit-title')?.focus() }, { disabled: blocked }),
      el('div', { class: 'choices' }, button(deleting ? '确认删除工单' : '删除工单', () => {
        if (deleting) send('delete')
        else { draft.deleteRevision = revision; updateTicketSheet(true) }
      }, { id: 'ticket-delete', class: 'danger', disabled: blocked }),
      deleting ? button('取消删除', () => { draft.deleteRevision = undefined; updateTicketSheet(true) }) : null)))
}

function enterTicketGroup(task: Ticket): void {
  stopGroupPoll()
  ticketNav = reduceTicketNavigation(ticketNav, { type: 'enter-group' })
  state.view = 'ticketGroup'
  state.room = null
  state.groupDraft = state.groupError = groupKey = ''
  groupRequests.invalidate()
  ticketGroupError = ''
  render()
  void loadTicketGroup(task)
}

function returnToTicket(): void {
  ticketGroupOpen++
  state.room = null
  groupRequests.invalidate()
  state.view = 'board'
  ticketDraft.deleteRevision = undefined
  ticketNav = reduceTicketNavigation(ticketNav, { type: 'back' })
  render()
}

async function loadTicketGroup(task: Ticket): Promise<void> {
  // Current Hub snapshots do not serialize roomId. Never infer a room from
  // its title or a coincidentally equal ID in a separate namespace.
  if (!task.roomId) return
  const api = phoneApi()
  if (!api) return
  const request = ++ticketGroupOpen
  const current = () => state.view === 'ticketGroup' && request === ticketGroupOpen && state.api === api
  ticketGroupError = '正在查找关联的工单群…'
  render()
  const result = await api.discussion(task.roomId)
  if (!current() || !acceptRoom(result)) return
  const room = result.ok ? parseRoom(result.data) : null
  state.room = room?.id === task.roomId ? room : null
  ticketGroupError = result.ok ? '未能读取关联的群聊。' : result.message
  render()
  if (state.room) startGroupPoll()
}

function ticketGroupView(): Child[] {
  const task = selectedTicket()
  const back = button('工单详情', returnToTicket, { class: 'ticket-group-back' })
  back.prepend(backChevron())
  const header = topbar('工单群', task ? `${task.id} · ${task.title}` : '会话',
    [button('确认操作', returnToTicket, { class: 'icon-button' })], back)
  if (state.room) return groupRoomView(header)
  return [header, el('section', { class: 'card' }, el('h2', { text: task?.title ?? '该工单已不在当前看板' }),
    el('p', { role: 'status', text: task ? ticketGroupError || '该工单没有已同步的群聊关联，暂无法查看 Agent 讨论。' : '请返回工单列表。' }),
    task?.roomId && !ticketGroupError.startsWith('正在') ? button('重试读取群聊', () => { void loadTicketGroup(task) }) : null)]
}

async function loadMemory(): Promise<void> {
  const api = phoneApi()
  if (!api) { toast('记忆需要手机配对凭证', 'error'); return }
  clearTimeout(memoryPoll)
  const load = ++memoryLoad
  const result = await api.memory()
  if (load !== memoryLoad || state.api !== api || !showingMemory()) return
  const nodes = result.ok ? toGalaxyNodes(result.data) : []
  const entries = configReadError || state.config?.privacyMode === 'metadata' ? nodes.map(maskMemoryNode) : nodes
  const changed = JSON.stringify(entries) !== JSON.stringify(memoryEntries)
  memoryEntries = entries
  if (!result.ok) toast(result.message, 'error')
  else memoryPoll = setTimeout(() => { if (showingMemory()) void loadMemory() }, 15_000)
  if (changed) render()
}

function maskMemoryNode(node: GalaxyNode): GalaxyNode {
  return { ...node, title: '记忆条目', text: '', cue: '', tags: [] }
}

let decidingProposalId = ''
async function handleMobileProposalDecision(node: GalaxyNode, decision: 'approve' | 'reject'): Promise<void> {
  const api = phoneApi()
  if (!api || !node.deviceId || !node.sourceId || decidingProposalId) return
  decidingProposalId = node.id
  render()
  const res = await api.decideMemoryProposal(node.deviceId, node.sourceId, decision)
  decidingProposalId = ''
  if (!res.ok) { toast(res.message, 'error'); render(); return }
  toast(decision === 'approve' ? '已提交批准，节点同步后生效' : '已拒绝该全局记忆提案')
  memoryEntries = memoryEntries.filter(item => item.id !== node.id)
  render()
}

function memoryView(): Child[] {
  const refresh = button('', () => { void loadMemory() }, { class: 'nav-action', 'aria-label': '刷新' })
  refresh.append(tabIcon('refresh'))
  return [
    topbar('记忆星系', `${memoryEntries.length} 条记忆`, [refresh]),
    ...memoryContent(),
  ]
}

function memoryContent(): Child[] {
  const inAgents = state.view === 'memory' || state.view === 'agents'
  const member = inAgents ? memoryMember : null
  const nodes = memoryEntries.filter(node =>
    (!inAgents || memoryLayer === 'all' || memoryLayer === node.layer)
    && (!member || (member.deviceId === node.deviceId && member.id === node.agent)))
  const galaxy = inAgents && memoryMode === 'galaxy'
  const visible = galaxy ? nodes.slice(0, GALAXY_NODE_LIMIT) : nodes
  if (!visible.some(n => n.id === selectedMemory)) selectedMemory = visible[0]?.id ?? ''
  const inspector = el('section', { class: 'card memory-inspector', 'aria-label': '记忆详情', 'aria-live': 'polite' })
  const list = el('div', { class: 'card memory-list', role: 'group', 'aria-label': '记忆列表' })
  const inspect = (id: string) => {
    selectedMemory = id
    clear(inspector)
    const node = visible.find(n => n.id === id)
    if (!node) {
      inspector.append(el('p', { class: 'empty', text: member
        ? memoryEntries.length && memoryEntries.every(entry => !entry.agent)
          ? '当前只读快照未标注智能体。清除筛选可查看全部条目，包括未标注条目。'
          : '当前只读快照在此范围没有明确归属于该成员的条目。清除筛选可查看全部条目，包括未标注条目。'
        : '此范围暂无可读记忆。正文共享由电脑端授权。' }))
      return
    }
    const meta = MEMORY_KIND_META[node.kind]
    inspector.append(
      el('div', { class: 'memory-meta' }, memoryTypeDot(node), `${meta.label} · ${CLARITY_LABELS[node.clarity]}`
        + (node.pinned ? ' · 已固定' : '') + (node.pending ? ' · 待审批' : '')),
      el('h2', { text: node.title }),
      el('p', { class: 'memory-meta', text: [MEMORY_LAYERS[node.layer], node.deviceId ? deviceName(node.deviceId) : '未标注设备',
        (roster.find(item => item.id === node.agent && item.deviceId === node.deviceId)?.name ?? node.agent) || '未标注智能体'].join(' · ') }),
      ...(node.cue ? [el('p', { text: '触发场景：' + node.cue })] : []),
      ...(node.tags.length ? [el('p', { class: 'memory-meta', text: node.tags.map(tag => '#' + tag).join(' · ') })] : []),
      el('p', { class: 'memory-body', text: node.text || (configReadError ? '无法确认本机隐私设置，已隐藏正文。' : state.config?.privacyMode === 'metadata' ? '根据本机隐私设置隐藏正文。' : '快照未提供正文。') }),
      ...(node.pending && node.sourceId && node.deviceId ? [
        el('div', { class: 'row-between', style: 'gap:8px;margin-top:10px' },
          button(decidingProposalId === node.id ? '提交中…' : '批准入全局库', () => { void handleMobileProposalDecision(node, 'approve') }, { class: 'primary', disabled: decidingProposalId === node.id }),
          button('拒绝提案', () => { void handleMobileProposalDecision(node, 'reject') }, { disabled: decidingProposalId === node.id }),
        ),
      ] : []),
    )
  }
  const select = (id: string) => {
    if (id === selectedMemory) return
    inspect(id)
    for (const b of list.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.memoryId === id))
  }
  inspect(selectedMemory)
  let content: HTMLElement | null = null
  if (galaxy) {
    const canvas = el('canvas', { 'aria-label': '记忆星系。可切换列表，用键盘选择记忆。', role: 'img' }, '浏览器不支持 Canvas，请切换列表。')
    const plus = el('button', { type: 'button', text: '+', 'aria-label': '放大' })
    const minus = el('button', { type: 'button', text: '−', 'aria-label': '缩小' })
    const reset = el('button', { type: 'button', 'aria-label': '重置星系视角' }, tabIcon('refresh'))
    content = el('section', { id: 'memory-galaxy', 'aria-label': '3D 记忆星系' }, canvas,
      el('div', { class: 'galaxy-controls' }, plus, minus, reset))
    disposeGalaxy = mountGalaxyCanvas(canvas, layoutMemoryGalaxy(buildMemoryGraph(visible)), galaxyCamera,
      () => selectedMemory, select, { plus, minus, reset })
  } else if (visible.length) {
    content = list
    for (const node of visible) list.append(el('button', {
      type: 'button', class: 'memory-row', 'data-memory-id': node.id,
      'aria-pressed': String(node.id === selectedMemory), onClick: () => select(node.id),
    }, memoryTypeDot(node), el('span', { text: node.title }),
    el('small', { text: `${MEMORY_LAYERS[node.layer]} · ${MEMORY_KIND_META[node.kind].label}${node.pending ? ' · 待审批' : ''}` })))
  }
  return [
    inAgents ? el('div', { class: 'memory-filters' },
      chatSegments('记忆视图', [['galaxy', '3D 星系'], ['list', '列表']], memoryMode, mode => {
        if (mode !== memoryMode) { memoryMode = mode; render() }
      }),
      roster.length > 0 ? (() => {
        const sel = el('select', {
          'aria-label': '按智能体筛选记忆',
          onChange: () => {
            if (!sel.value) { memoryMember = null }
            else {
              const picked = roster.find(r => r.deviceId + '|' + r.id === sel.value) ?? null
              memoryMember = picked
              if (picked && memoryLayer === 'global') memoryLayer = 'all'
            }
            render()
          },
        },
          optionNode('', '全部智能体'),
          ...roster.map(r => optionNode(r.deviceId + '|' + r.id, `${r.name}（${deviceName(r.deviceId)}）`)),
        ) as HTMLSelectElement
        sel.value = member ? member.deviceId + '|' + member.id : ''
        return el('label', { class: 'memory-member-picker' }, sel, tabIcon('down'))
      })() : null,
      chatSegments('记忆层级', [['all', '全部'], ['global', '全局'], ['workspace', '工作区'], ['private', '私有']], memoryLayer, layer => {
        if (layer !== memoryLayer) { memoryLayer = layer; render() }
      }),
      member ? el('div', { class: 'row-between memory-member-filter' },
        el('span', { text: member.name }),
        button('清除筛选', () => { memoryMember = null; memoryLayer = 'all'; render(); rootNode().querySelector<HTMLElement>('.memory-filters button')?.focus() })) : null,
    ) : null,
    content,
    galaxy && nodes.length > visible.length ? el('p', { class: 'memory-meta', text: `星系显示 ${visible.length} / ${nodes.length} 条 · 切换列表查看全部` }) : null,
    inspector,
  ]
}

function memoryTypeDot(node: GalaxyNode): HTMLElement {
  const dot = el('span', { class: 'memory-kind-dot', 'aria-hidden': 'true' })
  dot.style.setProperty('--memory-kind', MEMORY_KIND_META[node.kind].color)
  return dot
}

let roomListRequest = 0
let roomListBusy = false
let roomListError = ''

function clearRoomList(): void {
  state.roomList = []
  state.catalog = []
  state.groupSelected = []
  state.groupPreview = null
}

function resetGroups(): void {
  roomListRequest++
  ticketGroupOpen++
  stopGroupPoll()
  requestedRoomId = null
  state.room = null
  clearRoomList()
  roomListBusy = false
  roomListError = ticketGroupError = ''
  groupRequests.invalidate()
  state.groupError = state.groupDraft = groupKey = ''
  state.groupTitle = state.groupText = ''
}

async function loadRooms(notify = false): Promise<void> {
  const config = state.config
  const api = phoneApi()
  const request = ++roomListRequest
  if (!config) { state.view = 'setup'; render(); return }
  if (!api) {
    roomListBusy = false
    roomListError = '群聊使用手机配对凭证。请先扫电脑上的配对码。'
    clearRoomList()
    if (state.view === 'groups') render()
    return
  }
  roomListBusy = true
  roomListError = ''
  if (state.view === 'groups' || state.view === 'groupNew') render()
  const result = await api.discussions()
  if (state.api !== api || request !== roomListRequest) return
  roomListBusy = false
  if (!result.ok) {
    if (result.error === 'unauthorized') clearRoomList()
    roomListError = result.message
  } else {
    const listed = parseRoomList(result.data)
    state.roomList = listed.rooms
    state.catalog = listed.catalog
    if (notify) toast('群聊已刷新')
  }
  if (state.view === 'groups' || state.view === 'groupNew') render()
}

let requestedRoomId: string | null = null

async function openRoom(roomId: string, category: 'group' | 'ticketRoom'): Promise<void> {
  const api = phoneApi()
  if (!api) return
  stopGroupPoll()
  const sameRoom = requestedRoomId === roomId
  requestedRoomId = roomId
  sessionCategory = category
  state.room = null
  state.groupError = ''
  if (!sameRoom) {
    state.groupDraft = ''
    groupKey = ''
  }
  state.view = 'groupRoom'
  await withGroupBusy(async current => {
    render()
    const result = await api.discussion(roomId)
    if (!current() || state.api !== api || state.view !== 'groupRoom' || !acceptRoom(result)) return
    if (!result.ok) { state.groupError = result.message; return }
    const room = parseRoom(result.data)
    state.room = room?.id === roomId ? room : null
    if (state.room) startGroupPoll()
    else state.groupError = '未能读取群聊。'
  })
}

async function refreshRoom(silent = false): Promise<void> {
  const api = phoneApi()
  const room = state.room
  if (!api) return
  const retry = !silent && state.view === 'groupRoom' ? roomRetryId(room, requestedRoomId, state.groupBusy) : null
  if (retry) { await openRoom(retry, sessionCategory === 'ticketRoom' ? 'ticketRoom' : 'group'); return }
  if (!room || (!silent && state.groupBusy)) return
  const generation = groupPollGeneration
  const view = state.view
  const refresh = async (current: () => boolean) => {
    const result = await api.discussion(room.id)
    if (!current() || state.api !== api || state.room?.id !== room.id || groupPollGeneration !== generation || state.view !== view) return
    if (!acceptRoom(result)) return
    if (!result.ok) {
      if (!silent && view !== 'ticketGroup') toast(result.message, 'error')
      return
    }
    const updated = parseRoom(result.data)
    if (updated && updated.id === room.id && updated.revision >= state.room.revision) {
      state.room = updated
      if (silent) updateGroupMessages(updated)
    }
  }
  if (silent) await refresh(() => true)
  else await withGroupBusy(refresh)
}

async function sendGroupMessage(): Promise<void> {
  const room = state.room
  if (!room || state.groupBusy) return
  const text = state.groupDraft.trim()
  if (!text) return
  if (room.state !== 'idle' || room.cleared || room.rounds >= 3) {
    toast('此群当前不可发送', 'error')
    return
  }
  if (!groupKey) groupKey = newIdempotencyKey()
  await runRoomAction(buildSendPayload(room.id, text, groupKey, room.moderatorId), true)
}

async function stopRoom(): Promise<void> {
  if (state.room) await runRoomAction({ action: 'stop', roomId: state.room.id }, false)
}

async function runRoomAction(payload: Record<string, unknown>, sending: boolean): Promise<void> {
  const api = phoneApi()
  const room = state.room
  if (!api || !room || state.groupBusy) return
  const view = state.view
  const generation = groupPollGeneration
  await withGroupBusy(async current => {
    render()
    const result = await api.discussionAction(payload)
    if (!current() || state.api !== api || state.room?.id !== room.id || state.view !== view || generation !== groupPollGeneration) return
    if (!acceptRoom(result)) return
    if (!result.ok) {
      toast(result.message + (sending ? '。这次发送会沿用同一个幂等键。' : ''), 'error')
      return
    }
    if (sending) groupKey = state.groupDraft = ''
    else toast('已请求停止')
    const updated = parseRoom(result.data.room)
    if (updated?.id === room.id && updated.revision >= state.room.revision) state.room = updated
    else await refreshRoom(true)
  })
}

function groupsView(): Child[] {
  const config = state.config
  if (!config) { state.view = 'setup'; return setupView() }
  if (sessionCategory === 'single') return sessionsView()
  const ticketRooms = new Map(boardTasks.flatMap(task => task.roomId ? [[task.roomId, task] as const] : []))
  if (sessionCategory === 'ticketRoom') {
    const rooms = filterSessionsByCategory([...ticketRooms].map(([id, task]) => ({
      kind: 'group' as const, ticketRoom: true, id, task,
    })), 'ticketRoom')
    return [
      ...chatCenterHeader(rooms.length ? `${rooms.length} 个工单群` : '工单关联会话'),
      boardError ? el('p', { class: 'banner error', text: boardError }) : null,
      rooms.length ? el('section', { class: 'card room-list', 'aria-label': '工单群列表' },
        ...rooms.map(({ id, task }) => {
          const status = BOARD_STATUS_LABELS[task.status] ?? task.status
          return el('button', { type: 'button', class: 'session', onClick: () => { void openRoom(id, 'ticketRoom') } },
            el('span', { class: 'node-icon' }, tabIcon('board')),
            el('span', { class: 'copy' },
              el('strong', { text: task.title }),
              task.detail && task.detail !== task.title ? el('span', { class: 'room-preview', text: task.detail }) : null,
              el('span', { text: [status, deviceName(task.deviceId), task.id].filter(Boolean).join(' · ') })),
            el('span', { class: 'chevron', 'aria-hidden': 'true' }))
        }),
      ) : !boardError ? el('div', { class: 'directory-empty', role: 'status' }, tabIcon('board'),
        el('p', { text: !phoneApi() ? '请先扫描电脑配对码。' : !boardLoaded ? '正在读取工单群…' : '暂无关联的工单群' }),
        phoneApi() && boardLoaded ? button('查看工单', () => switchTab('board'), { class: 'primary' }) : null) : null,
    ]
  }
  const account = state.account
  const header = chatCenterHeader(phoneApi() ? '多人协作' : '未配对')
  if (!phoneApi()) {
    return [
      ...header,
      el('div', { class: 'card' },
        el('h2', { text: '需要手机配对凭证' }),
        el('p', { class: 'empty', text: roomListError || '请扫描电脑上的配对码，或在设置中登录。' }),
        button('去设置', () => { state.view = 'settings'; render() }, { class: 'primary block' }),
      ),
    ]
  }
  const banners: Child[] = []
  if (roomListError) banners.push(el('div', { class: 'banner error', text: roomListError }))
  const listed = filterSessionsByCategory(state.roomList.map(room => ({ ...room, kind: 'group' as const, ticketRoom: ticketRooms.has(room.id) })), 'group')
  const rooms = listed.map((room) => el('button', {
    class: 'session',
    onClick: () => { void openRoom(room.id, 'group') },
  },
  el('span', { class: 'node-icon' }, tabIcon('chat')),
  el('span', { class: 'copy' },
    el('strong', { text: room.title }),
    el('span', { text: groupStateLabel(room.state) + ' · ' + formatTime(room.createdAt) }),
  ),
  el('span', { class: 'chevron', 'aria-hidden': 'true' }),
  ))
  return [
    ...header,
    ...banners,
    rooms.length ? el('section', { class: 'card room-list', 'aria-label': '群聊列表' }, ...rooms)
      : el('div', { class: 'directory-empty', role: 'status' }, tabIcon('chat'),
        el('p', { text: roomListBusy ? '正在读取群聊…' : '还没有群聊' }),
        !roomListBusy ? el('small', { text: '选择 2 至 4 名成员，围绕同一个问题讨论。' }) : null,
        !roomListBusy ? button('新建群聊', openGroupNew, { class: 'primary' }) : null),
    account && accountUsable() ? el('p', {
      class: 'notice', text: '账号会话将于 ' + new Date(account.expiresAt).toLocaleString('zh-CN') + ' 到期。届时请使用新票据登录。',
    }) : null,
  ]
}

function groupMessageNode(room: DiscussionRoom, message: DiscussionRoom['messages'][number]): HTMLElement {
  const member = room.members.find((entry) => entry.id === message.author)
  const author = message.author === 'user' ? '我' : member ? member.name + ' · ' + member.model.agent : message.author
  const stateLabel = message.state === 'streaming' ? '正在生成' : message.state === 'failed' ? '失败' : ''
  const isAssistant = message.author !== 'user' && message.state !== 'failed'
  const bodyText = message.text || message.error || '（空）'
  return el('div', { class: 'msg ' + (message.author === 'user' ? 'msg-user' : message.state === 'failed' ? 'msg-system' : 'msg-assistant') },
    el('div', { class: 'msg-role', text: author + (stateLabel ? ' · ' + stateLabel : '') + (message.at ? ' · ' + formatTime(message.at) : '') }),
    isAssistant && message.text ? markdownBodyNode(bodyText) : el('div', { class: 'msg-body', text: bodyText }),
  )
}

function groupMessageNodes(room: DiscussionRoom): HTMLElement[] {
  if (!room.messages.length) return [el('p', { class: 'empty', text: '暂无群聊消息。' })]
  const moderator = room.members.find(member => member.id === room.moderatorId)
  const profile = el('div', { class: 'session-profile' },
    el('div', {},
      el('span', { class: 'avatar', 'aria-hidden': 'true' }, tabIcon('chat')),
      el('strong', { text: room.title }),
      el('small', { text: room.members.length + ' 位成员' + (moderator ? ' · ' + moderator.name + ' 主持' : '') })))
  return [profile, ...room.messages.map(message => groupMessageNode(room, message))]
}

const canComposeGroup = (room: DiscussionRoom) => room.state === 'idle' && !room.cleared && room.rounds < 3
const groupRetention = (room: DiscussionRoom) => '内容保留至 ' + (room.expiresAt ? new Date(room.expiresAt).toLocaleTimeString('zh-CN') : '—') + (room.cleared ? ' · 正文已清除' : '')
const groupProgress = (room: DiscussionRoom) => groupStateLabel(room.state) + ' · 第 ' + room.rounds + '/3 轮'

function updateGroupMessages(room: DiscussionRoom): void {
  const app = rootNode()
  const transcript = app.querySelector<HTMLElement>('[data-group-transcript]')
  if (transcript) {
    const top = transcript.scrollTop
    const follow = transcript.scrollHeight - transcript.clientHeight - top <= 24
    transcript.replaceChildren(...groupMessageNodes(room))
    transcript.scrollTop = follow ? transcript.scrollHeight : top
  }
  const send = app.querySelector<HTMLButtonElement>('[data-group-send]')
  if (send) send.disabled = state.groupBusy || !canComposeGroup(room) || !state.groupDraft.trim()
  const retention = app.querySelector('[data-group-retention]')
  if (retention) retention.textContent = groupRetention(room)
  const progress = app.querySelector('[data-group-progress]')
  if (progress) progress.textContent = groupProgress(room)
}

function groupRoomView(ticketHeader?: HTMLElement): Child[] {
  const room = state.room
  const config = state.config
  if (!ticketHeader && sessionCategory !== 'ticketRoom' && (!config || !phoneApi())) {
    setSessionCenterRoute('group')
    return groupsView()
  }
  const header = ticketHeader ?? topbar(room ? room.title : '群聊', room ? groupProgress(room) : state.groupError ? '读取失败' : '读取中…', [
    chatIconButton('refresh', '刷新', () => { void refreshRoom() }, { class: 'nav-action', disabled: state.groupBusy }),
    room && room.state !== 'closed' ? button('停止', () => { void stopRoom() }, { class: 'icon-button danger', disabled: state.groupBusy }) : null,
  ], backButton(returnToGroups))
  if (!room) {
    return [header, el('div', { class: 'card' }, el('p', { class: state.groupError ? 'banner error' : 'empty', role: 'status', text: state.groupError || '读取群聊…' }))]
  }
  if (!ticketHeader) header.querySelector('.title span')?.setAttribute('data-group-progress', '')
  const members = room.members.map((member) => el('span', {
    class: 'chip' + (member.id === room.moderatorId ? ' on' : ''),
    text: member.name + ' · ' + member.model.agent + (member.id === room.moderatorId ? ' · 主持' : ''),
  }))
  const composable = canComposeGroup(room)
  const input = el('input', {
    type: 'text', 'aria-label': '群聊消息',
    placeholder: '补充问题，由主持人继续组织…',
    value: state.groupDraft,
    maxlength: 8192,
    onInput: (event: Event) => {
      state.groupDraft = (event.target as HTMLInputElement).value
      send.disabled = !state.room || !canComposeGroup(state.room) || state.groupBusy || !state.groupDraft.trim()
    },
  }) as HTMLInputElement
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) void sendGroupMessage()
  })
  const send = button(state.groupBusy ? '发送中…' : '发送', () => { void sendGroupMessage() }, {
    class: 'primary',
    'data-group-send': '',
    disabled: !composable || state.groupBusy || !state.groupDraft.trim(),
  })
  const transcript = el('div', { class: 'transcript', 'data-group-transcript': '' }, ...groupMessageNodes(room))
  queueMicrotask(() => { if (transcript.isConnected) transcript.scrollTop = transcript.scrollHeight })
  return [
    header,
    ...(state.groupError ? [el('div', { class: 'banner error', text: state.groupError })] : []),
    el('div', { class: 'stat-row room-members', 'aria-label': '群成员' }, ...members),
    el('p', { class: 'notice', 'data-group-retention': '', text: groupRetention(room) }),
    transcript,
    el('div', { class: 'composer-wrap' },
      el('div', { class: 'composer' }, input, send),
    ),
  ]
}


function openGroupNew(): void {
  if (!phoneApi()) { toast('请先扫描电脑配对码', 'error'); return }
  groupRequests.invalidate()
  state.groupTitle = ''
  state.groupText = ''
  state.groupSelected = []
  state.groupPreview = null
  state.groupError = ''
  sessionCategory = 'group'
  state.view = 'groupNew'
  render()
  if (state.catalog.length === 0) {
    void loadRooms()
  }
}

function toggleGroupChoice(id: string): void {
  if (state.groupSelected.includes(id)) {
    state.groupSelected = state.groupSelected.filter((entry) => entry !== id)
  } else if (state.groupSelected.length >= 4) {
    toast('最多选 4 个成员', 'error')
  } else {
    state.groupSelected = [...state.groupSelected, id]
  }
  state.groupPreview = null
  render()
}

function chosenCatalog(): DiscussionCatalogItem[] {
  return state.groupSelected
    .map((id) => state.catalog.find((item) => item.id === id))
    .filter((item): item is DiscussionCatalogItem => item !== undefined)
}

async function previewGroup(): Promise<void> {
  const api = phoneApi()
  if (!api || state.groupBusy) return
  const chosen = chosenCatalog()
  if (chosen.length < 2) { toast('至少选 2 个成员', 'error'); return }
  const title = state.groupTitle.trim()
  const text = state.groupText.trim()
  if (!title) { toast('请填写群聊标题', 'error'); return }
  if (!text) { toast('请填写第一条消息', 'error'); return }
  await withGroupBusy(async current => {
    render()
    const input = buildPreviewInput({
      title,
      text,
      members: chosen.map((item) => ({ deviceId: item.deviceId, modelId: item.id })),
    })
    const result = await api.discussionAction({ action: 'preview', input })
    if (!current() || state.api !== api || state.view !== 'groupNew') return
    if (!result.ok) {
      toast(result.message, 'error')
      return
    }
    const preview = parsePreview(result.data.preview)
    if (!preview) { toast('预览结果无法识别', 'error'); return }
    state.groupPreview = preview
  })
  if (state.view === 'groupNew' && state.groupPreview) {
    rootNode().querySelector('#group-preview')?.scrollIntoView({ block: 'start' })
  }
}

async function createGroup(): Promise<void> {
  const api = phoneApi()
  const preview = state.groupPreview
  if (!api || !preview || state.groupBusy) return
  await withGroupBusy(async current => {
    render()
    const result = await api.discussionAction({ action: 'create', digest: preview.digest, key: newIdempotencyKey() })
    if (!current() || state.api !== api || state.view !== 'groupNew') return
    if (!result.ok) {
      toast(result.message, 'error')
      return
    }
    state.room = parseRoom(result.data.room)
    requestedRoomId = state.room?.id ?? null
    state.groupPreview = null
    state.view = 'groupRoom'
    state.groupDraft = ''
    if (state.room) startGroupPoll()
    void loadRooms()
    toast('群聊已创建')
  })
}

function groupNewView(): Child[] {
  if (!phoneApi()) {
    setSessionCenterRoute('group')
    return groupsView()
  }
  const header = topbar('新建群聊', '讨论模式', [], backButton(returnToGroups))
  const invalidatePreview = (): void => {
    state.groupPreview = null
    previewNode?.remove()
  }
  const titleInput = el('input', {
    disabled: state.groupBusy, id: 'group-title', type: 'text', value: state.groupTitle, placeholder: '群聊标题', maxlength: 200,
    onInput: (event: Event) => { state.groupTitle = (event.target as HTMLInputElement).value; invalidatePreview() },
  }) as HTMLInputElement
  const textInput = el('textarea', {
    disabled: state.groupBusy, id: 'group-topic', rows: 2, value: state.groupText, placeholder: '想讨论什么？', maxlength: 8192,
    onInput: (event: Event) => { state.groupText = (event.target as HTMLTextAreaElement).value; invalidatePreview() },
  }) as HTMLTextAreaElement
  const chosen = chosenCatalog()
  const catalogRows = state.catalog.map((item) => {
    const picked = state.groupSelected.includes(item.id)
    return el('button', {
      class: 'session' + (picked ? ' picked' : ''), 'aria-pressed': picked,
      disabled: state.groupBusy, onClick: () => { toggleGroupChoice(item.id) },
    },
    el('span', { class: 'dot' + (picked ? ' online' : '') }),
    el('span', { class: 'copy' },
      el('strong', { text: item.deviceName + ' · ' + agentLabel(item.agent) + (chosen[0]?.id === item.id ? ' · 主持' : '') }),
      el('span', { text: item.model + (item.reasoningEfforts.length > 0 ? ' · 思考：' + item.reasoningEfforts.map(effortLabel).join(' / ') : '') }),
    ),
    )
  })
  const preview = state.groupPreview
  const previewNode = preview
    ? el('div', { class: 'card', id: 'group-preview' },
      el('h2', { text: '确认共享范围' }),
      el('p', { class: 'notice', text: '下面的内容与本群后续回复会交给所选设备及其模型服务。每位成员使用独立、无工具的讨论环境。' }),
      el('pre', { class: 'tool', text: preview.text }),
      ...preview.members.map((member) => {
        const model = state.catalog.find((item) => item.id === member.model.id)
        return el('div', { class: 'row-between' },
          el('div', { class: 'label' },
            el('strong', { text: (model?.deviceName ?? member.deviceId) + ' · ' + member.model.agent + ' / ' + member.model.model }),
            el('span', { text: (member.id === preview.moderatorId ? '主持人' : '成员') + (member.reasoning ? ' · 思考：' + effortLabel(member.reasoning) : '') }),
          ),
          el('span', { class: 'chip', text: member.id === preview.moderatorId ? '主持' : '参与' }),
        )
      }),
      el('p', { class: 'banner', text: '确认后会立即开始群聊，最多 ' + preview.maxCalls + ' 次模型调用。' }),
      button(state.groupBusy ? '创建中…' : '确认并开始群聊', () => { void createGroup() }, {
        class: 'primary block', disabled: state.groupBusy,
      }),
    )
    : null
  return [
    header,
    ...(roomListError ? [el('div', { class: 'banner error', text: roomListError })] : []),
    el('div', { class: 'card' },
      el('h2', { text: '内容' }),
      el('div', { class: 'form' },
        el('div', { class: 'field' }, el('label', { for: 'group-title', text: '标题' }), titleInput),
        el('div', { class: 'field' }, el('label', { for: 'group-topic', text: '第一条消息' }), textInput),
      ),
    ),
    el('div', { class: 'card' },
      el('h2', { class: 'member-caption' }, '成员',
        el('span', { text: '已选 ' + chosen.length + '/4 · 首位为主持人' })),
      ...(catalogRows.length > 0 ? catalogRows : [el('p', { class: 'empty', text: roomListBusy ? '读取可用模型…' : '暂无可用模型；请返回群聊列表刷新。' })]),
      el('div', { class: 'choices' },
        button(state.groupBusy ? '读取中…' : '预览范围', () => { void previewGroup() }, {
          class: 'primary', disabled: state.groupBusy || chosen.length < 2,
        }),
      ),
    ),
    previewNode,
    el('p', { class: 'notice', text: '讨论模式：每位成员独立、无工具；主持人自动分工、收集回复并汇总。最多 3 轮。' }),
  ]
}

function settingsView(): Child[] {
  const config = state.config
  if (!config) { state.view = 'setup'; return setupView() }
  const hubInput = el('input', { type: 'url', inputmode: 'url', autocomplete: 'url', value: config.hubUrl }) as HTMLInputElement
  const tokenInput = el('input', { type: 'password', autocomplete: 'off', value: '', placeholder: config.token ? SETTINGS_TOKEN_PLACEHOLDER : '管理令牌' }) as HTMLInputElement
  const result = el('p', { class: 'empty', text: '' })
  const ticketInput = el('input', {
    type: 'text', autocomplete: 'off',
    placeholder: '粘贴配对链接或一次性票据', 'aria-label': '登录票据',
    value: '',
  }) as HTMLInputElement
  const accountResult = el('p', { class: 'empty', text: '' })
  const account = state.account && state.account.expiresAt > Date.now() ? state.account : null
  const accountCard = account
    ? el('div', { class: 'card' },
      el('h2', { text: '群聊账号' }),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' },
          el('strong', { text: '已登录' }),
          el('span', { text: (account.name ? account.name + ' · ' : '') + '到期 ' + new Date(account.expiresAt).toLocaleString('zh-CN') }),
        ),
        el('span', { class: 'chip on', text: '票据登录' }),
      ),
      el('p', { class: 'notice', text: '退出后，需重新获取登录票据才能再次登录此账号。' }),
      button('退出群聊账号', () => { void logoutAccount() }, { class: 'block danger' }),
    )
    : el('div', { class: 'card' },
      el('h2', { text: '群聊账号' }),
      el('p', { class: 'empty', text: state.groupError || (phoneApi() ? '手机已配对，可直接进入群聊。' : '使用电脑端生成的配对链接或登录票据。') }),
      el('div', { class: 'form' },
        el('div', { class: 'field' },
          el('label', { text: '登录票据' }),
          ticketInput,
          el('small', { text: '在电脑端获取配对链接或登录票据。票据在 60 秒内有效。' }),
        ),
        button(state.accountBusy ? '处理中…' : '登录群聊账号', () => {
          void (async () => {
            const raw = ticketInput.value.trim()
            if (/^marshal:\/\//i.test(raw)) {
              accountResult.textContent = '正在按配对链接配置…'
              await handleDeepLink(raw)
              accountResult.textContent = '配对链接已处理'
              return
            }
            const ticket = extractTicket(raw)
            if (!ticket) { accountResult.textContent = '请粘贴配对链接或登录票据'; return }
            accountResult.textContent = '正在登录…'
            const ok = await loginTicket(ticket)
            if (!ok) accountResult.textContent = '登录失败，请看下方提示。'
          })()
        }, { class: 'primary block', disabled: state.accountBusy }),
        accountResult,
      ),
    )



  return [
    topbar('设置', hubLabel(config.hubUrl), [], backButton('home')),
    themeCard(),
    el('div', { class: 'card' },
      el('h2', { text: '连接' }),
      el('div', { class: 'form' },
        el('div', { class: 'field' }, el('label', { text: 'Hub 地址' }), hubInput),
        el('details', {},
          el('summary', { text: '高级：管理令牌' }),
          el('div', { class: 'field' }, tokenInput,
            el('small', { text: '管理令牌可控制全部设备。日常使用建议扫码配对。' })),
        ),
        el('div', { class: 'settings-actions' },
          button('测试连接', () => { void testSettings(hubInput, tokenInput, result) }),
          button('保存', () => { void saveSettings(hubInput, tokenInput, result) }, { class: 'primary' })),
        result,
      ),
    ),
    accountCard,
    el('div', { class: 'card' }, el('h2', { text: '安全' }), appLockRow(config),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' }, el('strong', { text: '局域网工作台' }), el('span', { text: config.lanBridge ? '已打开，可连接同一网络的电脑' : '默认关闭' })),
        button(config.lanBridge ? '关闭' : '打开', () => {
          void saveConfigPatch({ lanBridge: !config.lanBridge }).then(saved => {
            adoptConfig(saved)
            render()
          }).catch(() => toast('局域网工作台偏好未能保存', 'error'))
        }, { class: 'icon-button' }),
      ),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '节点' }),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' }, el('strong', { text: '角色' }), el('span', { text: '手机端' })),
        el('span', { class: 'chip on', text: '只出站' }),
      ),
      el('div', { class: 'row-between' },
        el('div', { class: 'label' }, el('strong', { text: '连接' }), el('span', { text: 'HTTPS · SSE' })),
        el('span', { class: 'chip', text: '无入站端口' }),
      ),
      el('p', { class: 'notice', text: '会话在电脑上运行，手机用于查看进度和发送指令。' }),
    ),
    el('div', { class: 'card' },
      el('h2', { text: '关于' }),
      el('p', { class: 'empty', text: APP_TITLE + '  ' + APP_VERSION + (inNativeShell() ? '' : ' · 浏览器预览') }),
      el('p', { class: 'notice', text: CLIENT_ONLY_NOTE }),
      el('div', { class: 'form' },
        button('在浏览器中打开调度中心', () => { void openExternal(consoleUrl(config.hubUrl)) }, { class: 'block' }),
        button('清除本地数据', () => { void wipeData() }, { class: 'block danger' }),
      ),
    ),
  ]
}

function readSettings(hubInput: HTMLInputElement, tokenInput: HTMLInputElement, config: MarshalConfig) {
  const hub = normalizeHubUrl(hubInput.value)
  if (!hub.ok) return hub
  const token = resolveSettingsToken({ typed: tokenInput.value, saved: config.token, previousHub: config.hubUrl, nextHub: hub.value })
  if (!token.ok) return token
  return { ok: true as const, hubUrl: hub.value, token: token.token }
}

async function testSettings(hubInput: HTMLInputElement, tokenInput: HTMLInputElement, result: HTMLElement): Promise<void> {
  if (!state.config) return
  const parsed = readSettings(hubInput, tokenInput, state.config)
  if (!parsed.ok) { result.textContent = parsed.error; return }
  result.textContent = '正在连接…'
  const devices = await new MarshalApi(parsed).devices()
  result.textContent = devices.ok ? '连接成功：' + devices.data.length + ' 台设备。' : devices.message
}

async function saveSettings(hubInput: HTMLInputElement, tokenInput: HTMLInputElement, result: HTMLElement): Promise<void> {
  const config = state.config
  if (!config) return
  const parsed = readSettings(hubInput, tokenInput, config)
  if (!parsed.ok) { result.textContent = parsed.error; return }
  const hubChanged = parsed.hubUrl !== config.hubUrl
  const patch = {
    hubUrl: parsed.hubUrl,
    token: parsed.token,
    ...(hubChanged ? { account: null } : {}),
  }
  let next: MarshalConfig
  try {
    next = await saveConfigPatch(patch)
  } catch (error) {
    result.textContent = '保存失败：' + (error instanceof Error ? error.message : '未知错误')
    return
  }
  adoptConfig(next)
  toast('已保存')
  await enterApp()
}

async function wipeData(): Promise<void> {
  if (!await confirmInApp('清除本地数据？', '这会移除这台手机的配对、账号和偏好设置。电脑上的会话和工单会保留。', '清除')) return
  try {
    await clearBridgeDevice()
    await writePinGuard(null)
    await accountLogin.clear()
  } catch {
    toast('未能清除全部本地数据，请重试', 'error')
    return
  }
  sessionGeneration++
  state.session = null
  state.messages = []
  state.attachments = []
  draft = ''
  roster = []
  memoryEntries = []
  memoryMember = null
  resetPin()
  summaryCap.reset()
  clearConfigReadError()
  closeMainStream()
  resetGroups()
  clearTimeout(boardPoll)
  state.config = null
  sessionCategory = 'single'
  officeMode = true
  managedFoldState.clear()
  applyTheme('system')
  state.api = null
  resetTicketBoard()
  pendingInputs = createPendingInputs()
  state.devices = []
  state.sessions = []
  state.account = null
  state.view = 'setup'
  render()
  toast('本地数据已清除')
}

/* ------------------------------ 应用锁 ------------------------------ */

function openLockSetup(): void {
  state.lockPurpose = 'set-new'
  state.pinDraft = ''
  state.pinError = ''
  pinBuffer = ''
  state.view = 'lock'
  render()
}

function disableLock(): void {
  if (!state.config?.lock) return
  state.lockPurpose = 'disable'
  state.pinError = ''
  pinBuffer = ''
  state.view = 'lock'
  render()
}

async function persistLock(lock: LockRecord | null): Promise<void> {
  adoptConfig(await saveConfigPatch({ lock }))
}

let pinBuffer = ''
let checkingPin = false
function resetPin(): void {
  state.lockPurpose = 'unlock'
  state.pinDraft = pinBuffer = state.pinError = ''
}

function cancelPin(): void {
  if (checkingPin) return
  const unlock = state.lockPurpose === 'unlock'
  resetPin()
  if (unlock) { render(); void exitApp(); return }
  state.view = 'settings'
  render()
}

function lockView(): Child[] {
  const dots = el('div', { class: 'pin-dots' })
  const title = ({
    unlock: '输入 6 位 PIN 解锁',
    'set-new': '设置 6 位 PIN',
    'set-confirm': '再输入一次确认',
    disable: '输入当前 PIN 以关闭应用锁',
  } as const)[state.lockPurpose]
  const message = el('p', { class: 'pin-prompt', role: 'status', text: state.pinError || title })

  const refreshDots = (): void => {
    clear(dots)
    for (let index = 0; index < 6; index += 1) {
      dots.append(el('span', { class: 'pin-dot' + (index < pinBuffer.length ? ' filled' : '') }))
    }
  }

  const finish = async (): Promise<void> => {
    const config = state.config
    if (!config) return
    const purpose = state.lockPurpose
    const pin = pinBuffer
    pinBuffer = ''
    if (purpose === 'set-new') {
      if (!isValidPin(pin)) { state.pinError = 'PIN 需要 6 位数字'; render(); return }
      state.pinDraft = pin
      state.lockPurpose = 'set-confirm'
      state.pinError = ''
      render()
      return
    }
    if (purpose === 'set-confirm') {
      if (pin !== state.pinDraft) {
        state.pinError = '两次输入不一致，请重来'
        state.pinDraft = ''
        state.lockPurpose = 'set-new'
        render()
        return
      }
      await persistLock(await createLock(pin))
      if (state.lockPurpose !== purpose) return
      resetPin()
      state.view = 'settings'
      render()
      toast('应用锁已开启')
      return
    }
    if (!config.lock) { state.view = 'home'; render(); return }
    const guard = await readPinState()
    if (guard.until > Date.now()) {
      state.pinError = '请等待 ' + Math.ceil((guard.until - Date.now()) / 1000) + ' 秒后再试'
      render()
      return
    }
    const ok = await verifyPin(pin, config.lock)
    if (!ok) {
      const failures = guard.failures + 1
      const until = Date.now() + pinDelay(failures)
      await writePinGuard(JSON.stringify({ failures, until }))
      state.pinError = 'PIN 不正确，请等待 ' + Math.ceil(pinDelay(failures) / 1000) + ' 秒'
      render()
      return
    }
    await writePinGuard(null)
    if (purpose === 'disable') {
      await persistLock(null)
      if (state.lockPurpose !== purpose) return
      resetPin()
      state.view = 'settings'
      render()
      toast('应用锁已关闭')
      return
    }
    state.pinError = ''
    state.pendingDeepLink = null
    await enterApp()
  }

  const press = (digit: string): void => {
    if (checkingPin || pinBuffer.length >= 6) return
    pinBuffer += digit
    refreshDots()
    if (pinBuffer.length < 6) return
    checkingPin = true
    void finish().catch(() => {
      pinBuffer = ''
      state.pinError = '未能保存本机应用锁，请重试。'
      render()
    }).finally(() => { checkingPin = false })
  }

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
  refreshDots()
  return [el('div', { class: 'lock' },
    brand(),
    message,
    dots,
    el('div', { class: 'keypad' },
      ...keys.map((digit) => el('button', { text: digit, onClick: () => press(digit) })),
      el('button', { class: 'plain', text: '取消', onClick: cancelPin }),
      el('button', { text: '0', onClick: () => press('0') }),
      el('button', { class: 'plain', text: '删除', onClick: () => { pinBuffer = pinBuffer.slice(0, -1); refreshDots() } }),
    ),
  )]
}

export { sameTarget }
export type { SessionRow }
