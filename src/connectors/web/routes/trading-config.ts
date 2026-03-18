import { Hono } from 'hono'
import type { EngineContext } from '../../../core/types.js'
import {
  readPlatformsConfig, writePlatformsConfig,
  readAccountsConfig, writeAccountsConfig,
  platformConfigSchema, accountConfigSchema,
} from '../../../core/config.js'
import {
  EXCHANGE_PRESETS,
  CEX_EXCHANGE_PRESETS,
  DEX_EXCHANGE_PRESETS,
  normalizeExchange,
} from '../../../extension/trading/exchange-presets.js'

/** Mask a secret string: show last 4 chars, prefix with "****" */
function mask(value: string | undefined): string | undefined {
  if (!value) return value
  if (value.length <= 4) return '****'
  return '****' + value.slice(-4)
}

function resolveMaskedValue<T extends Record<string, unknown>, K extends keyof T>(
  body: T,
  existing: T | undefined,
  key: K,
): void {
  const value = body[key]
  if (typeof value === 'string' && value.startsWith('****') && existing) {
    body[key] = existing[key]
  }
}

/** Trading config CRUD routes: platforms + accounts */
export function createTradingConfigRoutes(ctx: EngineContext) {
  const app = new Hono()

  app.get('/exchange-presets', async (c) => {
    try {
      const platforms = await readPlatformsConfig()
      const configured = platforms
        .filter((p): p is Extract<typeof p, { type: 'ccxt' }> => p.type === 'ccxt')
        .map((p) => normalizeExchange(p.exchange))

      const values = Array.from(new Set([...EXCHANGE_PRESETS, ...configured]))
      const configuredDex = configured.filter((v) => DEX_EXCHANGE_PRESETS.includes(v as typeof DEX_EXCHANGE_PRESETS[number]))
      const configuredCex = configured.filter((v) => !configuredDex.includes(v))

      return c.json({
        exchanges: values,
        cex: Array.from(new Set([...CEX_EXCHANGE_PRESETS, ...configuredCex])),
        dex: Array.from(new Set([...DEX_EXCHANGE_PRESETS, ...configuredDex])),
      })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  // ==================== Read all ====================

  app.get('/', async (c) => {
    try {
      const [platforms, accounts] = await Promise.all([
        readPlatformsConfig(),
        readAccountsConfig(),
      ])
      // Mask credentials in response
      const maskedAccounts = accounts.map((a) => ({
        ...a,
        apiKey: mask(a.apiKey),
        apiSecret: mask(a.apiSecret),
        password: mask(a.password),
        privateKey: mask(a.privateKey),
      }))
      return c.json({ platforms, accounts: maskedAccounts })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  // ==================== Platforms CRUD ====================

  app.put('/platforms/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const body = await c.req.json()
      if (body.id !== id) {
        return c.json({ error: 'Body id must match URL id' }, 400)
      }
      const validated = platformConfigSchema.parse(body)
      const platforms = await readPlatformsConfig()
      const idx = platforms.findIndex((p) => p.id === id)
      if (idx >= 0) {
        platforms[idx] = validated
      } else {
        platforms.push(validated)
      }
      await writePlatformsConfig(platforms)
      return c.json(validated)
    } catch (err) {
      if (err instanceof Error && err.name === 'ZodError') {
        return c.json({ error: 'Validation failed', details: JSON.parse(err.message) }, 400)
      }
      return c.json({ error: String(err) }, 500)
    }
  })

  app.delete('/platforms/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const [platforms, accounts] = await Promise.all([
        readPlatformsConfig(),
        readAccountsConfig(),
      ])
      const refs = accounts.filter((a) => a.platformId === id)
      if (refs.length > 0) {
        return c.json({
          error: `Platform "${id}" is referenced by ${refs.length} account(s): ${refs.map((a) => a.id).join(', ')}. Remove them first.`,
        }, 400)
      }
      const filtered = platforms.filter((p) => p.id !== id)
      if (filtered.length === platforms.length) {
        return c.json({ error: `Platform "${id}" not found` }, 404)
      }
      await writePlatformsConfig(filtered)
      return c.json({ success: true })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  // ==================== Accounts CRUD ====================

  app.put('/accounts/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const body = await c.req.json()
      if (body.id !== id) {
        return c.json({ error: 'Body id must match URL id' }, 400)
      }

      // Resolve masked credentials: if value is masked, keep the existing value
      const accounts = await readAccountsConfig()
      const existing = accounts.find((a) => a.id === id)
      if (existing) {
        resolveMaskedValue(body, existing, 'apiKey')
        resolveMaskedValue(body, existing, 'apiSecret')
        resolveMaskedValue(body, existing, 'password')
        resolveMaskedValue(body, existing, 'privateKey')
      }

      const validated = accountConfigSchema.parse(body)

      // Validate platformId reference
      const platforms = await readPlatformsConfig()
      if (!platforms.some((p) => p.id === validated.platformId)) {
        return c.json({ error: `Platform "${validated.platformId}" not found` }, 400)
      }

      const idx = accounts.findIndex((a) => a.id === id)
      if (idx >= 0) {
        accounts[idx] = validated
      } else {
        accounts.push(validated)
      }
      await writeAccountsConfig(accounts)
      return c.json(validated)
    } catch (err) {
      if (err instanceof Error && err.name === 'ZodError') {
        return c.json({ error: 'Validation failed', details: JSON.parse(err.message) }, 400)
      }
      return c.json({ error: String(err) }, 500)
    }
  })

  app.delete('/accounts/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const accounts = await readAccountsConfig()
      const filtered = accounts.filter((a) => a.id !== id)
      if (filtered.length === accounts.length) {
        return c.json({ error: `Account "${id}" not found` }, 404)
      }
      await writeAccountsConfig(filtered)
      // Close running account instance if any
      if (ctx.accountManager.has(id)) {
        const account = ctx.accountManager.getAccount(id)
        ctx.accountManager.removeAccount(id)
        try { await account?.close() } catch { /* best effort */ }
      }
      return c.json({ success: true })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  return app
}
