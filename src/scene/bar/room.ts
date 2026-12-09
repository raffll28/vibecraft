/**
 * The bar room: dark wood floor, brick walls with a neon strip, the counter
 * with stools and a back bar of glowing bottles, round tables, the VIP
 * armchair, a jukebox, the door and a neon sign.
 *
 * Static furniture goes through the Builder (a few merged meshes); only the
 * door leaf and the menu board (a canvas redrawn when the devices change)
 * are separate meshes.
 */

import * as THREE from 'three'
import { Builder } from '../office/Builder.ts'
import { woodFloorTexture } from '../office/textures.ts'
import {
  BAR_DOOR, BAR_PLACES, BAR_ROOM, CHAIR_HEIGHT, COUNTER, JUKEBOX, MENU_BOARD, SHELVES, STOOL_HEIGHT, TABLE_RADIUS,
  TABLES, VIP,
} from './layout.ts'

/** Warm and dark: walnut, brick, brass, neon */
export const BAR_PALETTE = {
  floorTint: 0x8a6650,
  brick: 0x7c3f30,
  brickDark: 0x5e2e24,
  mortar: 0x4a2a22,
  wood: 0x5a3622,
  woodDark: 0x3b2417,
  woodLight: 0x8a5a36,
  brass: 0xc9a25a,
  leather: 0x7a2e26,
  leatherDark: 0x5a211c,
  velvet: 0x4b2a6b,
  marble: 0xe8e0d4,
  graphite: 0x26221f,
  neonPink: 0xff4fa3,
  neonCyan: 0x3fe0ff,
  neonAmber: 0xffb347,
  bottles: [0x3fbf6a, 0xd99a3a, 0xb8432f, 0x6fb4d9, 0xe8d07a, 0x8a5ad9],
  plant: [0x4f7d4f, 0x5f8f5a, 0x3f6b45],
} as const

const P = BAR_PALETTE
const W = BAR_ROOM.width / 2
const D = BAR_ROOM.depth / 2
const H = BAR_ROOM.wallHeight
const T = BAR_ROOM.wallThickness

export interface BarRoom {
  group: THREE.Group
  /** Door leaf pivot (rotate around y to open) */
  door: THREE.Group
  /** The chalkboard by the door (the floor's dashboard) */
  board: { ctx: CanvasRenderingContext2D; texture: THREE.CanvasTexture; width: number; height: number }
}

export function buildBarRoom(): BarRoom {
  const group = new THREE.Group()
  const b = new Builder()

  buildFloor(group, b)
  buildWalls(b)
  buildDoorFrame(b)
  const door = buildDoorLeaf()
  group.add(door)
  buildCounter(b)
  buildBackBar(b)
  for (const place of BAR_PLACES) {
    if (place.kind === 'stool') buildStool(b, place.pos.x, place.pos.z)
    if (place.kind === 'table') buildChair(b, place.pos.x, place.pos.z, place.facing)
  }
  for (const t of TABLES) buildTable(b, t.x, t.z)
  buildVip(b)
  buildJukebox(b)
  buildDecor(b)
  group.add(buildNeonSign())
  const board = buildBoard(group, b)

  group.add(...b.build())
  return { group, door, board }
}

function buildFloor(group: THREE.Group, b: Builder): void {
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(BAR_ROOM.width, BAR_ROOM.depth),
    new THREE.MeshStandardMaterial({
      map: woodFloorTexture(BAR_ROOM.width / 1.6, BAR_ROOM.depth / 1.6),
      color: P.floorTint,
      roughness: 0.6,
    })
  )
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  floor.matrixAutoUpdate = false
  floor.updateMatrix()
  group.add(floor)
  // Base slab: the room as a diorama
  b.box('matte', P.woodDark, BAR_ROOM.width + 0.6, 0.5, BAR_ROOM.depth + 0.6, -0.15, -0.26, -0.15, { cast: false })
}

/** Brick courses as thin boxes on a wall (x along the wall) */
function bricks(b: Builder, x0: number, x1: number, y0: number, y1: number): void {
  const course = 0.25
  for (let row = 0; y0 + row * course < y1; row++) {
    const y = y0 + row * course + course / 2
    if (y > y1) break
    b.box('matte', P.mortar, x1 - x0, 0.03, 0.02, (x0 + x1) / 2, y + course / 2 - 0.015, 0.005, { cast: false })
  }
}

function buildWalls(b: Builder): void {
  const doorL = BAR_DOOR.x - BAR_DOOR.width / 2 - 0.08
  const doorR = BAR_DOOR.x + BAR_DOOR.width / 2 + 0.08
  const backZ = -D - T / 2

  // Back wall around the door, and the left wall: brick
  const back = (x0: number, x1: number, y0 = 0, y1 = H) =>
    b.box('matte', P.brick, x1 - x0, y1 - y0, T, (x0 + x1) / 2, (y0 + y1) / 2, backZ)
  back(-W - T, doorL)
  back(doorR, W)
  back(doorL, doorR, BAR_DOOR.height + 0.08, H)
  b.box('matte', P.brick, T, H, BAR_ROOM.depth, -W - T / 2, H / 2, 0)

  // Mortar lines on the inner faces
  for (const [x0, x1] of [[-W, doorL], [doorR, W]]) {
    b.push(0, 0, -D)
    bricks(b, x0, x1, 1.0, H)
    b.pop()
  }
  b.push(-W, 0, 0, Math.PI / 2)
  bricks(b, -D, D, 1.0, H)
  b.pop()

  // Dark wood wainscot and a brass rail
  b.box('satin', P.wood, doorL + W, 1.0, 0.04, (-W + doorL) / 2, 0.5, -D + 0.02, { cast: false })
  b.box('satin', P.wood, W - doorR, 1.0, 0.04, (doorR + W) / 2, 0.5, -D + 0.02, { cast: false })
  b.box('satin', P.wood, 0.04, 1.0, BAR_ROOM.depth, -W + 0.02, 0.5, 0, { cast: false })
  b.box('metal', P.brass, doorL + W, 0.04, 0.06, (-W + doorL) / 2, 1.0, -D + 0.04, { cast: false })
  b.box('metal', P.brass, W - doorR, 0.04, 0.06, (doorR + W) / 2, 1.0, -D + 0.04, { cast: false })
  b.box('metal', P.brass, 0.06, 0.04, BAR_ROOM.depth, -W + 0.04, 1.0, 0, { cast: false })

  // Neon strip along the top of both walls
  b.box('glow', P.neonPink, BAR_ROOM.width, 0.035, 0.03, 0, H - 0.18, -D + 0.03, { cast: false })
  b.box('glow', P.neonCyan, 0.03, 0.035, BAR_ROOM.depth, -W + 0.03, H - 0.18, 0, { cast: false })
  // Top trim
  b.box('matte', P.woodDark, BAR_ROOM.width + T, 0.1, T + 0.06, -T / 2, H, backZ)
  b.box('matte', P.woodDark, T + 0.06, 0.1, BAR_ROOM.depth, -W - T / 2, H, 0)
}

function buildDoorFrame(b: Builder): void {
  const { x, width: w, height: h } = BAR_DOOR
  const z = -D + 0.02
  b.box('satin', P.woodDark, 0.1, h + 0.1, 0.12, x - w / 2 - 0.05, (h + 0.1) / 2, z)
  b.box('satin', P.woodDark, 0.1, h + 0.1, 0.12, x + w / 2 + 0.05, (h + 0.1) / 2, z)
  b.box('satin', P.woodDark, w + 0.2, 0.1, 0.12, x, h + 0.05, z)
  // A small lit "open" sign over the door, the street dark beyond it
  b.box('glow', P.neonAmber, 0.5, 0.06, 0.02, x, h + 0.22, -D + 0.04, { cast: false })
  b.box('matte', 0x14110f, w, h, 0.02, x, h / 2, -D - T - 0.02, { cast: false })
  b.box('fabric', P.leatherDark, w + 0.2, 0.015, 0.7, x, 0.008, -D + 0.5, { cast: false })
}

function buildDoorLeaf(): THREE.Group {
  const pivot = new THREE.Group()
  pivot.position.set(BAR_DOOR.x - BAR_DOOR.width / 2, 0, -D + 0.04)
  const leaf = new THREE.Mesh(
    new THREE.BoxGeometry(BAR_DOOR.width - 0.04, BAR_DOOR.height - 0.04, 0.06),
    new THREE.MeshStandardMaterial({ color: P.leather, roughness: 0.6 })
  )
  leaf.position.set(BAR_DOOR.width / 2, BAR_DOOR.height / 2, 0)
  leaf.castShadow = true
  // Porthole window
  const glass = new THREE.Mesh(
    new THREE.CircleGeometry(0.16, 20),
    new THREE.MeshBasicMaterial({ color: P.neonAmber, toneMapped: false })
  )
  glass.position.set(BAR_DOOR.width / 2, BAR_DOOR.height * 0.68, 0.032)
  const knob = new THREE.Mesh(
    new THREE.SphereGeometry(0.05, 10, 8),
    new THREE.MeshStandardMaterial({ color: P.brass, roughness: 0.3, metalness: 0.8 })
  )
  knob.position.set(BAR_DOOR.width - 0.16, BAR_DOOR.height * 0.45, 0.06)
  pivot.add(leaf, glass, knob)
  return pivot
}

function buildCounter(b: Builder): void {
  const { x, z, width, depth, height } = COUNTER
  // Body with vertical paneling, a marble top, a brass foot rail
  b.box('satin', P.wood, width, height - 0.06, depth - 0.1, x, (height - 0.06) / 2, z)
  for (let i = 0; i < 12; i++) {
    const px = x - width / 2 + 0.3 + i * (width - 0.6) / 11
    b.box('satin', P.woodLight, 0.05, height - 0.25, 0.02, px, (height - 0.06) / 2, z + depth / 2 - 0.04, { cast: false })
  }
  b.rbox('satin', P.marble, width + 0.12, 0.06, depth + 0.1, x, height - 0.03, z, 0.02)
  b.cyl('metal', P.brass, 0.025, width, x, 0.22, z + depth / 2 + 0.12, { rot: [0, 0, Math.PI / 2], segments: 10, cast: false })
  // Under-counter glow
  b.box('glow', P.neonAmber, width - 0.2, 0.02, 0.02, x, height - 0.1, z + depth / 2 - 0.02, { cast: false })
  // Taps, glasses and a cocktail shaker on top
  for (const dx of [-1.6, -1.4, -1.2]) {
    b.cyl('metal', P.brass, 0.025, 0.3, x + dx, height + 0.15, z - 0.15, { segments: 8 })
    b.box('metal', P.brass, 0.03, 0.03, 0.12, x + dx, height + 0.29, z - 0.1, { cast: false })
  }
  for (const dx of [0.4, 1.6, 2.8]) {
    b.cyl('glass', 0xdff4ff, 0.04, 0.12, x + dx, height + 0.06, z + 0.1, { segments: 10 })
    b.cyl('glow', P.neonAmber, 0.034, 0.06, x + dx, height + 0.035, z + 0.1, { segments: 10 })
  }
  b.cyl('metal', 0xc8ccd0, 0.045, 0.2, x + 3.1, height + 0.1, z - 0.15, { top: 0.8, segments: 12 })
}

function buildBackBar(b: Builder): void {
  const { x, z, width, depth } = SHELVES
  // Low cabinet, then three glass shelves of bottles lit from behind
  b.box('satin', P.woodDark, width, 0.9, depth, x, 0.45, z)
  b.box('glow', 0x3a2a4a, width - 0.2, 1.4, 0.02, x, 1.65, -D + 0.03, { cast: false })
  for (const [i, y] of [1.15, 1.6, 2.05].entries()) {
    b.box('glass', 0xdff4ff, width - 0.2, 0.03, depth - 0.15, x, y, z - 0.05, { cast: false })
    for (let k = 0; k < 16; k++) {
      const bx = x - width / 2 + 0.35 + k * (width - 0.7) / 15
      const color = P.bottles[(k * 7 + i * 3) % P.bottles.length]
      const tall = 0.2 + ((k * 5 + i) % 3) * 0.04
      b.cyl('glow', color, 0.04, tall, bx, y + 0.015 + tall / 2, z - 0.05, { segments: 8 })
      b.cyl('satin', 0x2a2420, 0.015, 0.06, bx, y + 0.015 + tall + 0.03, z - 0.05, { segments: 6, cast: false })
    }
  }
  // Mirror strip and a brass frame
  b.box('metal', P.brass, width, 0.06, 0.06, x, 2.45, -D + 0.05, { cast: false })
}

function buildStool(b: Builder, x: number, z: number): void {
  const seat = STOOL_HEIGHT - 0.04
  b.cyl('metal', P.graphite, 0.2, 0.03, x, 0.015, z, { segments: 16, cast: false })
  b.cyl('metal', P.brass, 0.035, seat, x, seat / 2, z, { segments: 8 })
  b.cyl('metal', P.brass, 0.17, 0.02, x, 0.3, z, { segments: 16, cast: false })
  b.cyl('fabric', P.leather, 0.21, 0.08, x, seat, z, { segments: 18 })
}

function buildChair(b: Builder, x: number, z: number, facing: number): void {
  b.push(x, 0, z, facing)
  const seat = CHAIR_HEIGHT - 0.05
  b.rbox('fabric', P.leather, 0.48, 0.08, 0.46, 0, seat, 0, 0.03)
  b.rbox('fabric', P.leather, 0.48, 0.5, 0.08, 0, seat + 0.28, -0.22, 0.03)
  for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    b.box('satin', P.woodDark, 0.04, seat, 0.04, sx * 0.2, seat / 2, sz * 0.19)
  }
  b.pop()
}

function buildTable(b: Builder, x: number, z: number): void {
  b.cyl('metal', P.graphite, 0.28, 0.03, x, 0.015, z, { segments: 18, cast: false })
  b.cyl('metal', P.brass, 0.04, 0.72, x, 0.36, z, { segments: 8 })
  b.cyl('satin', P.woodLight, TABLE_RADIUS, 0.045, x, 0.75, z, { segments: 28 })
  // A candle and two drinks
  b.cyl('glow', P.neonAmber, 0.03, 0.08, x, 0.81, z, { segments: 8 })
  b.cyl('glass', 0xdff4ff, 0.035, 0.13, x - 0.2, 0.84, z + 0.1, { segments: 10 })
  b.cyl('glow', P.bottles[0], 0.03, 0.07, x - 0.2, 0.81, z + 0.1, { segments: 10 })
  b.cyl('glass', 0xdff4ff, 0.035, 0.13, x + 0.2, 0.84, z - 0.12, { segments: 10 })
  b.cyl('glow', P.bottles[2], 0.03, 0.07, x + 0.2, 0.81, z - 0.12, { segments: 10 })
  // Pendant lamp above
  b.cyl('satin', P.graphite, 0.006, 3 - 1.95, x, 1.95 + (3 - 1.95) / 2, z, { segments: 4, cast: false })
  b.cyl('metal', P.brass, 0.18, 0.16, x, 1.95, z, { top: 0.35, segments: 16, cast: false })
  b.sphere('glow', 0xffe1a8, 0.07, 0.05, 0.07, x, 1.86, z, { cast: false })
}

function buildVip(b: Builder): void {
  // A velvet wingback armchair on a round rug, facing the room (-x)
  b.cyl('fabric', P.velvet, 1.3, 0.012, VIP.x + 0.2, 0.006, VIP.z - 0.3, { segments: 32, cast: false })
  b.push(VIP.x, 0, VIP.z, -Math.PI / 2)
  const seat = CHAIR_HEIGHT - 0.05
  b.rbox('fabric', P.velvet, 0.8, seat, 0.7, 0, seat / 2, 0, 0.06)
  b.rbox('fabric', P.velvet, 0.86, 0.85, 0.16, 0, seat + 0.4, -0.33, 0.06)
  for (const sx of [-1, 1]) b.rbox('fabric', P.velvet, 0.14, 0.32, 0.7, sx * 0.43, seat + 0.12, 0, 0.05)
  b.pop()
  const t = VIP.sideTable
  b.cyl('metal', P.brass, 0.04, 0.55, t.x, 0.275, t.z, { segments: 8 })
  b.cyl('satin', P.marble, 0.28, 0.04, t.x, 0.56, t.z, { segments: 20 })
  b.cyl('glass', 0xdff4ff, 0.04, 0.16, t.x, 0.66, t.z, { segments: 10 })
  b.cyl('glow', 0xffd34f, 0.034, 0.09, t.x, 0.625, t.z, { segments: 10 })
  // Velvet rope posts
  for (const dz of [-1.1, 1.1]) {
    b.cyl('metal', P.brass, 0.03, 0.9, VIP.x - 1.2, 0.45, VIP.z + dz, { segments: 8 })
    b.sphere('metal', P.brass, 0.05, 0.05, 0.05, VIP.x - 1.2, 0.92, VIP.z + dz)
  }
}

function buildJukebox(b: Builder): void {
  b.push(JUKEBOX.x, 0, JUKEBOX.z, Math.PI / 2)
  b.rbox('satin', P.woodLight, 1.0, 1.4, 0.6, 0, 0.7, 0, 0.08)
  b.box('glow', P.neonPink, 0.86, 0.05, 0.02, 0, 1.25, 0.3, { cast: false })
  b.box('glow', P.neonCyan, 0.05, 1.0, 0.02, -0.43, 0.75, 0.3, { cast: false })
  b.box('glow', P.neonCyan, 0.05, 1.0, 0.02, 0.43, 0.75, 0.3, { cast: false })
  b.box('glow', 0xffe9b0, 0.6, 0.35, 0.02, 0, 0.95, 0.31, { cast: false })
  b.box('metal', P.brass, 0.7, 0.3, 0.02, 0, 0.45, 0.31, { cast: false })
  b.pop()
}

function buildDecor(b: Builder): void {
  // Plants in the corners
  for (const [x, z] of [[-W + 0.5, D - 0.6], [W - 0.6, -D + 0.6], [-W + 0.5, -D + 0.6]]) {
    b.cyl('satin', P.woodDark, 0.22, 0.4, x, 0.2, z, { top: 1.2, segments: 14 })
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7
      b.sphere('fabric', P.plant[i % P.plant.length], 0.24, 0.32, 0.24, x + Math.cos(a) * 0.1, 0.65 + i * 0.12, z + Math.sin(a) * 0.1)
    }
  }
  // A rug under the left tables
  b.box('fabric', P.leatherDark, 3.4, 0.012, 5.6, TABLES[0].x, 0.006, (TABLES[0].z + TABLES[1].z) / 2, { cast: false })
}

/** "vibecraft bar" in neon over the back bar */
function buildNeonSign(): THREE.Mesh {
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 256
  const ctx = c.getContext('2d')!
  ctx.font = '700 118px "Brush Script MT", "Segoe Script", cursive, system-ui'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.shadowColor = '#ff4fa3'
  ctx.shadowBlur = 28
  ctx.strokeStyle = '#ff9bd0'
  ctx.lineWidth = 7
  ctx.strokeText('vibecraft bar', 512, 128)
  ctx.shadowBlur = 12
  ctx.fillStyle = '#ffe3f2'
  ctx.fillText('vibecraft bar', 512, 128)
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(3.6, 0.9),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false, depthWrite: false })
  )
  sign.position.set(SHELVES.x, 2.68, -D + 0.05)
  sign.matrixAutoUpdate = false
  sign.updateMatrix()
  return sign
}

/** Chalkboard on the back wall between the door and the counter */
function buildBoard(group: THREE.Group, b: Builder): BarRoom['board'] {
  const width = 1024
  const height = 512
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')!
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  const w = MENU_BOARD.width
  const h = w * height / width
  const y = 1.78
  b.rbox('satin', P.woodLight, w + 0.16, h + 0.16, 0.06, MENU_BOARD.x, y, -D + 0.03, 0.02, { cast: false })
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })
  )
  board.position.set(MENU_BOARD.x, y, -D + 0.065)
  board.matrixAutoUpdate = false
  board.updateMatrix()
  group.add(board)
  return { ctx, texture, width, height }
}
