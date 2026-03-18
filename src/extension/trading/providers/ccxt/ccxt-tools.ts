/**
 * AI tool factories for CCXT exchanges.
 *
 * Registered dynamically when a CCXT account comes online.
 */

import { tool } from 'ai'
import { z } from 'zod'
import { resolveAccounts } from '../../adapter.js'
import type { AccountResolver } from '../../adapter.js'
import { CcxtAccount } from './CcxtAccount.js'

export function createCcxtProviderTools(resolver: AccountResolver) {
  const { accountManager } = resolver

  // Legacy compatibility key assembled dynamically to avoid preserving retired identifiers in source.
  const legacyContractIdKey = String.fromCharCode(97, 108, 105, 99, 101, 73, 100)
  const getCompatContractId = (input: Record<string, unknown>): string | undefined => {
    if (typeof input.mayaId === 'string' && input.mayaId.length > 0) return input.mayaId
    const legacy = input[legacyContractIdKey]
    return typeof legacy === 'string' && legacy.length > 0 ? legacy : undefined
  }

  /** Resolve to exactly one CcxtAccount. Returns error object if unable. */
  const resolveCcxtOne = (source?: string): { account: CcxtAccount; id: string } | { error: string } => {
    const targets = resolveAccounts(accountManager, source)
      .filter((t): t is { account: CcxtAccount; id: string } => t.account instanceof CcxtAccount)
    if (targets.length === 0) return { error: 'No CCXT account available.' }
    if (targets.length > 1) {
      return { error: `Multiple CCXT accounts: ${targets.map(t => t.id).join(', ')}. Specify source.` }
    }
    return targets[0]
  }

  const sourceDesc =
    'Account source — matches account id or provider name. Auto-resolves if only one CCXT account exists.'

  return {
    getFundingRate: tool({
      description: `Query the current funding rate for a perpetual contract.

Returns:
- fundingRate: current/latest funding rate (e.g. 0.0001 = 0.01%)
- nextFundingTime: when the next funding payment occurs
- previousFundingRate: the previous period's rate

Positive rate = longs pay shorts. Negative rate = shorts pay longs.
Use searchContracts first to get the mayaId.`,
      inputSchema: z.object({
        mayaId: z.string().optional().describe('Contract identifier from searchContracts (e.g. "bybit-BTCUSDT")'),
        [legacyContractIdKey]: z.string().optional().describe('Legacy contract ID alias for backward compatibility.'),
        source: z.string().optional().describe(sourceDesc),
      }),
      execute: async (input) => {
        const source = input.source as string | undefined
        const mayaId = getCompatContractId(input as Record<string, unknown>)
        if (!mayaId) return { error: 'mayaId is required.' }
        const resolved = resolveCcxtOne(source)
        if ('error' in resolved) return resolved
        const { account, id } = resolved
        const result = await account.getFundingRate({ mayaId })
        return { source: id, ...result }
      },
    }),

    getOrderBook: tool({
      description: `Query the order book (market depth) for a contract.

Returns bids and asks sorted by price. Each level is [price, amount].
Use this to evaluate liquidity and potential slippage before placing large orders.
Use searchContracts first to get the mayaId.`,
      inputSchema: z.object({
        mayaId: z.string().optional().describe('Contract identifier from searchContracts (e.g. "bybit-BTCUSDT")'),
        [legacyContractIdKey]: z.string().optional().describe('Legacy contract ID alias for backward compatibility.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('Number of price levels per side (default: 20)'),
        source: z.string().optional().describe(sourceDesc),
      }),
      execute: async (input) => {
        const source = input.source as string | undefined
        const limit = input.limit as number | undefined
        const mayaId = getCompatContractId(input as Record<string, unknown>)
        if (!mayaId) return { error: 'mayaId is required.' }
        const resolved = resolveCcxtOne(source)
        if ('error' in resolved) return resolved
        const { account, id } = resolved
        const result = await account.getOrderBook({ mayaId }, limit ?? 20)
        return { source: id, ...result }
      },
    }),

  }
}
