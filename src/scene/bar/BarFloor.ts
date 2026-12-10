/**
 * BarFloor: the floor below the office. Every device on the local network
 * (GET /devices) is a person in the bar: the router tends the bar, this
 * computer sits in the VIP armchair, the others take the stools, the tables,
 * or stand by the counter. A device that joins walks in through the door; one
 * that leaves goes gray for a while (OFFLINE_LINGER_MS) and then walks out.
 * The chalkboard by the door sums it up.
 *
 * The room is merged by the Builder and its shadow rendered once, like the
 * other floors; people are Workers (blob shadows, ~8 draw calls each).
 */

import * as THREE from 'three'
import { Worker, type Activity, type Arrival } from '../../entities/Worker.ts'
import { stackTags, type TagBox } from '../../entities/tagStack.ts'
import { route } from '../office/layout.ts'
import { BAR_DOOR, BAR_DOOR_PATH, BAR_PLACES, BAR_ROOM, type BarPlace, SEAT_ORDER } from './layout.ts'
import { BAR_PALETTE, buildBarRoom, type BarRoom } from './room.ts'
import {
  assignPlaces, barGuests, type Device, deviceColor, deviceLabel, type DevicesSnapshot, macSeed, OFFLINE_LIGHT,
  ONLINE_LIGHT,
} from './devices.ts'

export { BAR_ROOM }

interface Guest {
  worker: Worker
  place: BarPlace
  device: Device
}

/** Special places first, then the seats in SEAT_ORDER, then standing */
const PLACE_ORDER: BarPlace[] = [
  ...BAR_PLACES.filter(p => p.kind === 'bartender' || p.kind === 'vip'),
  ...SEAT_ORDER.map(i => BAR_PLACES[i]),
  ...BAR_PLACES.filter(p => p.kind === 'standing'),
]

const doorArrival: Arrival = { facing: Math.PI, sit: false, seatHeight: 0 }
const placeArrival = (p: BarPlace): Arrival => ({ facing: p.facing, sit: p.sit, seatHeight: p.seatHeight })

/** What each place has people do there */
function activityAt(place: BarPlace, online: boolean): Activity {
  if (!online) return 'idle'
  if (place.kind === 'bartender') return 'typing' // wiping the counter
  if (place.kind === 'stool') return 'thinking' // elbow on the counter
  return 'idle'
}

const CHALK = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", system-ui, sans-serif'

export class BarFloor {
  readonly group = new THREE.Group()
  private room: BarRoom
  private guests = new Map<string, Guest>()
  private leaving = new Set<Worker>()
  private snapshot: DevicesSnapshot | null = null
  private status: 'loading' | 'ok' | 'offline' = 'loading'
  /** The next update places people right away (the floor was just shown) */
  private instantNext = true
  private doorAngle = 0
  private drawn = ''

  constructor() {
    this.room = buildBarRoom()
    this.group.add(this.room.group)
    this.drawBoard()
  }

  /** The server is scanning the network: its result comes in a moment */
  get scanning(): boolean {
    return this.snapshot?.scanning ?? false
  }

  /** The floor is shown again: settle everyone without walking on the next update */
  onShow(): void {
    this.instantNext = true
  }

  /** The devices from GET /devices; null: the server didn't answer */
  setDevices(snapshot: DevicesSnapshot | null, now: number): void {
    if (!snapshot) {
      this.status = 'offline'
      this.drawBoard()
      return
    }
    this.status = 'ok'
    this.snapshot = snapshot
    const instant = this.instantNext
    this.instantNext = false
    if (instant) {
      // Walks were frozen while the floor was hidden: finish them now
      for (const w of this.leaving) w.dispose()
      this.leaving.clear()
      for (const g of this.guests.values()) g.worker.place(g.place.pos, placeArrival(g.place))
    }

    const guests = barGuests(snapshot.devices, now)
    const current = new Map([...this.guests].map(([mac, g]) => [mac, g.place.index]))
    const seats = assignPlaces(guests, PLACE_ORDER, current)

    // Who left (or lost their place): out through the door
    for (const [mac, guest] of this.guests) {
      if (seats.has(mac)) continue
      this.guests.delete(mac)
      this.leave(guest, instant)
    }

    for (const device of guests) {
      const index = seats.get(device.mac)
      if (index === undefined) continue
      const place = BAR_PLACES[index]
      let guest = this.guests.get(device.mac)
      if (!guest) {
        const worker = new Worker({ name: deviceLabel(device), color: deviceColor(device), seed: macSeed(device.mac) })
        this.group.add(worker.root)
        guest = { worker, place, device }
        this.guests.set(device.mac, guest)
        if (instant) {
          worker.place(place.pos, placeArrival(place))
        } else {
          worker.place(BAR_DOOR.inside, doorArrival)
          worker.walk(route(BAR_DOOR_PATH, place.path), placeArrival(place))
        }
      }
      guest.device = device
      guest.worker.recolor(deviceColor(device))
      guest.worker.setTag(deviceLabel(device), device.online ? ONLINE_LIGHT : OFFLINE_LIGHT)
      guest.worker.setActivity(activityAt(place, device.online))
    }
    this.drawBoard()
  }

  private leave(guest: Guest, instant: boolean): void {
    const worker = guest.worker
    if (instant) {
      worker.dispose()
      return
    }
    this.leaving.add(worker)
    worker.setActivity('idle')
    worker.walk(route(guest.place.path, BAR_DOOR_PATH), doorArrival, () => {
      worker.vanish(() => {
        this.leaving.delete(worker)
        worker.dispose()
      })
    })
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    for (const g of this.guests.values()) g.worker.update(dt)
    for (const w of this.leaving) w.update(dt)
    this.updateDoor(dt)
    this.stackTags(camera)
  }

  /** Name tags that overlap on screen: the ones behind go up (tagStack.ts) */
  private stackTags(camera: THREE.PerspectiveCamera): void {
    const workers: Worker[] = []
    const boxes: TagBox[] = []
    for (const w of [...[...this.guests.values()].map(g => g.worker), ...this.leaving]) {
      const box = w.tagBox(camera)
      if (!box) {
        w.setTagLift(0)
        continue
      }
      workers.push(w)
      boxes.push(box)
    }
    const lifts = stackTags(boxes, boxes.length ? boxes[0].h * 0.15 : 0)
    workers.forEach((w, i) => w.setTagLift(lifts[i] / boxes[i].h))
  }

  /** Open the door while someone is near it */
  private updateDoor(dt: number): void {
    let near = false
    const check = (w: Worker) => {
      if (Math.hypot(w.position.x - BAR_DOOR.inside.x, w.position.z - BAR_DOOR.inside.z) < 1.8) near = true
    }
    for (const g of this.guests.values()) check(g.worker)
    for (const w of this.leaving) check(w)
    const goal = near ? -1.45 : 0
    if (Math.abs(goal - this.doorAngle) < 1e-3) return
    this.doorAngle += (goal - this.doorAngle) * Math.min(1, dt * 6)
    this.room.door.rotation.y = this.doorAngle
  }

  // ==========================================================================
  // Chalkboard
  // ==========================================================================

  private drawBoard(): void {
    const s = this.snapshot
    const now = Date.now()
    const guests = s ? barGuests(s.devices, now) : []
    const online = guests.filter(d => d.online).length
    const left = guests.length - online
    const seated = this.guests.size
    const time = s?.scannedAt ? new Date(s.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null
    const key = JSON.stringify([this.status, online, left, guests.length - seated, s?.network, s?.interface, s?.scan, s?.scanning, time])
    if (key === this.drawn) return
    this.drawn = key

    const { ctx, texture, width: w, height: h } = this.room.board
    ctx.fillStyle = '#1f2a24'
    ctx.fillRect(0, 0, w, h)
    // Chalk dust
    ctx.fillStyle = 'rgba(255,255,255,0.035)'
    for (let i = 0; i < 60; i++) ctx.fillRect((i * 397) % w, (i * 211) % h, 90, 3)

    const chalk = (text: string, x: number, y: number, size: number, color = '#f1efe6', weight = 600) => {
      ctx.font = `${weight} ${size}px ${CHALK}`
      ctx.fillStyle = color
      ctx.fillText(text, x, y)
    }
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'center'
    chalk('~ on the network tonight ~', w / 2, 66, 46, '#ffd28a')
    ctx.textAlign = 'left'

    if (this.status === 'loading') {
      chalk('opening up…', 60, 250, 72)
    } else if (this.status === 'offline' && !s) {
      chalk('server not answering', 60, 250, 64, '#ff9a8a')
    } else if (s) {
      chalk(`${online}`, 60, 222, 140, '#7ee2a8', 700)
      ctx.font = `700 140px ${CHALK}`
      const numW = ctx.measureText(`${online}`).width
      chalk(online === 1 ? 'device in' : 'devices in', 60 + numW + 30, 200, 72)
      let y = 300
      const line = (text: string, color?: string) => {
        chalk(text, 64, y, 50, color, 600)
        y += 62
      }
      if (left > 0) line(`${left} just left (gray)`, '#c9cdd2')
      if (guests.length > seated) line(`${guests.length - seated} more waiting outside`, '#ffd28a')
      line(s.network ? `${s.network} · ${s.interface}` : 'no network', '#cfe6ff')
      if (!s.interface) {
        // nothing more to say
      } else if (!s.scan) {
        line('only who talked to this PC lately', '#c9cdd2')
      } else if (time) {
        line(`looked around at ${time}`, '#c9cdd2')
      } else if (s.scanning) {
        line('looking around…', '#c9cdd2')
      }
      if (this.status === 'offline') line('server not answering', '#ff9a8a')
    }
    // Neon-ish underline
    ctx.fillStyle = `#${BAR_PALETTE.neonPink.toString(16)}`
    ctx.globalAlpha = 0.5
    ctx.fillRect(60, 86, w - 120, 3)
    ctx.globalAlpha = 1
    texture.needsUpdate = true
  }

  dispose(): void {
    for (const g of this.guests.values()) g.worker.dispose()
    for (const w of this.leaving) w.dispose()
    this.guests.clear()
    this.leaving.clear()
  }
}
