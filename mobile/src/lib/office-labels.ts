/** Coordinates are label centres, in CSS pixels. Never move the actual 3D hit target. */
export type Nameplate = {
  x: number; y: number; width: number; height: number
  pinX?: number; pinY?: number; shiftX?: number; shiftY?: number
}
export type Toolbar = { left: number; bottom: number }

function separate(plates: Nameplate[], stageWidth: number, controls: Toolbar) {
  const gap = 6
  function keepInside(p: Nameplate) {
    const edge = p.width / 2 + gap
    p.x = Math.max(edge, Math.min(stageWidth - edge, p.x))
    const top = p.x + edge > controls.left ? controls.bottom : 0
    p.y = Math.max(top + gap + p.height / 2, p.y)
  }
  plates.forEach(keepInside)
  // One correction can push a neighbour into a third name. The floor has at
  // most twelve seats. Bound the work even during rapid camera rotations.
  for (let pass = 0; pass < 12; pass++) {
    let moved = false
    for (let i = 0; i < plates.length; i++) {
      const a = plates[i]
      for (let j = 0; j < i; j++) {
        const b = plates[j]
        const dx = (a.width + b.width) / 2 + gap - Math.abs(a.x - b.x)
        const dy = (a.height + b.height) / 2 + gap - Math.abs(a.y - b.y)
        if (dx < .5 || dy < .5) continue
        // Keep labels in their row unless the camera puts one desk behind another.
        // Near a quarter-turn a fourth column may not fit even edge to edge.
        const axis = pass < 6 && dx < dy * 2 ? 'x' : 'y'
        const shift = (axis === 'x' ? dx : dy) / 2 * (a[axis] < b[axis] ? -1 : 1)
        a[axis] += shift
        b[axis] -= shift
        keepInside(a)
        keepInside(b)
        moved = true
      }
    }
    if (!moved) break
  }
}

export function placeNameplates(plates: Nameplate[], stageWidth: number, controls: Toolbar, stageHeight = Infinity) {
  separate(plates, stageWidth, controls)
  for (let i = 0; i < plates.length; i++) {
    const p = plates[i]
    if (p.pinX == null || p.pinY == null) continue

    const w = p.width / 2, h = p.height / 2
    const x = p.pinX, y = p.pinY
    // Prefer the spot above the head. Reuse the previous offset when crossing
    // another row to avoid flipping a two-line label between two equal gaps.
    const sx = p.x, sy = Math.min(y - h - 12, p.y)
    const px = x + (p.shiftX ?? sx - x), py = y + (p.shiftY ?? sy - y)
    let best = Infinity
    const tryAt = (cx: number, cy: number) => {
      cx = Math.max(w + 4, Math.min(stageWidth - w - 4, cx))
      if (cy > stageHeight - h - 4 || cy < h + 4 + (cx + w > controls.left ? controls.bottom : 0)) return
      let cost = Math.abs(cx - sx) + Math.abs(cy - sy) + (Math.abs(cx - x) + Math.abs(cy - y)) / 2
      cost += Math.min(40, Math.abs(px - cx) + Math.abs(py - cy))
      if (cost >= best) return
      for (let j = 0; j < plates.length; j++) {
        const q = plates[j]
        if (j < i && Math.abs(cx - q.x) < w + q.width / 2 + 3 && Math.abs(cy - q.y) < h + q.height / 2 + 3) return
        if (q.pinX == null || q.pinY == null) continue
        const dx = Math.abs(cx - q.pinX), dy = Math.abs(cy - q.pinY)
        // Prefer nine pixels of clearance around faces and keep label centres
        // outside other transparent buttons (up to 68 by 50 on desktop).
        const gap = Math.max(dx - w, dy - h)
        if (gap < 9) cost += (9 - gap) * (gap < 3 ? 120 : 6)
        if (j !== i && dx < 35 && dy < 26) cost += 100
        if (cost >= best) return
      }
      best = cost
      p.x = cx
      p.y = cy
    }
    tryAt(sx, sy)
    if (best > 30) tryAt(px, py)
    // Expand only for a crowded row. The distance from the preferred spot
    // is a lower bound for the cost. Also bound the work on tiny canvases.
    for (let r = 3; best > 40 && r < 336 && r < best; r += 6) {
      for (let shift = -r; shift <= r; shift += 6) {
        tryAt(sx + shift, sy - r)
        tryAt(sx + shift, sy + r)
        tryAt(sx - r, sy + shift)
        tryAt(sx + r, sy + shift)
      }
    }
    p.shiftX = p.x - x
    p.shiftY = p.y - y
  }
}
