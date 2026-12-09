/**
 * OfficeScene: the 3D office. Owns the renderer, lights, the fixed camera,
 * the room, who sits where (desks and lounge spots), the door and the render
 * loop.
 *
 * Fixed on purpose, so every frame costs the same:
 * - the camera never moves: one view framing the whole room (refit only when
 *   the window is resized)
 * - a steady 60 fps: frames above that are skipped (120/144 Hz displays), and
 *   animations advance in fixed 1/60 s steps
 *
 * Performance choices:
 * - static furniture merged into a few meshes (Builder)
 * - one shadow-casting light, and its shadow map is rendered ONCE: the
 *   furniture never moves, and people use blob shadows
 * - image-based lighting prefiltered once (PMREM)
 * - no antialiasing, pixel ratio capped at 1.5
 */

import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { ZoneNotifications } from './ZoneNotifications.ts'
import { FramePacer } from './framePacer.ts'
import { buildRoom, PALETTE, setScreen, type Room } from './office/room.ts'
import { DESKS, DOOR, LOUNGE_SPOTS, ROOM, type DeskSpot, type LoungeSpot } from './office/layout.ts'
import type { ScreenContent } from './office/textures.ts'
import type { Worker } from '../entities/Worker.ts'

/** The fixed view: from the front-right, looking down at the room */
const VIEW_TARGET = new THREE.Vector3(0.3, 0.8, 0.8)
const VIEW_DIRECTION = new THREE.Vector3(18, 21, 23).normalize()
const FOV = 35
/** Fraction of the screen the room may fill (leaves room for the HUD) */
const VIEW_MARGIN = 0.9

/** Frame rate and simulation steps per second (fixed) */
const FPS = 60

/** Corners of the room (floor and wall tops) that the view must show */
const ROOM_CORNERS: THREE.Vector3[] = [-1, 1].flatMap(sx =>
  [-1, 1].flatMap(sz =>
    [0, ROOM.wallHeight].map(y => new THREE.Vector3(sx * ROOM.width / 2, y, sz * ROOM.depth / 2))))

export class OfficeScene {
  readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  readonly renderer: THREE.WebGLRenderer
  readonly notifications: ZoneNotifications

  private room: Room
  private container: HTMLElement
  private workers = new Set<Worker>()
  private deskOwners: Array<string | null> = DESKS.map(() => null)
  private loungeOwners: Array<string | null> = LOUNGE_SPOTS.map(() => null)
  private doorAngle = 0

  // Render loop at a steady FPS with a fixed simulation step
  private animationId: number | null = null
  private pacer = new FramePacer(FPS)

  constructor(container: HTMLElement) {
    this.container = container
    this.scene.background = new THREE.Color(PALETTE.background)

    this.camera = new THREE.PerspectiveCamera(FOV, container.clientWidth / container.clientHeight, 0.5, 200)

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
    this.renderer.setSize(container.clientWidth, container.clientHeight)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    // Furniture doesn't move: render the shadow map once (see needsUpdate below)
    this.renderer.shadowMap.autoUpdate = false
    container.appendChild(this.renderer.domElement)

    // Image-based lighting, prefiltered once
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    const environment = new RoomEnvironment()
    this.scene.environment = pmrem.fromScene(environment, 0.04).texture
    this.scene.environmentIntensity = 0.35
    environment.dispose()
    pmrem.dispose()

    this.fitCamera()
    this.setupLights()
    this.room = buildRoom()
    this.scene.add(this.room.group)
    this.renderer.shadowMap.needsUpdate = true

    this.notifications = new ZoneNotifications(this.scene)
    window.addEventListener('resize', this.handleResize)
  }

  /**
   * Place the fixed camera as close as it can be while the whole room fits
   * the screen, centered: binary search on the distance along
   * VIEW_DIRECTION, then slide the view so the room's on-screen box is
   * centered, twice (the second pass corrects the first's perspective error)
   */
  private fitCamera(): void {
    const cam = this.camera
    const target = VIEW_TARGET.clone()
    const p = new THREE.Vector3()
    const place = (distance: number) => {
      cam.position.copy(target).addScaledVector(VIEW_DIRECTION, distance)
      cam.lookAt(target)
      cam.updateMatrixWorld()
    }
    /** The room's box on screen, in normalized device coordinates */
    const bounds = () => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      for (const c of ROOM_CORNERS) {
        p.copy(c).project(cam)
        minX = Math.min(minX, p.x)
        maxX = Math.max(maxX, p.x)
        minY = Math.min(minY, p.y)
        maxY = Math.max(maxY, p.y)
      }
      return { minX, maxX, minY, maxY }
    }
    const fitDistance = () => {
      let near = 5
      let far = 150
      for (let i = 0; i < 30; i++) {
        const mid = (near + far) / 2
        place(mid)
        const b = bounds()
        const fits = Math.max(-b.minX, b.maxX, -b.minY, b.maxY) <= VIEW_MARGIN
        if (fits) far = mid
        else near = mid
      }
      place(far)
      return far
    }

    for (let pass = 0; pass < 2; pass++) {
      const distance = fitDistance()
      const b = bounds()
      // Visible size at the target's distance, and the camera's axes
      const height = 2 * distance * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))
      const width = height * cam.aspect
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0)
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1)
      target.addScaledVector(right, ((b.minX + b.maxX) / 2) * width / 2)
      target.addScaledVector(up, ((b.minY + b.maxY) / 2) * height / 2)
    }
    fitDistance()
  }

  private setupLights(): void {
    this.scene.add(new THREE.HemisphereLight(0xeef3ff, 0x7a6450, 0.7))

    // Warm late-afternoon sun through the left wall's windows
    const sun = new THREE.DirectionalLight(0xffe2c2, 2.6)
    sun.position.set(-16, 17, 7)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    const cam = sun.shadow.camera
    cam.left = -17
    cam.right = 17
    cam.top = 15
    cam.bottom = -15
    cam.near = 1
    cam.far = 60
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.03
    sun.shadow.radius = 3
    this.scene.add(sun, sun.target)

    // Cool fill from the open front-right side
    const fill = new THREE.DirectionalLight(0xd6e4ff, 0.6)
    fill.position.set(14, 10, 16)
    this.scene.add(fill)
  }

  // ==========================================================================
  // People and places
  // ==========================================================================

  addWorker(worker: Worker): void {
    this.workers.add(worker)
    this.scene.add(worker.root)
  }

  removeWorker(worker: Worker): void {
    this.workers.delete(worker)
    worker.dispose()
  }

  /** The worker under the mouse, if any */
  pickWorker(raycaster: THREE.Raycaster): Worker | null {
    let best: { worker: Worker; distance: number } | null = null
    for (const worker of this.workers) {
      const hit = raycaster.intersectObject(worker.pickable, true)[0]
      if (hit && (!best || hit.distance < best.distance)) best = { worker, distance: hit.distance }
    }
    return best?.worker ?? null
  }

  /** Reserve the first free desk for `owner` */
  claimDesk(owner: string): DeskSpot | null {
    const i = this.deskOwners.indexOf(null)
    if (i < 0) return null
    this.deskOwners[i] = owner
    return DESKS[i]
  }

  releaseDesk(spot: DeskSpot): void {
    this.deskOwners[spot.index] = null
    this.setScreen(spot, { name: null, status: 0, statusText: '', activity: '' })
  }

  /** Reserve a free lounge spot for `owner` (sofa first) */
  claimLounge(owner: string): LoungeSpot | null {
    const i = this.loungeOwners.indexOf(null)
    if (i < 0) return null
    this.loungeOwners[i] = owner
    return LOUNGE_SPOTS[i]
  }

  releaseLounge(spot: LoungeSpot): void {
    if (this.loungeOwners[spot.index] !== null) this.loungeOwners[spot.index] = null
  }

  setScreen(spot: DeskSpot, content: ScreenContent): void {
    setScreen(this.room.screens[spot.index], content)
  }

  // ==========================================================================
  // Loop
  // ==========================================================================

  /** Open the door while someone is near it */
  private updateDoor(dt: number): boolean {
    let near = false
    for (const w of this.workers) {
      if (Math.hypot(w.position.x - DOOR.inside.x, w.position.z - DOOR.inside.z) < 1.8) {
        near = true
        break
      }
    }
    const goal = near ? -1.45 : 0
    if (Math.abs(goal - this.doorAngle) < 1e-3) return false
    this.doorAngle += (goal - this.doorAngle) * Math.min(1, dt * 6)
    this.room.door.rotation.y = this.doorAngle
    return true
  }

  /** Advance everything by one fixed step */
  private step(dt: number): void {
    for (const worker of this.workers) worker.update(dt)
    this.updateDoor(dt)
    this.notifications.update(dt)
  }

  start(): void {
    const loop = (now: number) => {
      this.animationId = requestAnimationFrame(loop)

      // Steady FPS (early display refreshes are skipped) and fixed steps
      const tick = this.pacer.tick(now)
      if (!tick.render) return
      for (let i = 0; i < tick.steps; i++) this.step(this.pacer.step)

      this.renderer.render(this.scene, this.camera)
    }
    this.animationId = requestAnimationFrame(loop)
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
    this.fitCamera()
  }

  dispose(): void {
    if (this.animationId !== null) cancelAnimationFrame(this.animationId)
    window.removeEventListener('resize', this.handleResize)
    for (const worker of this.workers) worker.dispose()
    this.workers.clear()
    this.notifications.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
