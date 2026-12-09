/**
 * Reaction Handlers
 *
 * The person reacts to what just happened: a little jump after a commit or
 * passing tests, a head shake after a failure.
 */

import { eventBus } from '../EventBus.ts'
import type { PostToolUseEvent } from '../../../shared/types.ts'
import type { Reaction } from '../../entities/Worker.ts'

const PATTERNS = {
  gitCommit: /\bgit\s+commit\b/,
  gitPush: /\bgit\s+push\b/,
  test: /\b(npm\s+(run\s+)?test|deno\s+(task\s+)?test|cargo\s+test|jest|vitest|pytest|go\s+test|bun\s+test)\b/,
}

/** The reaction for a finished tool, if any */
export function reactionFor(event: PostToolUseEvent): Reaction | null {
  const { tool, toolInput, success } = event
  if (tool === 'Bash') {
    const cmd = toolInput.command || ''
    if ((PATTERNS.gitCommit.test(cmd) || PATTERNS.gitPush.test(cmd)) && success) return 'celebrate'
    if (PATTERNS.test.test(cmd)) return success ? 'celebrate' : 'shake'
  }
  // Failures of the tools that matter (others would be too noisy)
  if (!success && ['Bash', 'Write', 'Edit'].includes(tool)) return 'shake'
  return null
}

export function registerAnimationHandlers(): void {
  eventBus.on('post_tool_use', (event: PostToolUseEvent, ctx) => {
    if (ctx.instant) return
    const reaction = reactionFor(event)
    if (reaction) ctx.session?.react(reaction)
  })
}
