/**
 * Name tags stacked on screen: nearer ones stay, the ones behind lift clear.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { stackTags, type TagBox } from '../../src/entities/tagStack.ts'

const box = (x: number, y: number, depth: number, w = 4, h = 1): TagBox => ({ x, y, w, h, depth })

function overlap(a: TagBox, la: number, b: TagBox, lb: number): boolean {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 && a.y + la < b.y + lb + b.h && b.y + lb < a.y + la + a.h
}

describe('stackTags', () => {
  it('leaves tags that do not overlap in place', () => {
    assert.deepEqual(stackTags([box(0, 0, 5), box(10, 0, 6), box(0, 5, 7)], 0.1), [0, 0, 0])
  })

  it('lifts the tag behind above the nearer one', () => {
    const [front, back] = stackTags([box(0, 0, 5), box(1, 0.3, 8)], 0.1)
    assert.equal(front, 0)
    assert.ok(Math.abs(back - 0.8) < 1e-9) // bottom at the front's top (1) + gap
  })

  it('keeps the nearer tag down whatever the input order', () => {
    const [back, front] = stackTags([box(1, 0.3, 8), box(0, 0, 5)], 0.1)
    assert.equal(front, 0)
    assert.ok(back > 0)
  })

  it('stacks a crowd without any overlap', () => {
    const boxes = Array.from({ length: 8 }, (_, i) => box((i % 3) * 1.5, (i % 2) * 0.4, i))
    const lifts = stackTags(boxes, 0.1)
    for (let i = 0; i < boxes.length; i++) {
      assert.ok(lifts[i] >= 0)
      for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], lifts[i], boxes[j], lifts[j]), `${i} / ${j}`)
    }
  })
})
