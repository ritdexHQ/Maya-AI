import { AccountApi, ApiClient, DEFAULT_CONFIG, LIGHTER_CONSTANTS, OrderApi, SignerClient } from '@reservoir0x/lighter-ts-sdk'
import type { Account, Order as LighterOrder, OrderBookDetailItem } from '@reservoir0x/lighter-ts-sdk'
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

interface LighterAccountConfig {
  id: string
  label?: string
  walletAddress?: string
  privateKey?: string
  accountIndex?: number
  apiKeyIndex?: number
  apiUrl?: string
}

export class LighterAccount implements ITradingAccount {
  readonly id: string
  readonly provider = 'lighter'
  readonly label: string

  private readonly client: ApiClient
  private readonly accountApi: AccountApi
  private readonly orderApi: OrderApi
  private readonly signer?: SignerClient
  private readonly readOnly: boolean
  private initialized = false
  private accountIndex: number
  private readonly walletAddress?: string
  private marketDetails: OrderBookDetailItem[] = []
  private readonly marketBySymbol = new Map<string, OrderBookDetailItem>()
  private readonly marketById = new Map<number, OrderBookDetailItem>()
  private readonly orderMarketCache = new Map<string, number>()

  constructor(private readonly config: LighterAccountConfig) {
    this.id = config.id
    this.label = config.label ?? 'Lighter'
    this.walletAddress = config.walletAddress
    this.accountIndex = config.accountIndex ?? 0

    const host = config.apiUrl ?? DEFAULT_CONFIG.MAINNET_URL
    this.client = new ApiClient({ host })
    this.accountApi = new AccountApi(this.client)
    this.orderApi = new OrderApi(this.client)
    this.readOnly = !config.privateKey
    this.signer = config.privateKey
      ? new SignerClient({
          url: host,
          privateKey: normalizeHex(config.privateKey),
          accountIndex: this.accountIndex,
          apiKeyIndex: config.apiKeyIndex ?? 0,
        })
      : undefined
  }

  async init(): Promise<void> {
    await this.refreshMarkets()
    if (this.walletAddress && this.accountIndex === 0) {
      try {
        const accounts = await this.accountApi.getAccountsByL1Address(this.walletAddress)
        if (accounts.length > 0) this.accountIndex = Number(accounts[0].index)
      } catch {
        // best effort
      }
    }
    if (this.signer) {
      await this.signer.initialize()
      await this.signer.ensureWasmClient()
    }
    this.initialized = true
  }

  async close(): Promise<void> {
    if (this.signer) await this.signer.close()
    this.initialized = false
  }

  async searchContracts(pattern: string): Promise<ContractDescription[]> {
    this.ensureInit()
    const needle = pattern.trim().toUpperCase()
    if (!needle) return []
    return this.marketDetails
      .filter((market) => market.symbol.toUpperCase().includes(needle))
      .map((market) => ({ contract: this.toContract(market) }))
  }

  async getContractDetails(query: Partial<Contract>): Promise<ContractDetails | null> {
    this.ensureInit()
    const market = this.resolveMarket(query)
    if (!market) return null
    return {
      contract: this.toContract(market),
      longName: `${market.symbol} perpetual`,
      minTick: 1 / Math.pow(10, market.price_decimals),
      validExchanges: ['lighter'],
    }
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    this.ensureInit()
    this.ensureWritable()
    const market = this.resolveMarket(order.contract)
    if (!market) return { success: false, error: 'Unable to resolve Lighter market' }

    const quote = await this.getQuote(this.toContract(market))
    const qty = order.qty ?? (order.notional ? order.notional / quote.last : undefined)
    if (!qty || qty <= 0) return { success: false, error: 'Either qty or notional must be provided' }

    try {
      if (order.type === 'market') {
        const [tx, hash, error] = await this.signer!.createMarketOrder_ifSlippage({
          marketIndex: market.market_id,
          clientOrderIndex: Date.now(),
          baseAmount: toLighterBaseUnits(qty, market),
          maxSlippage: 0.01,
          isAsk: order.side === 'sell',
          reduceOnly: order.reduceOnly ?? false,
          idealPrice: toLighterPriceUnits(quote.last, market),
        })
        if (error) return { success: false, error }
        return { success: true, orderId: hash, message: 'Market order submitted', filledQty: qty, filledPrice: quote.last }
      }

      if (order.type !== 'limit') {
        return { success: false, error: `Lighter does not support ${order.type} orders via Maya yet` }
      }

      const [tx, hash, error] = await this.signer!.createOrder({
        marketIndex: market.market_id,
        clientOrderIndex: Date.now(),
        baseAmount: toLighterBaseUnits(qty, market),
        price: toLighterPriceUnits(order.price ?? quote.last, market),
        isAsk: order.side === 'sell',
        orderType: LIGHTER_CONSTANTS.ORDER_TYPE_LIMIT,
        timeInForce: mapLighterTif(order.timeInForce),
        reduceOnly: order.reduceOnly ?? false,
      })
      if (error) return { success: false, error }
      const orderId = extractLighterOrderId(tx, hash)
      if (orderId) this.orderMarketCache.set(orderId, market.market_id)
      return { success: true, orderId: orderId ?? hash, message: 'Limit order submitted' }
    } catch (err) {
      return { success: false, error: toErrorMessage(err) }
    }
  }

  async modifyOrder(orderId: string, changes: Partial<OrderRequest>): Promise<OrderResult> {
    const existing = (await this.getOrders()).find((item) => item.id === orderId)
    if (!existing) return { success: false, error: `Order ${orderId} not found` }
    const cancelled = await this.cancelOrder(orderId)
    if (!cancelled) return { success: false, error: `Failed to cancel order ${orderId}` }
    return this.placeOrder({
      contract: changes.contract ?? existing.contract,
      side: changes.side ?? existing.side,
      type: changes.type ?? existing.type,
      qty: changes.qty ?? existing.qty,
      price: changes.price ?? existing.price,
      reduceOnly: changes.reduceOnly ?? existing.reduceOnly,
      timeInForce: changes.timeInForce ?? existing.timeInForce,
    })
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    this.ensureInit()
    this.ensureWritable()
    const order = (await this.getOrders()).find((item) => item.id === orderId)
    if (!order) return false
    const market = this.resolveMarket(order.contract)
    if (!market) return false
    try {
      const [tx, hash, error] = await this.signer!.cancelOrder({
        marketIndex: market.market_id,
        orderIndex: Number(orderId),
      })
      return !error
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
    })
  }

  async getAccount(): Promise<AccountInfo> {
    this.ensureInit()
    const account = await this.getLighterAccount()
    return {
      cash: Number(account.balance),
      equity: Number(account.margin_balance),
      unrealizedPnL: account.positions.reduce((sum, position) => sum + Number(position.unrealized_pnl), 0),
      realizedPnL: account.positions.reduce((sum, position) => sum + Number(position.realized_pnl), 0),
      portfolioValue: Number(account.margin_balance),
      totalMargin: Number(account.margin_used),
    }
  }

  async getPositions(): Promise<Position[]> {
    this.ensureInit()
    const account = await this.getLighterAccount()
    return account.positions.map((position) => {
      const market = this.marketById.get(position.market_id)
      const currentPrice = Number(position.mark_price)
      const avgEntryPrice = Number(position.entry_price)
      const qty = Number(position.size)
      return {
        contract: market ? this.toContract(market) : this.toFallbackContract(position.market_id),
        side: position.side,
        qty,
        avgEntryPrice,
        currentPrice,
        marketValue: qty * currentPrice,
        unrealizedPnL: Number(position.unrealized_pnl),
        unrealizedPnLPercent: avgEntryPrice > 0 ? ((currentPrice - avgEntryPrice) / avgEntryPrice) * 100 * (position.side === 'long' ? 1 : -1) : 0,
        costBasis: qty * avgEntryPrice,
        leverage: 1,
        margin: Number(position.margin_used),
      }
    })
  }

  async getOrders(): Promise<Order[]> {
    this.ensureInit()
    const rows = await this.orderApi.getAccountOrders(this.accountIndex, { limit: 100 })
    return rows.map((row) => {
      const marketId = row.market_id ?? row.market_index ?? 0
      const market = this.marketById.get(marketId)
      const orderId = String(row.order_index ?? row.id ?? row.order_id ?? row.client_order_index ?? Date.now())
      this.orderMarketCache.set(orderId, marketId)
      return {
        id: orderId,
        contract: market ? this.toContract(market) : this.toFallbackContract(marketId),
        side: row.side === 'sell' ? 'sell' : 'buy',
        type: row.type === 'market' ? 'market' : 'limit',
        qty: Number(row.size ?? row.initial_base_amount ?? 0),
        price: row.price ? Number(row.price) : undefined,
        reduceOnly: row.reduce_only ?? false,
        timeInForce: mapFromLighterTif(row.time_in_force),
        status: mapLighterOrderStatus(row.status),
        filledQty: row.filled_size ? Number(row.filled_size) : undefined,
        createdAt: new Date((row.created_at ?? row.timestamp ?? Date.now()) as number),
      }
    })
  }

  async getQuote(contract: Contract): Promise<Quote> {
    this.ensureInit()
    const market = this.resolveMarket(contract)
    if (!market) throw new Error('Unable to resolve Lighter market')
    const detail = await this.orderApi.getOrderBookDetails({ market_id: market.market_id, depth: 1 })
    return {
      contract: this.toContract(market),
      last: market.last_trade_price,
      bid: detail.bids[0] ? Number(detail.bids[0].price) : market.last_trade_price,
      ask: detail.asks[0] ? Number(detail.asks[0].price) : market.last_trade_price,
      volume: market.daily_base_token_volume,
      timestamp: new Date(),
    }
  }

  async getMarketClock(): Promise<MarketClock> {
    return { isOpen: true, timestamp: new Date() }
  }

  getCapabilities(): AccountCapabilities {
    return {
      supportedSecTypes: ['CRYPTO'],
      supportedOrderTypes: ['market', 'limit'],
    }
  }

  private ensureInit(): void {
    if (!this.initialized) throw new Error(`LighterAccount[${this.id}] not initialized. Call init() first.`)
  }

  private ensureWritable(): void {
    if (this.readOnly || !this.signer) {
      throw new Error(`LighterAccount[${this.id}] is in read-only mode. Set privateKey to enable trading.`)
    }
  }

  private async refreshMarkets(): Promise<void> {
    const response = await this.client.get<{ code: number; order_book_details: OrderBookDetailItem[] }>('/api/v1/orderBookDetails')
    this.marketDetails = response.data.order_book_details ?? []
    this.marketBySymbol.clear()
    this.marketById.clear()
    this.marketDetails.forEach((market) => {
      this.marketBySymbol.set(market.symbol.toUpperCase(), market)
      this.marketById.set(market.market_id, market)
    })
  }

  private async getLighterAccount(): Promise<Account> {
    return this.accountApi.getAccount({ by: 'index', value: String(this.accountIndex) })
  }

  private resolveMarket(query: Partial<Contract>): OrderBookDetailItem | undefined {
    if (query.symbol) return this.marketBySymbol.get(query.symbol.toUpperCase())
    if (query.mayaId?.startsWith('lighter-')) {
      const raw = query.mayaId.slice('lighter-'.length)
      const marketId = Number(raw)
      if (!Number.isNaN(marketId)) return this.marketById.get(marketId)
      return this.marketBySymbol.get(raw.toUpperCase())
    }
    return undefined
  }

  private toContract(market: OrderBookDetailItem): Contract {
    return {
      mayaId: `lighter-${market.market_id}`,
      symbol: market.symbol,
      secType: 'CRYPTO',
      exchange: 'lighter',
      currency: 'USD',
    }
  }

  private toFallbackContract(marketId: number): Contract {
    return {
      mayaId: `lighter-${marketId}`,
      symbol: `MARKET-${marketId}`,
      secType: 'CRYPTO',
      exchange: 'lighter',
      currency: 'USD',
    }
  }
}

function normalizeHex(value: string): string {
  return value.startsWith('0x') ? value : `0x${value}`
}

function toLighterBaseUnits(amount: number, market: OrderBookDetailItem): number {
  return Math.round(amount * Math.pow(10, market.size_decimals))
}

function toLighterPriceUnits(price: number, market: OrderBookDetailItem): number {
  return Math.round(price * Math.pow(10, market.price_decimals))
}

function mapLighterTif(value?: OrderRequest['timeInForce']): number {
  if (value === 'ioc') return LIGHTER_CONSTANTS.ORDER_TIME_IN_FORCE_IMMEDIATE_OR_CANCEL
  if (value === 'fok') return LIGHTER_CONSTANTS.ORDER_TIME_IN_FORCE_FILL_OR_KILL
  return LIGHTER_CONSTANTS.ORDER_TIME_IN_FORCE_GOOD_TILL_TIME
}

function mapFromLighterTif(value: unknown): Order['timeInForce'] {
  if (value === 'IOC') return 'ioc'
  if (value === 'FOK') return 'fok'
  return 'gtc'
}

function mapLighterOrderStatus(value: unknown): Order['status'] {
  switch (String(value).toLowerCase()) {
    case 'filled':
      return 'filled'
    case 'cancelled':
    case 'canceled':
      return 'cancelled'
    case 'rejected':
      return 'rejected'
    case 'partially_filled':
    case 'partial':
      return 'partially_filled'
    default:
      return 'pending'
  }
}

function extractLighterOrderId(tx: unknown, fallback: string): string | undefined {
  if (!tx || typeof tx !== 'object') return undefined
  const record = tx as Record<string, unknown>
  const orderIndex = record.orderIndex ?? record.order_index ?? record.id
  if (typeof orderIndex === 'number') return String(orderIndex)
  if (typeof orderIndex === 'string') return orderIndex
  return undefined
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}