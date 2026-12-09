/**
 * Bar floor plan: places, and routes that stay clear of the furniture.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { route, type Point } from '../../src/scene/office/layout.ts'
import { BAR_DOOR_PATH, BAR_PLACES, BAR_ROOM, furniture } from '../../src/scene/bar/layout.ts'

const end = (path: Point[]) => path[path.length - 1]
const inside = (p: Point) => Math.abs(p.x) < BAR_ROOM.width / 2 && Math.abs(p.z) < BAR_ROOM.depth / 2

/** Does the segment a→b (axis-aligned or not) pass through the rectangle, sampled every 5 cm */
function crosses(a: Point, b: Point, [x0, z0, x1, z1]: [number, number, number, number]): boolean {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.05)
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps
    const x = a.x + (b.x - a.x) * t
    const z = a.z + (b.z - a.z) * t
    if (x > x0 && x < x1 && z > z0 && z < z1) return true
  }
  return false
}

describe('bar layout', () => {
  it('has one bartender, one VIP seat, and distinct places inside the room', () => {
    const count = (kind: string) => BAR_PLACES.filter(p => p.kind === kind).length
    assert.equal(count('bartender'), 1)
    assert.equal(count('vip'), 1)
    assert.ok(count('stool') >= 6 && count('table') >= 8 && count('standing') >= 4)
    const points = [...BAR_PLACES.map(p => p.pos), end(BAR_DOOR_PATH)]
    for (const p of points) assert.ok(inside(p), `${p.x},${p.z} is outside the room`)
    assert.equal(new Set(points.map(p => `${p.x.toFixed(2)},${p.z.toFixed(2)}`)).size, points.length)
    BAR_PLACES.forEach((p, i) => assert.equal(p.index, i))
  })

  it('every path starts at the hub and ends at its place', () => {
    for (const p of BAR_PLACES) {
      assert.deepEqual(p.path[0], BAR_DOOR_PATH[0])
      assert.deepEqual(end(p.path), p.pos)
    }
  })

  it('no route from the door to a place (and back) goes through furniture', () => {
    const blocks = furniture()
    for (const p of BAR_PLACES) {
      for (const [from, path] of [[BAR_DOOR_PATH, route(BAR_DOOR_PATH, p.path)], [p.path, route(p.path, BAR_DOOR_PATH)]]) {
        let prev = end(from)
        for (const point of path) {
          for (const b of blocks) assert.ok(!crosses(prev, point, b), `${p.kind} #${p.index}: ${prev.x},${prev.z} → ${point.x},${point.z} hits ${b}`)
          prev = point
        }
      }
    }
  })

  it('no place is inside furniture', () => {
    for (const p of BAR_PLACES) {
      for (const b of furniture()) assert.ok(!crosses(p.pos, p.pos, b), `${p.kind} #${p.index} is inside ${b}`)
    }
  })
})
