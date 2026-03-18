import { AbiCoder, Wallet, keccak256, toUtf8Bytes } from 'ethers'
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

interface AsterAccountConfig {
  id: string
  label?: string
  walletAddress?: string
  signerAddress?: string
  privateKey?: string
  apiUrl?: string
}

interface AsterExchangeInfo {
  symbols: Array<{
    symbol: string
    baseAsset: string
    quoteAsset: string
    pricePrecision: number
    quantityPrecision: number
    filters?: Array<Record<string, unknown>>
  }>
}

export class AsterAccount implements ITradingAccount {
  readonly id: string
  readonly provider = 'aster'
  readonly label: string

  private readonly wallet?: Wallet
  private readonly userAddress?: string
  private readonly signerAddress?: string
  private readonly baseUrl: string
  private readonly readOnly: boolean
  private initialized = false
  private exchangeInfo?: AsterExchangeInfo
  private readonly orderSymbolCache = new Map<string, string>()

  constructor(private readonly config: AsterAccountConfig) {
    this.id = config.id
    this.label = config.label ?? 'Aster'
    this.baseUrl = (config.apiUrl ?? 'https://fapi.asterdex.com').replace(/\/$/, '')
    const privateKey = normalizeHex(config.privateKey)
    this.wallet = privateKey ? new Wallet(privateKey) : undefined
    this.userAddress = config.walletAddress
    this.signerAddress = config.signerAddress
    this.readOnly = !this.wallet || !this.userAddress || !this.signerAddress
  }

  async init(): Promise<void> {
    await this.loadExchangeInfo()
    this.initialized = true
  }

  async close(): Promise<void> {
    this.initialized = false
  }

  async searchContracts(pattern: string): Promise<ContractDescription[]> {
    this.ensureInit()
    const needle = pattern.trim().toUpperCase()
    if (!needle) return []
    return (this.exchangeInfo?.symbols ?? [])
      .filter((item) => item.symbol.includes(needle) || item.baseAsset.includes(needle))
      .map((item) => ({ contract: this.toContract(item.symbol) }))
  }

  async getContractDetails(query: Partial<Contract>): Promise<ContractDetails | null> {
    this.ensureInit()
    const contract = this.resolveContract(query)
    if (!contract?.symbol) return null
    const symbol = this.getSymbolInfo(contract.symbol)
    return {
      contract,
      longName: `${symbol.baseAsset}/${symbol.quoteAsset} perpetual`,
      minTick: 1 / Math.pow(10, symbol.pricePrecision),
      validExchanges: ['aster'],
    }
  }

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    this.ensureInit()
    this.ensureWritable()

    const contract = this.resolveContract(order.contract)
    if (!contract?.symbol) return { success: false, error: 'Unable to resolve Aster market' }
    const symbolInfo = this.getSymbolInfo(contract.symbol)
    const quote = await this.getQuote(contract)
    const qty = order.qty ?? (order.notional ? order.notional / quote.last : undefined)
    if (!qty || qty <= 0) return { success: false, error: 'Either qty or notional must be provided' }

    const params: Record<string, string | number | boolean> = {
      symbol: contract.symbol,
      positionSide: 'BOTH',
      side: order.side === 'buy' ? 'BUY' : 'SELL',
      quantity: formatFixed(qty, symbolInfo.quantityPrecision),
      reduceOnly: order.reduceOnly ?? false,
    }

    if (order.type === 'market') {
      params.type = 'MARKET'
    } else if (order.type === 'limit') {
      params.type = 'LIMIT'
      params.timeInForce = 'GTC'
      params.price = formatFixed(order.price ?? quote.last, symbolInfo.pricePrecision)
    } else if (order.type === 'stop') {
      params.type = 'STOP_MARKET'
      params.stopPrice = formatFixed(order.stopPrice ?? quote.last, symbolInfo.pricePrecision)
    } else {
      return { success: false, error: `ASTER does not support ${order.type} orders via Maya yet` }
    }

    try {
      const result = await this.request<Record<string, unknown>>('POST', '/fapi/v3/order', params)
      const orderId = toOptionalString(result.orderId)
      if (orderId) this.orderSymbolCache.set(orderId, contract.symbol)
      return { success: true, orderId, message: 'Order submitted' }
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
      stopPrice: changes.stopPrice ?? existing.stopPrice,
      reduceOnly: changes.reduceOnly ?? existing.reduceOnly,
      timeInForce: changes.timeInForce ?? existing.timeInForce,
    })
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    this.ensureInit()
    this.ensureWritable()
    const symbol = this.orderSymbolCache.get(orderId) ?? (await this.findOrderSymbol(orderId))
    if (!symbol) return false
    try {
      await this.request('DELETE', '/fapi/v3/order', { symbol, orderId })
      this.orderSymbolCache.delete(orderId)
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
    })
  }

  async getAccount(): Promise<AccountInfo> {
    this.ensureInit()
    if (this.readOnly) {
      return { cash: 0, equity: 0, unrealizedPnL: 0, realizedPnL: 0 }
    }
    const raw = await this.request<Record<string, unknown>>('GET', '/fapi/v3/account', {})
    const totalWalletBalance = Number(raw.totalWalletBalance ?? 0)
    const availableBalance = Number(raw.availableBalance ?? 0)
    const unrealizedPnL = Number(raw.totalUnrealizedProfit ?? 0)
    return {
      cash: availableBalance,
      equity: totalWalletBalance + unrealizedPnL,
      unrealizedPnL,
      realizedPnL: 0,
      portfolioValue: totalWalletBalance + unrealizedPnL,
    }
  }

  async getPositions(): Promise<Position[]> {
    this.ensureInit()
    if (this.readOnly) return []
    const raw = await this.request<Array<Record<string, unknown>>>('GET', '/fapi/v3/positionRisk', {})
    return raw
      .filter((item) => Number(item.positionAmt ?? 0) !== 0)
      .map((item) => {
        const signedQty = Number(item.positionAmt)
        const qty = Math.abs(signedQty)
        const side = signedQty >= 0 ? 'long' : 'short'
        const avgEntryPrice = Number(item.entryPrice ?? 0)
        const currentPrice = Number(item.markPrice ?? avgEntryPrice)
        return {
          contract: this.toContract(String(item.symbol ?? '')),
          side,
          qty,
          avgEntryPrice,
          currentPrice,
          marketValue: qty * currentPrice,
          unrealizedPnL: Number(item.unRealizedProfit ?? 0),
          unrealizedPnLPercent: avgEntryPrice > 0 ? ((currentPrice - avgEntryPrice) / avgEntryPrice) * 100 * (side === 'long' ? 1 : -1) : 0,
          costBasis: qty * avgEntryPrice,
          leverage: Number(item.leverage ?? 1),
          liquidationPrice: Number(item.liquidationPrice ?? 0) || undefined,
        }
      })
  }

  async getOrders(): Promise<Order[]> {
    this.ensureInit()
    if (this.readOnly) return []

    const rows = await this.fetchOpenOrders()
    return rows.map((item) => {
      const id = String(item.orderId)
      this.orderSymbolCache.set(id, item.symbol)
      return {
        id,
        contract: this.toContract(item.symbol),
        side: item.side === 'BUY' ? 'buy' : 'sell',
        type: item.type === 'STOP_MARKET' ? 'stop' : item.type === 'MARKET' ? 'market' : 'limit',
        qty: Number(item.origQty ?? 0),
        price: Number(item.price ?? 0) || undefined,
        stopPrice: Number(item.stopPrice ?? 0) || undefined,
        reduceOnly: item.reduceOnly === true || item.reduceOnly === 'true',
        timeInForce: 'gtc',
        status: 'pending',
        createdAt: new Date(Number(item.updateTime ?? Date.now())),
      }
    })
  }

  async getQuote(contract: Contract): Promise<Quote> {
    this.ensureInit()
    const resolved = this.resolveContract(contract)
    if (!resolved?.symbol) throw new Error('Unable to resolve Aster market')
    const [price, book] = await Promise.all([
      this.publicRequest<Record<string, string>>('/fapi/v3/ticker/price', { symbol: resolved.symbol }),
      this.publicRequest<Record<string, string>>('/fapi/v3/ticker/bookTicker', { symbol: resolved.symbol }),
    ])
    return {
      contract: resolved,
      last: Number(price.price ?? 0),
      bid: Number(book.bidPrice ?? price.price ?? 0),
      ask: Number(book.askPrice ?? price.price ?? 0),
      volume: 0,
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
    if (!this.initialized) throw new Error(`AsterAccount[${this.id}] not initialized. Call init() first.`)
  }

  private ensureWritable(): void {
    if (this.readOnly) {
      throw new Error(`AsterAccount[${this.id}] is in read-only mode. Set walletAddress, signerAddress, and privateKey to enable trading.`)
    }
  }

  private async loadExchangeInfo(): Promise<void> {
    this.exchangeInfo = await this.publicRequest<AsterExchangeInfo>('/fapi/v3/exchangeInfo')
  }

  private getSymbolInfo(symbol: string) {
    const info = this.exchangeInfo?.symbols.find((item) => item.symbol === symbol)
    if (!info) throw new Error(`Unknown ASTER market: ${symbol}`)
    return info
  }

  private resolveContract(query: Partial<Contract>): Contract | null {
    if (query.symbol) return this.toContract(query.symbol)
    if (query.mayaId?.startsWith('aster-')) return this.toContract(query.mayaId.slice('aster-'.length))
    return null
  }

  private toContract(symbol: string): Contract {
    return {
      mayaId: `aster-${symbol}`,
      symbol,
      secType: 'CRYPTO',
      exchange: 'aster',
      currency: 'USDT',
    }
  }

  private async fetchOpenOrders(): Promise<Array<Record<string, unknown>>> {
    try {
      return await this.request<Array<Record<string, unknown>>>('GET', '/fapi/v3/openOrders', {})
    } catch {
      const positions = await this.getPositions()
      const bySymbol = await Promise.all(
        positions.map((position) => this.request<Array<Record<string, unknown>>>('GET', '/fapi/v3/openOrders', { symbol: position.contract.symbol! })),
      )
      return bySymbol.flat()
    }
  }

  private async findOrderSymbol(orderId: string): Promise<string | undefined> {
    const order = (await this.getOrders()).find((item) => item.id === orderId)
    return order?.contract.symbol
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', endpoint: string, params: Record<string, string | number | boolean>): Promise<T> {
    this.ensureWritable()
    const nonce = Date.now() * 1000
    const signedParams = await this.signParams({ ...params }, nonce)
    const url = new URL(this.baseUrl + endpoint)

    let response: Response
    if (method === 'POST') {
      response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(Object.entries(signedParams).map(([key, value]) => [key, String(value)])).toString(),
      })
    } else {
      Object.entries(signedParams).forEach(([key, value]) => url.searchParams.set(key, String(value)))
      response = await fetch(url, { method })
    }

    if (!response.ok) throw new Error(`ASTER ${method} ${endpoint} failed: ${response.status} ${await response.text()}`)
    return response.json() as Promise<T>
  }

  private async publicRequest<T>(endpoint: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(this.baseUrl + endpoint)
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value))
    const response = await fetch(url)
    if (!response.ok) throw new Error(`ASTER GET ${endpoint} failed: ${response.status} ${await response.text()}`)
    return response.json() as Promise<T>
  }

  private async signParams(params: Record<string, string | number | boolean>, nonce: number): Promise<Record<string, string | number | boolean>> {
    const timestamp = String(Date.now())
    params.recvWindow = '50000'
    params.timestamp = timestamp

    const normalized = normalizeAsterPayload(params)
    const json = JSON.stringify(normalized)
    const encoded = AbiCoder.defaultAbiCoder().encode(
      ['string', 'address', 'address', 'uint256'],
      [json, this.userAddress!, this.signerAddress!, BigInt(nonce)],
    )
    const payloadHash = keccak256(encoded)
    const signature = await this.wallet!.signMessage(toUtf8Bytes(payloadHash))

    return {
      ...params,
      user: this.userAddress!,
      signer: this.signerAddress!,
      signature,
      nonce,
    }
  }
}

function normalizeHex(value?: string): string | undefined {
  if (!value) return undefined
  return value.startsWith('0x') ? value : `0x${value}`
}

function normalizeAsterPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => normalizeAsterPayload(item))
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = normalizeAsterPayload((value as Record<string, unknown>)[key])
        return acc
      }, {})
  }
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(value)
  return value
}

function formatFixed(value: number, precision: number): string {
  return value.toFixed(precision).replace(/0+$/, '').replace(/\.$/, '')
}

function toOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return undefined
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}