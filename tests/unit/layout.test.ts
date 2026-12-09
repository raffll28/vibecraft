/**
 * Office floor plan: places and the routes between them.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { DESKS, DOOR_PATH, LOUNGE_SPOTS, ROOM, route, type Point } from '../../src/scene/office/layout.ts'

const end = (path: Point[]) => path[path.length - 1]
const inside = (p: Point) =>
  Math.abs(p.x) < ROOM.width / 2 && Math.abs(p.z) < ROOM.depth / 2

describe('office layout', () => {
  it('has distinct desks and lounge spots inside the room', () => {
    const places = [...DESKS.map(d => d.seat), ...LOUNGE_SPOTS.map(s => s.pos), end(DOOR_PATH)]
    for (const p of places) assert.ok(inside(p), `${p.x},${p.z} is outside the room`)
    const keys = new Set(places.map(p => `${p.x.toFixed(2)},${p.z.toFixed(2)}`))
    assert.equal(keys.size, places.length)
    assert.equal(DESKS.length, 12)
  })

  it('every path starts at the hub and ends at its place', () => {
    for (const desk of DESKS) {
      assert.deepEqual(desk.path[0], DOOR_PATH[0])
      assert.deepEqual(end(desk.path), desk.seat)
    }
    for (const spot of LOUNGE_SPOTS) {
      assert.deepEqual(spot.path[0], DOOR_PATH[0])
      assert.deepEqual(end(spot.path), spot.pos)
    }
  })
})

describe('route', () => {
  it('goes from the door to a desk along the lanes', () => {
    const desk = DESKS[0]
    const points = route(DOOR_PATH, desk.path)
    assert.deepEqual(end(points), desk.seat)
    // Behind pod A: door → back lane → desk column, without passing the hub
    assert.ok(points.every(p => p.z < -4), JSON.stringify(points))
  })

  it('goes straight along a shared lane', () => {
    // Two desks in the same row: along the lane, not back to the spine first
    const a = DESKS[0]
    const b = DESKS[1]
    const lane = (d: typeof a) => d.path[d.path.length - 2]
    assert.deepEqual(route(a.path, b.path), [lane(a), lane(b), b.seat])
  })

  it('walks back out to the door', () => {
    for (const place of [...DESKS.map(d => d.path), ...LOUNGE_SPOTS.map(s => s.path)]) {
      const points = route(place, DOOR_PATH)
      assert.deepEqual(end(points), end(DOOR_PATH))
      assert.ok(points.every(inside))
    }
  })

  it('is empty when already there', () => {
    assert.deepEqual(route(DESKS[3].path, DESKS[3].path), [])
  })
})
