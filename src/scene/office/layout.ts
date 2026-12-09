/**
 * Office floor plan: room size, door, desks, lounge spots, and the walking
 * routes between them. Pure data and math (no three.js), so it can be unit
 * tested.
 *
 * Coordinates are meters on the floor plane: x to the right, z towards the
 * camera. The back wall (with the door) is at z = -ROOM.depth/2, the left wall
 * at x = -ROOM.width/2; the front and right sides are open (dollhouse view).
 *
 *   back wall ───────────────[door]──────────────────────────────
 *   │ kitchen        lane z=-6.4 ═══════════════════════════════
 *   │                       ║    pod A: north row (faces +z)
 *   │ meeting table         ║           south row (faces -z)
 *   │          aisle z=0 ═══╬═══════════════════════════════════
 *   │ lounge                ║    pod B: north row / south row
 *   │ (sofa, rug)           ║
 *   │                lane z=6.4 ══════════════════════════════
 *
 * Every place has a path from the hub (the spine/aisle crossing). The route
 * between two places joins their hub paths and drops the shared part, so
 * walkers only use lanes, which furniture keeps clear of.
 */

export interface Point {
  x: number
  z: number
}

export const ROOM = {
  width: 24,
  depth: 18,
  wallHeight: 3,
  wallThickness: 0.25,
} as const

const BACK = -ROOM.depth / 2

/** Where the paths meet: spine x=0 crossing the aisle z=0 */
const HUB: Point = { x: 0, z: 0 }
/** The spine: a walkway at x=0 between the lounge side and the desks */
const SPINE_X = 0
/** Lanes along x: behind pod A, the middle aisle, in front of pod B */
const LANE_BACK = -6.4
const LANE_FRONT = 6.4

/** The door, in the back wall */
export const DOOR = {
  x: -8,
  width: 1.4,
  height: 2.3,
  /** Just inside the room: where people appear and leave */
  inside: { x: -8, z: BACK + 0.7 } as Point,
}

/** Desk pods: 2 rows of desks back to back, monitors in the middle */
const POD_CENTERS: Point[] = [
  { x: 4.2, z: -3.5 },
  { x: 4.2, z: 3.5 },
]
const POD_COLUMNS = [-2.1, 0, 2.1]
/** Desk size (x by z) and the chair's distance from the pod's middle */
export const DESK = { width: 1.7, depth: 0.85, height: 0.75 } as const
const SEAT_OFFSET = 1.2

export interface DeskSpot {
  index: number
  /** Desk center (the desk top's middle) */
  desk: Point
  /** Where the person sits (the chair) */
  seat: Point
  /** Direction the seated person faces (towards the monitor), radians around y */
  facing: number
  /** Path from the hub to the seat */
  path: Point[]
}

/** Rotation around y that makes a character (modeled facing +z) face (dx, dz) */
export function headingTo(dx: number, dz: number): number {
  return Math.atan2(dx, dz)
}

function buildDesks(): DeskSpot[] {
  const desks: DeskSpot[] = []
  for (const [p, pod] of POD_CENTERS.entries()) {
    // North row: person on the back side, facing +z (their back to the wall)
    // South row: person on the front side, facing -z (their back to the camera)
    for (const row of [-1, 1]) {
      for (const col of POD_COLUMNS) {
        const x = pod.x + col
        const desk = { x, z: pod.z + row * DESK.depth / 2 }
        const seat = { x, z: pod.z + row * SEAT_OFFSET }
        // Lane on this row's side of the pod
        const laneZ = row < 0 ? (p === 0 ? LANE_BACK : 0) : (p === 0 ? 0 : LANE_FRONT)
        const path = laneZ === 0
          ? [HUB, { x, z: 0 }, seat]
          : [HUB, { x: SPINE_X, z: laneZ }, { x, z: laneZ }, seat]
        desks.push({ index: desks.length, desk, seat, facing: row < 0 ? 0 : Math.PI, path })
      }
    }
  }
  return desks
}

export const DESKS: DeskSpot[] = buildDesks()

/** Where free (idle) people hang out */
export interface LoungeSpot {
  index: number
  pos: Point
  facing: number
  /** Sits down here (sofa, armchair, beanbag) */
  sit: boolean
  /** Seat height when sitting */
  seatHeight: number
  path: Point[]
}

/** Lounge furniture positions (shared with room.ts) */
export const LOUNGE = {
  rug: { x: -7, z: 4.4, w: 6, d: 4.2 },
  sofa: { x: -7, z: 7.5 },          // faces -z (towards the coffee table)
  table: { x: -7, z: 4.6 },
  armchair: { x: -10.3, z: 4.4 },   // faces +x
  beanbags: [{ x: -3.6, z: 3.2 }, { x: -3.6, z: 5.2 }],
  coffee: { x: -3.2, z: BACK + 0.4 }, // coffee machine on the kitchen counter
}

/** Lounge walkways: off the aisle at x=-5, then a lane in front of the sofa */
const LOUNGE_ENTRY: Point = { x: -5, z: 0 }
const SOFA_LANE_Z = 6.6

function buildLounge(): LoungeSpot[] {
  const sofaSeat = (dx: number) => {
    const pos = { x: LOUNGE.sofa.x + dx, z: LOUNGE.sofa.z - 0.15 }
    return {
      pos,
      facing: Math.PI,
      sit: true,
      seatHeight: 0.45,
      path: [HUB, LOUNGE_ENTRY, { x: LOUNGE_ENTRY.x, z: SOFA_LANE_Z }, { x: pos.x, z: SOFA_LANE_Z }, pos],
    }
  }
  const armchair = { x: LOUNGE.armchair.x + 0.05, z: LOUNGE.armchair.z }
  const coffee = (pos: Point, facing: number) => ({
    pos,
    facing,
    sit: false,
    seatHeight: 0,
    path: [HUB, { x: SPINE_X, z: LANE_BACK }, { x: pos.x, z: LANE_BACK }, pos],
  })
  const spots: Omit<LoungeSpot, 'index'>[] = [
    sofaSeat(-0.75),
    sofaSeat(0.75),
    {
      pos: armchair,
      facing: Math.PI / 2,
      sit: true,
      seatHeight: 0.45,
      path: [HUB, LOUNGE_ENTRY, { x: armchair.x + 0.9, z: 0 }, armchair],
    },
    ...LOUNGE.beanbags.map(b => ({
      pos: b,
      facing: headingTo(LOUNGE.table.x - b.x, LOUNGE.table.z - b.z),
      sit: true,
      seatHeight: 0.25,
      path: [HUB, { x: b.x, z: 0 }, b],
    })),
    sofaSeat(0),
    coffee({ x: LOUNGE.coffee.x, z: BACK + 1.25 }, Math.PI),
    coffee({ x: LOUNGE.coffee.x - 1.1, z: BACK + 1.35 }, Math.PI * 0.8),
  ]
  return spots.map((s, index) => ({ ...s, index }))
}

export const LOUNGE_SPOTS: LoungeSpot[] = buildLounge()

/** Path from the hub to just inside the door */
export const DOOR_PATH: Point[] = [
  HUB,
  { x: SPINE_X, z: LANE_BACK },
  { x: DOOR.x, z: LANE_BACK },
  DOOR.inside,
]

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.z - b.z) < 1e-6

/**
 * Walking route between two places, given their paths from the hub: back
 * along the first path to where the two paths split, then out along the
 * second. Starts after `from`'s own point and ends at `to`'s.
 */
export function route(fromPath: Point[], toPath: Point[]): Point[] {
  let shared = 0
  while (shared < fromPath.length && shared < toPath.length && same(fromPath[shared], toPath[shared])) {
    shared++
  }
  // Both start at the hub, so shared >= 1 for valid paths
  const back = fromPath.slice(Math.max(shared - 1, 0), -1).reverse()
  const out = toPath.slice(shared)
  const points = [...back, ...out]
  // Drop a leading point equal to the start (walking in place)
  const start = fromPath[fromPath.length - 1]
  while (points.length > 1 && same(points[0], start)) points.shift()
  return straighten(start, points)
}

/**
 * Remove waypoints in the middle of a straight line (e.g. walking back to the
 * spine and out again along the same lane): the direct segment lies within
 * the two it replaces, so it stays on the lanes.
 */
function straighten(start: Point, points: Point[]): Point[] {
  const out: Point[] = []
  let prev = start
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    const next = points[i + 1]
    const collinear = next !== undefined &&
      Math.abs((p.x - prev.x) * (next.z - prev.z) - (p.z - prev.z) * (next.x - prev.x)) < 1e-6
    if (!collinear) {
      out.push(p)
      prev = p
    }
  }
  return out
}
