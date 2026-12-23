import assert from 'node:assert/strict'
import test from 'node:test'
import { createWalk } from '../src/lib/office-walk.ts'

const dt = 1 / 30
function seeded() {
  let seed = 11
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

test('idle agents take independent strolls, pause and reach the lounge without walking through furniture or each other', () => {
  for (const [columns, count] of [[3, 1], [3, 11], [3, 12], [4, 10], [5, 12]]) {
    const random = seeded()
    const walkers = Array.from({ length: count }, (_, i) => createWalk(i, count, columns, 'idle', random))
    const starts = walkers.map(w => ({ ...w.advance('idle', 0, false) }))
    const moved = new Set<number>(), paused = new Set<number>()
    const lastRow = walkers[count - 1].z
    let lounge = false
    for (let frame = 0; frame < 900; frame++) {
      const states = walkers.map(w => w.advance('idle', dt, false))
      for (const [i, p] of states.entries()) {
        assert.ok(!p.seated)
        if (p.walking && p.stride > 12 && Math.hypot(p.x - starts[i].x, p.z - starts[i].z) > .65) moved.add(i)
        if (!p.walking && moved.has(i)) paused.add(i)
        if (p.z > lastRow + 2) lounge = true
        for (const other of states.slice(0, i)) assert.ok(Math.hypot(p.x - other.x, p.z - other.z) > 1.1)
        for (const desk of walkers) {
          const dx = Math.abs(p.x - desk.x)
          assert.ok(dx > 1.65 || p.z < desk.z - .02 || p.z > desk.z + 1.85)
          assert.ok(dx > .94 || Math.abs(p.z - desk.z) > .95)
        }
      }
    }
    assert.equal(moved.size, count)
    assert.equal(paused.size, count)
    assert.ok(lounge)
  }
})

test('a running turn recalls a moving agent to their own desk without teleporting', () => {
  const walker = createWalk(10, 11, 3, 'idle', seeded())
  let prev = { ...walker.advance('idle', dt, false) }
  for (let frame = 0; frame < 100; frame++) {
    const next = walker.advance('work', dt, false)
    assert.ok(Math.hypot(next.x - prev.x, next.z - prev.z) <= .155)
    prev = { ...next }
  }
  assert.deepEqual([prev.x, prev.z, prev.seated, prev.walking], [walker.x, walker.z, true, false])
  for (let i = 0; i < 120; i++) walker.advance('idle', dt, false)
  const away = walker.advance('idle', dt, false)
  assert.ok(!away.seated && Math.hypot(away.x - walker.x, away.z - walker.z) > 1)
})

test('waiting and offline agents stay off the chair; only working agents sit and reduced motion is stationary', () => {
  for (const mode of ['away', 'wait', 'work', 'idle'] as const) {
    const walker = createWalk(5, 12, 3, mode, seeded())
    const reduced = mode === 'idle'
    const p = { ...walker.advance(mode, dt, reduced) }
    for (let i = 0; i < 300; i++) {
      const next = walker.advance(mode, dt, reduced)
      assert.deepEqual([next.x, next.z, next.walking, next.seated], [p.x, p.z, false, mode === 'work'])
    }
    const seated = walker.advance('work', dt, true)
    assert.deepEqual([seated.x, seated.z, seated.seated], [walker.x, walker.z, true])
  }
})
