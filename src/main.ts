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
import { FLOORS, type FloorIndex, OfficeScene } from './scene/OfficeScene.ts'
import { parsePorts } from './scene/servers/ports.ts'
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
// Floors: the office, and the server floor with the ports open on this computer
// ============================================================================

/** How often the server floor asks for the open ports (only while shown) */
const PORTS_POLL_MS = 5000
const FLOOR_FADE_MS = 180

function setupFloors(): void {
  const scene = state.scene
  if (!scene) return
  const up = document.getElementById('floor-up') as HTMLButtonElement | null
  const down = document.getElementById('floor-down') as HTMLButtonElement | null
  const label = document.getElementById('floor-label')
  const fade = document.getElementById('floor-fade')
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let switching = false

  const pollPorts = async () => {
    if (document.hidden) return
    try {
      const res = await fetch('/ports', { cache: 'no-store' })
      scene.servers.setPorts(res.ok ? parsePorts(await res.json()) : null)
    } catch {
      scene.servers.setPorts(null)
    }
  }

  const show = (floor: FloorIndex) => {
    scene.setFloor(floor)
    if (label) label.innerHTML = `<strong>${floor + 1}F</strong><span>${FLOORS[floor]}</span>`
    if (up) up.disabled = floor === FLOORS.length - 1
    if (down) down.disabled = floor === 0
    // Ask for ports only while the server floor is shown
    if (floor === 1 && !pollTimer) {
      pollPorts()
      pollTimer = setInterval(pollPorts, PORTS_POLL_MS)
    } else if (floor !== 1 && pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  const go = (delta: 1 | -1) => {
    const floor = scene.floor + delta
    if (switching || floor < 0 || floor >= FLOORS.length) return
    switching = true
    fade?.classList.add('visible')
    setTimeout(() => {
      show(floor as FloorIndex)
      fade?.classList.remove('visible')
      switching = false
    }, FLOOR_FADE_MS)
  }

  up?.addEventListener('click', () => go(1))
  down?.addEventListener('click', () => go(-1))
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
