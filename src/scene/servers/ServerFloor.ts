/**
 * ServerFloor: the floor above the office. Three rows of server racks; each
 * port open on this computer lights a rack, whose screen shows the port, the
 * process and whether it's reachable from the network. A wall dashboard sums
 * it up.
 *
 * Cheap to draw: the room is merged by the Builder, the 18 rack screens are
 * ONE mesh sharing ONE canvas texture (an atlas, redrawn only when the ports
 * change), and the blinking LEDs are one InstancedMesh.
 */

import * as THREE from 'three'
import { Builder } from '../office/Builder.ts'
import { VIEW_DIRECTION } from '../view.ts'
import { type OpenPort, portDetail, type PortStatus, portStatus, portTitle, rackOrder } from './ports.ts'

/** Smaller than the office, so the fixed camera frames it closer and the screens read */
export const SERVER_ROOM = { width: 18, depth: 13, wallHeight: 3, wallThickness: 0.25 } as const
const ROOM = SERVER_ROOM
const W = ROOM.width / 2
const D = ROOM.depth / 2
const H = ROOM.wallHeight
const T = ROOM.wallThickness
/** The elevator on the back wall (closed: this floor is only looked at) */
const DOOR = { x: -6, width: 1.4, height: 2.3 }

const COLORS = {
  wall: 0x4a525c,
  wallLow: 0x3a4048,
  trim: 0x23272c,
  rack: 0x23272d,
  rackFront: 0x171a1e,
  unit: 0x2f353c,
  metal: 0x9aa3ab,
  steel: 0x6b747d,
  accent: 0x3fd0ff,
  local: 0x22c55e,
  exposed: 0xf59e0b,
  off: 0x8b939c,
  idleLed: 0x2a2f35,
  hazard: 0xf2c230,
} as const

/** Rack rows (z of the rack's center) and columns */
const ROWS = [-2.6, 0.9, 4.4]
/** Wide apart, so the screens above them can be big */
const COLUMNS = Array.from({ length: 6 }, (_, i) => -4.75 + i * 1.9)
const RACK = { w: 0.82, h: 2.0, d: 1.0 }
export const RACK_COUNT = ROWS.length * COLUMNS.length

/** Rack centers in the order ports fill them: front row (the most visible) first, left to right */
const RACKS = [...ROWS].reverse().flatMap(z => COLUMNS.map(x => ({ x, z })))

// Rack screen (on a tall stand above the rack, facing the camera) and its place in the atlas
const SCREEN = { w: 1.44, h: 1.04, y: RACK.h + 1.0 }
/** Turns a quad facing +z to face the camera, its top edge kept level */
const SCREEN_TURN = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().lookAt(VIEW_DIRECTION, new THREE.Vector3(), new THREE.Vector3(0, 1, 0))
)
const SCREEN_EULER = new THREE.Euler().setFromQuaternion(SCREEN_TURN)
/** Screen layout size (same shape as SCREEN), drawn CELL_SCALE times larger for sharp text */
const LAYOUT = { w: 256, h: 185 }
const CELL_SCALE = 2
const CELL = { w: LAYOUT.w * CELL_SCALE, h: LAYOUT.h * CELL_SCALE }
const ATLAS_COLS = 4
const ATLAS = { w: CELL.w * ATLAS_COLS, h: CELL.h * Math.ceil(RACK_COUNT / ATLAS_COLS) }
const LEDS_PER_RACK = 6
const LED_BLINK_S = 0.12

const MONO = 'ui-monospace, "JetBrains Mono", Consolas, monospace'
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif'
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`

export class ServerFloor {
  readonly group = new THREE.Group()
  private screenCtx: CanvasRenderingContext2D
  private screenTexture: THREE.CanvasTexture
  private dashCtx: CanvasRenderingContext2D
  private dashTexture: THREE.CanvasTexture
  private leds: THREE.InstancedMesh
  private ledTimer = 0
  private ports: OpenPort[] = []
  private drawn = ''
  private status: 'loading' | 'ok' | 'offline' = 'loading'
  private updatedAt = 0

  constructor() {
    const b = new Builder()
    buildShell(this.group, b)
    buildElevator(b)
    for (const r of RACKS) buildRack(b, r.x, r.z)
    buildRoomEquipment(b)
    this.group.add(...b.build())

    // Rack screens: one mesh, one atlas texture
    const atlas = canvas(ATLAS.w, ATLAS.h)
    this.screenCtx = atlas.ctx
    this.screenTexture = new THREE.CanvasTexture(atlas.canvas)
    this.screenTexture.colorSpace = THREE.SRGBColorSpace
    this.screenTexture.anisotropy = 8
    const screens = new THREE.Mesh(
      screensGeometry(),
      new THREE.MeshBasicMaterial({ map: this.screenTexture, toneMapped: false })
    )
    screens.matrixAutoUpdate = false
    this.group.add(screens)

    // Wall dashboard
    const dash = canvas(1024, 448)
    this.dashCtx = dash.ctx
    this.dashTexture = new THREE.CanvasTexture(dash.canvas)
    this.dashTexture.colorSpace = THREE.SRGBColorSpace
    const dashboard = new THREE.Mesh(
      new THREE.PlaneGeometry(3.7, 3.7 * 448 / 1024),
      new THREE.MeshBasicMaterial({ map: this.dashTexture, toneMapped: false })
    )
    // Right end of the back wall, clear of the racks' screens
    dashboard.position.set(W - 2.05, 1.85, -D + 0.06)
    dashboard.matrixAutoUpdate = false
    dashboard.updateMatrix()
    this.group.add(dashboard)

    // LEDs: one instanced mesh, colors changed a few times a second
    this.leds = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.04, 0.025, 0.012),
      new THREE.MeshBasicMaterial({ toneMapped: false }),
      RACK_COUNT * LEDS_PER_RACK
    )
    const m = new THREE.Matrix4()
    const off = new THREE.Color(COLORS.idleLed)
    RACKS.forEach((r, i) => {
      for (let j = 0; j < LEDS_PER_RACK; j++) {
        m.makeTranslation(r.x + 0.3, 0.32 + j * 0.15, r.z + RACK.d / 2 + 0.025)
        this.leds.setMatrixAt(i * LEDS_PER_RACK + j, m)
        this.leds.setColorAt(i * LEDS_PER_RACK + j, off)
      }
    })
    this.group.add(this.leds)

    this.redraw()
  }

  /** New list from GET /ports (null: the server didn't answer) */
  setPorts(ports: OpenPort[] | null): void {
    if (ports) {
      this.ports = rackOrder(ports)
      this.status = 'ok'
      this.updatedAt = Date.now()
    } else {
      this.status = 'offline'
    }
    this.redraw()
  }

  /** Blink the LEDs of racks with a port in use; a port that's off shows one steady gray LED */
  update(dt: number): void {
    this.ledTimer += dt
    if (this.ledTimer < LED_BLINK_S) return
    this.ledTimer = 0
    const color = new THREE.Color()
    for (let i = 0; i < RACK_COUNT; i++) {
      const port = this.ports[i]
      for (let j = 0; j < LEDS_PER_RACK; j++) {
        if (!port) color.setHex(COLORS.idleLed)
        else if (!port.active) color.setHex(j === 0 ? COLORS.off : COLORS.idleLed)
        else if (Math.random() < 0.35) color.setHex(COLORS.idleLed)
        else color.setHex(j === 0 ? (port.exposed ? COLORS.exposed : COLORS.local) : (j % 2 ? COLORS.accent : COLORS.local))
        this.leds.setColorAt(i * LEDS_PER_RACK + j, color)
      }
    }
    this.leds.instanceColor!.needsUpdate = true
  }

  /** Redraw the screens and the dashboard when what they show changed */
  private redraw(): void {
    const key = JSON.stringify([this.status, this.ports])
    if (key !== this.drawn) {
      this.drawn = key
      const ctx = this.screenCtx
      for (let i = 0; i < RACK_COUNT; i++) {
        const x = (i % ATLAS_COLS) * CELL.w
        const y = Math.floor(i / ATLAS_COLS) * CELL.h
        drawPortScreen(ctx, x, y, this.ports[i] ?? null)
      }
      this.screenTexture.needsUpdate = true
    }
    // The dashboard shows the time of the last update: always redraw it
    drawDashboard(this.dashCtx, this.ports, this.status, this.updatedAt)
    this.dashTexture.needsUpdate = true
  }
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return { canvas: c, ctx: c.getContext('2d')! }
}

// ============================================================================
// Screens
// ============================================================================

/** All rack screens as one geometry, each quad mapped to its atlas cell */
function screensGeometry(): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const corner = new THREE.Vector3()
  const center = new THREE.Vector3()
  RACKS.forEach((r, i) => {
    center.set(r.x, SCREEN.y, r.z)
    for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      // Slightly in front of the bezel
      corner.set(cx * SCREEN.w / 2, cy * SCREEN.h / 2, 0.022).applyQuaternion(SCREEN_TURN).add(center)
      positions.push(corner.x, corner.y, corner.z)
    }
    const u0 = (i % ATLAS_COLS) * CELL.w / ATLAS.w
    const u1 = u0 + CELL.w / ATLAS.w
    // Canvas y grows downwards, texture v upwards
    const v1 = 1 - Math.floor(i / ATLAS_COLS) * CELL.h / ATLAS.h
    const v0 = v1 - CELL.h / ATLAS.h
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v1)
    const k = i * 4
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3)
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  return g
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let t = text
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1)
  return t + '…'
}

const STATUS_COLOR: Record<PortStatus, number> = { local: COLORS.local, exposed: COLORS.exposed, off: COLORS.off }
const STATUS_LABEL: Record<PortStatus, string> = { local: 'LOCAL', exposed: 'EXPOSED', off: 'DISABLED' }

function drawPortScreen(ctx: CanvasRenderingContext2D, x: number, y: number, p: OpenPort | null): void {
  ctx.save()
  // Draw in the LAYOUT size, scaled to the cell
  ctx.translate(x, y)
  ctx.scale(CELL_SCALE, CELL_SCALE)
  const { w, h } = LAYOUT
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.clip()
  ctx.fillStyle = '#0b0f13'
  ctx.fillRect(0, 0, w, h)
  ctx.textBaseline = 'middle'
  if (!p) {
    ctx.fillStyle = 'rgba(255,255,255,0.12)'
    ctx.font = `600 26px ${MONO}`
    ctx.textAlign = 'center'
    ctx.fillText('— idle —', w / 2, h / 2)
    ctx.restore()
    return
  }
  const status = portStatus(p)
  const color = hex(STATUS_COLOR[status])
  // Status bar
  ctx.fillStyle = color
  ctx.fillRect(0, 0, w, 30)
  ctx.fillStyle = '#0b0f13'
  ctx.font = `800 19px ${MONO}`
  ctx.textAlign = 'left'
  ctx.fillText(STATUS_LABEL[status], 10, 16)
  ctx.textAlign = 'right'
  ctx.fillText('TCP', w - 10, 16)
  // Port number (dimmed when off)
  ctx.textAlign = 'left'
  ctx.fillStyle = status === 'off' ? 'rgba(255,255,255,0.5)' : '#ffffff'
  ctx.font = `800 50px ${MONO}`
  ctx.fillText(`:${p.port}`, 10, 70)
  // Program, and where it listens or since when it's off
  ctx.font = `700 31px ${SANS}`
  ctx.fillStyle = color
  ctx.fillText(fit(ctx, portTitle(p), w - 20), 10, 120)
  ctx.font = `600 27px ${SANS}`
  ctx.fillStyle = status === 'off' ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.85)'
  ctx.fillText(fit(ctx, portDetail(p), w - 20), 10, 160)
  ctx.restore()
}

function drawDashboard(
  ctx: CanvasRenderingContext2D,
  ports: OpenPort[],
  status: 'loading' | 'ok' | 'offline',
  updatedAt: number,
): void {
  const w = 1024
  const h = 448
  ctx.fillStyle = '#0b0f13'
  ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = hex(COLORS.accent)
  ctx.lineWidth = 6
  ctx.strokeRect(3, 3, w - 6, h - 6)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  ctx.fillStyle = hex(COLORS.accent)
  ctx.font = `800 44px ${MONO}`
  ctx.fillText('> OPEN PORTS', 40, 60)

  if (status === 'loading') {
    ctx.fillStyle = 'rgba(255,255,255,0.6)'
    ctx.font = `600 34px ${SANS}`
    ctx.fillText('scanning…', 40, 200)
    return
  }

  const active = ports.filter(p => p.active)
  const exposed = active.filter(p => p.exposed).length
  const local = active.length - exposed
  const off = ports.length - active.length
  ctx.fillStyle = '#ffffff'
  ctx.font = `800 150px ${MONO}`
  ctx.fillText(String(active.length), 40, 200)

  const row = (y: number, color: number, text: string) => {
    ctx.fillStyle = hex(color)
    ctx.beginPath()
    ctx.arc(430, y, 14, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.font = `600 34px ${SANS}`
    ctx.fillText(text, 460, y + 2)
  }
  row(125, COLORS.local, `${local} local only`)
  row(185, COLORS.exposed, `${exposed} reachable from the network`)
  row(245, COLORS.off, `${off} configured, off right now`)
  if (ports.length > RACK_COUNT) {
    ctx.fillStyle = 'rgba(255,255,255,0.6)'
    ctx.font = `500 28px ${SANS}`
    ctx.fillText(`+${ports.length - RACK_COUNT} more than the racks show`, 430, 305)
  }

  ctx.font = `500 26px ${MONO}`
  if (status === 'offline') {
    ctx.fillStyle = hex(COLORS.exposed)
    ctx.fillText('vibecraft server unreachable: showing the last scan', 40, 390)
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.5)'
    ctx.fillText(`updated ${new Date(updatedAt).toLocaleTimeString()} · every 5 s`, 40, 390)
  }
}

// ============================================================================
// Room
// ============================================================================

/** Raised-floor tiles with a few perforated (airflow) ones */
function tileTexture(): THREE.CanvasTexture {
  const { canvas: c, ctx } = canvas(256, 256)
  const tile = 128
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      const x = tx * tile
      const y = ty * tile
      ctx.fillStyle = '#aab2b9'
      ctx.fillRect(x, y, tile, tile)
      ctx.strokeStyle = '#7d868e'
      ctx.lineWidth = 4
      ctx.strokeRect(x + 2, y + 2, tile - 4, tile - 4)
      if (tx === ty) {
        // Perforated tile
        ctx.fillStyle = '#6f7880'
        for (let i = 16; i < tile - 8; i += 12) {
          for (let j = 16; j < tile - 8; j += 12) {
            ctx.beginPath()
            ctx.arc(x + i, y + j, 2.4, 0, Math.PI * 2)
            ctx.fill()
          }
        }
      }
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  // A 256px texture holds 2×2 tiles of 0.6 m
  tex.repeat.set(ROOM.width / 1.2, ROOM.depth / 1.2)
  tex.anisotropy = 4
  return tex
}

function buildShell(group: THREE.Group, b: Builder): void {
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.width, ROOM.depth),
    new THREE.MeshStandardMaterial({ map: tileTexture(), roughness: 0.6, metalness: 0.1 })
  )
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  floor.matrixAutoUpdate = false
  floor.updateMatrix()
  group.add(floor)
  b.box('matte', 0x1c2024, ROOM.width + 0.6, 0.5, ROOM.depth + 0.6, -0.15, -0.26, -0.15, { cast: false })

  // Back wall around the elevator, left wall
  const doorL = DOOR.x - DOOR.width / 2 - 0.15
  const doorR = DOOR.x + DOOR.width / 2 + 0.15
  const backZ = -D - T / 2
  const back = (x0: number, x1: number, y0 = 0, y1 = H) =>
    b.box('matte', COLORS.wall, x1 - x0, y1 - y0, T, (x0 + x1) / 2, (y0 + y1) / 2, backZ)
  back(-W - T, doorL)
  back(doorR, W)
  back(doorL, doorR, DOOR.height + 0.15, H)
  b.box('matte', COLORS.wall, T, H, ROOM.depth, -W - T / 2, H / 2, 0)

  // Darker lower band with a glowing accent line, and a top trim
  for (const [x0, x1] of [[-W, doorL], [doorR, W]]) {
    b.box('matte', COLORS.wallLow, x1 - x0, 1.0, 0.03, (x0 + x1) / 2, 0.5, -D + 0.015, { cast: false })
    b.box('glow', COLORS.accent, x1 - x0, 0.025, 0.02, (x0 + x1) / 2, 1.0, -D + 0.03, { cast: false })
  }
  b.box('matte', COLORS.wallLow, 0.03, 1.0, ROOM.depth, -W + 0.015, 0.5, 0, { cast: false })
  b.box('glow', COLORS.accent, 0.02, 0.025, ROOM.depth, -W + 0.03, 1.0, 0, { cast: false })
  b.box('matte', COLORS.trim, ROOM.width + T, 0.1, T + 0.06, -T / 2, H, backZ)
  b.box('matte', COLORS.trim, T + 0.06, 0.1, ROOM.depth, -W - T / 2, H, 0)
}

function buildElevator(b: Builder): void {
  const x = DOOR.x
  const w = DOOR.width + 0.3
  const h = DOOR.height + 0.15
  const z = -D + 0.03
  // Frame and two closed doors with a seam
  b.box('metal', COLORS.steel, w + 0.24, 0.14, 0.1, x, h + 0.07, z)
  for (const sx of [-1, 1]) b.box('metal', COLORS.steel, 0.12, h, 0.1, x + sx * (w / 2 + 0.06), h / 2, z)
  for (const sx of [-1, 1]) b.box('metal', COLORS.metal, w / 2 - 0.01, h, 0.04, x + sx * w / 4, h / 2, z - 0.01)
  b.box('matte', 0x30363c, 0.012, h, 0.05, x, h / 2, z)
  // Call buttons and the floor indicator
  b.rbox('metal', COLORS.steel, 0.14, 0.3, 0.04, x + w / 2 + 0.35, 1.2, z, 0.02)
  b.cyl('glow', COLORS.accent, 0.03, 0.02, x + w / 2 + 0.35, 1.27, z + 0.03, { rot: [Math.PI / 2, 0, 0] })
  b.cyl('glow', COLORS.hazard, 0.03, 0.02, x + w / 2 + 0.35, 1.13, z + 0.03, { rot: [Math.PI / 2, 0, 0] })
  b.box('glow', COLORS.accent, 0.5, 0.16, 0.02, x, h + 0.3, z + 0.02)
  // Hazard stripes on the floor in front of it
  for (let i = 0; i < 8; i++) {
    b.box('matte', i % 2 ? 0x1c1c1c : COLORS.hazard, (w + 0.4) / 8, 0.012, 0.18, x - (w + 0.4) / 2 + (i + 0.5) * (w + 0.4) / 8, 0.006, -D + 0.9, { cast: false })
  }
}

function buildRack(b: Builder, x: number, z: number): void {
  b.push(x, 0, z)
  b.rbox('satin', COLORS.rack, RACK.w, RACK.h, RACK.d, 0, RACK.h / 2, 0, 0.03)
  // Front: server units with handles, under the screen
  const front = RACK.d / 2
  b.box('matte', COLORS.rackFront, RACK.w - 0.08, RACK.h - 0.12, 0.02, 0, RACK.h / 2, front + 0.005, { cast: false })
  for (let i = 0; i < 11; i++) {
    const y = 0.26 + i * 0.15
    b.box('satin', COLORS.unit, RACK.w - 0.24, 0.12, 0.02, -0.06, y, front + 0.015, { cast: false })
    b.box('metal', COLORS.metal, 0.12, 0.015, 0.02, -0.24, y, front + 0.03, { cast: false })
  }
  // Top vent
  b.box('metal', COLORS.steel, RACK.w - 0.2, 0.02, RACK.d - 0.3, 0, RACK.h + 0.01, 0, { cast: false })
  b.pop()
  // Screen stand and bezel (the screen itself is in the shared atlas mesh)
  const rot: [number, number, number] = [SCREEN_EULER.x, SCREEN_EULER.y, SCREEN_EULER.z]
  b.box('metal', COLORS.steel, 0.05, SCREEN.y - RACK.h, 0.05, x, RACK.h + (SCREEN.y - RACK.h) / 2, z, { cast: false })
  b.rbox('satin', 0x0d0f12, SCREEN.w + 0.07, SCREEN.h + 0.07, 0.035, x, SCREEN.y, z, 0.015, { cast: false, rot })
}

/** Cooling units, UPS cabinets, a network rack and a small operator desk */
function buildRoomEquipment(b: Builder): void {
  // Cooling units along the left wall
  for (const z of [-4.2, -1.4, 1.4, 4.2]) {
    b.push(-W + 0.55, 0, z)
    b.rbox('satin', 0xd5dadf, 0.9, 2.1, 1.3, 0, 1.05, 0, 0.04)
    for (let i = 0; i < 5; i++) b.box('matte', 0x9aa3ab, 0.02, 0.08, 1.0, 0.46, 0.5 + i * 0.25, 0, { cast: false })
    b.box('glow', COLORS.accent, 0.02, 0.12, 0.3, 0.46, 1.8, 0, { cast: false })
    b.pop()
  }
  // UPS / battery cabinets against the back wall, right of the elevator
  for (const x of [-3.4, -2.3, -1.2]) {
    b.rbox('satin', 0x2b2f35, 1.0, 1.6, 0.8, x, 0.8, -D + 0.45, 0.03)
    b.box('glow', COLORS.local, 0.2, 0.05, 0.01, x, 1.3, -D + 0.86)
  }
  // Network rack full of switch LEDs
  b.rbox('satin', COLORS.rack, 0.9, 2.2, 1.0, W - 1.0, 1.1, 0.5, 0.03)
  for (let i = 0; i < 10; i++) {
    b.box('satin', COLORS.unit, 0.74, 0.08, 0.02, W - 1.0, 0.5 + i * 0.14, 1.01, { cast: false })
    for (let j = 0; j < 8; j++) {
      b.box('glow', (i + j) % 3 ? COLORS.local : COLORS.accent, 0.03, 0.02, 0.01, W - 1.32 + j * 0.09, 0.5 + i * 0.14, 1.025, { cast: false })
    }
  }
  // Operator desk with two monitors, near the front-left
  const dx = -6.9
  const dz = 4.9
  b.rbox('satin', 0x8b5e3f, 2.2, 0.05, 0.9, dx, 0.74, dz, 0.02)
  for (const sx of [-1, 1]) b.box('metal', COLORS.steel, 0.05, 0.72, 0.8, dx + sx * 1.0, 0.36, dz)
  for (const sx of [-0.5, 0.5]) {
    b.rbox('satin', 0x15181c, 0.8, 0.48, 0.04, dx + sx, 1.12, dz - 0.25, 0.02)
    b.box('glow', sx < 0 ? 0x1b3a4a : 0x1d3b2a, 0.74, 0.42, 0.01, dx + sx, 1.12, dz - 0.225, { cast: false })
    b.box('metal', COLORS.steel, 0.05, 0.2, 0.04, dx + sx, 0.86, dz - 0.27)
  }
  b.push(dx, 0, dz + 0.75, Math.PI)
  b.cyl('metal', 0x23272c, 0.26, 0.04, 0, 0.06, 0, { segments: 5 })
  b.cyl('metal', 0x23272c, 0.03, 0.36, 0, 0.24, 0)
  b.rbox('fabric', 0x2b3a4a, 0.5, 0.08, 0.48, 0, 0.44, 0, 0.035)
  b.rbox('fabric', 0x2b3a4a, 0.48, 0.5, 0.07, 0, 0.75, -0.26, 0.035)
  b.pop()
  // Fire extinguisher by the elevator
  b.cyl('satin', 0xc62828, 0.11, 0.5, DOOR.x + 1.6, 0.3, -D + 0.25)
  b.cyl('matte', 0x1c1c1c, 0.04, 0.1, DOOR.x + 1.6, 0.6, -D + 0.25)
}
