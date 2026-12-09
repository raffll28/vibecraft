/**
 * Vibecraft - Main Entry Point
 *
 * A 3D office that monitors the Claude Code sessions running in your
 * terminals. Each session is a person who comes in through the door and gets
 * a desk: they type there while Claude works, relax in the lounge when it's
 * free, and wave with a red "!" when it needs you (see events/zoneStatus.ts).
 */

import './styles/index.css'
import * as THREE from 'three'
import { OfficeScene } from './scene/OfficeScene.ts'
import { floorLabel, FLOORS, nextFloor } from './scene/floors.ts'
import { parsePorts } from './scene/servers/ports.ts'
import { parseDevices } from './scene/bar/devices.ts'
import { OfficeSession } from './entities/OfficeSession.ts'
import { accountColor, OTHER_COLORS } from './entities/accounts.ts'
import { EventClient } from './events/EventClient.ts'
import { eventBus, type EventContext, type EventType } from './events/EventBus.ts'
import { registerAllHandlers } from './events/handlers/index.ts'
import type { ClaudeEvent } from '../shared/types.ts'
import { DEFAULTS } from '../shared/defaults.ts'
import { ContextMenu, type ContextMenuContext } from './ui/ContextMenu.ts'

// ============================================================================
// Configuration
// ============================================================================

// The page is served by vibecraft-server, which is also the WebSocket endpoint
const WS_URL = `ws://${location.host}`

// ============================================================================
// State
// ============================================================================

interface AppState {
  scene: OfficeScene | null
  client: EventClient | null
  sessions: Map<string, OfficeSession>
  /** Replaying history: people go straight to their places */
  replaying: boolean
  colorIndex: number
}

const state: AppState = {
  scene: null,
  client: null,
  sessions: new Map(),
  replaying: false,
  colorIndex: 0,
}

// ============================================================================
// Sessions
// ============================================================================

/**
 * Name for a session: its directory name, or "name (2)", "name (3)"...
 * when other live sessions already use it (the lowest free number is reused)
 */
function sessionNameFor(cwd: string, sessionId: string): string {
  const base = cwd.split('/').filter(Boolean).pop() || sessionId.slice(0, 8)
  const taken = new Set([...state.sessions.values()].map(s => s.name))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const name = `${base} (${n})`
    if (!taken.has(name)) return name
  }
}

/**
 * Get or create the event's session. Returns null for events that shouldn't
 * bring anyone in: stale history, or a session that is ending.
 */
function getOrCreateSession(event: ClaudeEvent): OfficeSession | null {
  const existing = state.sessions.get(event.sessionId)
  if (existing) {
    // Sessions seen before the hook reported accounts get their color late
    const color = accountColor(event.account)
    if (color !== null) existing.recolor(color)
    return existing
  }
  if (!state.scene) return null

  // Events older than this don't bring people in (avoids reviving old history)
  const isRecent = Date.now() - event.timestamp < DEFAULTS.SESSION_MAX_AGE_MS
  if (!isRecent || event.type === 'session_end') return null

  const name = sessionNameFor(event.cwd, event.sessionId)
  // Shirt by account (work blue, personal green), others in turn
  const color = accountColor(event.account) ??
    OTHER_COLORS[state.colorIndex++ % OTHER_COLORS.length]
  const session = new OfficeSession(state.scene, event.sessionId, name, color)
  state.sessions.set(event.sessionId, session)
  console.log(`"${name}" arrived (session ${event.sessionId.slice(0, 8)})`)
  return session
}

/** The session walks out (when it ends, or when dismissed) */
function removeSession(sessionId: string): void {
  const session = state.sessions.get(sessionId)
  if (!session) return
  session.leave(state.replaying)
  state.sessions.delete(sessionId)
}

// ============================================================================
// Event Handling
// ============================================================================

function handleEvent(event: ClaudeEvent) {
  const session = getOrCreateSession(event)
  const context: EventContext = {
    scene: state.scene,
    session,
    instant: state.replaying,
  }
  eventBus.emit(event.type as EventType, event as any, context)

  if (session && event.type === 'session_end') {
    removeSession(event.sessionId)
  }
}

// ============================================================================
// Mouse: right-click a person to dismiss their session (the camera is fixed)
// ============================================================================

let contextMenu: ContextMenu | null = null

function handleContextMenuAction(action: string, context: ContextMenuContext): void {
  if (action === 'delete' && context.zoneId) {
    removeSession(context.zoneId)
  }
}

function setupMouseHandling(): void {
  const scene = state.scene
  if (!scene) return
  contextMenu = new ContextMenu({ onAction: handleContextMenuAction })

  const raycaster = new THREE.Raycaster()
  const mouse = new THREE.Vector2()
  const canvas = scene.renderer.domElement
  /** The session whose person is under the mouse (subagents are not clickable) */
  const sessionAt = (event: MouseEvent): OfficeSession | null => {
    const rect = canvas.getBoundingClientRect()
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(mouse, scene.camera)
    const worker = scene.pickWorker(raycaster)
    if (!worker) return null
    for (const session of state.sessions.values()) {
      if (session.worker === worker) return session
    }
    return null
  }

  canvas.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const session = sessionAt(event)
    if (!session) return
    contextMenu?.show(
      event.clientX,
      event.clientY,
      [{ key: 'D', label: `Dismiss "${session.name}"`, action: 'delete', danger: true }],
      { zoneId: session.id }
    )
  })
}

// ============================================================================
// HUD
// ============================================================================

function updateStatus(connected: boolean, text?: string) {
  const dot = document.getElementById('status-dot')
  const textEl = document.getElementById('status-text')

  if (dot) {
    dot.className = connected ? 'connected' : ''
  }

  if (textEl) {
    // Only show text when disconnected or connecting
    if (!connected || text === 'Connecting...') {
      textEl.textContent = ` · ${text || 'Disconnected'}`
    } else {
      textEl.textContent = ''
    }
  }
}

// ============================================================================
// Floors: the bar (devices on the network), the office, the server floor
// (ports open on this computer)
// ============================================================================

const FLOOR_FADE_MS = 180

/** What a floor asks the server for, and how often (only while it's shown) */
interface FloorFeed {
  url: string
  everyMs: number
  /** null: the server didn't answer */
  apply(data: unknown | null): void
  /** Ask again sooner than everyMs (e.g. a scan is running) */
  soon?(): number | null
}

function setupFloors(): void {
  const scene = state.scene
  if (!scene) return
  const up = document.getElementById('floor-up') as HTMLButtonElement | null
  const down = document.getElementById('floor-down') as HTMLButtonElement | null
  const label = document.getElementById('floor-label')
  const fade = document.getElementById('floor-fade')
  let switching = false

  const feeds: Record<string, FloorFeed> = {
    Servers: {
      url: '/ports',
      everyMs: 5000,
      apply: data => scene.servers.setPorts(data === null ? null : parsePorts(data)),
    },
    Bar: {
      url: '/devices',
      everyMs: 10000,
      apply: data => scene.bar.setDevices(data === null ? null : parseDevices(data), Date.now()),
      // The first scan takes a couple of seconds: show its result right away
      soon: () => scene.bar.scanning ? 2500 : null,
    },
  }

  // Polling of the floor shown; a new floor (or a stop) cancels the old one
  let feedRun = 0
  const startFeed = (feed: FloorFeed | undefined) => {
    const run = ++feedRun
    if (!feed) return
    const poll = async () => {
      if (run !== feedRun) return
      if (!document.hidden) {
        let data: unknown | null = null
        try {
          const res = await fetch(feed.url, { cache: 'no-store' })
          if (res.ok) data = await res.json()
        } catch {
          data = null
        }
        if (run !== feedRun) return
        feed.apply(data)
      }
      setTimeout(poll, feed.soon?.() ?? feed.everyMs)
    }
    poll()
  }

  const show = (floor: number) => {
    scene.setFloor(floor)
    const info = FLOORS[floor]
    if (label) label.innerHTML = `<strong>${floorLabel(info)}</strong><span>${info.name}</span>`
    if (up) up.disabled = nextFloor(floor, 1) === null
    if (down) down.disabled = nextFloor(floor, -1) === null
    startFeed(feeds[info.name])
    // Right-click → Dismiss only works on office people
    const hint = document.getElementById('keybind-helper')
    if (hint) hint.style.visibility = info.name === 'Office' ? '' : 'hidden'
  }

  const go = (delta: 1 | -1) => {
    const floor = nextFloor(scene.floor, delta)
    if (switching || floor === null) return
    switching = true
    fade?.classList.add('visible')
    setTimeout(() => {
      show(floor)
      fade?.classList.remove('visible')
      switching = false
    }, FLOOR_FADE_MS)
  }

  up?.addEventListener('click', () => go(1))
  down?.addEventListener('click', () => go(-1))
  show(scene.floor)
}

// ============================================================================
// Power Button
// ============================================================================

function setupPowerButton(): void {
  document.getElementById('power-button')?.addEventListener('click', async () => {
    if (!confirm('Turn off the vibecraft server? Start it again with the Vibecraft launcher.')) return
    try {
      // The server answers, closes every page's WebSocket and exits
      await fetch('/shutdown', { method: 'POST' })
    } catch {
      // Already gone
    }
  })
}

// ============================================================================
// Connection Overlay
// ============================================================================

/** Show the overlay: never connected, or turned off with the power button */
function showNotConnectedOverlay(stopped: boolean): void {
  const title = document.getElementById('not-connected-title')
  if (title) title.textContent = stopped ? 'Vibecraft is off' : 'Vibecraft!'
  document.getElementById('not-connected-overlay')?.classList.add('visible')
}

function setupNotConnectedOverlay(): void {
  const overlay = document.getElementById('not-connected-overlay')
  document.getElementById('retry-connection')?.addEventListener('click', () => {
    window.location.reload()
  })
  document.getElementById('explore-offline')?.addEventListener('click', () => {
    overlay?.classList.remove('visible')
  })
}

// ============================================================================
// Initialization
// ============================================================================

function init() {
  const container = document.getElementById('canvas-container')
  if (!container) {
    console.error('Canvas container not found')
    return
  }

  // The office (people come in as sessions show up)
  state.scene = new OfficeScene(container)

  // Start rendering
  state.scene.start()

  // Register EventBus handlers (decoupled event handling)
  registerAllHandlers()

  // Connect to event server
  state.client = new EventClient({
    url: WS_URL,
    debug: true,
  })

  // Track if we've ever connected
  let hasConnected = false

  state.client.onConnection((connected, stopped) => {
    updateStatus(connected, connected ? 'Connected' : stopped ? 'Server off' : 'Disconnected')
    if (connected) {
      hasConnected = true
      document.getElementById('not-connected-overlay')?.classList.remove('visible')
    } else if (stopped) {
      showNotConnectedOverlay(true)
    }
  })

  // Show not-connected overlay after timeout if never connected
  setTimeout(() => {
    if (!hasConnected) {
      showNotConnectedOverlay(false)
    }
  }, 3000)  // 3 seconds to connect before showing overlay

  state.client.onEvent(handleEvent)
  state.client.onHistory((events) => {
    state.replaying = true
    try {
      for (const event of events) handleEvent(event)
    } finally {
      state.replaying = false
    }
  })

  state.client.connect()

  setupMouseHandling()
  setupFloors()

  setupNotConnectedOverlay()
  setupPowerButton()

  updateStatus(false, 'Connecting...')
  console.log('Vibecraft initialized')
}

// ============================================================================
// Cleanup
// ============================================================================

function cleanup() {
  state.client?.disconnect()
  state.sessions.clear()
  state.scene?.dispose()
}

// ============================================================================
// Start
// ============================================================================

window.addEventListener('load', init)
window.addEventListener('beforeunload', cleanup)

// Export for debugging
;(window as unknown as { vibecraft: AppState }).vibecraft = state
