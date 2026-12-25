import type { Employee } from './office-team.ts'

type Mode = Employee['mode']
type Point = { x: number; z: number }
type Phase = 'desk' | 'outbound' | 'visit' | 'return' | 'lift' | 'stand'
type Stop = { kind: 'meeting' | 'sofa' | 'water' | 'colleague'; row: number; approach: Point[]; yaw: number; host?: number }
const point = (x: number, z: number) => ({ x, z })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const seatPitch = 3.3
export const rowPitch = 3.4
const aisle = (row: number) => row * rowPitch - 1.27
const typing = ['洗稿中', '查实时热点', '改代码中', '跑测试中']
const errands = {
  meeting: ['去开会', '开会中'], sofa: ['去沙发歇会', '沙发小憩'],
  water: ['接水去', '接水中'], colleague: ['串门请教', '讨论方案'],
}

// Distances along the same polyline can be traversed in either direction.
// A new task can recall a walker halfway through any leg without cutting a corner.
function route(points: Point[]) {
  const legs = points.map((p, i) => i ? distance(points[i - 1], p) : 0)
  const length = legs.reduce((a, b) => a + b, 0)
  function at(d: number, out: Point) {
    for (let i = 1; i < points.length; i++) {
      if (d > legs[i] || !legs[i]) { d -= legs[i]; continue }
      const a = points[i - 1], b = points[i]
      out.x = a.x + (b.x - a.x) * d / legs[i]
      out.z = a.z + (b.z - a.z) * d / legs[i]
      return
    }
    const end = points[points.length - 1]
    out.x = end.x
    out.z = end.z
  }
  return { length, at }
}

/** Scene animation only. Session state and availability always come from the host. */
export function createOfficeWalks(modes: Mode[], columns: number, random = Math.random) {
  const rows = Math.ceil(modes.length / columns), last = (rows - 1) * rowPitch
  const half = (13 + (columns - 3) * seatPitch) / 2
  const side = half - 1.15
  const people = modes.map((mode, i) => {
    const row = Math.floor(i / columns)
    const seats = Math.min(columns, modes.length - row * columns)
    const home = point((i % columns - (seats - 1) / 2) * seatPitch, row * rowPitch)
    const door = point(home.x + (home.x < 0 ? -1.04 : 1.04), home.z)
    const seated = mode === 'work' || mode === 'idle'
    return {
      ...(seated ? home : door), home, door, row, mode, yaw: 0, stride: 0, walking: false,
      phase: (seated ? 'desk' : 'stand') as Phase, stop: undefined as Stop | undefined,
      path: route([home, door]), progress: seated ? 0 : distance(home, door),
      pace: 1.85 + random() * .38, pause: 0, available: -random(), lift: 0,
      next: i % 4, task: i % typing.length, change: 3 + random() * 4,
    }
  })
  type Walker = typeof people[number]
  const sofa = 2.95 - half, tap = half - 3.15
  // Match the front two stools, the open side of the sofa and the water tap in office-space.
  const stops: Stop[][] = [
    [-1, 1].map(s => ({
      kind: 'meeting', row: rows, yaw: -s * Math.PI / 3,
      approach: [point(s * 1.325, last + 2.985)],
    })),
    [{ kind: 'water', row: 0, yaw: Math.PI, approach: [point(tap, -2.36)] }],
    people.map(({ home, row }, host) => ({
      kind: 'colleague', row, host, yaw: home.x < 0 ? -1.35 : 1.35,
      approach: [point(home.x + (home.x < 0 ? 1.05 : -1.05), home.z - .18)],
    })),
    [{ kind: 'sofa', row: rows, yaw: .08, approach: [
      point(-side, last + 4.86), point(sofa, last + 4.86), point(sofa, last + 3.65),
    ] }],
  ]

  function via(w: Walker, row: number, x: number, lane: number) {
    const from = aisle(w.row), to = aisle(row)
    const points = [w.home, w.door, point(w.door.x, from)]
    if (w.row !== row) points.push(point(lane, from), point(lane, to))
    points.push(point(x, to))
    return points
  }

  let time = 0, retry = 0
  function speed(w: Walker) { return w.mode === 'idle' ? w.pace : 4.1 }
  function trajectory(w: Walker, seconds: number) {
    if (w.phase === 'return') return Math.max(0, w.progress - seconds * speed(w))
    const d = w.progress + seconds * w.pace
    return Math.min(d, w.path.length, Math.max(0, 2 * w.path.length + w.pace * w.pause - d))
  }

  // Check the round trip when leaving a desk, not every frame. Prefer another
  // destination or the opposite corridor over sending two people through each other.
  const a = point(0, 0), b = point(0, 0)
  function free(w: Walker, path: ReturnType<typeof route>, pause: number) {
    // Stagger pauses so two of the three travelling employees keep moving.
    const arrival = path.length / w.pace
    const end = 2 * arrival + pause
    for (const other of people) {
      if (other.phase !== 'outbound' && other.phase !== 'visit') continue
      const start = (other.path.length - other.progress) / other.pace
      if (arrival < start + other.pause + .2 && arrival + pause + .2 > start) return false
    }
    for (let t = .15; t < end; t += .2) {
      path.at(Math.min(t * w.pace, path.length, (end - t) * w.pace), a)
      for (const other of people) {
        if (other === w || other.phase === 'lift') continue
        if (other.phase === 'desk' || other.phase === 'stand') {
          b.x = other.x; b.z = other.z
        } else other.path.at(trajectory(other, t), b)
        if ((a.x - b.x) ** 2 + (a.z - b.z) ** 2 < .98 ** 2) return false
      }
    }
    return true
  }
  function depart(w: Walker) {
    const pause = 3 + random() * 1.5
    for (let offset = 0; offset < stops.length; offset++) {
      const index = (w.next + offset) % stops.length
      for (const stop of stops[index]) {
        if (stop.host != null && (people[stop.host] === w || people[stop.host].phase !== 'desk')) continue
        if (people.some(other => other.stop === stop)) continue
        const x = stop.approach[0].x
        const near = w.door.x + x < 0 ? -side : side
        for (const lane of w.row === stop.row ? [near] : [near, -near]) {
          const path = route([...via(w, stop.row, x, lane), ...stop.approach])
          if (!free(w, path, pause)) continue
          w.phase = 'outbound'
          w.available = Infinity
          w.walking = true
          w.path = path
          w.stop = stop
          w.next = (index + 1) % stops.length
          w.progress = 0
          w.pause = pause
          return true
        }
      }
    }
    return false
  }
  function settle(w: Walker) {
    const seated = w.mode === 'idle' || w.mode === 'work'
    const end = seated ? w.home : w.door
    w.phase = seated ? 'desk' : 'stand'
    w.x = end.x
    w.z = end.z
    w.progress = seated ? 0 : distance(w.home, w.door)
    w.stop = undefined
    // An initial Hub connection often resolves all away seats together.
    // Only rest after an actual outing or a drop, not after connecting.
    if (w.available === Infinity) w.available = time + 3.5 + random() * 2.5
    w.lift = 0
  }
  function recall(w: Walker) {
    w.phase = 'return'
    w.pause = 0
  }
  function setMode(i: number, mode: Mode) {
    const w = people[i]
    if (w.mode === mode) return
    w.mode = mode
    if (w.phase === 'lift') return
    if (w.phase === 'desk' || w.phase === 'stand') w.path = route([w.home, w.door])
    recall(w)
  }
  function pickUp(i: number) {
    const w = people[i]
    w.phase = 'lift'
    w.available = Infinity
    w.stop = undefined
    w.walking = false
  }
  function drag(i: number, x: number, z: number) {
    const w = people[i]
    if (w.phase !== 'lift') return
    w.x = clamp(x, .56 - half, half - .56)
    w.z = clamp(z, -2.52, last + 5.06)
  }
  function release(i: number) {
    const w = people[i]
    if (w.phase !== 'lift') return
    // Land on the nearest clear aisle, even if the pointer is over furniture.
    // Include both side paths, cross aisles, and the open strip behind the lounge.
    let best = Infinity
    const land = (points: Point[]) => {
      const p = points[points.length - 1]
      const cost = distance(p, w) + (people.some(o => o !== w && distance(o, p) < .9) ? 1.6 : 0)
      if (cost >= best) return
      best = cost
      w.path = route(points)
    }
    land([w.home, w.door])
    const x = clamp(w.x, -side, side)
    for (let row = 0; row <= rows; row++) {
      const lane = w.door.x + x < 0 ? -side : side
      land(via(w, row, x, lane))
    }
    for (const lane of [-side, side]) {
      const z = clamp(w.z, aisle(0), aisle(rows))
      land([...via(w, w.row, lane, lane), point(lane, z)])
      const access = lane < 0 ? -side : 2.36
      land([...via(w, rows, access, lane), point(access, clamp(w.z, aisle(rows), last + 4.86))])
    }
    w.progress = w.path.length
    recall(w)
  }

  function advance(dt: number, reduced: boolean, held = -1) {
    time += dt
    let walkers = 0, idle = 0
    for (const [i, w] of people.entries()) {
      w.walking = false
      if (w.phase === 'lift') {
        w.lift = Math.min(1, w.lift + dt * 6)
        continue
      }
      if (held === i) continue
      if (w.mode === 'idle') idle++
      if (reduced) {
        if ((w.phase !== 'desk' && w.phase !== 'stand') || w.lift) settle(w)
        w.yaw = -.18
        continue
      }
      if (w.phase === 'desk' && time > w.change) {
        w.task = (w.task + 1) % typing.length
        w.change = time + 4 + random() * 3
      }
      const x = w.x, z = w.z
      if (w.phase === 'visit') {
        w.pause -= dt
        if (w.pause <= 0) recall(w)
      }
      if (w.phase === 'outbound') {
        w.progress = Math.min(w.path.length, w.progress + dt * w.pace)
        w.path.at(w.progress, w)
        if (w.progress === w.path.length) w.phase = 'visit'
      } else if (w.phase === 'return') {
        const end = w.mode === 'wait' || w.mode === 'away' ? distance(w.home, w.door) : 0
        if (w.lift > 0) {
          const part = Math.min(1, dt * 5 / w.lift)
          w.lift = Math.max(0, w.lift - dt * 5)
          w.path.at(w.progress, a)
          w.x += part * (a.x - x)
          w.z += part * (a.z - z)
          continue
        }
        w.progress += clamp(end - w.progress, -dt * speed(w), dt * speed(w))
        w.path.at(w.progress, w)
        if (Math.abs(w.progress - end) < 1e-6) settle(w)
      }
      const d = Math.hypot(w.x - x, w.z - z)
      if (d > .0001 && (w.phase === 'outbound' || w.phase === 'return')) {
        w.walking = true
        w.stride += d * 7.3
        if (w.mode === 'idle') walkers++
      }
      const yaw = w.walking ? Math.atan2(w.x - x, w.z - z) : w.phase === 'visit' ? w.stop!.yaw : -.18
      const angle = yaw - w.yaw
      w.yaw += Math.atan2(Math.sin(angle), Math.cos(angle)) * (1 - Math.exp(-dt * 12))
    }
    // Rotate the longest-rested employees first.
    const goal = Math.min(idle, 3) - Number(people.some(w => w.phase === 'visit'))
    if (reduced || walkers >= goal || time < retry) return
    const ready = people.filter((w, i) => w.mode === 'idle' && w.phase === 'desk' && i !== held && w.available <= time)
      .sort((a, b) => a.available - b.available)
    for (const w of ready) {
      // Keep the host at their desk until their visitor starts back.
      if (people.some(v => v.stop?.host != null && people[v.stop.host] === w && v.phase !== 'return')) continue
      if (depart(w) && ++walkers >= goal) return
    }
    retry = time + .18
  }

  function activity(i: number, label: string) {
    const w = people[i]
    if (w.phase === 'lift') return '被拎起来了'
    if (w.mode === 'away' || w.mode === 'wait') return label
    if (w.phase === 'return') return '回工位'
    if (w.stop) return errands[w.stop.kind][Number(w.phase === 'visit')]
    return typing[w.task]
  }
  return { people, advance, setMode, pickUp, drag, release, activity }
}
