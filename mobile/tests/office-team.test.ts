import test from 'node:test'
import assert from 'node:assert/strict'
import { officeTeam } from '../src/lib/office-team.ts'
import type { DeviceRow, RosterEntry, SessionRow } from '../src/lib/marshal.ts'

function host(id: string) {
  const device = { id, name: id } as DeviceRow
  const primary: RosterEntry = { id: 'lead', name: '同名', deviceId: id, directSessionId: 'same', status: 'running' }
  const worker = { ...primary, id: 'specialist', directSessionId: undefined, status: 'idle' }
  return { device, primary, specialists: [worker, worker], managedRows: [] as SessionRow[] }
}
const direct: SessionRow = { deviceId: 'A', agent: 'dsh', sessionId: 'same', running: false, updatedAt: 4 }
test('same name, same session id, different hosts are independent employees and duplicate entries collapse', () => {
  const team = officeTeam([host('A'), host('B')], [{ ...direct, agent: 'other', running: true }, direct], () => '在线', () => [])
  assert.equal(new Set(team.map(e => e.key)).size, 4)
  assert.equal(team[0].direct, direct)
  assert.equal(team[2].direct, undefined)
  assert.deepEqual(team.map(e => e.mode), ['idle', 'idle', 'work', 'idle'])
})
test('a workspace is not an employee and only affects the host lead', () => {
  const a = host('A')
  a.managedRows.push({ ...direct, running: true, sessionId: 'workspace' })
  const team = officeTeam([a], [direct], () => '在线', () => [])
  assert.deepEqual(team.map(e => [e.mode, e.sessions.length]), [['work', 1], ['idle', 0]])
})
test('pending approval takes precedence while live, stale connectivity masks activity', () => {
  const team = officeTeam([host('A'), host('B')], [], m => m.deviceId === 'A' ? '在线' : '同步滞后', () => [{ approval: {action:'run', decisions:[]}, requestId:'p' }])
  assert.deepEqual(team.map(e => e.label), ['待审批', '空闲', '同步滞后', '同步滞后'])
})
test('reordered host heartbeats leave seats and employee appearances stable', () => {
  const team = (a: string, b: string) => officeTeam([host(a), host(b)], [], () => '在线', () => [])
    .map(p => [p.key, p.seat])
  assert.deepEqual(team('A','B'), team('B','A'))
})
