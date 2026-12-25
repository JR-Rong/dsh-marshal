import assert from 'node:assert/strict'
import test from 'node:test'
import { createOfficeWalks } from '../src/lib/office-walk.ts'

const dt = 1 / 30
function seeded() {
  let seed = 11
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

test('three to five columns keep two or three employees walking, with visits, pauses and turns at their own desks', () => {
  for (const [columns, count] of [[3, 11], [3, 12], [4, 11], [5, 10], [5, 12]]) {
    const floor = createOfficeWalks(Array(count).fill('idle'), columns, seeded())
    const moved = new Set<number>(), returned = new Set<number>(), destinations = new Set<string>()
    const visits = new Map<number, number>()
    for (let frame = 0; frame < 30 * 180; frame++) {
      floor.advance(dt, false)
      const moving = floor.people.filter(w => w.walking).length
      assert.ok(moving >= 2 && moving <= 3, 'walker count ' + moving)
      for (const [i, p] of floor.people.entries()) {
        if (p.walking && p.stride > 12) moved.add(i)
        if (p.phase === 'visit') {
          assert.ok(p.stop && !p.walking)
          assert.notEqual(p.stop.host, i)
          if (p.stop.host != null) assert.equal(floor.people[p.stop.host].phase, 'desk')
          destinations.add(p.stop.kind)
          if (!visits.has(i)) visits.set(i, frame)
        }
        if (p.phase === 'desk' && visits.has(i)) {
          assert.ok(frame - visits.get(i)! >= 3 / dt)
          assert.equal(p.x, p.home.x)
          assert.equal(p.z, p.home.z)
          returned.add(i)
          visits.delete(i)
        }
        for (let j = 0; j < count; j++) {
          const other = floor.people[j]
          if (j < i) assert.ok(Math.hypot(p.x - other.x, p.z - other.z) > .8)
          const dx = Math.abs(p.x - other.home.x), dz = p.z - other.home.z
          assert.ok(dx > 1.46 || dz < .08 || dz > 1.7, 'crossed a desk')
          if (i !== j) assert.ok(dx > .9 || Math.abs(dz) > .9, 'crossed a chair')
        }
      }
    }
    assert.equal(moved.size, count)
    assert.equal(returned.size, count)
    assert.deepEqual(destinations, new Set(['meeting', 'water', 'sofa', 'colleague']))
  }
})

test('a real turn recalls an employee from any part of a trip, then rotates desk actions without moving the worker', () => {
  for (const frames of [1, 45, 170, 320]) {
    const floor = createOfficeWalks(Array(11).fill('idle'), 3, seeded())
    for (let j = 0; j < frames; j++) floor.advance(dt, false)
    const i = floor.people.findIndex(w => w.walking)
    const worker = floor.people[i]
    floor.setMode(i, 'work')
    const activities = new Set<string>()
    for (let j = 0; j < 1200; j++) {
      const { x, z } = worker
      floor.advance(dt, false)
      assert.ok(Math.hypot(worker.x - x, worker.z - z) < .15)
      if (worker.phase === 'desk') activities.add(floor.activity(i, '工作中'))
      if (j > 320) assert.equal(worker.phase, 'desk')
    }
    assert.deepEqual(activities, new Set(['洗稿中', '查实时热点', '改代码中', '跑测试中']))
    assert.deepEqual([worker.x, worker.z], [worker.home.x, worker.home.z])
  }
})

test('a lift during a visit can be dropped over furniture or outside the room and returns to the same seat', () => {
  for (const [x, z] of [[0, .9], [0, 14], [-55, 30], [100, -100]]) {
    const floor = createOfficeWalks(Array(11).fill('idle'), 3, seeded())
    for (let j = 0; j < 500 && !floor.people.some(p => p.phase === 'visit'); j++) floor.advance(dt, false)
    const i = floor.people.findIndex(w => w.phase === 'visit')
    assert.ok(i >= 0)
    const w = floor.people[i]
    floor.pickUp(i)
    floor.drag(i, x, z)
    floor.setMode(i, 'work')
    for (let j = 0; j < 30; j++) floor.advance(dt, false)
    assert.equal(w.phase, 'lift')
    assert.ok(Math.abs(w.x) < 6.5 && w.z > -4 && w.z < 15.8 && w.lift === 1)
    floor.release(i)
    assert.equal(w.phase, 'return')
    let steps = 0
    for (let j = 0; j < 400; j++) {
      floor.advance(dt, false)
      if (w.walking) steps++
    }
    assert.ok(steps > 0)
    assert.deepEqual([w.x, w.z, w.phase, w.lift], [w.home.x, w.home.z, 'desk', 0])
  }
})

test('reduced motion is stationary and waiting, offline and working members never fill the roaming quota', () => {
  const floor = createOfficeWalks(['away', 'wait', 'work', 'idle'], 3, seeded())
  const before = floor.people.map(p => [p.x, p.z])
  for (let i = 0; i < 500; i++) floor.advance(dt, true)
  assert.deepEqual(floor.people.map(p => [p.x, p.z]), before)
  const places = new Set<string>()
  for (let i = 0; i < 3600; i++) {
    floor.advance(dt, false)
    const idle = floor.people[3]
    if (idle.phase === 'visit') places.add(floor.activity(3, '空闲'))
    assert.ok(floor.people.slice(0, 3).every(p => !p.walking))
    assert.equal(floor.activity(0, '离线'), '离线')
    assert.equal(floor.activity(1, '待审批'), '待审批')
  }
  assert.deepEqual(places, new Set(['开会中', '接水中', '沙发小憩', '讨论方案']))
  floor.setMode(3, 'wait')
  floor.advance(dt, true)
  assert.equal(floor.people[3].phase, 'stand')
})

test('a roster resolving its initial connection starts moving as soon as it reaches the desks', () => {
  const floor = createOfficeWalks(Array(11).fill('away'), 3, seeded())
  floor.people.forEach((_, i) => floor.setMode(i, 'idle'))
  for (let j = 0; j < 30; j++) floor.advance(dt, false)
  assert.ok(floor.people.filter(p => p.walking).length >= 2)
})
