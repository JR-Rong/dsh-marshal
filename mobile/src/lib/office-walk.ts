import type { Employee } from './office-team.ts'

type Mode = Employee['mode']
export const seatPitch = 3.3
export const rowPitch = 3.4
const stepTo = (from: number, to: number, step: number) => from + Math.sign(to - from) * Math.min(Math.abs(to - from), step)

/**
 * Each desk opens onto a cross aisle behind its chair. The ends of the aisle
 * bend along the walls, all the way to the lounge on the final row. Allocate
 * non-overlapping stretches so even simultaneous recalls need no path search.
 */
export function createWalk(index: number, count: number, columns: number, initial: Mode, random = Math.random) {
  const row = Math.floor(index / columns)
  const col = index % columns
  const seats = Math.min(columns, count - row * columns)
  const x = (col - (seats - 1) / 2) * seatPitch, z = row * rowPitch
  const edge = (columns - 1) * seatPitch / 2 + 2.05
  const aisle = 1.25
  const end = edge + aisle + (index - col + seats === count ? 3.25 : .42)
  const left = col === 0, right = col === seats - 1
  const exit = x + (left && !right ? -1.02 : 1.02)
  const min = left ? -end : right ? x + .4 : x - (col === 1 ? 1.84 : 1.02)
  const max = right ? end : left ? x - .4 : x + (col === seats - 2 ? 1.84 : 1.02)

  // Signed distance along the cross aisle, followed by the short private path
  // beside the chair. Reverse these two legs in order when returning to work.
  let along = initial === 'idle' ? min + (.2 + random() * .6) * (max - min) : exit
  let access = initial === 'work' ? 0 : initial === 'idle' ? 1 + aisle : 1
  let goal = along, pause = random() * 1.6
  const pace = 1.05 + random() * .42
  const state = { x, z, yaw: 0, walking: false, seated: initial === 'work', stride: 0 }
  function advance(mode: Mode, dt: number, reduced: boolean) {
    const idle = mode === 'idle'
    const previousX = state.x, previousZ = state.z
    if (reduced) {
      along = idle ? (min + max) / 2 : exit
      access = mode === 'work' ? 0 : idle ? 1 + aisle : 1
      goal = along
    } else if (!idle) {
      goal = exit
      pause = 0
      along = stepTo(along, exit, dt * 3.3)
      if (along === exit) access = stepTo(access, mode === 'work' ? 0 : 1, dt * 2.8)
    } else if (access < 1 + aisle) {
      access = stepTo(access, 1 + aisle, dt * pace)
    } else if (along === goal) {
      pause -= dt
      if (pause <= 0) {
        // A stroll always takes us somewhere different. Vary the pauses and
        // turning points independently, including for agents on the same row.
        const margin = random() * Math.min(1.2, (max - min) / 4)
        goal = along < (min + max) / 2 ? max - margin : min + margin
        pause = .7 + random() * 2.65
      }
    } else {
      along = stepTo(along, goal, dt * pace)
    }
    state.x = access < 1 ? x + (exit - x) * access : Math.max(-edge, Math.min(edge, along))
    state.z = z - Math.max(0, access - 1) + Math.max(0, Math.abs(along) - edge)
    state.seated = access < .5
    const dx = state.x - previousX, dz = state.z - previousZ
    const distance = Math.hypot(dx, dz)
    state.walking = !reduced && dt > 0 && !state.seated && distance > .0001
    if (state.walking) state.stride += distance * 7.3
    const facing = state.seated ? -.18 : state.walking ? Math.atan2(dx, dz) : -state.x * .08
    const angle = facing - state.yaw
    state.yaw += reduced || !dt ? angle : Math.atan2(Math.sin(angle), Math.cos(angle)) * (1 - Math.exp(-dt * 11))
    return state
  }
  advance(initial, 0, false)
  return { x, z, advance }
}
