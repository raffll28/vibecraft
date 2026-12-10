/**
 * Stack name tags that overlap on screen: the person nearest the camera keeps
 * their tag in place, the ones behind lift theirs above it (and above any
 * other tag in the way), like speech bubbles on longer stems.
 *
 * Pure math on screen boxes, so it's unit tested (tests/unit/tagStack.test.ts).
 */

/** A tag's pill on screen, at its unlifted place (any units, y up) */
export interface TagBox {
  /** Center */
  x: number
  /** Bottom edge */
  y: number
  w: number
  h: number
  /** Distance to the camera: nearer tags stay down */
  depth: number
}

/**
 * How far to lift each tag (same units as the boxes, ≥ 0) so that no two
 * overlap, with `gap` between stacked ones.
 */
export function stackTags(boxes: TagBox[], gap: number): number[] {
  const lifts = boxes.map(() => 0)
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].depth - boxes[b].depth)
  const placed: { x: number; w: number; bottom: number; top: number }[] = []
  for (const i of order) {
    const b = boxes[i]
    let bottom = b.y
    // Lifting only goes up, past one tag at a time: at most one pass per tag
    for (let moved = true; moved;) {
      moved = false
      for (const p of placed) {
        const sideBySide = Math.abs(b.x - p.x) >= (b.w + p.w) / 2
        const clear = bottom >= p.top + gap || bottom + b.h + gap <= p.bottom
        if (sideBySide || clear) continue
        bottom = p.top + gap
        moved = true
      }
    }
    lifts[i] = bottom - b.y
    placed.push({ x: b.x, w: b.w, bottom, top: bottom + b.h })
  }
  return lifts
}
