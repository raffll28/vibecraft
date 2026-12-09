/**
 * Status Event Handlers
 *
 * Keeps each session's traffic light (see zoneStatus.ts) in sync with its
 * events. The session moves its person accordingly: desk while busy, lounge
 * while free, desk and waving while it needs the user.
 */

import { eventBus, type EventType } from '../EventBus.ts'
import { zoneStatusForEvent } from '../zoneStatus.ts'
import type { ClaudeEvent } from '../../../shared/types.ts'

const STATUS_EVENTS: EventType[] = [
  'pre_tool_use',
  'post_tool_use',
  'user_prompt_submit',
  'subagent_stop',
  'pre_compact',
  'stop',
  'session_start',
  'notification',
]

export function registerZoneHandlers(): void {
  for (const type of STATUS_EVENTS) {
    eventBus.on(type, (event: ClaudeEvent, ctx) => {
      const status = zoneStatusForEvent(event)
      if (status) ctx.session?.setStatus(status, ctx.instant)
    })
  }
}
