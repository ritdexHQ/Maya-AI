import { ExchangeClient, HttpTransport, InfoClient } from '@nktkas/hyperliquid'
import { privateKeyToAccount } from 'viem/accounts'
import type { Contract, ContractDescription, ContractDetails } from '../../contract.js'
import type {
  AccountCapabilities,
  AccountInfo,
  ITradingAccount,
  MarketClock,
  Order,
  OrderRequest,
  OrderResult,
  Position,
  Quote,
} from '../../interfaces.js'

interface HyperliquidAccountConfig {
  id: string
  label?: string
  walletAddress?: string
  privateKey?: string
  vaultAddress?: string
  sandbox: boolean
  apiUrl?: string
}

type HyperliquidMeta = Awaited<ReturnType<InfoClient['metaAndAssetCtxs']>>[0]
type HyperliquidAssetCtx = Awaited<ReturnType<InfoClient['metaAndAssetCtxs']>>[1][number]
type HyperliquidState = Awaited<ReturnType<InfoClient['clearinghouseState']>>
type HyperliquidOpenOrder = Awaited<ReturnType<InfoClient['openOrders']>>[number]

export class HyperliquidAccount implements ITradingAccount {
  readonly id: string
  readonly provider = 'hyperliquid'
  readonly label: string

  private readonly info: InfoClient
  private readonly exchange?: ExchangeClient
  private readonly tradingAddress: `0x${string}`
  private readonly readOnly: boolean
  private meta?: HyperliquidMeta
  private assetCtxs: HyperliquidAssetCtx[] = []
  private initialized = false
  private readonly assetIndexByCoin = new Map<string, number>()
  private readonly orderAssetIndexCache = new Map<string, number>()

  constructor(private readonly config: HyperliquidAccountConfig) {
    this.id = config.id
    this.label = config.label ?? `Hyperliquid ${config.sandbox ? 'Testnet' : 'Mainnet'}`

    const normalizedPk = normalizePrivateKey(config.privateKey)
    const wallet = normalizedPk ? privateKeyToAccount(normalizedPk) : undefined
    this.tradingAddress = ((config.vaultAddress ?? config.walletAddress ?? wallet?.address ?? ZERO_ADDRESS) as `0x${string}`)
    this.readOnly = !wallet

    const transport = new HttpTransport({
      isTestnet: config.sandbox,
      apiUrl: config.apiUrl,
    })
    this.info = new InfoClient({ transport })
    this.exchange = wallet ? new ExchangeClient({ transport, wallet }) : undefined
  }

  async init(): Promise<void> {
    await this.refreshMetadata()
    this.initialized = true
  }

  async close(): Promise<void> {
    this.initialized = false
  }

  async searchContracts(pattern: string): Promise<ContractDescription[]> {
    this.ensureInit()
    const needle = pattern.trim().toUpperCase()
    if (!needle) return []

    return (this.meta?.universe ?? [])
      .filter((asset) => asset.name.toUpperCase().includes(needle))
      .map((asset) => ({
        contract: this.toContract(asset.name),
      }))
  }

  async getContractDetails(query: Partial<Contract>): Promise<ContractDetails | null> {
    this.ensureInit()
    const contract = this.resolveContract(query)
    if (!contract) return null

    const asset = this.meta?.universe.find((item) => item.name === contract.symbol)
    return {
      contract,
      longName: `${contract.symbol} perpetual`,
      minTick: asset ? 1 / Math.pow(10, asset.szDecimals) : undefined,
      validExchanges: ['hyperliquid'],
    }
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    this.ensureInit()
    this.ensureWritable()

    const contract = this.resolveContract(order.contract)
    if (!contract?.symbol) {
      return { success: false, error: 'Unable to resolve Hyperliquid market' }
    }

    const assetIndex = this.getAssetIndex(contract.symbol)
    if (assetIndex == null) {
      return { success: false, error: `Unknown Hyperliquid market: ${contract.symbol}` }
    }

    const quote = await this.getQuote(contract)
    const qty = order.qty ?? (order.notional ? order.notional / quote.last : undefined)
    if (!qty || qty <= 0) {
      return { success: false, error: 'Either qty or notional must be provided' }
    }

    const px = this.resolveOrderPrice(order, quote.last)
    const tif = this.mapTif(order)
    const trigger = this.mapTrigger(order)

    try {
      const response = await this.exchange!.order({
        orders: [{
          a: assetIndex,
          b: order.side === 'buy',
          p: formatNumber(px),
          s: formatNumber(qty),
          r: order.reduceOnly ?? false,
          t: trigger ?? { limit: { tif } },
        }],
        grouping: 'na',
      })

      const status = response.response.data.statuses[0]
      if (typeof status === 'string') {
        return { success: true, message: status }
      }
      if ('error' in status) {
        return { success: false, error: status.error }
      }
      if ('resting' in status) {
        const orderId = String(status.resting.oid)
        this.orderAssetIndexCache.set(orderId, assetIndex)
        return { success: true, orderId, message: 'Order resting on book' }
      }

      const orderId = String(status.filled.oid)
      this.orderAssetIndexCache.set(orderId, assetIndex)
      return {
        success: true,
        orderId,
        message: 'Order filled',
        filledPrice: Number(status.filled.avgPx),
        filledQty: Number(status.filled.totalSz),
      }
    } catch (err) {
      return { success: false, error: toErrorMessage(err) }
    }
  }

  async modifyOrder(orderId: string, changes: Partial<OrderRequest>): Promise<OrderResult> {
    this.ensureInit()
    this.ensureWritable()

    const existing = (await this.getOrders()).find((item) => item.id === orderId)
    if (!existing) return { success: false, error: `Order ${orderId} not found` }

    const contract = this.resolveContract(changes.contract ?? existing.contract)
    if (!contract?.symbol) return { success: false, error: 'Unable to resolve Hyperliquid market' }

    const assetIndex = this.getAssetIndex(contract.symbol)
    if (assetIndex == null) return { success: false, error: `Unknown Hyperliquid market: ${contract.symbol}` }

    const quote = await this.getQuote(contract)
    const qty = changes.qty ?? existing.qty
    const px = this.resolveOrderPrice({ ...existing, ...changes }, quote.last)
    const tif = this.mapTif(changes.timeInForce ? changes : existing)
    const trigger = this.mapTrigger({ ...existing, ...changes })

    try {
      await this.exchange!.modify({
        oid: Number(orderId),
        order: {
          a: assetIndex,
          b: (changes.side ?? existing.side) === 'buy',
          p: formatNumber(px),
          s: formatNumber(qty),
          r: changes.reduceOnly ?? existing.reduceOnly ?? false,
          t: trigger ?? { limit: { tif } },
        },
      })
      this.orderAssetIndexCache.set(orderId, assetIndex)
      return { success: true, orderId, message: 'Order modified' }
    } catch (err) {
      return { success: false, error: toErrorMessage(err) }
    }
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    this.ensureInit()
    this.ensureWritable()

    const assetIndex = await this.resolveAssetIndexForOrder(orderId)
    if (assetIndex == null) return false

    try {
      await this.exchange!.cancel({ cancels: [{ a: assetIndex, o: Number(orderId) }] })
      this.orderAssetIndexCache.delete(orderId)
      return true
    } catch {
      return false
    }
  }

  async closePosition(contract: Contract, qty?: number): Promise<OrderResult> {
    const position = (await this.getPositions()).find((item) => item.contract.mayaId === contract.mayaId || item.contract.symbol === contract.symbol)
    if (!position) return { success: false, error: 'Position not found' }

    return this.placeOrder({
      contract: position.contract,
      side: position.side === 'long' ? 'sell' : 'buy',
      type: 'market',
      qty: qty ?? position.qty,
      reduceOnly: true,
      timeInForce: 'ioc',
    })
  }

  async getAccount(): Promise<AccountInfo> {
    this.ensureInit()
    const state = await this.getState()
    const equity = Number(state.marginSummary.accountValue)
    const unrealizedPnL = state.assetPositions.reduce((sum, item) => sum + Number(item.position.unrealizedPnl), 0)
    return {
      cash: Number(state.withdrawable),
      equity,
      unrealizedPnL,
      realizedPnL: 0,
      portfolioValue: equity,
      totalMargin: Number(state.marginSummary.totalMarginUsed),
    }
  }

  async getPositions(): Promise<Position[]> {
    this.ensureInit()
    const state = await this.getState()
    const quoteMap = await this.getQuoteMap()

    return state.assetPositions
      .map((item) => item.position)
      .filter((position) => Number(position.szi) !== 0)
      .map((position) => {
        const qty = Math.abs(Number(position.szi))
        const currentPrice = quoteMap.get(position.coin) ?? Number(position.entryPx)
        const side = Number(position.szi) >= 0 ? 'long' : 'short'
        return {
          contract: this.toContract(position.coin),
          side,
          qty,
          avgEntryPrice: Number(position.entryPx),
          currentPrice,
          marketValue: Number(position.positionValue),
          unrealizedPnL: Number(position.unrealizedPnl),
          unrealizedPnLPercent: Number(position.returnOnEquity) * 100,
          costBasis: qty * Number(position.entryPx),
          leverage: position.leverage.value,
          margin: Number(position.marginUsed),
          liquidationPrice: position.liquidationPx ? Number(position.liquidationPx) : undefined,
        }
      })
  }

  async getOrders(): Promise<Order[]> {
    this.ensureInit()
    const orders = await this.info.openOrders({ user: this.tradingAddress })
    return orders.map((order) => {
      const assetIndex = this.getAssetIndex(order.coin)
      if (assetIndex != null) this.orderAssetIndexCache.set(String(order.oid), assetIndex)
      return {
        id: String(order.oid),
        contract: this.toContract(order.coin),
        side: order.side === 'B' ? 'buy' : 'sell',
        type: 'limit',
        qty: Number(order.sz),
        price: Number(order.limitPx),
        reduceOnly: order.reduceOnly ?? false,
        timeInForce: 'gtc',
        status: 'pending',
        createdAt: new Date(order.timestamp),
      }
    })
  }

  async getQuote(contract: Contract): Promise<Quote> {
    this.ensureInit()
    const resolved = this.resolveContract(contract)
    if (!resolved?.symbol) throw new Error('Unable to resolve Hyperliquid market')
    const assetCtx = await this.getAssetContext(resolved.symbol)
    const last = Number(assetCtx.markPx)
    const bid = assetCtx.impactPxs?.[0] ? Number(assetCtx.impactPxs[0]) : last
    const ask = assetCtx.impactPxs?.[1] ? Number(assetCtx.impactPxs[1]) : last
    return {
      contract: resolved,
      last,
      bid,
      ask,
      volume: Number(assetCtx.dayBaseVlm),
      timestamp: new Date(),
    }
  }

  async getMarketClock(): Promise<MarketClock> {
    return { isOpen: true, timestamp: new Date() }
  }

  getCapabilities(): AccountCapabilities {
    return {
      supportedSecTypes: ['CRYPTO'],
      supportedOrderTypes: ['market', 'limit', 'stop'],
    }
  }

  private ensureInit(): void {
    if (!this.initialized) throw new Error(`HyperliquidAccount[${this.id}] not initialized. Call init() first.`)
  }

  private ensureWritable(): void {
    if (this.readOnly || !this.exchange) {
      throw new Error(`HyperliquidAccount[${this.id}] is in read-only mode. Set privateKey to enable trading.`)
    }
  }

  private async refreshMetadata(): Promise<void> {
    const [meta, assetCtxs] = await this.info.metaAndAssetCtxs()
    this.meta = meta
    this.assetCtxs = assetCtxs
    this.assetIndexByCoin.clear()
    meta.universe.forEach((asset, index) => {
      this.assetIndexByCoin.set(asset.name, index)
    })
  }

  private async getState(): Promise<HyperliquidState> {
    return this.info.clearinghouseState({ user: this.tradingAddress })
  }

  private async getQuoteMap(): Promise<Map<string, number>> {
    if (!this.meta || this.assetCtxs.length === 0) await this.refreshMetadata()
    const map = new Map<string, number>()
    this.meta?.universe.forEach((asset, index) => {
      const ctx = this.assetCtxs[index]
      if (ctx) map.set(asset.name, Number(ctx.markPx))
    })
    return map
  }

  private async getAssetContext(symbol: string): Promise<HyperliquidAssetCtx> {
    if (!this.meta || this.assetCtxs.length === 0) await this.refreshMetadata()
    const index = this.getAssetIndex(symbol)
    if (index == null) throw new Error(`Unknown Hyperliquid market: ${symbol}`)
    const ctx = this.assetCtxs[index]
    if (!ctx) throw new Error(`Missing asset context for ${symbol}`)
    return ctx
  }

  private getAssetIndex(symbol: string): number | undefined {
    return this.assetIndexByCoin.get(symbol)
  }

  private async resolveAssetIndexForOrder(orderId: string): Promise<number | undefined> {
    const cached = this.orderAssetIndexCache.get(orderId)
    if (cached != null) return cached
    const order = (await this.getOrders()).find((item) => item.id === orderId)
    if (!order?.contract.symbol) return undefined
    return this.getAssetIndex(order.contract.symbol)
  }

  private resolveContract(query: Partial<Contract>): Contract | null {
    if (query.symbol) return this.toContract(query.symbol)
    if (query.mayaId?.startsWith('hyperliquid-')) {
      return this.toContract(query.mayaId.slice('hyperliquid-'.length))
    }
    return null
  }

  private toContract(symbol: string): Contract {
    return {
      mayaId: `hyperliquid-${symbol}`,
      symbol,
      secType: 'CRYPTO',
      exchange: 'hyperliquid',
      currency: 'USD',
    }
  }

  private resolveOrderPrice(order: Pick<OrderRequest, 'type' | 'price' | 'stopPrice' | 'side'>, referencePrice: number): number {
    if (order.type === 'limit' && order.price) return order.price
    if (order.type === 'stop' && order.stopPrice) return order.stopPrice
    const slippage = order.side === 'buy' ? 1.03 : 0.97
    return referencePrice * slippage
  }

  private mapTif(order: Pick<OrderRequest, 'type' | 'timeInForce'>): 'Gtc' | 'Ioc' | 'Alo' | 'FrontendMarket' {
    if (order.type === 'market') return 'FrontendMarket'
    if (order.timeInForce === 'ioc' || order.timeInForce === 'fok') return 'Ioc'
    return 'Gtc'
  }

  private mapTrigger(order: Pick<OrderRequest, 'type' | 'stopPrice' | 'side'>): { trigger: { isMarket: boolean; triggerPx: string; tpsl: 'tp' | 'sl' } } | null {
    if (order.type !== 'stop' || !order.stopPrice) return null
    return {
      trigger: {
        isMarket: true,
        triggerPx: formatNumber(order.stopPrice),
        tpsl: order.side === 'buy' ? 'tp' : 'sl',
      },
    }
  }
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

function normalizePrivateKey(value?: string): `0x${string}` | undefined {
  if (!value) return undefined
  return (value.startsWith('0x') ? value : `0x${value}`) as `0x${string}`
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}