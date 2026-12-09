/**
 * Shirt colors by Claude Code account.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { accountColor, ACCOUNT_COLORS, OTHER_COLORS } from '../../src/entities/accounts.ts'

describe('accountColor', () => {
  it('is blue for work and green for personal', () => {
    assert.equal(accountColor('work'), 0x2f7de1)
    assert.equal(accountColor('pessoal'), 0x2fa55a)
  })

  it('is null for other accounts and the default one', () => {
    assert.equal(accountColor(undefined), null)
    assert.equal(accountColor('team'), null)
    assert.equal(accountColor(''), null)
    // Not fooled by object prototype names
    assert.equal(accountColor('constructor'), null)
    assert.equal(accountColor('__proto__'), null)
  })

  it("other accounts don't get the work or personal colors", () => {
    for (const color of ACCOUNT_COLORS.values()) assert.ok(!OTHER_COLORS.includes(color))
  })
})
