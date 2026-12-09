/**
 * EventBus - Decoupled event handling for Vibecraft
 *
 * Allows modules to subscribe to events they care about without
 * coupling everything in one giant switch statement.
 *
 * Usage:
 * ```typescript
 * // Subscribe to events
 * eventBus.on('pre_tool_use', (event, context) => {
 *   context.session?.setWork('typing', event.tool)
 * })
 *
 * // Emit events (from handleEvent)
 * eventBus.emit('pre_tool_use', event, context)
 * ```
 */

import type {
  ClaudeEvent,
  PreToolUseEvent,
  PostToolUseEvent,
  StopEvent,
  UserPromptSubmitEvent,
} from '../../shared/types.ts'
import type { OfficeScene } from '../scene/OfficeScene.ts'
import type { OfficeSession } from '../entities/OfficeSession.ts'

// ============================================================================
// Types
// ============================================================================

/** Context passed to all event handlers */
export interface EventContext {
  /** The office scene */
  scene: OfficeScene | null
  /** The event's session in the office (null when it has none) */
  session: OfficeSession | null
  /**
   * Replaying history on connect: put people where they belong without
   * walking, and skip one-off effects (notifications, reactions)
   */
  instant: boolean
}

/** Event type to event data mapping */
export interface EventTypeMap {
  'pre_tool_use': PreToolUseEvent
  'post_tool_use': PostToolUseEvent
  'stop': StopEvent
  'user_prompt_submit': UserPromptSubmitEvent
  'session_start': ClaudeEvent
  'session_end': ClaudeEvent
  'subagent_stop': ClaudeEvent
  'pre_compact': ClaudeEvent
  'notification': ClaudeEvent
}

export type EventType = keyof EventTypeMap

/** Handler function signature */
export type EventHandler<T extends EventType> = (
  event: EventTypeMap[T],
  context: EventContext
) => void

// ============================================================================
// EventBus Class
// ============================================================================

export class EventBus {
  private handlers: Map<EventType, Set<EventHandler<any>>> = new Map()

  /**
   * Subscribe to an event type
   */
  on<T extends EventType>(type: T, handler: EventHandler<T>): () => void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set())
    }
    this.handlers.get(type)!.add(handler)

    // Return unsubscribe function
    return () => {
      this.handlers.get(type)?.delete(handler)
    }
  }

  /**
   * Emit an event to all subscribers
   */
  emit<T extends EventType>(type: T, event: EventTypeMap[T], context: EventContext): void {
    const handlers = this.handlers.get(type)
    if (!handlers) return

    for (const handler of handlers) {
      try {
        handler(event, context)
      } catch (error) {
        console.error(`[EventBus] Error in handler for ${type}:`, error)
      }
    }
  }

}

// ============================================================================
// Singleton Instance
// ============================================================================

export const eventBus = new EventBus()
