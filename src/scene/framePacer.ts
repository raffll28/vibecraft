/**
 * Frame pacing: a steady frame rate whatever the display's refresh rate, and
 * fixed simulation steps. Pure (no DOM), so it can be unit tested.
 *
 * Call tick() on every requestAnimationFrame with its timestamp:
 * - `render` is false for refreshes that come early (on a 144 Hz display,
 *   about 84 of 144 are skipped to keep 60)
 * - `steps` is how many fixed steps of 1/fps seconds the simulation advances,
 *   so animations run at the same speed even when frames are late
 */

export interface Tick {
  render: boolean
  steps: number
}

export class FramePacer {
  readonly step: number
  private readonly frameMs: number
  private nextFrame = -Infinity
  private lastTime: number | null = null
  private accumulator = 0

  /**
   * @param fps frames (and simulation steps) per second
   * @param maxCatchUp most real time (seconds) caught up in one frame, so a
   *   hidden tab doesn't fast-forward everything when it comes back
   */
  constructor(fps: number, private readonly maxCatchUp = 0.25) {
    this.step = 1 / fps
    this.frameMs = 1000 / fps
  }

  tick(now: number): Tick {
    // 1 ms of tolerance for vsync jitter
    if (now < this.nextFrame - 1) return { render: false, steps: 0 }
    // Stay on the frame grid on average; resync after a stall
    this.nextFrame += this.frameMs
    if (now - this.nextFrame > this.frameMs || !Number.isFinite(this.nextFrame)) {
      this.nextFrame = now + this.frameMs
    }

    const elapsed = this.lastTime === null ? 0 : (now - this.lastTime) / 1000
    this.lastTime = now
    this.accumulator += Math.min(elapsed, this.maxCatchUp)
    let steps = 0
    // Small epsilon: 16.67 ms of real time is one step, not 0.99
    while (this.accumulator >= this.step - 1e-6) {
      this.accumulator -= this.step
      steps++
    }
    return { render: true, steps }
  }
}
