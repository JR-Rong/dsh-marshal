/** Coordinates are label centres, in CSS pixels. Never move the actual 3D hit target. */
export type Nameplate = { x: number; y: number; width: number; height: number }
export type Toolbar = { left: number; bottom: number }

export function placeNameplates(plates: Nameplate[], stageWidth: number, controls: Toolbar) {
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
