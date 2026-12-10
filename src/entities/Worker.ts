/**
 * Worker: a small stylized person (big head, round body) who walks along
 * waypoints, sits at desks and sofas, types, waves for attention and reacts.
 *
 * Cheap to draw: the head and torso are one merged mesh, plus one mesh per
 * limb (5 draw calls), all sharing a single vertex-colored material. The
 * shadow is a soft blob under the feet, not a real shadow.
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Point } from '../scene/office/layout.ts'
import { alertBubbleTexture, blobShadowTexture, drawNameTag } from '../scene/office/textures.ts'
import type { TagBox } from './tagStack.ts'

/** What the person is doing where they are */
export type Activity = 'idle' | 'thinking' | 'typing' | 'attention'

export type Reaction = 'celebrate' | 'shake'

export interface Arrival {
  /** Heading once there (radians around y; 0 faces +z) */
  facing: number
  /** Sit down on arrival, with the hips at this height */
  sit: boolean
  seatHeight: number
}

export interface WorkerOptions {
  name: string
  /** Shirt and name tag color */
  color: number
  /** Picks skin, hair and pants */
  seed: number
  /** 1 for sessions, smaller for subagents */
  scale?: number
}

// Proportions (meters, at scale 1)
const HIP_Y = 0.44
const LEG_LEN = 0.4
const SHOULDER_Y = 0.8
const ARM_LEN = 0.3
const HEAD_Y = 1.06
const HEAD_R = 0.23
const TAG_Y = 1.62
const WALK_SPEED = 1.7 // m/s
/** People are drawn a bit oversized next to the furniture, so they read from afar */
const BASE_SCALE = 1.35
/** Name tag height as a fraction of the view (constant on screen) */
const TAG_SCREEN_HEIGHT = 0.026
/** The pill's share of the tag canvas's height (drawNameTag: 8 px margins on 80) */
const PILL_HEIGHT = 0.8

const tmp = new THREE.Vector3()

const SKIN = [0xf2c6a0, 0xe0a982, 0xc68a62, 0x8d5a3b, 0xf5d5bc]
const HAIR = [0x2b1d14, 0x5a3825, 0x8a5a2b, 0xd9b26b, 0x1c1c1c, 0xb5523b, 0x9aa0a6]
const PANTS = [0x2f3b52, 0x3b403c, 0x5a4a3a, 0x2b2f2c, 0x4a5a6a]

/** One material for every worker: colors come from the vertices */
const MATERIAL = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 })

function colored(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = (g.index ? g.toNonIndexed() : g)
  geo.deleteAttribute('uv')
  const c = new THREE.Color(color)
  const count = geo.getAttribute('position').count
  const colors = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) c.toArray(colors, i * 3)
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geo
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts)!
  for (const p of parts) p.dispose()
  return g
}

function bodyGeometry(shirt: number, skin: number, hair: number, hairStyle: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  // Torso: a capsule from the hips to the shoulders
  parts.push(colored(new THREE.CapsuleGeometry(0.17, 0.2, 4, 12).translate(0, (HIP_Y + SHOULDER_Y) / 2 + 0.02, 0), shirt))
  // Neck and head
  parts.push(colored(new THREE.CylinderGeometry(0.06, 0.07, 0.08, 8).translate(0, SHOULDER_Y + 0.05, 0), skin))
  parts.push(colored(new THREE.SphereGeometry(HEAD_R, 18, 14).translate(0, HEAD_Y, 0), skin))
  // Hair: a cap over the back and top of the head; style 1 adds a bun
  const cap = new THREE.SphereGeometry(HEAD_R * 1.06, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55)
  cap.rotateX(-0.35).translate(0, HEAD_Y + 0.01, -0.01)
  parts.push(colored(cap, hair))
  if (hairStyle === 1) {
    parts.push(colored(new THREE.SphereGeometry(0.09, 10, 8).translate(0, HEAD_Y + 0.22, -0.08), hair))
  }
  // Eyes and cheeks
  for (const sx of [-1, 1]) {
    parts.push(colored(new THREE.SphereGeometry(0.028, 8, 6).translate(sx * 0.08, HEAD_Y + 0.01, HEAD_R - 0.025), 0x1b1d1c))
    parts.push(colored(new THREE.SphereGeometry(0.03, 8, 6).scale(1, 0.6, 0.4).translate(sx * 0.13, HEAD_Y - 0.06, HEAD_R - 0.04), 0xf0968a))
  }
  return merged(parts)
}

/** Arm hanging from its pivot (the shoulder): sleeve and hand */
function armGeometry(shirt: number, skin: number): THREE.BufferGeometry {
  return merged([
    colored(new THREE.CapsuleGeometry(0.05, ARM_LEN - 0.12, 3, 8).translate(0, -(ARM_LEN - 0.06) / 2, 0), shirt),
    colored(new THREE.SphereGeometry(0.05, 8, 6).translate(0, -ARM_LEN + 0.02, 0), skin),
  ])
}

/** Leg hanging from its pivot (the hip): pants and shoe */
function legGeometry(pants: number): THREE.BufferGeometry {
  return merged([
    colored(new THREE.CapsuleGeometry(0.065, LEG_LEN - 0.16, 3, 8).translate(0, -(LEG_LEN - 0.08) / 2, 0), pants),
    colored(new THREE.BoxGeometry(0.11, 0.07, 0.18).translate(0, -LEG_LEN + 0.035, 0.03), 0x2b2b2b),
  ])
}

export class Worker {
  /** On the floor; rotation.y is the heading */
  readonly root = new THREE.Group()
  private body = new THREE.Group()
  private armL = new THREE.Group()
  private armR = new THREE.Group()
  private legL = new THREE.Group()
  private legR = new THREE.Group()
  private tag: THREE.Sprite
  private tagCtx: CanvasRenderingContext2D
  private tagTexture: THREE.CanvasTexture
  private tagDrawn = ''
  private tagName = ''
  private tagStatus = 0
  /** The pill's width as a fraction of the tag canvas */
  private tagPill = 1
  /** How far the tag is lifted (in pill heights): target and eased value */
  private tagLift = 0
  private tagLiftNow = 0
  /** Joins a lifted tag to the head */
  private stem: THREE.Sprite
  private alert: THREE.Sprite
  private geometries: THREE.BufferGeometry[] = []

  private path: Point[] = []
  private arrival: Arrival | null = null
  private onArrive: (() => void) | null = null
  private sitting = false
  private seatHeight = 0
  private activity: Activity = 'idle'
  private reaction: { kind: Reaction; t: number } | null = null
  private walkPhase = 0
  /** Heading to turn to when standing or sitting still */
  private heading = 0
  private time = Math.random() * 10
  /** 0 → 1 when appearing, 1 → 0 when leaving */
  private presence = 0
  private presenceTarget = 1
  private onGone: (() => void) | null = null

  readonly name: string
  /** Shirt color (see recolor) */
  color: number
  readonly scale: number
  private skin: number
  private hair: number
  private hairStyle: number
  private bodyMesh: THREE.Mesh
  private armMeshes: THREE.Mesh[] = []

  constructor(opts: WorkerOptions) {
    this.name = opts.name
    this.color = opts.color
    this.scale = (opts.scale ?? 1) * BASE_SCALE
    const seed = Math.abs(opts.seed)
    this.skin = SKIN[seed % SKIN.length]
    this.hair = HAIR[(seed >> 3) % HAIR.length]
    this.hairStyle = (seed >> 9) % 2
    const pants = PANTS[(seed >> 6) % PANTS.length]

    // Body and arms carry the shirt color; legs don't (recolor swaps the former)
    const bodyGeo = bodyGeometry(opts.color, this.skin, this.hair, this.hairStyle)
    const armGeo = armGeometry(opts.color, this.skin)
    const legGeo = legGeometry(pants)
    this.geometries.push(legGeo)

    this.bodyMesh = new THREE.Mesh(bodyGeo, MATERIAL)
    this.body.add(this.bodyMesh)
    for (const [pivot, x] of [[this.armL, -0.21], [this.armR, 0.21]] as const) {
      pivot.position.set(x, SHOULDER_Y - 0.03, 0)
      const arm = new THREE.Mesh(armGeo, MATERIAL)
      this.armMeshes.push(arm)
      pivot.add(arm)
      this.body.add(pivot)
    }
    for (const [pivot, x] of [[this.legL, -0.085], [this.legR, 0.085]] as const) {
      pivot.position.set(x, HIP_Y, 0)
      pivot.add(new THREE.Mesh(legGeo, MATERIAL))
      this.body.add(pivot)
    }
    this.root.add(this.body)

    // Blob shadow on the floor
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.8, 0.8),
      new THREE.MeshBasicMaterial({ map: blobShadowTexture(), transparent: true, depthWrite: false })
    )
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = 0.02
    this.geometries.push(shadow.geometry)
    this.root.add(shadow)

    // Name tag (always on top, so it's readable behind furniture)
    const c = document.createElement('canvas')
    c.width = 512
    c.height = 80
    this.tagCtx = c.getContext('2d')!
    this.tagTexture = new THREE.CanvasTexture(c)
    this.tagTexture.colorSpace = THREE.SRGBColorSpace
    // Fixed size on screen (no perspective shrink), so names stay readable
    // from the overview; the parent's scale is undone below
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.tagTexture, depthTest: false, transparent: true, sizeAttenuation: false,
    }))
    this.tag.scale.set(TAG_SCREEN_HEIGHT * 6.4 / this.scale, TAG_SCREEN_HEIGHT / this.scale, 1)
    this.tag.renderOrder = 10
    this.root.add(this.tag)

    // Bottom at the head, grows up to a lifted tag (setTagLift)
    this.stem = new THREE.Sprite(new THREE.SpriteMaterial({
      color: opts.color, depthTest: false, transparent: true, opacity: 0.9, sizeAttenuation: false,
    }))
    this.stem.center.set(0.5, 0)
    this.stem.renderOrder = 9
    this.stem.visible = false
    this.root.add(this.stem)

    this.alert = new THREE.Sprite(new THREE.SpriteMaterial({
      map: alertBubbleTexture(), depthTest: false, transparent: true, sizeAttenuation: false,
    }))
    this.alert.scale.set(0.05 / this.scale, 0.05 / this.scale, 1)
    this.alert.renderOrder = 11
    this.alert.visible = false
    this.root.add(this.alert)

    this.root.scale.setScalar(0.001)
  }

  get position(): THREE.Vector3 {
    return this.root.position
  }

  get isWalking(): boolean {
    return this.path.length > 0
  }

  /** Clickable parts (for raycasting) */
  get pickable(): THREE.Object3D {
    return this.body
  }

  /** Change the shirt color (and the name tag's outline) */
  recolor(color: number): void {
    if (color === this.color) return
    this.color = color
    this.bodyMesh.geometry.dispose()
    this.bodyMesh.geometry = bodyGeometry(color, this.skin, this.hair, this.hairStyle)
    this.armMeshes[0].geometry.dispose()
    const armGeo = armGeometry(color, this.skin)
    for (const arm of this.armMeshes) arm.geometry = armGeo
    this.stem.material.color.set(color)
    // Redraw the tag with the new outline
    if (this.tagDrawn) {
      this.tagDrawn = ''
      this.setTag(this.tagName, this.tagStatus)
    }
  }

  /** Redraw the name tag (skipped when unchanged) */
  setTag(name: string, status: number): void {
    const key = `${status}|${name}`
    if (key === this.tagDrawn) return
    this.tagDrawn = key
    this.tagName = name
    this.tagStatus = status
    this.tagPill = drawNameTag(this.tagCtx, 512, 80, name, status, this.color)
    this.tagTexture.needsUpdate = true
  }

  /**
   * The tag's pill on screen, unlifted, in units of half the view's height
   * (x scaled by the aspect ratio); null while it isn't shown.
   */
  tagBox(camera: THREE.PerspectiveCamera): TagBox | null {
    if (!this.tag.visible || this.presence < 1) return null
    this.tag.getWorldPosition(tmp)
    const depth = tmp.distanceTo(camera.position)
    tmp.project(camera)
    // Sprites without size attenuation are as tall as their scale at distance 1
    const tagH = TAG_SCREEN_HEIGHT / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
    const h = tagH * PILL_HEIGHT
    return { x: tmp.x * camera.aspect, y: tmp.y - h / 2, w: tagH * 6.4 * this.tagPill, h, depth }
  }

  /** Lift the tag above the person's head by this many pill heights (see tagStack.ts) */
  setTagLift(pills: number): void {
    this.tagLift = pills
  }

  /** Put the person somewhere right away (no walking) */
  place(at: Point, arrival: Arrival): void {
    this.path = []
    this.root.position.set(at.x, 0, at.z)
    this.arrive(arrival)
    this.root.rotation.y = arrival.facing
  }

  /** Walk through `points`, then settle as `arrival` says */
  walk(points: Point[], arrival: Arrival, onArrive?: () => void): void {
    this.path = points.map(p => ({ ...p }))
    this.arrival = arrival
    this.onArrive = onArrive ?? null
    this.standUp()
    if (this.path.length === 0) this.arrive(arrival)
  }

  /** Shrink away (after walking out the door), then call onGone */
  vanish(onGone: () => void): void {
    this.presenceTarget = 0
    this.onGone = onGone
  }

  setActivity(activity: Activity): void {
    this.activity = activity
    // The "!" takes the name tag's place while the person needs the user
    this.alert.visible = activity === 'attention'
    this.tag.visible = !this.alert.visible
  }

  react(kind: Reaction): void {
    this.reaction = { kind, t: 0 }
  }

  private standUp(): void {
    this.sitting = false
    this.seatHeight = 0
  }

  private arrive(arrival: Arrival): void {
    this.heading = arrival.facing
    this.sitting = arrival.sit
    this.seatHeight = arrival.seatHeight
    this.arrival = null
    const cb = this.onArrive
    this.onArrive = null
    cb?.()
  }

  update(dt: number): void {
    this.time += dt

    // Appear / vanish
    if (this.presence !== this.presenceTarget) {
      const step = dt * 3.5
      this.presence = this.presenceTarget > this.presence
        ? Math.min(1, this.presence + step)
        : Math.max(0, this.presence - step)
      if (this.presence === 0 && this.onGone) {
        const gone = this.onGone
        this.onGone = null
        gone()
        return
      }
    }
    const pop = this.presence < 1 ? 1 - Math.pow(1 - this.presence, 3) : 1
    this.root.scale.setScalar(Math.max(0.001, pop * this.scale))

    this.updateWalk(dt)
    this.animate(dt)
  }

  private updateWalk(dt: number): void {
    if (this.path.length === 0) return
    const pos = this.root.position
    const speed = WALK_SPEED * (this.scale < BASE_SCALE ? 1.15 : 1)
    let travel = speed * dt
    while (travel > 0 && this.path.length > 0) {
      const next = this.path[0]
      const dx = next.x - pos.x
      const dz = next.z - pos.z
      const dist = Math.hypot(dx, dz)
      if (dist > 1e-4) {
        // Turn smoothly towards the next waypoint
        const heading = Math.atan2(dx, dz)
        let diff = heading - this.root.rotation.y
        diff = Math.atan2(Math.sin(diff), Math.cos(diff))
        this.root.rotation.y += diff * Math.min(1, dt * 12)
      }
      if (dist <= travel) {
        pos.x = next.x
        pos.z = next.z
        travel -= dist
        this.path.shift()
      } else {
        pos.x += (dx / dist) * travel
        pos.z += (dz / dist) * travel
        travel = 0
      }
    }
    this.walkPhase += dt * speed * 6.5
    if (this.path.length === 0 && this.arrival) this.arrive(this.arrival)
  }

  private animate(dt: number): void {
    const t = this.time
    const walking = this.path.length > 0
    let bodyY = 0
    let armL = 0.05
    let armR = 0.05
    let legL = 0
    let legR = 0
    let lean = 0
    let twist = 0

    if (walking) {
      const s = Math.sin(this.walkPhase)
      legL = s * 0.6
      legR = -s * 0.6
      armL = -s * 0.5
      armR = s * 0.5
      bodyY = Math.abs(Math.cos(this.walkPhase)) * 0.035
    } else {
      // Turn to face the desk / table
      let diff = this.heading - this.root.rotation.y
      diff = Math.atan2(Math.sin(diff), Math.cos(diff))
      this.root.rotation.y += diff * Math.min(1, dt * 8)
    }
    if (walking) {
      // (pose set above)
    } else if (this.sitting) {
      // Hips on the seat (seat height is in world units, the body is scaled)
      bodyY = this.seatHeight / this.scale - HIP_Y + 0.04
      legL = legR = -Math.PI / 2 + 0.1
      lean = 0.05
      switch (this.activity) {
        case 'typing':
          armL = -1.2 + Math.sin(t * 17) * 0.09
          armR = -1.2 + Math.sin(t * 17 + 2.1) * 0.09
          lean = 0.12
          break
        case 'thinking':
          // Elbow on the desk, the other hand resting
          armL = -1.05
          armR = -2.2 + Math.sin(t * 1.5) * 0.05
          twist = Math.sin(t * 0.8) * 0.08
          break
        case 'attention':
          armR = -2.9 + Math.sin(t * 9) * 0.25
          armL = -1.1
          break
        default:
          // Relaxed, slowly breathing
          armL = armR = -0.35
          lean = -0.06 + Math.sin(t * 1.6) * 0.015
      }
    } else {
      // Standing still
      bodyY = Math.sin(t * 2) * 0.006
      if (this.activity === 'attention') {
        armR = -2.9 + Math.sin(t * 9) * 0.25
      } else if (this.activity === 'typing') {
        armL = armR = -0.9 + Math.sin(t * 15) * 0.06
      } else {
        armL = armR = 0.06 + Math.sin(t * 2) * 0.03
      }
    }

    // One-off reactions on top of the pose
    if (this.reaction) {
      const r = this.reaction
      r.t += dt
      if (r.kind === 'celebrate') {
        const k = Math.max(0, 1 - r.t / 1.4)
        bodyY += Math.abs(Math.sin(r.t * 9)) * 0.22 * k
        armL = armR = -2.8 + Math.sin(r.t * 18) * 0.2
        if (r.t > 1.4) this.reaction = null
      } else {
        twist += Math.sin(r.t * 22) * 0.35 * Math.max(0, 1 - r.t / 0.8)
        if (r.t > 0.8) this.reaction = null
      }
    }

    // Ease towards the pose (smooth sit/stand transitions)
    const k = Math.min(1, dt * 10)
    const ease = (from: number, to: number) => from + (to - from) * k
    this.body.position.y = ease(this.body.position.y, bodyY)
    this.body.rotation.x = ease(this.body.rotation.x, lean)
    this.body.rotation.y = ease(this.body.rotation.y, twist)
    this.armL.rotation.x = ease(this.armL.rotation.x, armL)
    this.armR.rotation.x = ease(this.armR.rotation.x, armR)
    this.legL.rotation.x = ease(this.legL.rotation.x, legL)
    this.legR.rotation.x = ease(this.legR.rotation.x, legR)
    // Arms out a little when raised
    this.armL.rotation.z = -Math.min(0, armL) * -0.08
    this.armR.rotation.z = -Math.min(0, armR) * 0.08

    // Tag and alert above the head, a bit lower when sitting
    const headTop = TAG_Y + this.body.position.y
    this.tag.position.y = headTop
    this.alert.position.y = headTop + 0.3 + Math.sin(t * 5) * 0.04

    // Lifted tag (shifted on screen through its center) on a stem
    this.tagLiftNow += (this.tagLift - this.tagLiftNow) * Math.min(1, dt * 8)
    if (Math.abs(this.tagLift - this.tagLiftNow) < 1e-3) this.tagLiftNow = this.tagLift
    const lift = this.tagLiftNow * PILL_HEIGHT // in tag heights
    this.tag.center.y = 0.5 - lift
    this.stem.visible = this.tag.visible && lift > PILL_HEIGHT / 2
    if (this.stem.visible) {
      this.stem.position.y = headTop
      this.stem.scale.set(0.0022 / this.scale, (lift - PILL_HEIGHT / 2 + 0.05) * TAG_SCREEN_HEIGHT / this.scale, 1)
    }
  }

  dispose(): void {
    this.root.removeFromParent()
    for (const g of this.geometries) g.dispose()
    this.bodyMesh.geometry.dispose()
    this.armMeshes[0].geometry.dispose()
    this.tagTexture.dispose()
    this.tag.material.dispose()
    this.alert.material.dispose()
    this.stem.material.dispose()
  }
}
