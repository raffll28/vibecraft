/**
 * The office room: floor, two walls with windows and a door, desk pods with
 * computers, a lounge, a kitchenette and a meeting table.
 *
 * Static furniture goes through the Builder (a few merged meshes); only the
 * door leaf and the monitor screens are separate meshes, because they change.
 */

import * as THREE from 'three'
import { Builder } from './Builder.ts'
import { DESK, DESKS, DOOR, LOUNGE, ROOM, type DeskSpot } from './layout.ts'
import { drawScreen, signTexture, woodFloorTexture, type ScreenContent } from './textures.ts'

/** Art direction: warm woods, cream walls, sage/teal accents */
export const PALETTE = {
  background: 0x0f0d0b,
  wall: 0xece6db,
  wainscot: 0xa9bca8,
  trim: 0x5f3f2b,
  oak: 0xd8b58a,
  oakLight: 0xe6cba4,
  walnut: 0x8b5e3f,
  walnutDark: 0x5f3f2b,
  sage: 0x8fa98c,
  sageDark: 0x5f7d64,
  teal: 0x4e7f78,
  tealDark: 0x3b625d,
  graphite: 0x2b2f2c,
  graphiteSoft: 0x3b403c,
  cream: 0xf4eee2,
  mustard: 0xdba744,
  terracotta: 0xc7714d,
  metal: 0xa9b0ad,
  white: 0xf2f1ec,
  sky: 0xcfe6ff,
  lamp: 0xffd9a0,
  brand: 0x77dd77,
  foliage: [0x5f8f5a, 0x6f9e5f, 0x4f7d4f, 0x7fae6a],
} as const

export interface DeskScreen {
  spot: DeskSpot
  mesh: THREE.Mesh
  ctx: CanvasRenderingContext2D
  texture: THREE.CanvasTexture
  /** Last drawn content, to skip redundant redraws */
  drawn: string
}

export interface Room {
  group: THREE.Group
  screens: DeskScreen[]
  /** Door leaf pivot (rotate around y to open) */
  door: THREE.Group
}

const W = ROOM.width / 2
const D = ROOM.depth / 2
const H = ROOM.wallHeight
const T = ROOM.wallThickness

export function buildRoom(): Room {
  const group = new THREE.Group()
  const b = new Builder()

  buildFloor(group, b)
  buildWalls(b)
  buildDoorFrame(b)
  const door = buildDoorLeaf()
  group.add(door)
  for (const spot of DESKS) buildDesk(b, spot)
  buildPods(b)
  buildLounge(b)
  buildKitchen(b)
  buildMeeting(b)
  buildDecor(b)
  group.add(buildSign())

  const screens = DESKS.map(spot => buildScreen(group, spot))
  group.add(...b.build())
  return { group, screens, door }
}

// ============================================================================
// Floor and walls
// ============================================================================

function buildFloor(group: THREE.Group, b: Builder): void {
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.width, ROOM.depth),
    new THREE.MeshStandardMaterial({ map: woodFloorTexture(ROOM.width / 1.6, ROOM.depth / 1.6), roughness: 0.75 })
  )
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  floor.matrixAutoUpdate = false
  floor.updateMatrix()
  group.add(floor)
  // Base slab: the room as a diorama
  b.box('matte', PALETTE.walnutDark, ROOM.width + 0.6, 0.5, ROOM.depth + 0.6, -0.15, -0.26, -0.15, { cast: false })
}

/** A window on a wall: frame, sky-colored glass, cross mullion */
function windowAt(b: Builder, w: number, h: number): void {
  b.rbox('satin', PALETTE.white, w + 0.16, h + 0.16, 0.1, 0, 0, 0, 0.03)
  b.box('glow', PALETTE.sky, w, h, 0.02, 0, 0, 0.055)
  b.box('satin', PALETTE.white, 0.05, h, 0.04, 0, 0, 0.07)
  b.box('satin', PALETTE.white, w, 0.05, 0.04, 0, 0, 0.07)
  // Sill
  b.rbox('satin', PALETTE.white, w + 0.3, 0.05, 0.22, 0, -h / 2 - 0.1, 0.1, 0.02)
}

function buildWalls(b: Builder): void {
  const doorL = DOOR.x - DOOR.width / 2 - 0.08
  const doorR = DOOR.x + DOOR.width / 2 + 0.08
  const backZ = -D - T / 2

  // Back wall, around the door opening
  const back = (x0: number, x1: number, y0 = 0, y1 = H) =>
    b.box('matte', PALETTE.wall, x1 - x0, y1 - y0, T, (x0 + x1) / 2, (y0 + y1) / 2, backZ)
  back(-W - T, doorL)
  back(doorR, W)
  back(doorL, doorR, DOOR.height + 0.08, H)
  // Left wall
  b.box('matte', PALETTE.wall, T, H, ROOM.depth, -W - T / 2, H / 2, 0)

  // Wainscot band, baseboard and top trim on both walls
  const band = (x0: number, x1: number) => {
    b.box('matte', PALETTE.wainscot, x1 - x0, 0.9, 0.03, (x0 + x1) / 2, 0.45, -D + 0.015, { cast: false })
    b.box('satin', PALETTE.white, x1 - x0, 0.04, 0.05, (x0 + x1) / 2, 0.9, -D + 0.025, { cast: false })
  }
  band(-W, doorL)
  band(doorR, W)
  b.box('matte', PALETTE.wainscot, 0.03, 0.9, ROOM.depth, -W + 0.015, 0.45, 0, { cast: false })
  b.box('satin', PALETTE.white, 0.05, 0.04, ROOM.depth, -W + 0.025, 0.9, 0, { cast: false })
  b.box('matte', PALETTE.trim, ROOM.width + T, 0.1, T + 0.06, -T / 2, H, backZ)
  b.box('matte', PALETTE.trim, T + 0.06, 0.1, ROOM.depth, -W - T / 2, H, 0)

  // Windows: back wall (facing +z) and left wall (facing +x)
  for (const x of [1.4, 7.4, 9.6]) {
    b.push(x, 1.75, -D)
    windowAt(b, x === 1.4 ? 1.8 : 1.4, 1.2)
    b.pop()
  }
  for (const z of [-1.2, 3.2, 7.2]) {
    b.push(-W, 1.75, z, Math.PI / 2)
    windowAt(b, 1.8, 1.2)
    b.pop()
  }
}

function buildDoorFrame(b: Builder): void {
  const x = DOOR.x
  const w = DOOR.width
  const h = DOOR.height
  const z = -D + 0.02
  b.box('satin', PALETTE.walnut, 0.1, h + 0.1, 0.12, x - w / 2 - 0.05, (h + 0.1) / 2, z)
  b.box('satin', PALETTE.walnut, 0.1, h + 0.1, 0.12, x + w / 2 + 0.05, (h + 0.1) / 2, z)
  b.box('satin', PALETTE.walnut, w + 0.2, 0.1, 0.12, x, h + 0.05, z)
  // Dark corridor seen through the doorway
  b.box('matte', 0x1a1714, w, h, 0.02, x, h / 2, -D - T - 0.02, { cast: false })
  // Doormat
  b.box('fabric', PALETTE.graphiteSoft, w + 0.2, 0.015, 0.7, x, 0.008, -D + 0.5, { cast: false })
}

function buildDoorLeaf(): THREE.Group {
  const pivot = new THREE.Group()
  // Hinge on the door's left edge
  pivot.position.set(DOOR.x - DOOR.width / 2, 0, -D + 0.04)
  const leaf = new THREE.Mesh(
    new THREE.BoxGeometry(DOOR.width - 0.04, DOOR.height - 0.04, 0.06),
    new THREE.MeshStandardMaterial({ color: PALETTE.walnut, roughness: 0.55 })
  )
  leaf.position.set(DOOR.width / 2, DOOR.height / 2, 0)
  leaf.castShadow = true
  const knob = new THREE.Mesh(
    new THREE.SphereGeometry(0.05, 10, 8),
    new THREE.MeshStandardMaterial({ color: PALETTE.mustard, roughness: 0.3, metalness: 0.8 })
  )
  knob.position.set(DOOR.width - 0.16, DOOR.height * 0.45, 0.06)
  pivot.add(leaf, knob)
  return pivot
}

// ============================================================================
// Desks
// ============================================================================

/** One workstation: desk, monitor, keyboard, chair (no screen: that's dynamic) */
function buildDesk(b: Builder, spot: DeskSpot): void {
  const { desk, seat, facing } = spot
  // Local frame: origin at the desk center, +z towards the seated person
  b.push(desk.x, 0, desk.z, facing + Math.PI)
  const top = DESK.height
  b.rbox('satin', PALETTE.oak, DESK.width, 0.05, DESK.depth, 0, top - 0.025, 0, 0.02)
  for (const sx of [-1, 1]) {
    b.box('metal', PALETTE.graphiteSoft, 0.05, top - 0.05, DESK.depth - 0.1, sx * (DESK.width / 2 - 0.08), (top - 0.05) / 2, 0)
  }
  // Monitor at the back of the desk (towards the pod's divider)
  const mz = -DESK.depth / 2 + 0.18
  b.cyl('metal', PALETTE.graphite, 0.12, 0.02, 0, top + 0.01, mz, { segments: 16 })
  b.box('metal', PALETTE.graphite, 0.05, 0.22, 0.04, 0, top + 0.12, mz - 0.02)
  b.rbox('satin', PALETTE.graphite, 0.78, 0.48, 0.045, 0, top + 0.42, mz, 0.02)
  // Keyboard and mouse
  b.rbox('satin', 0xdcdcd6, 0.48, 0.02, 0.16, -0.05, top + 0.01, 0.26, 0.008, { cast: false })
  b.rbox('satin', 0xdcdcd6, 0.06, 0.02, 0.1, 0.32, top + 0.01, 0.26, 0.01, { cast: false })
  // A mug or a small plant on some desks
  if (spot.index % 3 === 0) {
    b.cyl('satin', PALETTE.terracotta, 0.045, 0.1, -0.6, top + 0.05, -0.05)
  } else if (spot.index % 3 === 1) {
    b.cyl('matte', PALETTE.white, 0.06, 0.09, 0.62, top + 0.045, -0.12, { top: 1.2 })
    b.sphere('matte', PALETTE.foliage[spot.index % 4], 0.1, 0.09, 0.1, 0.62, top + 0.15, -0.12)
  }
  b.pop()

  // Chair at the seat, its back behind the person
  b.push(seat.x, 0, seat.z, facing)
  b.cyl('metal', PALETTE.graphite, 0.26, 0.04, 0, 0.06, 0, { segments: 5 })
  b.cyl('metal', PALETTE.graphite, 0.03, 0.36, 0, 0.24, 0)
  b.rbox('fabric', PALETTE.tealDark, 0.5, 0.08, 0.48, 0, 0.44, 0, 0.035)
  b.rbox('fabric', PALETTE.tealDark, 0.48, 0.5, 0.07, 0, 0.75, -0.26, 0.035)
  b.pop()
}

/** Pod extras: rug under each pod and the divider between its rows */
function buildPods(b: Builder): void {
  const pods = new Map<string, DeskSpot[]>()
  for (const spot of DESKS) {
    const key = `${Math.round((spot.desk.z + spot.seat.z) / 2 > 0 ? 1 : 0)}`
    pods.set(key, [...(pods.get(key) ?? []), spot])
  }
  for (const spots of pods.values()) {
    const xs = spots.map(s => s.desk.x)
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2
    const cz = spots.reduce((sum, s) => sum + s.desk.z, 0) / spots.length
    const width = Math.max(...xs) - Math.min(...xs) + DESK.width
    b.box('fabric', PALETTE.teal, width + 1.4, 0.012, 4.4, cx, 0.006, cz, { cast: false })
    b.box('fabric', PALETTE.tealDark, width + 1.0, 0.014, 4.0, cx, 0.008, cz, { cast: false })
    b.rbox('fabric', PALETTE.sage, width - 0.1, 0.32, 0.04, cx, DESK.height + 0.16, cz, 0.015)
  }
}

/** Monitor screen: a canvas texture redrawn when its session changes */
function buildScreen(group: THREE.Group, spot: DeskSpot): DeskScreen {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 144
  const ctx = c.getContext('2d')!
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.7, 0.4),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })
  )
  // Same frame as buildDesk's monitor, just in front of the bezel
  const yaw = spot.facing + Math.PI
  const local = new THREE.Vector3(0, DESK.height + 0.42, -DESK.depth / 2 + 0.18 + 0.025)
  local.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
  mesh.position.set(spot.desk.x + local.x, local.y, spot.desk.z + local.z)
  mesh.rotation.y = yaw
  mesh.matrixAutoUpdate = false
  mesh.updateMatrix()
  group.add(mesh)
  const screen: DeskScreen = { spot, mesh, ctx, texture, drawn: '' }
  setScreen(screen, { name: null, status: 0, statusText: '', activity: '' })
  return screen
}

export function setScreen(screen: DeskScreen, content: ScreenContent): void {
  const key = JSON.stringify(content)
  if (key === screen.drawn) return
  screen.drawn = key
  drawScreen(screen.ctx, 256, 144, content)
  screen.texture.needsUpdate = true
}

// ============================================================================
// Lounge, kitchen, meeting table
// ============================================================================

function plant(b: Builder, x: number, z: number, size = 1, seed = 0): void {
  b.cyl('satin', PALETTE.terracotta, 0.22 * size, 0.38 * size, x, 0.19 * size, z, { top: 1.2, segments: 14 })
  b.cyl('matte', 0x4a3424, 0.25 * size, 0.02, x, 0.38 * size, z, { cast: false })
  const leaves = [[0, 0.75, 0, 0.34], [0.14, 0.6, 0.08, 0.26], [-0.13, 0.62, -0.06, 0.25], [0.02, 0.95, -0.04, 0.22]]
  for (const [i, [dx, y, dz, r]] of leaves.entries()) {
    b.sphere('matte', PALETTE.foliage[(i + seed) % 4], r * size, r * size * 1.1, r * size, x + dx * size, y * size, z + dz * size)
  }
}

function buildLounge(b: Builder): void {
  const { rug, sofa, table, armchair } = LOUNGE
  // Rug with a border
  b.box('fabric', PALETTE.sageDark, rug.w, 0.012, rug.d, rug.x, 0.006, rug.z, { cast: false })
  b.box('fabric', PALETTE.cream, rug.w - 0.3, 0.014, rug.d - 0.3, rug.x, 0.008, rug.z, { cast: false })

  // Sofa, facing -z
  b.push(sofa.x, 0, sofa.z, Math.PI)
  b.rbox('fabric', PALETTE.teal, 2.6, 0.32, 0.95, 0, 0.22, 0, 0.08)
  b.rbox('fabric', PALETTE.teal, 2.6, 0.6, 0.26, 0, 0.6, -0.36, 0.1)
  for (const sx of [-1, 1]) b.rbox('fabric', PALETTE.tealDark, 0.24, 0.5, 0.95, sx * 1.32, 0.33, 0, 0.08)
  for (const sx of [-0.62, 0.62]) b.rbox('fabric', 0x5f9089, 1.2, 0.12, 0.7, sx, 0.43, 0.08, 0.05)
  b.rbox('fabric', PALETTE.mustard, 0.36, 0.34, 0.12, -0.95, 0.62, -0.18, 0.06)
  b.pop()

  // Coffee table
  b.rbox('satin', PALETTE.walnut, 1.3, 0.06, 0.72, table.x, 0.4, table.z, 0.03)
  for (const [dx, dz] of [[-0.55, -0.28], [0.55, -0.28], [-0.55, 0.28], [0.55, 0.28]]) {
    b.box('satin', PALETTE.walnutDark, 0.05, 0.38, 0.05, table.x + dx, 0.19, table.z + dz)
  }
  b.cyl('satin', PALETTE.white, 0.05, 0.1, table.x + 0.3, 0.48, table.z, { top: 1.1 })
  b.rbox('matte', PALETTE.terracotta, 0.3, 0.04, 0.22, table.x - 0.25, 0.45, table.z + 0.05, 0.01)

  // Armchair, facing +x
  b.push(armchair.x, 0, armchair.z, Math.PI / 2)
  b.rbox('fabric', PALETTE.mustard, 0.95, 0.32, 0.85, 0, 0.22, 0, 0.08)
  b.rbox('fabric', PALETTE.mustard, 0.95, 0.55, 0.22, 0, 0.6, -0.34, 0.09)
  for (const sx of [-1, 1]) b.rbox('fabric', 0xc8942f, 0.2, 0.45, 0.85, sx * 0.5, 0.33, 0, 0.07)
  b.pop()

  // Beanbags
  const beanColors = [PALETTE.terracotta, PALETTE.mustard]
  for (const [i, bean] of LOUNGE.beanbags.entries()) {
    b.sphere('fabric', beanColors[i], 0.45, 0.28, 0.45, bean.x, 0.22, bean.z)
  }

  // Floor lamp by the sofa
  const lx = sofa.x + 1.8
  const lz = sofa.z + 0.1
  b.cyl('metal', PALETTE.graphite, 0.18, 0.03, lx, 0.015, lz)
  b.cyl('metal', PALETTE.graphite, 0.02, 1.5, lx, 0.78, lz)
  b.cyl('glow', PALETTE.lamp, 0.22, 0.3, lx, 1.62, lz, { top: 0.65, segments: 16 })

  plant(b, -11.3, 8.3, 1.2, 1)
  plant(b, -3.4, 8.3, 0.9, 2)
}

function buildKitchen(b: Builder): void {
  const z = -D + 0.33
  const x0 = -6.2
  const x1 = -1.2
  const cx = (x0 + x1) / 2
  // Lower cabinets and counter top
  b.rbox('satin', PALETTE.sage, x1 - x0, 0.86, 0.6, cx, 0.43, z, 0.02)
  for (let x = x0 + 0.5; x < x1; x += 1) {
    b.box('metal', PALETTE.metal, 0.3, 0.025, 0.02, x, 0.75, z + 0.31, { cast: false })
  }
  b.rbox('satin', PALETTE.oakLight, x1 - x0 + 0.06, 0.05, 0.66, cx, 0.885, z, 0.015)
  // Upper cabinets
  b.rbox('satin', PALETTE.sage, x1 - x0 - 1.2, 0.6, 0.35, cx - 0.6, 2.2, -D + 0.18, 0.02)
  // Coffee machine and cups
  const cm = LOUNGE.coffee
  b.rbox('satin', PALETTE.graphite, 0.36, 0.48, 0.32, cm.x, 1.15, z - 0.05, 0.04)
  b.box('glow', 0xff9a3c, 0.05, 0.05, 0.01, cm.x + 0.1, 1.3, z + 0.115)
  b.cyl('satin', PALETTE.white, 0.04, 0.08, cm.x - 0.35, 0.95, z + 0.1)
  b.cyl('satin', PALETTE.terracotta, 0.04, 0.08, cm.x - 0.47, 0.95, z + 0.05)
  // Sink
  b.box('metal', PALETTE.metal, 0.6, 0.02, 0.4, -5.2, 0.9, z, { cast: false })
  b.cyl('metal', PALETTE.metal, 0.02, 0.3, -5.2, 1.05, z - 0.22)
  // Fridge
  b.rbox('satin', PALETTE.white, 0.8, 1.9, 0.68, -0.55, 0.95, -D + 0.36, 0.05)
  b.box('metal', PALETTE.metal, 0.03, 0.5, 0.03, -0.25, 1.3, -D + 0.71)
  // Water cooler
  b.rbox('satin', PALETTE.white, 0.36, 0.95, 0.36, -6.8, 0.475, -D + 0.35, 0.04)
  b.cyl('glass', PALETTE.sky, 0.15, 0.38, -6.8, 1.15, -D + 0.35)
}

function buildMeeting(b: Builder): void {
  const x = -5.6
  const z = -3.4
  // Table
  b.rbox('satin', PALETTE.oak, 3.0, 0.06, 1.3, x, 0.74, z, 0.03)
  for (const dx of [-1.1, 1.1]) {
    b.box('metal', PALETTE.graphite, 0.08, 0.7, 0.9, x + dx, 0.36, z)
  }
  b.rbox('satin', PALETTE.graphite, 0.36, 0.02, 0.24, x - 0.6, 0.78, z + 0.1, 0.01, { cast: false })
  // Chairs on both long sides
  for (const side of [-1, 1]) {
    for (const dx of [-0.95, 0, 0.95]) {
      b.push(x + dx, 0, z + side * 0.95, side < 0 ? 0 : Math.PI)
      b.cyl('metal', PALETTE.graphite, 0.03, 0.4, 0, 0.2, 0)
      b.rbox('fabric', PALETTE.graphiteSoft, 0.44, 0.07, 0.42, 0, 0.44, 0, 0.03)
      b.rbox('fabric', PALETTE.graphiteSoft, 0.42, 0.4, 0.06, 0, 0.7, -0.22, 0.03)
      b.pop()
    }
  }
  // Whiteboard on the left wall
  b.push(-W, 1.55, z, Math.PI / 2)
  b.rbox('satin', PALETTE.metal, 2.2, 1.1, 0.05, 0, 0, 0.03, 0.02)
  b.box('glow', 0xf7f7f2, 2.1, 1.0, 0.01, 0, 0, 0.06)
  const notes = [PALETTE.mustard, PALETTE.terracotta, PALETTE.sage, 0x7fb8ff, PALETTE.mustard]
  for (const [i, c] of notes.entries()) {
    b.box('glow', c, 0.18, 0.18, 0.01, -0.75 + i * 0.36, 0.2 - (i % 2) * 0.3, 0.07)
  }
  b.pop()
}

function buildDecor(b: Builder): void {
  // Bookshelf on the left wall
  b.push(-W + 0.22, 0, -6.6, Math.PI / 2)
  b.rbox('satin', PALETTE.walnut, 1.6, 2.1, 0.4, 0, 1.05, 0, 0.02)
  b.box('matte', PALETTE.walnutDark, 1.5, 2.0, 0.02, 0, 1.05, -0.18, { cast: false })
  const bookColors = [PALETTE.terracotta, PALETTE.mustard, PALETTE.teal, PALETTE.sage, 0x7fb8ff, PALETTE.cream, 0xb39dff]
  for (let shelf = 0; shelf < 4; shelf++) {
    const y = 0.2 + shelf * 0.5
    b.box('satin', PALETTE.walnutDark, 1.5, 0.03, 0.36, 0, y, 0.02, { cast: false })
    let x = -0.68
    let i = shelf * 3
    while (x < 0.62) {
      const w = 0.06 + ((i * 7) % 5) * 0.015
      const h = 0.3 + ((i * 5) % 4) * 0.03
      b.box('matte', bookColors[i % bookColors.length], w, h, 0.26, x + w / 2, y + 0.015 + h / 2, 0.02, { cast: false })
      x += w + 0.01
      i++
    }
  }
  b.pop()

  // Server rack and plants on the right side
  b.rbox('satin', PALETTE.graphite, 0.8, 2.0, 0.8, 11.4, 1.0, -8.4, 0.03)
  for (let i = 0; i < 8; i++) {
    b.box('glow', i % 3 === 0 ? PALETTE.brand : 0x5fb0ff, 0.04, 0.02, 0.01, 11.15, 0.4 + i * 0.2, -7.99)
  }
  plant(b, 8.5, -8.3, 1.0, 0)
  plant(b, 11.2, -1.0, 1.3, 2)
  plant(b, 11.0, 8.0, 1.2, 3)
  plant(b, 0.9, 8.3, 0.9, 1)
  plant(b, -0.8, -6.1, 0.8, 2)
  // Frames on the walls
  const frames: Array<[number, number]> = [[-10.4, PALETTE.terracotta], [-1.7, PALETTE.teal]]
  for (const [x, c] of frames) {
    b.rbox('satin', PALETTE.walnut, 0.7, 0.9, 0.04, x, 1.9, -D + 0.03, 0.01)
    b.box('matte', c, 0.56, 0.76, 0.01, x, 1.9, -D + 0.055, { cast: false })
  }
}

/** "> vibecraft" screen on the back wall, above the desks */
function buildSign(): THREE.Mesh {
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, 1.2),
    new THREE.MeshBasicMaterial({ map: signTexture('vibecraft', 'claude code sessions', PALETTE.brand), toneMapped: false })
  )
  sign.position.set(4.2, 1.85, -D + 0.04)
  sign.matrixAutoUpdate = false
  sign.updateMatrix()
  return sign
}
