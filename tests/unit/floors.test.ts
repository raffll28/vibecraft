/**
 * Floors: order, labels, and moving between them.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { floorLabel, FLOORS, nextFloor, START_FLOOR } from '../../src/scene/floors.ts'

describe('floors', () => {
  it('go from the bar up to the servers, the page opening on the office', () => {
    assert.deepEqual(FLOORS.map(f => `${floorLabel(f)} ${f.name}`), ['0F Bar', '1F Office', '2F Servers'])
    assert.equal(FLOORS[START_FLOOR].name, 'Office')
  })

  it('stop at the top and the bottom', () => {
    assert.equal(nextFloor(START_FLOOR, 1), 2)
    assert.equal(nextFloor(START_FLOOR, -1), 0)
    assert.equal(nextFloor(0, -1), null)
    assert.equal(nextFloor(FLOORS.length - 1, 1), null)
  })
})
