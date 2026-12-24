import { button, el, formatTime, toast, type Child } from './dom.ts'
import { sessionTitle, type RosterEntry, type SessionRow } from './marshal.ts'
import { employeeKey, type Employee } from './office-team.ts'
import { BOARD_STATUS_LABELS, type Ticket } from './tickets.ts'

type Scene = ReturnType<typeof import('./office-scene.ts').mountOfficeScene>
type Actions = {
  icon: (name: string) => SVGElement
  list: () => void
  menu: () => void
  nodes: () => void
  refresh: () => void
  employee: (key: string) => void
  ticket: (item: Ticket) => void
  board: () => void
}
const floorSize = 12
const portraits = new Map<number, { url: string; tint: string }>()
// Search and host filters can reorder the directory. Keep the last office look
// for each employee without retaining their session or starting a new scene.
const looks = new Map<string, number>()
export function directoryAvatar(member: RosterEntry) {
  const index = looks.get(employeeKey(member))
  if (index === undefined || !portraits.has(index)) return null
  const node = el('span', { class: 'office-avatar', 'aria-hidden': 'true' })
  paint(node, index)
  return node
}
function paint(face: HTMLElement, index: number) {
  const portrait = portraits.get(index)
  if (!portrait) return
  face.style.backgroundImage = 'url(' + portrait.url + ')'
  face.style.setProperty('--uniform', portrait.tint)
  face.textContent = ''
}
function avatar(person: Employee) {
  const index = (person.seat - 1) % floorSize
  const node = el('span', { class: 'office-avatar', 'aria-hidden': 'true', 'data-look': index,
    text: Array.from(person.member.name)[0] })
  paint(node, index)
  return node
}
function status(person: Employee) {
  return el('span', { class: 'office-state', 'data-mode': person.mode, text: person.label })
}
const seatLabel = (p: Employee) => '工位 ' + String(p.seat).padStart(2, '0')

/** Keep the WebGL surface and camera alive across incremental Hub renders. */
export class Office {
  private surface = el('section', { class: 'office-stage', 'aria-label': '三维办公室' })
  private scene?: Scene
  private refreshActivity?: (members: Employee[]) => void
  private signature = ''
  private generation = 0
  private floor = 0
  private focus = -1
  private failed = false
  team: Employee[] = []
  private readonly appearance = matchMedia('(prefers-color-scheme: dark)')
  private readonly onAppearanceChange = () => this.showFloor()
  constructor(private actions: Actions) {
    this.appearance.addEventListener('change', this.onAppearanceChange)
  }

  dispose() {
    this.appearance.removeEventListener('change', this.onAppearanceChange)
    this.clearScene()
  }

  private clearScene() {
    this.generation++
    this.signature = ''
    this.scene?.dispose()
    this.scene = undefined
    this.refreshActivity = undefined
  }

  private showFloor() {
    const stage = this.surface
    const floors = Math.ceil(this.team.length / floorSize)
    this.floor = Math.min(this.floor, Math.max(0, floors - 1))
    const members = this.team.slice(this.floor * floorSize, (this.floor + 1) * floorSize)
    const dark = getComputedStyle(document.documentElement).colorScheme === 'dark'
    const signature = JSON.stringify([this.floor, floors, dark, members.map(p => [p.key, p.member.name])])
    if (signature === this.signature) {
      this.refreshActivity?.(members)
      return
    }
    this.clearScene()
    this.signature = signature
    stage.replaceChildren()
    stage.hidden = !members.length
    stage.dataset.rows = String(Math.ceil(members.length / 3))
    if (!members.length) return
    const generation = this.generation
    const failed = () => {
      if (generation !== this.generation) return
      this.failed = true
      this.clearScene()
      stage.classList.add('no-3d')
      stage.replaceChildren(el('p', { text: '三维场景暂不可用，可从团队名单打开会话。' }))
    }
    if (this.failed) { failed(); return }
    const actors = members.map(person => {
      const pin = el('button', { class: 'office-pin', type: 'button', hidden: true, 'aria-haspopup': 'dialog',
        'aria-label': seatLabel(person) + ' ' + person.member.name + ' ' + person.label,
        title: person.member.name + ' · 轻点看详情，长按可拖动',
        'data-mode': person.mode, onClick: () => this.actions.employee(person.key) },
        el('span', {}, el('b', { text: person.member.name }), el('small')))
      stage.append(pin)
      return { person, pin }
    })
    const overview = button('全景', () => this.scene?.overview(), { class: 'office-overview', 'aria-pressed': true })
    const patrol = button('巡查', () => this.scene?.patrol(), { class: 'office-patrol', 'aria-pressed': false })
    const badge = button('', () => this.actions.employee(members[this.focus].key), { class: 'office-focus', hidden: true })
    const controls = el('div', { class: 'office-controls' }, floors > 1 ? button((this.floor + 1) + ' / ' + floors + ' 层',
      () => { this.floor = (this.floor + 1) % floors; this.focus = -1; this.showFloor() }, { 'aria-label': '切换楼层' }) : null,
      el('div', { class: 'office-camera', role: 'group', 'aria-label': '视角' }, overview, patrol))
    const change = (focus: number) => {
      this.focus = focus
      patrol.setAttribute('aria-pressed', String(focus >= 0))
      overview.setAttribute('aria-pressed', String(focus < 0))
      badge.hidden = focus < 0
      if (focus >= 0) {
        const person = members[focus]
        badge.replaceChildren(avatar(person), el('b', { text: person.member.name }), status(person))
      }
    }
    this.refreshActivity = next => {
      if (members.every((p, i) => p.mode === next[i].mode && p.label === next[i].label)) return
      actors.forEach((actor, i) => {
        const person = next[i]
        members[i] = actor.person = person
        actor.pin.dataset.mode = person.mode
        actor.pin.setAttribute('aria-label', seatLabel(person) + ' ' + person.member.name + ' ' + person.label)
      })
      this.scene?.updateActivity(members)
      change(this.focus)
    }
    const loading = el('span', { class: 'office-loading', text: '轻点查看详情，长按拖动小人' })
    stage.append(controls, badge, loading)
    void import('./office-scene.ts').then(({ mountOfficeScene }) => {
      if (generation !== this.generation) return
      this.scene = mountOfficeScene(stage, actors, dark, (i, url, tint) => {
        const index = (members[i].seat - 1) % floorSize
        portraits.set(index, { url, tint })
        document.querySelectorAll<HTMLElement>(`.office-avatar[data-look="${index}"]`).forEach(el => paint(el, index))
      }, change, failed)
      loading.remove()
      if (this.focus >= 0 && this.focus < members.length) {
        const focus = this.focus
        for (let i = 0; i <= focus; i++) this.scene.patrol()
      } else change(-1)
    }).catch(failed)
  }

  view(team: Employee[], scope: Child, tickets: Ticket[], message: string, hasHost: boolean): Child[] {
    this.team = team
    looks.clear()
    for (const person of team) looks.set(person.key, (person.seat - 1) % floorSize)
    this.showFloor()
    const a = this.actions
    const working = team.filter(p => p.mode === 'work').length
    const waiting = team.filter(p => p.mode === 'wait').length
    const title = el('header', { class: 'office-header' },
      el('div', { class: 'office-title' }, el('h1', { text: 'Agent 总部' }), el('div', { class: 'office-scope' }, scope)),
      el('div', { class: 'office-tools' },
        el('button', { class: 'office-list-toggle', 'aria-label': '智能体列表', onClick: a.list }, a.icon('list')),
        el('button', { class: 'office-menu', 'aria-label': '更多操作', onClick: a.menu }, a.icon('more'))))
    const roster = el('section', { class: 'office-section' },
      el('header', {}, el('h2', { text: '我的团队' }), el('span', { text: team.length + ' 人' }),
        el('b', { class: 'office-count' },
          el('span', { 'data-mode': working ? 'work' : 'idle', text: working + ' 工作中' }),
          waiting ? el('span', { 'data-mode': 'wait', text: waiting + ' 待处理' }) : null)),
      el('div', { class: 'office-rows' }, ...team.map(person =>
        el('button', { type: 'button', class: 'office-person', 'aria-haspopup': 'dialog',
          onClick: () => a.employee(person.key) }, avatar(person),
          el('span', { class: 'office-desc' }, el('strong', { text: person.member.name }),
            el('small', { text: [seatLabel(person), person.member.model?.split('/').pop() || person.host].join(' · ') })),
          status(person), a.icon('down')))))
    const records = el('section', { class: 'office-section' },
      el('header', {}, el('h2', { text: '派活记录' }), button('全部工单', a.board)),
      el('div', { class: 'office-rows' }, ...tickets.slice(0, 5).map(item =>
        el('button', { class: 'office-ticket', onClick: () => a.ticket(item) },
          el('span', { text: item.title }), el('small', { text: BOARD_STATUS_LABELS[item.status] ?? item.status })))))
    const empty = !team.length && el('section', { class: 'office-empty' },
      a.icon(hasHost ? 'agents' : 'monitor'),
      el('h2', { text: hasHost ? '暂无智能体' : '尚未连接主机' }),
      el('p', { role: 'status', text: message || (hasHost
        ? '主机完成同步后，团队会出现在这里。' : '请在电脑上启动调度官，再刷新团队。') }),
      el('div', {},
        button('前往节点', a.nodes, { class: hasHost ? 'ghost' : 'primary' }),
        button('刷新团队', a.refresh, { class: hasHost ? 'primary' : 'ghost' })))
    return [title, this.surface, team.length ? roster : empty, tickets.length ? records : null]
  }
}

export function employeeSheet(person: Employee, close: () => void, memory: () => void,
  open: (session: SessionRow | undefined, text: string) => void) {
  const title = el('header', {}, avatar(person),
    el('div', {}, el('h2', { text: person.member.name }), el('div', { class: 'office-meta' },
      el('span', { text: seatLabel(person) }), status(person))),
    button('×', close, { class: 'office-close', 'aria-label': '关闭' }))
  const selected = el('select', { 'aria-label': '派活会话' },
    el('option', { value: '', text: '专属对话' }),
    ...person.sessions.map((s, i) => el('option', { value: String(i + 1), text: sessionTitle(s) })))
  const input = el('textarea', { placeholder: '输入任务内容…', 'aria-label': '任务内容', rows: 3 })
  const choose = () => person.sessions[Number(selected.value) - 1]
  const dispatch = button('派活', () => {
    if (!input.value.trim()) { input.focus(); return }
    open(choose(), input.value.trim())
  }, { class: 'office-dispatch', disabled: true })
  const update = (current: Employee) => {
    title.querySelector('.office-state')?.replaceWith(status(current))
    const row = choose()
    const running = row ? row.running : current.direct?.running ?? current.member.status === 'running'
    const blocked = current.mode === 'away' || running || (!row && current.mode === 'wait')
    dispatch.disabled = !input.value.trim() || blocked
    dispatch.textContent = current.mode === 'away' ? current.label : running ? '正在执行' : blocked ? current.label : '派活'
  }
  let latest = person
  selected.addEventListener('change', () => update(latest))
  input.addEventListener('input', () => update(latest))
  const content = el('div', { class: 'office-sheet-inner' }, title,
    el('p', { text: [person.host, person.member.model?.split('/').pop()].filter(Boolean).join(' · ') }),
    person.member.brief ? el('p', { class: 'office-brief', text: person.member.brief }) : null,
    el('div', { class: 'office-target' }, el('b', { text: '对话' }), button('查看记忆', memory)),
    person.sessions.length ? selected : el('div', { class: 'office-direct',
      text: person.direct?.updatedAt ? '专属对话 · ' + formatTime(person.direct.updatedAt) : '专属对话' }),
    input, el('div', { class: 'office-actions' },
      button('进入对话', () => {
        if (input.value.trim()) { toast('请先派活或清空任务内容'); return }
        open(choose(), '')
      }, { class: 'office-chat' }), dispatch))
  return { content, refresh(current: Employee) { latest = current; update(current) } }
}
