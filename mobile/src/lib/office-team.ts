import type { DeviceRow, InputCard, RosterEntry, SessionRow, Target } from './marshal.ts'

export interface Employee {
  key: string
  member: RosterEntry
  host: string
  direct?: SessionRow
  sessions: SessionRow[]
  mode: 'work' | 'wait' | 'idle' | 'away'
  label: string
  seat: number
}

export function employeeKey(m: RosterEntry): string {
  return JSON.stringify([m.deviceId, m.id])
}

/** Session titles, names and even roster IDs alone are not unique across hosts. */
export function officeTeam(
  hosts: { device: DeviceRow; primary?: RosterEntry; specialists: RosterEntry[]; managedRows: SessionRow[] }[],
  sessions: SessionRow[], connectivity: (member: RosterEntry) => string, cards: (target: Target) => InputCard[],
): Employee[] {
  const seen = new Set<string>()
  const team: Employee[] = []
  // Hub lists hosts by heartbeat. Keep the largest team together at the front
  // and break ties by stable host ID so a refresh never swaps their uniforms.
  const ordered = [...hosts].sort((a, b) => b.specialists.length - a.specialists.length || a.device.id.localeCompare(b.device.id))
  for (const { device, primary, specialists, managedRows } of ordered) {
    for (const member of primary ? [primary, ...specialists] : specialists) {
      const key = employeeKey(member)
      if (seen.has(key) || member.deviceId !== device.id) continue
      seen.add(key)
      const direct = member.directSessionId ? sessions.find(row =>
        row.deviceId === device.id && row.agent === 'dsh' && row.sessionId === member.directSessionId) : undefined
      const workspaces = member === primary ? managedRows : []
      const status = connectivity(member)
      const pending = member.directSessionId ? cards({
        deviceId: device.id, agent: 'dsh', sessionId: member.directSessionId,
      }) : []
      const busy = (direct?.running ?? member.status === 'running') ||
        workspaces.some(row => row.running) || (member.managedRunningCount ?? 0) > 0
      const mode = status !== '在线' ? 'away' : pending.length ? 'wait' : busy ? 'work' : 'idle'
      const label = mode === 'away' ? status : mode === 'wait' ? pending.some(item => item.approval) ? '待审批' : '待回复'
        : mode === 'work' ? '工作中' : '空闲'
      team.push({ key, host: device.name, member, mode, label, direct, sessions: workspaces, seat: team.length + 1 })
    }
  }
  return team
}
