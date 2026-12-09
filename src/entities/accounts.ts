/**
 * Shirt colors by Claude Code account. Pure, so it can be unit tested.
 *
 * The account is the event's `account`: the name of the session's config
 * directory (CLAUDE_CONFIG_DIR ~/.claude-work → "work"). Subagents wear
 * their session's color.
 */

/** Blue for work, green for personal */
export const ACCOUNT_COLORS: ReadonlyMap<string, number> = new Map([
  ['work', 0x2f7de1],
  ['pessoal', 0x2fa55a],
])

/**
 * Shirts for sessions of other accounts (and the default ~/.claude), in turn.
 * No blue or green, so they aren't mistaken for work or personal.
 */
export const OTHER_COLORS = [0xf28b54, 0xb39dff, 0xff8fb1, 0xffb74d, 0x90a4ae, 0xe57373]

/** The shirt color for an account, or null when it has none of its own */
export function accountColor(account: string | undefined): number | null {
  return (account !== undefined && ACCOUNT_COLORS.get(account)) || null
}
