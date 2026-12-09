/**
 * The building's floors, bottom to top, and the one the page opens on. Pure
 * data (no three.js), so it can be unit tested.
 *
 * Every floor is in the same place under the same fixed camera: only the
 * current one is visible.
 */

export interface FloorInfo {
  /** The floor's number: 0F, 1F, 2F */
  n: number
  name: string
}

/** Bottom to top */
export const FLOORS: readonly FloorInfo[] = [
  { n: 0, name: 'Bar' },
  { n: 1, name: 'Office' },
  { n: 2, name: 'Servers' },
]

/** The page opens on the office (an index into FLOORS) */
export const START_FLOOR = FLOORS.findIndex(f => f.name === 'Office')

export function floorLabel(floor: FloorInfo): string {
  return `${floor.n}F`
}

/** The floor `delta` above (+1) or below (-1) `index`, or null past the top or bottom */
export function nextFloor(index: number, delta: 1 | -1): number | null {
  const next = index + delta
  return next >= 0 && next < FLOORS.length ? next : null
}
