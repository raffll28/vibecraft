/**
 * OfficeSession: one Claude Code session in the office.
 *
 * The session's person comes in through the door and gets a desk of their
 * own. While Claude works they sit there typing (the monitor shows what it's
 * doing); when Claude is free they go relax in the lounge; when Claude needs
 * the user they go back to the desk and wave, with a red "!" above them.
 * Subagents are smaller colleagues who come in, take a free desk while their
 * task runs, and leave.
 */

import type { OfficeScene } from '../scene/OfficeScene.ts'
import { DOOR_PATH, route, type DeskSpot, type LoungeSpot, type Point } from '../scene/office/layout.ts'
import type { ZoneStatus } from '../events/zoneStatus.ts'
import { Worker, type Activity, type Arrival, type Reaction } from './Worker.ts'

/** Traffic light: green free, yellow busy, red needs the user */
export const STATUS_LIGHT: Record<ZoneStatus, number> = {
  idle: 0x22c55e,
  working: 0xfacc15,
  attention: 0xef4444,
}

const STATUS_TEXT: Record<ZoneStatus, string> = {
  idle: 'FREE',
  working: 'BUSY',
  attention: 'NEEDS YOU',
}

/** How long a free session stays at the desk before going to the lounge */
const LOUNGE_DELAY_MS = 4000
const SEAT_HEIGHT = 0.48

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

/** A person plus where they are and where they're going */
class Walker {
  /** Path from the hub to where the person is (or is heading) */
  at: Point[] = DOOR_PATH
  /** A destination chosen while walking: taken once they arrive */
  private next: (() => void) | null = null

  constructor(readonly worker: Worker) {}

  /** Walk to the place at the end of `path` (from wherever they are) */
  go(path: Point[], arrival: Arrival, instant: boolean, onArrive?: () => void): void {
    if (instant) {
      this.next = null
      this.at = path
      this.worker.place(path[path.length - 1], arrival)
      onArrive?.()
      return
    }
    if (this.worker.isWalking) {
      // Finish the current walk first: routes only start from places
      this.next = () => this.go(path, arrival, false, onArrive)
      return
    }
    const points = route(this.at, path)
    this.at = path
    this.worker.walk(points, arrival, () => {
      const next = this.next
      this.next = null
      if (next) next()
      else onArrive?.()
    })
  }
}

const deskArrival = (desk: DeskSpot): Arrival => ({ facing: desk.facing, sit: true, seatHeight: SEAT_HEIGHT })
const loungeArrival = (spot: LoungeSpot): Arrival => ({ facing: spot.facing, sit: spot.sit, seatHeight: spot.seatHeight })
const doorArrival: Arrival = { facing: Math.PI, sit: false, seatHeight: 0 }

interface Subagent {
  walker: Walker
  desk: DeskSpot | null
  lounge: LoungeSpot | null
  leaving: boolean
}

export class OfficeSession {
  readonly worker: Worker
  status: ZoneStatus = 'idle'
  private walker: Walker
  private desk: DeskSpot | null
  private lounge: LoungeSpot | null = null
  private pose: Activity = 'idle'
  private activityText = 'ready'
  private loungeTimer: ReturnType<typeof setTimeout> | null = null
  private subagents = new Map<string, Subagent>()
  private gone = false

  constructor(
    private scene: OfficeScene,
    readonly id: string,
    readonly name: string,
    public color: number,
  ) {
    this.worker = new Worker({ name, color, seed: hash(id) })
    this.walker = new Walker(this.worker)
    this.desk = scene.claimDesk(id)
    scene.addWorker(this.worker)
    scene.notifications.registerZone(id, this.worker.position)
    this.worker.place(DOOR_PATH[DOOR_PATH.length - 1], doorArrival)
    this.refresh()
  }

  /**
   * Show the session's status: where the person goes and how the desk
   * looks. `instant` (replaying history) puts them there without walking.
   */
  setStatus(status: ZoneStatus, instant = false): void {
    if (this.gone) return
    const changed = status !== this.status
    this.status = status
    if (this.loungeTimer) {
      clearTimeout(this.loungeTimer)
      this.loungeTimer = null
    }

    if (status === 'idle') {
      this.pose = 'idle'
      this.activityText = 'ready'
      if (instant) this.goToLounge(true)
      else if (changed || !this.lounge) {
        this.loungeTimer = setTimeout(() => {
          this.loungeTimer = null
          if (this.status === 'idle') this.goToLounge(false)
        }, LOUNGE_DELAY_MS)
      }
    } else {
      if (status === 'attention') {
        this.pose = 'attention'
        this.activityText = 'waiting for you'
      } else if (this.pose === 'idle' || this.pose === 'attention') {
        this.pose = 'typing'
      }
      this.goToDesk(instant)
    }
    this.worker.setActivity(this.pose)
    this.refresh()
  }

  /** Claude is thinking (prompt sent, no tool yet) or using a tool */
  setWork(pose: 'thinking' | 'typing', text: string): void {
    if (this.gone || this.status === 'attention') return
    this.pose = pose
    this.activityText = text
    this.worker.setActivity(pose)
    this.refresh()
  }

  /** Change the shirt color (the account became known); subagents too */
  recolor(color: number): void {
    if (this.gone || color === this.color) return
    this.color = color
    this.worker.recolor(color)
    for (const sub of this.subagents.values()) sub.walker.worker.recolor(color)
  }

  react(kind: Reaction): void {
    this.worker.react(kind)
  }

  private goToDesk(instant: boolean): void {
    if (!this.desk) return // No desk free: they stay where they are
    if (this.lounge) {
      this.scene.releaseLounge(this.lounge)
      this.lounge = null
    }
    if (this.walker.at === this.desk.path) return
    this.walker.go(this.desk.path, deskArrival(this.desk), instant)
  }

  private goToLounge(instant: boolean): void {
    if (this.lounge) return
    this.lounge = this.scene.claimLounge(this.id)
    if (this.lounge) {
      this.walker.go(this.lounge.path, loungeArrival(this.lounge), instant)
    } else if (this.desk) {
      // Lounge full: relax at the desk
      this.walker.go(this.desk.path, deskArrival(this.desk), instant)
    }
  }

  /** Redraw the name tag and the monitor */
  private refresh(): void {
    const light = STATUS_LIGHT[this.status]
    this.worker.setTag(this.name, light)
    if (this.desk) {
      this.scene.setScreen(this.desk, {
        name: this.name,
        status: light,
        statusText: STATUS_TEXT[this.status],
        activity: this.activityText,
      })
    }
  }

  // ==========================================================================
  // Subagents
  // ==========================================================================

  spawnSubagent(id: string, description: string, instant = false): void {
    if (this.gone || this.subagents.has(id)) return
    const worker = new Worker({
      name: description || 'subagent',
      color: this.color,
      seed: hash(id),
      scale: 0.8,
    })
    worker.setTag(description || 'subagent', STATUS_LIGHT.working)
    worker.setActivity('typing')
    const sub: Subagent = { walker: new Walker(worker), desk: this.scene.claimDesk(id), lounge: null, leaving: false }
    if (!sub.desk) sub.lounge = this.scene.claimLounge(id)
    this.subagents.set(id, sub)
    this.scene.addWorker(worker)
    worker.place(DOOR_PATH[DOOR_PATH.length - 1], doorArrival)
    const target = sub.desk ?? sub.lounge
    if (!target) return
    const arrival = sub.desk ? deskArrival(sub.desk) : loungeArrival(sub.lounge!)
    if (sub.desk) {
      this.scene.setScreen(sub.desk, {
        name: description || 'subagent',
        status: STATUS_LIGHT.working,
        statusText: 'SUBAGENT',
        activity: this.name,
      })
    }
    sub.walker.go(target.path, arrival, instant)
  }

  removeSubagent(id: string, instant = false): void {
    const sub = this.subagents.get(id)
    if (!sub || sub.leaving) return
    sub.leaving = true
    if (sub.desk) this.scene.releaseDesk(sub.desk)
    if (sub.lounge) this.scene.releaseLounge(sub.lounge)
    const remove = () => {
      this.subagents.delete(id)
      this.scene.removeWorker(sub.walker.worker)
    }
    if (instant) {
      remove()
      return
    }
    sub.walker.worker.setActivity('idle')
    sub.walker.worker.setTag(sub.walker.worker.name, STATUS_LIGHT.idle)
    sub.walker.go(DOOR_PATH, doorArrival, false, () => sub.walker.worker.vanish(remove))
  }

  // ==========================================================================
  // Leaving
  // ==========================================================================

  /** Everyone walks out the door and disappears; the desk is freed */
  leave(instant = false): void {
    if (this.gone) return
    this.gone = true
    if (this.loungeTimer) clearTimeout(this.loungeTimer)
    for (const id of [...this.subagents.keys()]) this.removeSubagent(id, instant)
    if (this.desk) this.scene.releaseDesk(this.desk)
    if (this.lounge) this.scene.releaseLounge(this.lounge)
    this.scene.notifications.unregisterZone(this.id)
    const remove = () => this.scene.removeWorker(this.worker)
    if (instant) {
      remove()
      return
    }
    this.worker.setActivity('idle')
    this.walker.go(DOOR_PATH, doorArrival, false, () => this.worker.vanish(remove))
  }
}
