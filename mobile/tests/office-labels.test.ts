import assert from 'node:assert/strict'
import test from 'node:test'
import { placeNameplates, type Nameplate } from '../src/lib/office-labels.ts'

const toolbar = { left: 168, bottom: 50 }

function check(plates: Nameplate[]) {
  placeNameplates(plates, 292, toolbar)
  for (const [i, a] of plates.entries()) {
    assert.ok(a.x - a.width / 2 >= 0 && a.x + a.width / 2 <= 292)
    assert.ok(a.x + a.width / 2 <= toolbar.left || a.y - a.height / 2 >= toolbar.bottom)
    for (const b of plates.slice(0, i)) {
      assert.ok(Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + 2 ||
        Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + 2)
    }
  }
}

test('320px phone keeps adjacent work and idle names clear of the camera control and each other', () => {
  const plates = [54, 148, 204].map(x => ({ x, y: 58, width: 76, height: 22 }))
  check(plates)
  assert.ok(plates[0].x < plates[1].x && plates[1].x < plates[2].x)
})

test('rotated office keeps edge names inside the canvas and separates stacked labels', () => {
  check([[-1,100],[90,101],[172,87],[179,99],[287,120]].map(([x,y]) => ({ x, y, width: 78, height: 22 })))
})

test('an uncrowded nameplate stays anchored', () => {
  const a = { x: 109, y: 200, width: 70, height: 22 }
  const before = { ...a }
  check([a])
  assert.deepEqual(a, before)
})

test('an agent crossing behind a walker keeps both face centres tappable', () => {
  const actors = [[50, 154], [47, 186], [57, 239]].map(([pinX, pinY]) => ({
    x: pinX, y: pinY - 23, pinX, pinY, width: 80, height: 22,
  }))
  check(actors)
  for (const p of actors) {
    for (const q of actors) {
      assert.ok(Math.abs(p.x - q.pinX) > p.width / 2 || Math.abs(p.y - q.pinY) > p.height / 2)
    }
  }
})

test('two-line nameplates fit between rows and avoid the toolbar while several agents meet', () => {
  const face = [[107,277], [147,99], [208,102], [82,142], [65,171], [238,132],
    [102,141], [139,192], [200,194], [74,235], [135,238], [211,242]]
  const actors = face.map(([pinX, pinY], i) => ({
    x: pinX, y: pinY - 28, pinX, pinY, width: i % 4 === 1 ? 72 : 66, height: 32,
  }))
  for (let frame = 0; frame < 30; frame++) {
    for (const [i, p] of actors.entries()) {
      p.x = p.pinX = face[i][0] + (i === 4 ? frame * 2 : 0)
      p.y = p.pinY - 28
    }
    placeNameplates(actors, 292, toolbar, 345)
    for (const [i, p] of actors.entries()) {
      assert.ok(p.x - p.width / 2 >= 0 && p.x + p.width / 2 <= 292)
      assert.ok(p.y - 16 >= (p.x + p.width / 2 > toolbar.left ? toolbar.bottom : 0))
      assert.ok(p.y + 16 <= 345)
      for (const [j, q] of actors.entries()) {
        if (i > j) assert.ok(Math.abs(p.x - q.x) >= (p.width + q.width) / 2 + 2 || Math.abs(p.y - q.y) >= 34)
        assert.ok(Math.abs(p.x - q.pinX) >= p.width / 2 + 2 || Math.abs(p.y - q.pinY) >= 18)
      }
    }
  }
})
