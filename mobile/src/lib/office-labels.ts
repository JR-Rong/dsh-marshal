/** Coordinates are label centres, in CSS pixels. Never move the actual 3D hit target. */
export type Nameplate = { x: number; y: number; width: number; height: number; pinX?: number; pinY?: number }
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
  // If there is not enough space behind a worker, place their name below
  // them instead of covering the face of the next person in the aisle.
  for (let i = 0; i < plates.length; i++) {
    const p = plates[i]
    if (p.pinX == null || p.pinY == null) continue
    const w = p.width / 2, h = p.height / 2
    const place = (cx: number, cy: number, margin: number) => {
      cx = Math.max(w + 4, Math.min(stageWidth - w - 4, cx))
      if (cy > stageHeight - h - 4 || cy < h + 4 + (cx + w > controls.left ? controls.bottom : 0)) return false
      for (let j = 0; j < plates.length; j++) {
        const q = plates[j]
        if (j < i && Math.abs(cx - q.x) < w + q.width / 2 + 3 && Math.abs(cy - q.y) < h + q.height / 2 + 3) return false
        if (q.pinX == null || q.pinY == null) continue
        if (Math.abs(cx - q.pinX) < w + margin && Math.abs(cy - q.pinY) < h + margin) return false
        // The larger desktop button is 68 by 50. Avoid putting the label
        // centre under the transparent hit area of the next row.
        if (j > i && Math.abs(cx - q.pinX) < 35 && Math.abs(cy - q.pinY) < 26) return false
      }
      p.x = cx
      p.y = cy
      return true
    }
    if (place(p.x, p.y, 9)) continue
    let placed = false
    for (const margin of [9, 3]) {
      for (const offset of [0, -w / 2, w / 2, -w, w, -w - margin, w + margin]) {
        const x = p.pinX + offset
        placed = place(x, p.pinY - h - margin, margin) || place(x, p.pinY + h + 17, margin) ||
          place(x, p.pinY + h + margin, margin) || place(x, p.pinY, margin)
        if (placed) break
      }
      if (placed) break
    }
    // At grazing angles there may be no open space next to the face.
    for (let shift = 4; !placed && shift <= 48; shift += 4) {
      placed = place(p.x, p.y + shift, 3) || place(p.x, p.y - shift, 3)
    }
    if (!placed) separate(plates, stageWidth, controls)
  }
}
