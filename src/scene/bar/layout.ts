/**
 * Bar floor plan: room size, door, the counter with its stools, tables, the
 * VIP armchair, standing spots, and the walking routes between them. Pure
 * data and math (no three.js), so it can be unit tested. Routes are joined
 * with the office's route() (see office/layout.ts).
 *
 * Coordinates as in the office: meters, x to the right, z towards the camera;
 * the back wall (door, shelves, neon) at z = -BAR_ROOM.depth/2, the left
 * wall at x = -BAR_ROOM.width/2, front and right open.
 *
 *   back wall ──[door]──[menu board]───[shelves · neon]──────────
 *   │            ║   standing      bartender ═══════════════╗
 *   │ jukebox    ║   spots         [======= counter =======] ║
 *   │            ║                  stools                   ║
 *   │  bar lane z=-1.6 ═══════════╬═══════════════════════════╝
 *   │                        spine x=-1
 *   │   (table)               ║        (table)
 *   │  table lane z=2.6 ══════╬══════════════════════ VIP
 *   │   (table)               ║        (table)
 */

import { headingTo, type Point } from '../office/layout.ts'

export const BAR_ROOM = { width: 18, depth: 13, wallHeight: 3, wallThickness: 0.25 } as const

const BACK = -BAR_ROOM.depth / 2

/** Where the paths meet: the spine crossing the bar lane */
const HUB: Point = { x: -1, z: -1.6 }
const SPINE_X = HUB.x
const BAR_LANE_Z = HUB.z
const TABLE_LANE_Z = 2.6
/** Behind the counter's right end, the bartender's way in */
const SERVICE_X = 7.6

export const BAR_DOOR = {
  x: -5.5,
  width: 1.4,
  height: 2.3,
  /** Just inside the room: where people appear and leave */
  inside: { x: -5.5, z: BACK + 0.7 } as Point,
}

/** The counter (center, size) and the bartender's place behind it */
export const COUNTER = { x: 3, z: -3.8, width: 7.2, depth: 0.7, height: 1.05 } as const
export const SHELVES = { x: 3, z: BACK + 0.3, width: 6.6, depth: 0.45 } as const
export const TABLES: Point[] = [
  { x: -4.2, z: 1.0 },
  { x: -4.2, z: 4.2 },
  { x: 2.0, z: 1.0 },
  { x: 2.0, z: 4.2 },
]
export const TABLE_RADIUS = 0.5
/** Chairs either side of a table, this far from its center */
const CHAIR_OFFSET = 0.9
export const VIP = { x: 6.4, z: TABLE_LANE_Z, sideTable: { x: 6.4, z: 1.7 } } as const
export const JUKEBOX = { x: -BAR_ROOM.width / 2 + 0.45, z: -2.2 } as const
export const MENU_BOARD = { x: -2.55, width: 3.6 } as const

export const STOOL_HEIGHT = 0.72
export const CHAIR_HEIGHT = 0.47

export type PlaceKind = 'bartender' | 'vip' | 'stool' | 'table' | 'standing'
/** Stools and table chairs, taken in SEAT_ORDER */
export type PlacePreference = 'bartender' | 'vip' | 'seat' | 'standing'

export interface BarPlace {
  index: number
  kind: PlaceKind
  pos: Point
  /** Heading once there (radians around y; 0 faces +z) */
  facing: number
  sit: boolean
  seatHeight: number
  /** Path from the hub to pos */
  path: Point[]
}

function buildPlaces(): BarPlace[] {
  const places: Omit<BarPlace, 'index'>[] = []
  const bartender = { x: COUNTER.x, z: COUNTER.z - 1.2 }
  places.push({
    kind: 'bartender',
    pos: bartender,
    facing: 0,
    sit: false,
    seatHeight: 0,
    path: [HUB, { x: SERVICE_X, z: BAR_LANE_Z }, { x: SERVICE_X, z: bartender.z }, bartender],
  })
  places.push({
    kind: 'vip',
    pos: { x: VIP.x, z: VIP.z },
    facing: -Math.PI / 2,
    sit: true,
    seatHeight: CHAIR_HEIGHT,
    path: [HUB, { x: SPINE_X, z: TABLE_LANE_Z }, { x: VIP.x, z: VIP.z }],
  })
  // Stools along the counter, facing it (their backs to the camera)
  for (let i = 0; i < 6; i++) {
    const pos = { x: COUNTER.x - 3 + i * 1.2, z: COUNTER.z + 1.05 }
    places.push({
      kind: 'stool',
      pos,
      facing: Math.PI,
      sit: true,
      seatHeight: STOOL_HEIGHT,
      path: [HUB, { x: pos.x, z: BAR_LANE_Z }, pos],
    })
  }
  // Two chairs per table, facing each other across it
  for (const t of TABLES) {
    for (const side of [-1, 1]) {
      const pos = { x: t.x + side * CHAIR_OFFSET, z: t.z }
      places.push({
        kind: 'table',
        pos,
        facing: headingTo(-side, 0),
        sit: true,
        seatHeight: CHAIR_HEIGHT,
        path: [HUB, { x: SPINE_X, z: TABLE_LANE_Z }, { x: pos.x, z: TABLE_LANE_Z }, pos],
      })
    }
  }
  // Standing between the door and the counter, chatting
  const standing: Array<[number, number, number]> = [
    [-3.4, -3.6, headingTo(0.6, 0.8)],
    [-2.4, -3.0, headingTo(-0.8, -0.3)],
    [-3.6, -2.6, headingTo(0.5, -0.6)],
    [-4.3, -3.2, headingTo(1, 0.1)],
    [-2.0, -4.2, headingTo(-0.6, 0.6)],
    [-4.0, -4.4, headingTo(0.4, 0.8)],
  ]
  for (const [x, z, facing] of standing) {
    const pos = { x, z }
    places.push({ kind: 'standing', pos, facing, sit: false, seatHeight: 0, path: [HUB, { x, z: BAR_LANE_Z }, pos] })
  }
  return places.map((p, index) => ({ ...p, index }))
}

export const BAR_PLACES: BarPlace[] = buildPlaces()

/**
 * The order guests take seats: every other stool, alternating with a chair
 * at each table, then the rest. Spread out like this, their name tags (a
 * fixed size on screen) don't pile up along the counter.
 */
export const SEAT_ORDER: number[] = (() => {
  const of = (kind: PlaceKind) => BAR_PLACES.filter(p => p.kind === kind)
  const stools = of('stool')
  const chairs = of('table')
  const firstStools = stools.filter((_, i) => i % 2 === 0)
  const firstChairs = chairs.filter((_, i) => i % 2 === 0)
  const first: BarPlace[] = []
  for (let i = 0; i < Math.max(firstStools.length, firstChairs.length); i++) {
    if (firstStools[i]) first.push(firstStools[i])
    if (firstChairs[i]) first.push(firstChairs[i])
  }
  const rest = [...stools, ...chairs].filter(p => !first.includes(p))
  return [...first, ...rest].map(p => p.index)
})()

/** Path from the hub to just inside the door */
export const BAR_DOOR_PATH: Point[] = [HUB, { x: BAR_DOOR.x, z: BAR_LANE_Z }, BAR_DOOR.inside]

/** Furniture footprints (x0, z0, x1, z1) that walkers must stay clear of */
export function furniture(): Array<[number, number, number, number]> {
  const rect = (x: number, z: number, w: number, d: number): [number, number, number, number] =>
    [x - w / 2, z - d / 2, x + w / 2, z + d / 2]
  return [
    rect(COUNTER.x, COUNTER.z, COUNTER.width, COUNTER.depth),
    rect(SHELVES.x, SHELVES.z, SHELVES.width, SHELVES.depth),
    ...TABLES.map(t => rect(t.x, t.z, TABLE_RADIUS * 2, TABLE_RADIUS * 2)),
    rect(VIP.sideTable.x, VIP.sideTable.z, 0.6, 0.6),
    rect(JUKEBOX.x, JUKEBOX.z, 0.7, 1.0),
  ]
}
