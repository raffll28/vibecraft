/**
 * Character Event Handlers
 *
 * What the person at the desk is doing: thinking after a prompt, typing
 * while a tool runs. The monitor shows the tool and what it works on.
 */

import { eventBus } from '../EventBus.ts'
import { getToolContext } from '../../utils/ToolUtils.ts'
import type { PreToolUseEvent } from '../../../shared/types.ts'

export function registerCharacterHandlers(): void {
  eventBus.on('user_prompt_submit', (_event, ctx) => {
    ctx.session?.setWork('thinking', 'thinking…')
  })

  eventBus.on('pre_compact', (_event, ctx) => {
    ctx.session?.setWork('thinking', 'compacting…')
  })

  eventBus.on('pre_tool_use', (event: PreToolUseEvent, ctx) => {
    const context = getToolContext(event.tool, event.toolInput)
    ctx.session?.setWork('typing', context ? `${event.tool} ${context}` : event.tool)
  })
}
