/**
 * Subagent Event Handlers
 *
 * A subagent (the Task tool, called Agent in newer Claude Code) is a smaller
 * colleague who comes in through the door, works at a free desk, and leaves
 * when the task completes.
 */

import { eventBus } from '../EventBus.ts'
import type { PreToolUseEvent, PostToolUseEvent } from '../../../shared/types.ts'

/** Tool names that start a subagent */
export const SUBAGENT_TOOLS = new Set(['Task', 'Agent'])

export function registerSubagentHandlers(): void {
  eventBus.on('pre_tool_use', (event: PreToolUseEvent, ctx) => {
    if (!SUBAGENT_TOOLS.has(event.tool)) return
    ctx.session?.spawnSubagent(event.toolUseId, event.toolInput.description ?? '', ctx.instant)
  })

  eventBus.on('post_tool_use', (event: PostToolUseEvent, ctx) => {
    if (!SUBAGENT_TOOLS.has(event.tool)) return
    ctx.session?.removeSubagent(event.toolUseId, ctx.instant)
  })
}
