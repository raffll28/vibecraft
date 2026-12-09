/**
 * Builder: a tiny modeling API for static furniture. Every part (box, rounded
 * box, cylinder, sphere) gets its color baked into vertex colors and is merged
 * per finish into ONE mesh, so the whole room is a handful of draw calls.
 *
 *   const b = new Builder()
 *   b.push(x, 0, z, yaw)               // enter a local frame
 *   b.box('matte', 0xd8b58a, w, h, d, 0, h / 2, 0)
 *   b.pop()
 *   scene.add(...b.build())
 */

import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/**
 * Surface finish. `glow` is unlit (screens, windows, lamps) and not tone
 * mapped; `glass` is see-through. Each finish is one draw call.
 */
export type Finish = 'matte' | 'satin' | 'metal' | 'fabric' | 'glow' | 'glass'

const MATERIALS: Record<Finish, () => THREE.Material> = {
  matte: () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }),
  satin: () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.02 }),
  metal: () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.7 }),
  fabric: () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 }),
  glow: () => new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
  glass: () => new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.1, metalness: 0, transparent: true, opacity: 0.25, depthWrite: false,
  }),
}

/** Shared unit geometries, scaled per part */
const unit = {
  box: new THREE.BoxGeometry(1, 1, 1),
  round: new Map<string, THREE.BufferGeometry>(),
  cylinder: new Map<string, THREE.BufferGeometry>(),
  sphere: new THREE.SphereGeometry(1, 14, 10),
}

function roundBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  // Rounded boxes can't be scaled without stretching their corners: cache by size
  const key = `${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${r.toFixed(3)}`
  let g = unit.round.get(key)
  if (!g) {
    g = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2))
    unit.round.set(key, g)
  }
  return g
}

function cylinder(topRatio: number, segments: number): THREE.BufferGeometry {
  const key = `${topRatio}:${segments}`
  let g = unit.cylinder.get(key)
  if (!g) {
    g = new THREE.CylinderGeometry(topRatio, 1, 1, segments)
    unit.cylinder.set(key, g)
  }
  return g
}

interface Part {
  geometry: THREE.BufferGeometry
  matrix: THREE.Matrix4
  color: THREE.Color
}

export class Builder {
  private parts = new Map<string, { finish: Finish; cast: boolean; parts: Part[] }>()
  private stack: THREE.Matrix4[] = [new THREE.Matrix4()]

  private get frame(): THREE.Matrix4 {
    return this.stack[this.stack.length - 1]
  }

  /** Enter a local frame: translate, then rotate around y */
  push(x: number, y: number, z: number, yaw = 0): this {
    const m = new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(yaw))
    this.stack.push(this.frame.clone().multiply(m))
    return this
  }

  pop(): this {
    if (this.stack.length > 1) this.stack.pop()
    return this
  }

  private add(
    finish: Finish,
    color: number,
    geometry: THREE.BufferGeometry,
    pos: [number, number, number],
    scale: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    cast = true
  ): this {
    const local = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    )
    // Glow and glass never cast shadows
    const casts = cast && finish !== 'glow' && finish !== 'glass'
    const key = `${finish}:${casts}`
    let batch = this.parts.get(key)
    if (!batch) {
      batch = { finish, cast: casts, parts: [] }
      this.parts.set(key, batch)
    }
    batch.parts.push({ geometry, matrix: this.frame.clone().multiply(local), color: new THREE.Color(color) })
    return this
  }

  /** Box of size w×h×d centered at (x, y, z) */
  box(finish: Finish, color: number, w: number, h: number, d: number, x: number, y: number, z: number, opts: { cast?: boolean; rot?: [number, number, number] } = {}): this {
    return this.add(finish, color, unit.box, [x, y, z], [w, h, d], opts.rot, opts.cast)
  }

  /** Box with rounded edges (radius r) */
  rbox(finish: Finish, color: number, w: number, h: number, d: number, x: number, y: number, z: number, r = 0.04, opts: { cast?: boolean; rot?: [number, number, number] } = {}): this {
    return this.add(finish, color, roundBox(w, h, d, r), [x, y, z], [1, 1, 1], opts.rot, opts.cast)
  }

  /** Vertical cylinder (radius r, height h) centered at (x, y, z); `top` is the top radius ratio */
  cyl(finish: Finish, color: number, r: number, h: number, x: number, y: number, z: number, opts: { top?: number; segments?: number; cast?: boolean; rot?: [number, number, number] } = {}): this {
    return this.add(finish, color, cylinder(opts.top ?? 1, opts.segments ?? 12), [x, y, z], [r, h, r], opts.rot, opts.cast)
  }

  /** Ellipsoid with radii (rx, ry, rz) */
  sphere(finish: Finish, color: number, rx: number, ry: number, rz: number, x: number, y: number, z: number, opts: { cast?: boolean } = {}): this {
    return this.add(finish, color, unit.sphere, [x, y, z], [rx, ry, rz], undefined, opts.cast)
  }

  /** Merge every part into one mesh per finish */
  build(): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = []
    for (const batch of this.parts.values()) {
      const geometries = batch.parts.map(({ geometry, matrix, color }) => {
        const g = geometry.clone().applyMatrix4(matrix)
        g.deleteAttribute('uv')
        const count = g.getAttribute('position').count
        const colors = new Float32Array(count * 3)
        for (let i = 0; i < count; i++) color.toArray(colors, i * 3)
        g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
        return g.index ? g.toNonIndexed() : g
      })
      const merged = mergeGeometries(geometries)
      for (const g of geometries) g.dispose()
      if (!merged) continue
      const mesh = new THREE.Mesh(merged, MATERIALS[batch.finish]())
      mesh.castShadow = batch.cast
      mesh.receiveShadow = batch.finish !== 'glow'
      mesh.matrixAutoUpdate = false
      meshes.push(mesh)
    }
    this.parts.clear()
    return meshes
  }
}
