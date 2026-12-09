/**
 * Frame pacing: 60 fps on any display, fixed simulation steps.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { FramePacer } from '../../src/scene/framePacer.ts'

/** Run a display at `hz` for `seconds`: frames rendered and steps taken */
function simulate(hz: number, seconds: number, jitterMs = 0) {
  const pacer = new FramePacer(60)
  let renders = 0
  let steps = 0
  const count = Math.round(hz * seconds)
  for (let i = 0; i <= count; i++) {
    // Deterministic jitter, like vsync timestamps
    const jitter = jitterMs * Math.sin(i * 1.7)
    const tick = pacer.tick(1000 + (i * 1000) / hz + jitter)
    if (tick.render) renders++
    steps += tick.steps
  }
  return { renders, steps }
}

describe('FramePacer', () => {
  for (const hz of [60, 120, 144, 165, 240]) {
    it(`renders 60 fps on a ${hz} Hz display`, () => {
      const { renders, steps } = simulate(hz, 10, 0.3)
      assert.ok(Math.abs(renders - 600) <= 2, `${renders} frames in 10 s`)
      assert.ok(Math.abs(steps - 600) <= 2, `${steps} steps in 10 s`)
    })
  }

  it('keeps the simulation at real speed on a slow display', () => {
    // 30 Hz: 30 frames, but still 60 steps per second (2 per frame)
    const { renders, steps } = simulate(30, 10)
    assert.ok(Math.abs(renders - 300) <= 2, `${renders} frames`)
    assert.ok(Math.abs(steps - 600) <= 2, `${steps} steps`)
  })

  it("doesn't fast-forward after a long pause (hidden tab)", () => {
    const pacer = new FramePacer(60)
    pacer.tick(0)
    const tick = pacer.tick(60_000)
    assert.equal(tick.render, true)
    assert.equal(tick.steps, 15) // 0.25 s at most
  })
})
