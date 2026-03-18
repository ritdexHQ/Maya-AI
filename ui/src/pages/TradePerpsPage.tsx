import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { createChart, CandlestickSeries } from 'lightweight-charts'
import type { IChartApi, CandlestickData } from 'lightweight-charts'
import { api } from '../api'
import type { AccountInfo, Position, TradingAccount, TradingOrder } from '../api/types'
import { PageHeader } from '../components/PageHeader'

type OrderSide = 'buy' | 'sell'
type OrderType = 'market' | 'limit'
type ActiveTable = 'positions' | 'orders' | 'depth' | 'trades'

const PRESET_MARKETS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB']
const PRESET_SIZES = [0.1, 0.5, 1.0, 5.0]

interface DepthLevel {
  price: number
  quantity: number
  total: number
}

interface TradeRecord {
  id: string
  time: number
  side: 'buy' | 'sell'
  price: number
  qty: number
}

export function TradePerpsPage() {
  const navigate = useNavigate()
  const chartContainerRef = useRef<HTMLDivElement>(null)
  const chartInstanceRef = useRef<IChartApi | null>(null)
  
  const [accounts, setAccounts] = useState<TradingAccount[]>([])
  const [activeAccount, setActiveAccount] = useState('')
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null)
  const [positions, setPositions] = useState<Position[]>([])
  const [orders, setOrders] = useState<TradingOrder[]>([])
  const [symbol, setSymbol] = useState('BTC')
  const [quote, setQuote] = useState<{ last: number; bid: number; ask: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showOnboarding, setShowOnboarding] = useState(true)

  const [orderSide, setOrderSide] = useState<OrderSide>('buy')
  const [orderType, setOrderType] = useState<OrderType>('market')
  const [orderSize, setOrderSize] = useState('0.01')
  const [orderPrice, setOrderPrice] = useState('')
  const [reduceOnly, setReduceOnly] = useState(false)
  const [leverage, setLeverage] = useState(5)
  const [activeTable, setActiveTable] = useState<ActiveTable>('positions')
  
  const [depthData, setDepthData] = useState<{ bids: DepthLevel[], asks: DepthLevel[] }>({ bids: [], asks: [] })
  const [tradesData, setTradesData] = useState<TradeRecord[]>([])

  useEffect(() => {
    let canceled = false
    api.trading.listAccounts()
      .then((res) => {
        if (canceled) return
        setAccounts(res.accounts)
        if (res.accounts.length > 0) setActiveAccount((curr) => curr || res.accounts[0].id)
      })
      .catch((err) => {
        if (canceled) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })

    return () => { canceled = true }
  }, [])

  // Generate mock candle data from current quote
  const generateMockCandles = useCallback((basePrice: number, count: number = 50): CandlestickData[] => {
    const candles: CandlestickData[] = []
    let currentPrice = basePrice * 0.95
    const now = Date.now()
    for (let i = count; i >= 1; i--) {
      const variation = (Math.random() - 0.5) * basePrice * 0.02
      const open = currentPrice
      const close = currentPrice + variation
      const high = Math.max(open, close) * (1 + Math.random() * 0.005)
      const low = Math.min(open, close) * (1 - Math.random() * 0.005)
      const timeMs = now - (i * 60000) // 1-minute candles
      candles.push({
        time: Math.floor(timeMs / 1000) as any,
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(close.toFixed(2)),
      })
      currentPrice = close
    }
    return candles
  }, [])

  // Generate mock depth data
  const generateDepthData = useCallback((midPrice: number) => {
    const bids: DepthLevel[] = []
    const asks: DepthLevel[] = []
    let totalBid = 0
    let totalAsk = 0

    // Generate bid side (below mid)
    for (let i = 0; i < 15; i++) {
      const price = Number((midPrice * (1 - (i + 1) * 0.0005)).toFixed(2))
      const qty = Number((Math.random() * 50 + 5).toFixed(4))
      totalBid += qty
      bids.push({ price, quantity: qty, total: totalBid })
    }

    // Generate ask side (above mid)
    for (let i = 0; i < 15; i++) {
      const price = Number((midPrice * (1 + (i + 1) * 0.0005)).toFixed(2))
      const qty = Number((Math.random() * 50 + 5).toFixed(4))
      totalAsk += qty
      asks.push({ price, quantity: qty, total: totalAsk })
    }

    return { bids, asks }
  }, [])

  // Generate mock recent trades
  const generateTradesData = useCallback((midPrice: number, count: number = 20): TradeRecord[] => {
    const trades: TradeRecord[] = []
    const now = Date.now()
    for (let i = 0; i < count; i++) {
      const time = now - i * 3000 // 3 seconds apart
      const side = Math.random() > 0.5 ? 'buy' : 'sell'
      const price = midPrice * (1 + (Math.random() - 0.5) * 0.001)
      const qty = Number((Math.random() * 10 + 0.5).toFixed(4))
      trades.push({
        id: `trade-${i}`,
        time,
        side,
        price: Number(price.toFixed(2)),
        qty,
      })
    }
    return trades.sort((a, b) => b.time - a.time)
  }, [])

  // Initialize lightweight-charts
  const initializeChart = useCallback((basePrice: number) => {
    if (!chartContainerRef.current) return
    
    // Clean up existing chart
    if (chartInstanceRef.current) {
      chartInstanceRef.current.remove()
      chartInstanceRef.current = null
    }

    const chart = createChart(chartContainerRef.current, {
      layout: { background: { color: 'transparent' }, textColor: '#6b7280' },
      width: chartContainerRef.current.clientWidth,
      height: 300,
      timeScale: { timeVisible: true, secondsVisible: false },
    })
    chartInstanceRef.current = chart

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderUpColor: '#22c55e',
      borderDownColor: '#ef4444',
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    })

    const candles = generateMockCandles(basePrice)
    candleSeries.setData(candles as CandlestickData[])
    chart.timeScale().fitContent()
  }, [generateMockCandles])

  // Send order prompt to chat
  const sendOrderPrompt = useCallback(() => {
    if (!activeAccount) return

    const pxText = orderType === 'limit' ? ` at limit ${orderPrice || quote?.last || 'N/A'}` : ' at market price'
    const prompt = `Prepare a ${orderSide.toUpperCase()} ${symbol.toUpperCase()} perps ${orderType} order${pxText} on account ${activeAccount} with qty ${orderSize}, leverage ${leverage}x, reduceOnly=${reduceOnly}. Validate risk limits first and do not execute without explicit confirmation.`
    const search = new URLSearchParams({ q: prompt, send: '1', mode: 'quality' })
    navigate(`/app/chat?${search.toString()}`)
  }, [activeAccount, leverage, navigate, orderPrice, orderSide, orderSize, orderType, quote?.last, reduceOnly, symbol])

  // Hotkey handler
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // Ignore if user is typing in input
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return

    switch (e.key.toUpperCase()) {
      case 'B':
        setOrderSide('buy')
        e.preventDefault()
        break
      case 'S':
        setOrderSide('sell')
        e.preventDefault()
        break
      case 'M':
        setOrderType('market')
        e.preventDefault()
        break
      case 'L':
        setOrderType('limit')
        e.preventDefault()
        break
      case '1':
      case '2':
      case '3':
      case '5':
        const sizeIndex = ['1', '2', '3', '5'].indexOf(e.key)
        if (sizeIndex !== -1) {
          setOrderSize(String(PRESET_SIZES[sizeIndex]))
          e.preventDefault()
        }
        break
      case 'ENTER':
        if (activeAccount) {
          sendOrderPrompt()
          e.preventDefault()
        }
        break
    }
  }, [activeAccount, sendOrderPrompt])

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  const loadAccountData = useCallback(async () => {
    if (!activeAccount) return
    setRefreshing(true)
    setError(null)
    try {
      const [info, pos, ord] = await Promise.all([
        api.trading.accountInfo(activeAccount),
        api.trading.positions(activeAccount),
        api.trading.orders(activeAccount),
      ])
      setAccountInfo(info)
      setPositions(pos.positions)
      setOrders(ord.orders)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshing(false)
    }
  }, [activeAccount])

  const loadQuote = useCallback(async () => {
    if (!activeAccount || !symbol.trim()) return
    try {
      const q = await api.trading.quote(activeAccount, symbol.trim())
      setQuote({ last: q.last, bid: q.bid, ask: q.ask })
      
      // Generate mock chart data and depth
      initializeChart(q.last)
      setDepthData(generateDepthData(q.last))
      setTradesData(generateTradesData(q.last))
      
      if (orderType === 'limit' && !orderPrice) {
        setOrderPrice(String(q.last))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [activeAccount, orderPrice, orderType, symbol, initializeChart, generateDepthData, generateTradesData])

  useEffect(() => {
    loadAccountData()
  }, [loadAccountData])

  useEffect(() => {
    loadQuote()
  }, [loadQuote])

  const onReconnect = useCallback(async () => {
    if (!activeAccount) return
    setRefreshing(true)
    setError(null)
    try {
      const res = await api.trading.reconnectAccount(activeAccount)
      if (!res.success) throw new Error(res.error || 'Reconnect failed')
      await Promise.all([loadAccountData(), loadQuote()])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshing(false)
    }
  }, [activeAccount, loadAccountData, loadQuote])

  const openInterestProxy = useMemo(() => {
    const gross = positions.reduce((sum, p) => sum + Math.abs(p.marketValue), 0)
    return gross
  }, [positions])

  const notional = useMemo(() => {
    const qty = Number(orderSize || 0)
    const px = orderType === 'limit' ? Number(orderPrice || quote?.last || 0) : Number(quote?.last || 0)
    if (!Number.isFinite(qty) || !Number.isFinite(px)) return 0
    return qty * px
  }, [orderPrice, orderSize, orderType, quote?.last])

  const stats = useMemo(() => {
    const openOrders = orders.filter((item) => (item.status || '').toLowerCase() === 'pending').length
    const posMargin = positions.reduce((sum, p) => sum + Number(p.margin || 0), 0)
    const riskUse = accountInfo?.equity ? Math.min(100, (posMargin / Math.max(accountInfo.equity, 1)) * 100) : 0
    return {
      equity: accountInfo?.equity ?? 0,
      cash: accountInfo?.cash ?? 0,
      unrealized: accountInfo?.unrealizedPnL ?? 0,
      realized: accountInfo?.realizedPnL ?? 0,
      positions: positions.length,
      openOrders,
      riskUse,
    }
  }, [accountInfo, orders, positions])

  const isNewUser = accounts.length === 0

  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <PageHeader title="Trade Perps" description="Loading your trading cockpit..." />
        <div className="p-6 text-sm text-text-muted">Loading...</div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <PageHeader
        title="Trade Perps"
        description="Perps cockpit: monitor market, shape order intent, and hand off execution workflow to Maya in one flow."
        right={(
          <div className="flex items-center gap-2">
            <button
              onClick={() => { void loadQuote() }}
              className="px-3 py-1.5 text-xs rounded-md border border-border text-text-muted hover:text-text hover:border-text-muted/40"
              disabled={refreshing || !activeAccount}
            >
              Quote
            </button>
            <button
              onClick={() => { void loadAccountData() }}
              className="px-3 py-1.5 text-xs rounded-md border border-border text-text-muted hover:text-text hover:border-text-muted/40"
              disabled={refreshing || !activeAccount}
            >
              Refresh
            </button>
            <button
              onClick={() => { void onReconnect() }}
              className="px-3 py-1.5 text-xs rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-50"
              disabled={refreshing || !activeAccount}
            >
              Reconnect
            </button>
          </div>
        )}
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4">
        <div className="max-w-[1380px] mx-auto space-y-4">
          {(isNewUser || showOnboarding) && (
            <section className="rounded-xl border border-border bg-gradient-to-r from-bg-secondary via-bg-secondary to-bg p-4">
              <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-text">Connect account in 60s</h3>
                  <p className="text-xs text-text-muted mt-1">Get from zero to live cockpit quickly, then return here for daily trading operations.</p>
                  <ol className="mt-3 grid gap-1.5 text-xs text-text-muted">
                    <li>1. Open Trading Settings.</li>
                    <li>2. Select exchange and paste API/wallet credentials.</li>
                    <li>3. Save account, return here, and press Reconnect.</li>
                  </ol>
                </div>
                <div className="flex items-center gap-2">
                  <Link to="/trading" className="px-3 py-1.5 rounded-md bg-accent text-white text-xs hover:bg-accent/90">Open Trading Settings</Link>
                  {!isNewUser && (
                    <button
                      onClick={() => setShowOnboarding(false)}
                      className="px-3 py-1.5 rounded-md border border-border text-xs text-text-muted hover:text-text"
                    >
                      Hide
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          {error && (
            <div className="rounded-md border border-red/40 bg-red/10 text-red px-3 py-2 text-xs">
              {error}
            </div>
          )}

          <section className="grid grid-cols-1 xl:grid-cols-[280px_1fr_320px] gap-4 min-h-[720px]">
            <div className="space-y-3">
              <Panel title="Markets">
                <label className="block text-[11px] text-text-muted mb-2">Account</label>
                <select
                  value={activeAccount}
                  onChange={(e) => setActiveAccount(e.target.value)}
                  className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-sm text-text"
                >
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.label || a.id}</option>)}
                </select>

                <label className="block text-[11px] text-text-muted mt-3 mb-2">Symbol</label>
                <input
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-sm text-text"
                />

                <div className="mt-2 flex flex-wrap gap-1.5">
                  {PRESET_MARKETS.map((preset) => (
                    <button
                      key={preset}
                      onClick={() => setSymbol(preset)}
                      className={`px-2 py-0.5 rounded border text-[11px] transition-colors ${symbol.toUpperCase() === preset ? 'border-accent text-accent bg-accent/10' : 'border-border text-text-muted hover:text-text'}`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <div className="mt-3 rounded-md border border-border bg-bg p-2.5">
                  <div className="text-[11px] text-text-muted">Mark Price</div>
                  <div className="text-lg font-semibold text-text mt-0.5">{quote ? quote.last.toFixed(2) : '--'}</div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded border border-border p-2">
                      <div className="text-text-muted">Bid</div>
                      <div className="text-green mt-0.5">{quote ? quote.bid.toFixed(2) : '--'}</div>
                    </div>
                    <div className="rounded border border-border p-2">
                      <div className="text-text-muted">Ask</div>
                      <div className="text-red mt-0.5">{quote ? quote.ask.toFixed(2) : '--'}</div>
                    </div>
                  </div>
                </div>
              </Panel>

              <Panel title="Order Ticket">
                <div className="inline-flex rounded-md border border-border overflow-hidden text-xs mb-3">
                  <button
                    type="button"
                    onClick={() => setOrderSide('buy')}
                    className={`px-3 py-1.5 ${orderSide === 'buy' ? 'bg-green/15 text-green' : 'bg-bg text-text-muted hover:text-text'}`}
                  >
                    Buy/Long
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderSide('sell')}
                    className={`px-3 py-1.5 ${orderSide === 'sell' ? 'bg-red/15 text-red' : 'bg-bg text-text-muted hover:text-text'}`}
                  >
                    Sell/Short
                  </button>
                </div>

                <label className="block text-[11px] text-text-muted mb-1">Order Type</label>
                <div className="inline-flex rounded-md border border-border overflow-hidden text-xs mb-3">
                  <button
                    type="button"
                    onClick={() => setOrderType('market')}
                    className={`px-3 py-1.5 ${orderType === 'market' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted hover:text-text'}`}
                  >
                    Market
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderType('limit')}
                    className={`px-3 py-1.5 ${orderType === 'limit' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted hover:text-text'}`}
                  >
                    Limit
                  </button>
                </div>

                <label className="block text-[11px] text-text-muted mb-1">Size</label>
                <input
                  value={orderSize}
                  onChange={(e) => setOrderSize(e.target.value)}
                  className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-sm text-text mb-2"
                />
                <div className="flex flex-wrap gap-1 mb-3">
                  {PRESET_SIZES.map((size, idx) => (
                    <button
                      key={idx}
                      onClick={() => setOrderSize(String(size))}
                      className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${orderSize === String(size) ? 'border-accent text-accent bg-accent/10' : 'border-border text-text-muted hover:text-text'}`}
                      title={`Press ${['1', '2', '3', '5'][idx]} for this size`}
                    >
                      {size}
                    </button>
                  ))}
                </div>

                {orderType === 'limit' && (
                  <>
                    <label className="block text-[11px] text-text-muted mb-1">Limit Price</label>
                    <input
                      value={orderPrice}
                      onChange={(e) => setOrderPrice(e.target.value)}
                      className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-sm text-text mb-2"
                    />
                  </>
                )}

                <label className="block text-[11px] text-text-muted mb-1">Leverage: {leverage}x</label>
                <input
                  type="range"
                  min={1}
                  max={25}
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                  className="w-full mb-3"
                />

                <label className="flex items-center gap-2 text-xs text-text-muted mb-3">
                  <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} />
                  Reduce only
                </label>

                <div className="rounded-md border border-border bg-bg p-2 text-[11px] text-text-muted mb-3">
                  <div className="flex items-center justify-between"><span>Estimated notional</span><span className="text-text">{notional.toFixed(2)}</span></div>
                  <div className="flex items-center justify-between mt-1"><span>Mode</span><span className="text-text uppercase">{orderType}</span></div>
                </div>

                <button
                  onClick={sendOrderPrompt}
                  className={`w-full px-3 py-2 rounded-md text-xs font-medium transition-colors ${orderSide === 'buy' ? 'bg-green text-white hover:brightness-95' : 'bg-red text-white hover:brightness-95'}`}
                  disabled={!activeAccount}
                >
                  Send {orderSide === 'buy' ? 'Long' : 'Short'} Plan To Chat
                </button>
              </Panel>
            </div>

            <div className="space-y-3">
              <Panel title={`${symbol.toUpperCase()} Perps`}
                right={(
                  <div className="text-[11px] text-text-muted">OI Proxy: {openInterestProxy.toFixed(0)}</div>
                )}
              >
                <div 
                  ref={chartContainerRef}
                  className="rounded-lg border border-border bg-bg-secondary h-[300px] w-full"
                />
                <p className="text-[10px] text-text-muted mt-2">* Chart: 50x 1-min candles with mock data. Press B/S for buy/sell, M/L for market/limit, 1/2/3/5 for size presets.</p>
              </Panel>

              <Panel
                title="Market Data"
                right={(
                  <div className="inline-flex rounded-md border border-border overflow-hidden text-xs">
                    <button
                      onClick={() => setActiveTable('depth')}
                      className={`px-2.5 py-1 ${activeTable === 'depth' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted'}`}
                    >
                      Depth
                    </button>
                    <button
                      onClick={() => setActiveTable('trades')}
                      className={`px-2.5 py-1 ${activeTable === 'trades' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted'}`}
                    >
                      Last Trades
                    </button>
                  </div>
                )}
              >
                <div className="overflow-x-auto max-h-[280px]">
                  {activeTable === 'depth' ? (
                    <div className="grid grid-cols-2 gap-4 text-sm">
                      <div>
                        <div className="text-xs font-semibold text-green mb-2">BID</div>
                        <table className="w-full text-xs">
                          <thead className="text-text-muted bg-bg/50">
                            <tr>
                              <th className="px-2 py-1 text-left">Price</th>
                              <th className="px-2 py-1 text-right">Size</th>
                              <th className="px-2 py-1 text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {depthData.bids.length === 0 ? (
                              <tr><td colSpan={3} className="px-2 py-4 text-center text-text-muted">No bid data</td></tr>
                            ) : depthData.bids.map((level, idx) => (
                              <tr key={idx} className="border-t border-border/70 hover:bg-bg/50">
                                <td className="px-2 py-1.5 text-green">{level.price.toFixed(2)}</td>
                                <td className="px-2 py-1.5 text-right text-text-muted">{level.quantity.toFixed(4)}</td>
                                <td className="px-2 py-1.5 text-right text-text">{level.total.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-red mb-2">ASK</div>
                        <table className="w-full text-xs">
                          <thead className="text-text-muted bg-bg/50">
                            <tr>
                              <th className="px-2 py-1 text-left">Price</th>
                              <th className="px-2 py-1 text-right">Size</th>
                              <th className="px-2 py-1 text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {depthData.asks.length === 0 ? (
                              <tr><td colSpan={3} className="px-2 py-4 text-center text-text-muted">No ask data</td></tr>
                            ) : depthData.asks.map((level, idx) => (
                              <tr key={idx} className="border-t border-border/70 hover:bg-bg/50">
                                <td className="px-2 py-1.5 text-red">{level.price.toFixed(2)}</td>
                                <td className="px-2 py-1.5 text-right text-text-muted">{level.quantity.toFixed(4)}</td>
                                <td className="px-2 py-1.5 text-right text-text">{level.total.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <table className="w-full text-sm">
                      <thead className="text-xs text-text-muted bg-bg/50">
                        <tr>
                          <th className="px-3 py-2 text-left">Time</th>
                          <th className="px-3 py-2 text-left">Side</th>
                          <th className="px-3 py-2 text-right">Price</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tradesData.length === 0 ? (
                          <tr><td colSpan={4} className="px-3 py-6 text-center text-text-muted">No trades</td></tr>
                        ) : tradesData.map((trade) => (
                          <tr key={trade.id} className="border-t border-border/70">
                            <td className="px-3 py-2 text-xs">{new Date(trade.time).toLocaleTimeString()}</td>
                            <td className={`px-3 py-2 capitalize ${trade.side === 'buy' ? 'text-green' : 'text-red'}`}>{trade.side}</td>
                            <td className="px-3 py-2 text-right">{trade.price.toFixed(2)}</td>
                            <td className="px-3 py-2 text-right text-text-muted">{trade.qty.toFixed(4)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </Panel>

              <Panel
                title="Positions & Orders"
                right={(
                  <div className="inline-flex rounded-md border border-border overflow-hidden text-xs">
                    <button
                      onClick={() => setActiveTable('positions')}
                      className={`px-2.5 py-1 ${activeTable === 'positions' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted'}`}
                    >
                      Positions
                    </button>
                    <button
                      onClick={() => setActiveTable('orders')}
                      className={`px-2.5 py-1 ${activeTable === 'orders' ? 'bg-accent/12 text-accent' : 'bg-bg text-text-muted'}`}
                    >
                      Orders
                    </button>
                  </div>
                )}
              >
                <div className="overflow-x-auto max-h-[300px]">
                  {activeTable === 'positions' ? (
                    <table className="w-full text-sm">
                      <thead className="text-xs text-text-muted bg-bg/50">
                        <tr>
                          <th className="px-3 py-2 text-left">Symbol</th>
                          <th className="px-3 py-2 text-left">Side</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Entry</th>
                          <th className="px-3 py-2 text-right">Mark</th>
                          <th className="px-3 py-2 text-right">PnL</th>
                        </tr>
                      </thead>
                      <tbody>
                        {positions.length === 0 ? (
                          <tr><td colSpan={6} className="px-3 py-6 text-center text-text-muted">No open positions</td></tr>
                        ) : positions.map((p, idx) => (
                          <tr key={`${p.contract.symbol || 'pos'}-${idx}`} className="border-t border-border/70">
                            <td className="px-3 py-2">{p.contract.symbol || '-'}</td>
                            <td className="px-3 py-2 capitalize">{p.side}</td>
                            <td className="px-3 py-2 text-right">{p.qty.toFixed(4)}</td>
                            <td className="px-3 py-2 text-right">{p.avgEntryPrice.toFixed(2)}</td>
                            <td className="px-3 py-2 text-right">{p.currentPrice.toFixed(2)}</td>
                            <td className={`px-3 py-2 text-right ${p.unrealizedPnL >= 0 ? 'text-green' : 'text-red'}`}>{formatMoney(p.unrealizedPnL)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <table className="w-full text-sm">
                      <thead className="text-xs text-text-muted bg-bg/50">
                        <tr>
                          <th className="px-3 py-2 text-left">Symbol</th>
                          <th className="px-3 py-2 text-left">Side</th>
                          <th className="px-3 py-2 text-left">Type</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Price</th>
                          <th className="px-3 py-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.length === 0 ? (
                          <tr><td colSpan={6} className="px-3 py-6 text-center text-text-muted">No open orders</td></tr>
                        ) : orders.map((o) => (
                          <tr key={o.id} className="border-t border-border/70">
                            <td className="px-3 py-2">{o.contract?.symbol || '-'}</td>
                            <td className="px-3 py-2 capitalize">{o.side || '-'}</td>
                            <td className="px-3 py-2 uppercase">{o.type || '-'}</td>
                            <td className="px-3 py-2 text-right">{typeof o.qty === 'number' ? o.qty.toFixed(4) : '-'}</td>
                            <td className="px-3 py-2 text-right">{typeof o.price === 'number' ? o.price.toFixed(2) : '-'}</td>
                            <td className="px-3 py-2">{o.status || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </Panel>
            </div>

            <div className="space-y-3">
              <Panel title="Account Snapshot">
                <div className="grid grid-cols-2 gap-2">
                  <StatTile label="Equity" value={formatMoney(stats.equity)} />
                  <StatTile label="Cash" value={formatMoney(stats.cash)} />
                  <StatTile label="uPnL" value={formatMoney(stats.unrealized)} accent={stats.unrealized >= 0 ? 'up' : 'down'} />
                  <StatTile label="rPnL" value={formatMoney(stats.realized)} accent={stats.realized >= 0 ? 'up' : 'down'} />
                  <StatTile label="Positions" value={String(stats.positions)} />
                  <StatTile label="Orders" value={String(stats.openOrders)} />
                </div>
              </Panel>

              <Panel title="Risk Monitor">
                <div className="space-y-3 text-xs">
                  <div>
                    <div className="flex items-center justify-between text-text-muted mb-1">
                      <span>Margin utilization</span>
                      <span>{stats.riskUse.toFixed(1)}%</span>
                    </div>
                    <div className="h-2 rounded bg-bg border border-border overflow-hidden">
                      <div className={`h-full ${stats.riskUse > 70 ? 'bg-red' : stats.riskUse > 45 ? 'bg-yellow-500' : 'bg-green'}`} style={{ width: `${Math.min(100, stats.riskUse)}%` }} />
                    </div>
                  </div>

                  <div className="rounded-md border border-border bg-bg p-2">
                    <div className="text-text-muted">Active leverage</div>
                    <div className="text-text mt-0.5">{leverage}x (ticket default)</div>
                  </div>

                  <div className="rounded-md border border-border bg-bg p-2">
                    <div className="text-text-muted">Execution path</div>
                    <div className="text-text mt-0.5">Order intent -&gt; Chat plan -&gt; Confirm -&gt; Push</div>
                  </div>
                </div>
              </Panel>

              <Panel title="Need Advanced Setup?">
                <p className="text-xs text-text-muted">Exchange config, credentials and strategy constraints remain in Trading Settings.</p>
                <Link to="/trading" className="inline-flex mt-2 px-3 py-1.5 rounded-md border border-border text-xs text-text-muted hover:text-text hover:border-accent/50">
                  Open Trading Settings
                </Link>
              </Panel>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

function Panel({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-bg-secondary/40 overflow-hidden">
      <div className="px-3 py-2.5 border-b border-border flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-text">{title}</h3>
        {right}
      </div>
      <div className="p-3">{children}</div>
    </section>
  )
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-border bg-bg/70 p-2">
      <div className="text-[10px] text-text-muted uppercase tracking-wide">{label}</div>
      <div className="text-sm text-text mt-0.5">{value}</div>
    </div>
  )
}

function StatTile({ label, value, accent = 'neutral' }: { label: string; value: string; accent?: 'neutral' | 'up' | 'down' }) {
  return (
    <div className="rounded-md border border-border bg-bg p-2">
      <div className="text-[10px] uppercase tracking-wide text-text-muted">{label}</div>
      <div className={`text-sm font-semibold mt-0.5 ${accent === 'up' ? 'text-green' : accent === 'down' ? 'text-red' : 'text-text'}`}>{value}</div>
    </div>
  )
}

function formatMoney(value: number): string {
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(2)}`
}

function formatCompact(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`
  return value.toFixed(2)
}
