/**
 * The fixed view shared by every floor: the camera looks along this
 * direction (from the front-right, down at the room). Things meant to be
 * read, like the server floor's screens, can face it exactly.
 */

import * as THREE from 'three'

/** From the target towards the camera */
export const VIEW_DIRECTION = new THREE.Vector3(18, 21, 23).normalize()

export const FOV = 35

/** Corners of a room (floor and wall tops), centered on the origin */
export function roomCorners(width: number, depth: number, wallHeight: number): THREE.Vector3[] {
  return [-1, 1].flatMap(sx =>
    [-1, 1].flatMap(sz =>
      [0, wallHeight].map(y => new THREE.Vector3(sx * width / 2, y, sz * depth / 2))))
}
