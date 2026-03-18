import { useState, useEffect, useCallback } from 'react'
import { Section, Field, inputClass } from '../components/form'
import { Toggle } from '../components/Toggle'
import { GuardsSection, CRYPTO_GUARD_TYPES, SECURITIES_GUARD_TYPES } from '../components/guards'
import { SDKSelector, PLATFORM_TYPE_OPTIONS } from '../components/SDKSelector'
import { ReconnectButton } from '../components/ReconnectButton'
import { useTradingConfig } from '../hooks/useTradingConfig'
import { PageHeader } from '../components/PageHeader'
import { api } from '../api'
import type { PlatformConfig, CcxtPlatformConfig, AlpacaPlatformConfig, AccountConfig, StrategyConfig } from '../api/types'

type DexExchange = 'hyperliquid' | 'aster' | 'lighter'

type DexCredentialDraft = {
  walletAddress: string
  privateKey: string
  signerAddress: string
  vaultAddress: string
  accountIndex: string
  apiKeyIndex: string
  apiUrl: string
}

const STRATEGY_DEFAULTS: StrategyConfig = {
  enabled: true,
  mode: 'assisted',
  profile: 'intraday',
  riskLevel: 'medium',
  maxConcurrentPositions: 3,
  maxPositionSizePct: 10,
  dailyLossLimitPct: 3,
  stopLossPct: 1.5,
  takeProfitPct: 4,
  preferredExchanges: ['binance', 'bybit', 'okx'],
  allowedSymbols: [],
  notes: '',
}

// ==================== Dialog state ====================

type DialogState =
  | { kind: 'edit'; accountId: string }
  | { kind: 'add' }
  | null

const DEX_EXCHANGES = new Set(['hyperliquid', 'aster', 'lighter'])

function isDexExchange(exchange: string): boolean {
  return DEX_EXCHANGES.has(exchange.trim().toLowerCase())
}

function getDexExchange(value: string): DexExchange | null {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'hyperliquid' || normalized === 'aster' || normalized === 'lighter') return normalized
  return null
}

function createEmptyDexDraft(): DexCredentialDraft {
  return {
    walletAddress: '',
    privateKey: '',
    signerAddress: '',
    vaultAddress: '',
    accountIndex: '0',
    apiKeyIndex: '0',
    apiUrl: '',
  }
}

function buildDexAccountConfig(exchange: DexExchange, draft: DexCredentialDraft): Partial<AccountConfig> {
  const account: Partial<AccountConfig> = {
    ...(draft.walletAddress && { walletAddress: draft.walletAddress }),
    ...(draft.privateKey && { privateKey: draft.privateKey }),
    ...(draft.apiUrl && { apiUrl: draft.apiUrl }),
  }

  if (exchange === 'hyperliquid') {
    if (draft.vaultAddress) account.vaultAddress = draft.vaultAddress
    return account
  }

  if (exchange === 'aster') {
    if (draft.signerAddress) account.signerAddress = draft.signerAddress
    return account
  }

  if (draft.accountIndex.trim() !== '') account.accountIndex = Number(draft.accountIndex)
  if (draft.apiKeyIndex.trim() !== '') account.apiKeyIndex = Number(draft.apiKeyIndex)
  return account
}

// ==================== Page ====================

export function TradingPage() {
  const tc = useTradingConfig()
  const [dialog, setDialog] = useState<DialogState>(null)
  const [strategy, setStrategy] = useState<StrategyConfig>(STRATEGY_DEFAULTS)
  const [strategyLoading, setStrategyLoading] = useState(true)
  const [strategySaving, setStrategySaving] = useState(false)
  const [strategyMsg, setStrategyMsg] = useState<string | null>(null)
  const [exchangePresets, setExchangePresets] = useState<string[]>([])
  const [cexPresets, setCexPresets] = useState<string[]>([])
  const [dexPresets, setDexPresets] = useState<string[]>([])

  useEffect(() => {
    let canceled = false
    api.config.load()
      .then((cfg) => {
        if (canceled) return
        setStrategy(normalizeStrategy(cfg.strategy))
      })
      .catch(() => {
        if (canceled) return
        setStrategy(STRATEGY_DEFAULTS)
      })
      .finally(() => {
        if (!canceled) setStrategyLoading(false)
      })
    return () => { canceled = true }
  }, [])

  useEffect(() => {
    let canceled = false
    api.trading.loadExchangePresets()
      .then((values) => {
        if (canceled) return
        setExchangePresets(values.exchanges)
        setCexPresets(values.cex)
        setDexPresets(values.dex)
      })
      .catch(() => {
        if (canceled) return
        setExchangePresets([])
        setCexPresets([])
        setDexPresets([])
      })
    return () => { canceled = true }
  }, [])

  // Close dialog if the selected account was deleted
  useEffect(() => {
    if (dialog?.kind === 'edit') {
      if (!tc.accounts.some((a) => a.id === dialog.accountId)) setDialog(null)
    }
  }, [tc.accounts, dialog])

  if (tc.loading) return <PageShell subtitle="Loading..." />
  if (tc.error) {
    return (
      <PageShell subtitle="Failed to load trading configuration.">
        <p className="text-[13px] text-red">{tc.error}</p>
        <button onClick={tc.refresh} className="mt-2 px-3 py-1.5 text-[13px] font-medium rounded-md border border-border hover:bg-bg-tertiary transition-colors">
          Retry
        </button>
      </PageShell>
    )
  }

  const getPlatform = (platformId: string) => tc.platforms.find((p) => p.id === platformId)

  const saveStrategy = async (next: StrategyConfig) => {
    setStrategySaving(true)
    setStrategyMsg(null)
    try {
      await api.config.updateSection('strategy', next)
      setStrategy(next)
      setStrategyMsg('Strategy saved')
      setTimeout(() => setStrategyMsg(null), 2000)
    } catch (err) {
      setStrategyMsg(err instanceof Error ? err.message : 'Failed to save strategy')
    } finally {
      setStrategySaving(false)
    }
  }

  const deleteAccountWithPlatform = async (accountId: string) => {
    const account = tc.accounts.find((a) => a.id === accountId)
    if (!account) return
    const platformId = account.platformId
    await tc.deleteAccount(accountId)
    const remaining = tc.accounts.filter((a) => a.id !== accountId && a.platformId === platformId)
    if (remaining.length === 0) {
      try { await tc.deletePlatform(platformId) } catch { /* best effort */ }
    }
    setDialog(null)
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <PageHeader title="Trading" description="Configure your trading accounts." />

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-5">
        <div className="max-w-[720px] space-y-4">
          <StrategySection
            strategy={strategy}
            loading={strategyLoading}
            saving={strategySaving}
            message={strategyMsg}
            onSave={saveStrategy}
          />

          <AccountsTable
            accounts={tc.accounts}
            platforms={tc.platforms}
            dexPresets={dexPresets}
            onSelect={(id) => setDialog({ kind: 'edit', accountId: id })}
          />

          <button
            onClick={() => setDialog({ kind: 'add' })}
            className="text-[12px] text-text-muted hover:text-text transition-colors"
          >
            + Add Account
          </button>
        </div>
      </div>

      {/* Create Wizard */}
      {dialog?.kind === 'add' && (
        <CreateWizard
          existingAccountIds={tc.accounts.map((a) => a.id)}
          exchangePresets={exchangePresets}
          cexPresets={cexPresets}
          dexPresets={dexPresets}
          onSave={async (platform, account) => {
            await tc.savePlatform(platform)
            await tc.saveAccount(account)
            setDialog(null)
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {/* Edit Dialog */}
      {dialog?.kind === 'edit' && (() => {
        const account = tc.accounts.find((a) => a.id === dialog.accountId)
        const platform = account ? getPlatform(account.platformId) : undefined
        if (!account || !platform) return null
        return (
          <EditDialog
            account={account}
            platform={platform}
            exchangePresets={exchangePresets}
            cexPresets={cexPresets}
            dexPresets={dexPresets}
            onSaveAccount={tc.saveAccount}
            onSavePlatform={tc.savePlatform}
            onDelete={() => deleteAccountWithPlatform(account.id)}
            onClose={() => setDialog(null)}
          />
        )
      })()}
    </div>
  )
}

function normalizeStrategy(input: unknown): StrategyConfig {
  if (!input || typeof input !== 'object') return STRATEGY_DEFAULTS
  const raw = input as Partial<StrategyConfig>

  return {
    enabled: raw.enabled ?? STRATEGY_DEFAULTS.enabled,
    mode: raw.mode ?? STRATEGY_DEFAULTS.mode,
    profile: raw.profile ?? STRATEGY_DEFAULTS.profile,
    riskLevel: raw.riskLevel ?? STRATEGY_DEFAULTS.riskLevel,
    maxConcurrentPositions: raw.maxConcurrentPositions ?? STRATEGY_DEFAULTS.maxConcurrentPositions,
    maxPositionSizePct: raw.maxPositionSizePct ?? STRATEGY_DEFAULTS.maxPositionSizePct,
    dailyLossLimitPct: raw.dailyLossLimitPct ?? STRATEGY_DEFAULTS.dailyLossLimitPct,
    stopLossPct: raw.stopLossPct ?? STRATEGY_DEFAULTS.stopLossPct,
    takeProfitPct: raw.takeProfitPct ?? STRATEGY_DEFAULTS.takeProfitPct,
    preferredExchanges: Array.isArray(raw.preferredExchanges)
      ? raw.preferredExchanges.filter((v): v is string => typeof v === 'string')
      : STRATEGY_DEFAULTS.preferredExchanges,
    allowedSymbols: Array.isArray(raw.allowedSymbols)
      ? raw.allowedSymbols.filter((v): v is string => typeof v === 'string')
      : STRATEGY_DEFAULTS.allowedSymbols,
    notes: typeof raw.notes === 'string' ? raw.notes : STRATEGY_DEFAULTS.notes,
  }
}

// ==================== Page Shell ====================

function PageShell({ subtitle, children }: { subtitle: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <PageHeader title="Trading" description={subtitle} />
      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-5">{children}</div>
    </div>
  )
}

// ==================== Dialog ====================

function Dialog({ onClose, width, children }: {
  onClose: () => void
  width?: string
  children: React.ReactNode
}) {
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
  }, [onClose])

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      {/* Content */}
      <div className={`relative ${width || 'w-[480px]'} max-w-[95vw] max-h-[85vh] bg-bg rounded-xl border border-border shadow-2xl flex flex-col overflow-hidden`}>
        {children}
      </div>
    </div>
  )
}

// ==================== Accounts Table ====================

function AccountsTable({ accounts, platforms, dexPresets, onSelect }: {
  accounts: AccountConfig[]
  platforms: PlatformConfig[]
  dexPresets: string[]
  onSelect: (id: string) => void
}) {
  const getPlatform = (platformId: string) => platforms.find((p) => p.id === platformId)
  const dexSet = new Set(dexPresets.map((x) => x.trim().toLowerCase()))

  const getConnectionLabel = (account: AccountConfig) => {
    const p = getPlatform(account.platformId)
    if (!p) return '—'
    if (p.type === 'ccxt') {
      const parts = [p.exchange]
      if (p.defaultMarketType === 'swap') parts.push('swap')
      else parts.push('spot')
      return parts.join(' \u00b7 ')
    }
    return p.paper ? 'paper' : 'live'
  }

  if (accounts.length === 0) {
    return (
      <div className="rounded-lg border border-border p-8 text-center">
        <p className="text-[13px] text-text-muted">No accounts configured.</p>
        <p className="text-[11px] text-text-muted/60 mt-1">Click "+ Add Account" to connect your first trading account.</p>
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-border overflow-hidden">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="bg-bg-secondary/50 text-text-muted text-[11px] uppercase tracking-wider">
            <th className="text-left pl-4 pr-2 py-2.5 font-medium w-[40px]"></th>
            <th className="text-left px-3 py-2.5 font-medium">Account</th>
            <th className="text-left px-3 py-2.5 font-medium">Connection</th>
            <th className="text-left px-3 py-2.5 font-medium">Guards</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {accounts.map((account) => {
            const p = getPlatform(account.platformId)
            const badge = (() => {
              if (p?.type === 'ccxt') {
                const exchange = p.exchange.trim().toLowerCase()
                const isDex = dexSet.has(exchange) || isDexExchange(exchange)
                return isDex
                  ? { text: 'DEX', color: 'text-[#0f766e] bg-[#ccfbf1] border border-[#5eead4]' }
                  : { text: 'CEX', color: 'text-[#1d4ed8] bg-[#dbeafe] border border-[#93c5fd]' }
              }
              return { text: 'AL', color: 'text-green bg-green/10' }
            })()

            return (
              <tr
                key={account.id}
                onClick={() => onSelect(account.id)}
                className="cursor-pointer transition-colors hover:bg-bg-tertiary/30"
              >
                <td className="pl-4 pr-2 py-2.5">
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${badge.color}`}>
                    {badge.text}
                  </span>
                </td>
                <td className="px-3 py-2.5 font-medium text-text">{account.id}</td>
                <td className="px-3 py-2.5 text-text-muted">{getConnectionLabel(account)}</td>
                <td className="px-3 py-2.5 text-text-muted">
                  {account.guards.length > 0 ? account.guards.length : '—'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function StrategySection({
  strategy,
  loading,
  saving,
  message,
  onSave,
}: {
  strategy: StrategyConfig
  loading: boolean
  saving: boolean
  message: string | null
  onSave: (strategy: StrategyConfig) => Promise<void>
}) {
  const [draft, setDraft] = useState<StrategyConfig>(strategy)

  useEffect(() => {
    setDraft(strategy)
  }, [strategy])

  const dirty = JSON.stringify(draft) !== JSON.stringify(strategy)

  if (loading) {
    return (
      <div className="rounded-lg border border-border p-4">
        <p className="text-[12px] text-text-muted">Loading strategy settings...</p>
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-border p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-semibold text-text">Strategy</h3>
          <p className="text-[12px] text-text-muted mt-0.5">Control trading behavior and risk profile.</p>
        </div>
        <label className="flex items-center gap-2.5 cursor-pointer">
          <Toggle checked={draft.enabled} onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))} />
          <span className="text-[12px] text-text">Enabled</span>
        </label>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Field label="Mode">
          <select className={inputClass} value={draft.mode} onChange={(e) => setDraft((d) => ({ ...d, mode: e.target.value as StrategyConfig['mode'] }))}>
            <option value="manual">Manual</option>
            <option value="assisted">Assisted</option>
            <option value="autonomous">Autonomous</option>
          </select>
        </Field>
        <Field label="Profile">
          <select className={inputClass} value={draft.profile} onChange={(e) => setDraft((d) => ({ ...d, profile: e.target.value as StrategyConfig['profile'] }))}>
            <option value="scalping">Scalping</option>
            <option value="intraday">Intraday</option>
            <option value="swing">Swing</option>
            <option value="position">Position</option>
          </select>
        </Field>
        <Field label="Risk Level">
          <select className={inputClass} value={draft.riskLevel} onChange={(e) => setDraft((d) => ({ ...d, riskLevel: e.target.value as StrategyConfig['riskLevel'] }))}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </Field>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Field label="Max Concurrent Positions">
          <input className={inputClass} type="number" min={1} max={20} value={draft.maxConcurrentPositions} onChange={(e) => setDraft((d) => ({ ...d, maxConcurrentPositions: Number(e.target.value || 1) }))} />
        </Field>
        <Field label="Max Position Size (%)">
          <input className={inputClass} type="number" step="0.1" min={0.1} max={100} value={draft.maxPositionSizePct} onChange={(e) => setDraft((d) => ({ ...d, maxPositionSizePct: Number(e.target.value || 0) }))} />
        </Field>
        <Field label="Daily Loss Limit (%)">
          <input className={inputClass} type="number" step="0.1" min={0.1} max={100} value={draft.dailyLossLimitPct} onChange={(e) => setDraft((d) => ({ ...d, dailyLossLimitPct: Number(e.target.value || 0) }))} />
        </Field>
        <Field label="Stop Loss (%)">
          <input className={inputClass} type="number" step="0.1" min={0.1} max={100} value={draft.stopLossPct} onChange={(e) => setDraft((d) => ({ ...d, stopLossPct: Number(e.target.value || 0) }))} />
        </Field>
        <Field label="Take Profit (%)">
          <input className={inputClass} type="number" step="0.1" min={0} max={100} value={draft.takeProfitPct} onChange={(e) => setDraft((d) => ({ ...d, takeProfitPct: Number(e.target.value || 0) }))} />
        </Field>
      </div>

      <Field label="Preferred Exchanges (comma separated)">
        <input
          className={inputClass}
          value={draft.preferredExchanges.join(', ')}
          onChange={(e) => setDraft((d) => ({
            ...d,
            preferredExchanges: e.target.value.split(',').map((v) => v.trim()).filter(Boolean),
          }))}
          placeholder="binance, bybit, okx"
        />
      </Field>

      <Field label="Allowed Symbols (comma separated)">
        <input
          className={inputClass}
          value={draft.allowedSymbols.join(', ')}
          onChange={(e) => setDraft((d) => ({
            ...d,
            allowedSymbols: e.target.value.split(',').map((v) => v.trim().toUpperCase()).filter(Boolean),
          }))}
          placeholder="BTC/USDT, ETH/USDT"
        />
      </Field>

      <Field label="Notes">
        <textarea
          className={inputClass}
          rows={3}
          value={draft.notes}
          onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
          placeholder="Optional strategy notes for Maya."
        />
      </Field>

      <div className="flex items-center gap-3">
        <button
          onClick={() => onSave(draft)}
          disabled={!dirty || saving}
          className="px-4 py-1.5 text-[13px] font-medium rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-50 transition-colors"
        >
          {saving ? 'Saving...' : 'Save Strategy'}
        </button>
        {message && <span className="text-[12px] text-text-muted">{message}</span>}
      </div>
    </div>
  )
}

// ==================== Create Wizard ====================

function CreateWizard({ existingAccountIds, exchangePresets, cexPresets, dexPresets, onSave, onClose }: {
  existingAccountIds: string[]
  exchangePresets: string[]
  cexPresets: string[]
  dexPresets: string[]
  onSave: (platform: PlatformConfig, account: AccountConfig) => Promise<void>
  onClose: () => void
}) {
  const [step, setStep] = useState(1)
  const [type, setType] = useState<'ccxt' | 'alpaca' | null>(null)

  // Step 2 fields
  const [id, setId] = useState('')
  const [exchange, setExchange] = useState('binance')
  const [marketType, setMarketType] = useState<'swap' | 'spot'>('swap')
  const [sandbox, setSandbox] = useState(false)
  const [demoTrading, setDemoTrading] = useState(false)
  const [paper, setPaper] = useState(true)

  // Step 3 fields
  const [apiKey, setApiKey] = useState('')
  const [apiSecret, setApiSecret] = useState('')
  const [password, setPassword] = useState('')
  const [dexDraft, setDexDraft] = useState<DexCredentialDraft>(createEmptyDexDraft())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const dexExchange = type === 'ccxt' ? getDexExchange(exchange) : null

  const defaultId = type === 'ccxt' ? `${exchange}-main` : 'alpaca-paper'
  const finalId = id.trim() || defaultId

  const handleSelectType = (t: string) => {
    setType(t as 'ccxt' | 'alpaca')
    setStep(2)
  }

  const handleNext = () => {
    if (existingAccountIds.includes(finalId)) {
      setError(`Account "${finalId}" already exists`)
      return
    }
    setError('')
    setStep(3)
  }

  const handleCreate = async () => {
    setSaving(true); setError('')
    try {
      const platformId = `${finalId}-platform`
      const platform: PlatformConfig = type === 'ccxt'
        ? { id: platformId, type: 'ccxt', exchange, sandbox, demoTrading, defaultMarketType: marketType }
        : { id: platformId, type: 'alpaca', paper }
      const account: AccountConfig = {
        id: finalId, platformId,
        ...(!dexExchange && apiKey && { apiKey }),
        ...(!dexExchange && apiSecret && { apiSecret }),
        ...(!dexExchange && password && type === 'ccxt' && { password }),
        ...(dexExchange ? buildDexAccountConfig(dexExchange, dexDraft) : {}),
        guards: [],
      }
      await onSave(platform, account)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create account')
      setSaving(false)
    }
  }

  return (
    <Dialog onClose={onClose}>
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-border">
        <h3 className="text-[14px] font-semibold text-text">New Account</h3>
        <span className="text-[11px] text-text-muted">Step {step}/3</span>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-5">
        {step === 1 && (
          <div className="space-y-4">
            <p className="text-[13px] text-text-muted">Choose your platform</p>
            <SDKSelector options={PLATFORM_TYPE_OPTIONS} selected="" onSelect={handleSelectType} />
          </div>
        )}

        {step === 2 && type === 'ccxt' && (
          <div className="space-y-3">
            <p className="text-[13px] text-text-muted mb-4">Configure your connection</p>
            <Field label="Account ID">
              <input className={inputClass} value={id} onChange={(e) => setId(e.target.value.trim())} placeholder={defaultId} />
            </Field>
            <Field label="Exchange">
              <ExchangeInput
                presets={exchangePresets}
                cexPresets={cexPresets}
                dexPresets={dexPresets}
                value={exchange}
                onChange={setExchange}
              />
            </Field>
            <Field label="Market Type">
              <select className={inputClass} value={marketType} onChange={(e) => setMarketType(e.target.value as 'swap' | 'spot')}>
                <option value="swap">Perpetual Swap</option>
                <option value="spot">Spot</option>
              </select>
            </Field>
            {!isDexExchange(exchange) ? (
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <Toggle checked={sandbox} onChange={setSandbox} />
                  <span className="text-[13px] text-text">Sandbox Mode</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <Toggle checked={demoTrading} onChange={setDemoTrading} />
                  <span className="text-[13px] text-text">Demo Trading</span>
                </label>
              </div>
            ) : (
              <p className="text-[11px] text-text-muted/70">DEX adapters use native connectivity. Sandbox/demo toggles are ignored except Hyperliquid testnet.</p>
            )}
            {error && <p className="text-[12px] text-red">{error}</p>}
          </div>
        )}

        {step === 2 && type === 'alpaca' && (
          <div className="space-y-3">
            <p className="text-[13px] text-text-muted mb-4">Configure your connection</p>
            <Field label="Account ID">
              <input className={inputClass} value={id} onChange={(e) => setId(e.target.value.trim())} placeholder={defaultId} />
            </Field>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <Toggle checked={paper} onChange={setPaper} />
              <span className="text-[13px] text-text">Paper Trading</span>
            </label>
            <p className="text-[11px] text-text-muted/60">When enabled, orders are routed to Alpaca's paper trading environment.</p>
            {error && <p className="text-[12px] text-red">{error}</p>}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <p className="text-[13px] text-text-muted mb-4">{dexExchange ? 'Wallet Credentials' : 'API Credentials'}</p>
            {dexExchange ? (
              <DexCredentialFields exchange={dexExchange} draft={dexDraft} onChange={setDexDraft} />
            ) : (
              <>
                <Field label="API Key">
                  <input className={inputClass} type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Optional — can be added later" />
                </Field>
                <Field label={type === 'alpaca' ? 'Secret Key' : 'API Secret'}>
                  <input className={inputClass} type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} placeholder="Optional — can be added later" />
                </Field>
                {type === 'ccxt' && (
                  <Field label="Password">
                    <input className={inputClass} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Required by some exchanges (e.g. OKX)" />
                  </Field>
                )}
              </>
            )}
            {error && <p className="text-[12px] text-red">{error}</p>}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="shrink-0 flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
        {step === 1 && (
          <button onClick={onClose} className="px-3 py-1.5 text-[13px] font-medium rounded-md border border-border hover:bg-bg-tertiary transition-colors">
            Cancel
          </button>
        )}
        {step > 1 && (
          <button onClick={() => { setStep(step - 1); setError('') }} className="px-3 py-1.5 text-[13px] font-medium rounded-md border border-border hover:bg-bg-tertiary transition-colors">
            Back
          </button>
        )}
        {step === 2 && (
          <button onClick={handleNext} className="px-4 py-1.5 text-[13px] font-medium rounded-md bg-accent text-white hover:bg-accent/90 transition-colors">
            Next
          </button>
        )}
        {step === 3 && (
          <button onClick={handleCreate} disabled={saving} className="px-4 py-1.5 text-[13px] font-medium rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-50 transition-colors">
            {saving ? 'Creating...' : 'Create'}
          </button>
        )}
      </div>
    </Dialog>
  )
}

// ==================== Edit Dialog ====================

function EditDialog({ account, platform, exchangePresets, cexPresets, dexPresets, onSaveAccount, onSavePlatform, onDelete, onClose }: {
  account: AccountConfig
  platform: PlatformConfig
  exchangePresets: string[]
  cexPresets: string[]
  dexPresets: string[]
  onSaveAccount: (a: AccountConfig) => Promise<void>
  onSavePlatform: (p: PlatformConfig) => Promise<void>
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  const [accountDraft, setAccountDraft] = useState(account)
  const [platformDraft, setPlatformDraft] = useState(platform)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [guardsOpen, setGuardsOpen] = useState(false)

  useEffect(() => { setAccountDraft(account) }, [account])
  useEffect(() => { setPlatformDraft(platform) }, [platform])

  const dirty =
    JSON.stringify(accountDraft) !== JSON.stringify(account) ||
    JSON.stringify(platformDraft) !== JSON.stringify(platform)

  const patchAccount = (field: keyof AccountConfig, value: unknown) => {
    setAccountDraft((d) => ({ ...d, [field]: value }))
  }

  const patchPlatform = (field: string, value: unknown) => {
    setPlatformDraft((d) => ({ ...d, [field]: value }) as PlatformConfig)
  }

  const handleSave = async () => {
    setSaving(true); setMsg('')
    try {
      if (JSON.stringify(platformDraft) !== JSON.stringify(platform)) {
        await onSavePlatform(platformDraft)
      }
      if (JSON.stringify(accountDraft) !== JSON.stringify(account)) {
        await onSaveAccount(accountDraft)
      }
      setMsg('Saved')
      setTimeout(() => setMsg(''), 2000)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const guardTypes = platform.type === 'ccxt' ? CRYPTO_GUARD_TYPES : SECURITIES_GUARD_TYPES
  const dexExchange = platformDraft.type === 'ccxt' ? getDexExchange(platformDraft.exchange) : null

  return (
    <Dialog onClose={onClose} width="w-[520px]">
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-border">
        <h3 className="text-[14px] font-semibold text-text truncate">{account.id}</h3>
        <button onClick={onClose} className="text-text-muted hover:text-text p-1 transition-colors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
        {/* Connection */}
        <Section title="Connection">
          <div className="mb-3">
            <span className="text-[12px] text-text-muted">Type</span>
            <span className="ml-2 text-[12px] font-medium text-text">
              {platform.type === 'ccxt' ? 'CCXT' : 'Alpaca'}
            </span>
          </div>
          {platformDraft.type === 'ccxt' ? (
            <CcxtConnectionFields
              draft={platformDraft}
              presets={exchangePresets}
              cexPresets={cexPresets}
              dexPresets={dexPresets}
              onPatch={patchPlatform}
            />
          ) : (
            <AlpacaConnectionFields draft={platformDraft} onPatch={patchPlatform} />
          )}
        </Section>

        {/* Credentials */}
        <Section title="Credentials">
          {dexExchange ? (
            <DexAccountCredentialsSection accountDraft={accountDraft} exchange={dexExchange} onPatch={patchAccount} />
          ) : (
            <>
              <Field label="API Key">
                <input className={inputClass} type="password" value={accountDraft.apiKey || ''} onChange={(e) => patchAccount('apiKey', e.target.value)} placeholder="Not configured" />
              </Field>
              <Field label={platform.type === 'alpaca' ? 'Secret Key' : 'API Secret'}>
                <input className={inputClass} type="password" value={accountDraft.apiSecret || ''} onChange={(e) => patchAccount('apiSecret', e.target.value)} placeholder="Not configured" />
              </Field>
              {platform.type === 'ccxt' && (
                <Field label="Password (optional)">
                  <input className={inputClass} type="password" value={accountDraft.password || ''} onChange={(e) => patchAccount('password', e.target.value)} placeholder="Required by some exchanges (e.g. OKX)" />
                </Field>
              )}
            </>
          )}
        </Section>

        {/* Guards */}
        <div>
          <button
            onClick={() => setGuardsOpen(!guardsOpen)}
            className="flex items-center gap-1.5 text-[13px] font-semibold text-text-muted uppercase tracking-wide"
          >
            <svg
              width="12" height="12" viewBox="0 0 24 24"
              fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className={`transition-transform duration-150 ${guardsOpen ? 'rotate-90' : ''}`}
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
            Guards ({accountDraft.guards.length})
          </button>
          {guardsOpen && (
            <div className="mt-3">
              <GuardsSection
                guards={accountDraft.guards}
                guardTypes={guardTypes}
                description="Guards validate operations before execution. Order matters."
                onChange={(guards) => patchAccount('guards', guards)}
                onChangeImmediate={(guards) => patchAccount('guards', guards)}
              />
            </div>
          )}
        </div>

        {/* Delete */}
        <div className="border-t border-border pt-3">
          <DeleteButton label="Delete Account" onConfirm={onDelete} />
        </div>
      </div>

      {/* Footer */}
      <div className="shrink-0 flex items-center gap-3 px-5 py-4 border-t border-border">
        {dirty && (
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-1.5 text-[13px] font-medium rounded-md bg-accent text-white hover:bg-accent/90 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        )}
        {msg && <span className="text-[12px] text-text-muted">{msg}</span>}
        <div className="flex-1" />
        <ReconnectButton accountId={account.id} />
      </div>
    </Dialog>
  )
}

// ==================== Connection Fields ====================

function CcxtConnectionFields({ draft, presets, cexPresets, dexPresets, onPatch }: {
  draft: CcxtPlatformConfig
  presets: string[]
  cexPresets: string[]
  dexPresets: string[]
  onPatch: (field: string, value: unknown) => void
}) {
  return (
    <>
      <Field label="Exchange">
        <ExchangeInput
          presets={presets}
          cexPresets={cexPresets}
          dexPresets={dexPresets}
          value={draft.exchange}
          onChange={(value) => onPatch('exchange', value)}
        />
      </Field>
      <Field label="Market Type">
        <select className={inputClass} value={draft.defaultMarketType} onChange={(e) => onPatch('defaultMarketType', e.target.value)}>
          <option value="swap">Perpetual Swap</option>
          <option value="spot">Spot</option>
        </select>
      </Field>
      {!isDexExchange(draft.exchange) ? (
        <div className="space-y-2">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <Toggle checked={draft.sandbox} onChange={(v) => onPatch('sandbox', v)} />
            <span className="text-[13px] text-text">Sandbox Mode</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <Toggle checked={draft.demoTrading} onChange={(v) => onPatch('demoTrading', v)} />
            <span className="text-[13px] text-text">Demo Trading</span>
          </label>
        </div>
      ) : (
        <p className="text-[11px] text-text-muted/70">Native DEX adapters ignore generic CCXT auth fields. Configure wallet credentials below.</p>
      )}
    </>
  )
}

function DexCredentialFields({ exchange, draft, onChange }: {
  exchange: DexExchange
  draft: DexCredentialDraft
  onChange: React.Dispatch<React.SetStateAction<DexCredentialDraft>>
}) {
  const patch = (field: keyof DexCredentialDraft, value: string) => {
    onChange((current) => ({ ...current, [field]: value }))
  }

  return (
    <>
      {(exchange === 'hyperliquid' || exchange === 'aster' || exchange === 'lighter') && (
        <Field label={exchange === 'lighter' ? 'Wallet Address (optional)' : 'Wallet Address'}>
          <input className={inputClass} value={draft.walletAddress} onChange={(e) => patch('walletAddress', e.target.value)} placeholder="0x..." />
        </Field>
      )}
      {exchange === 'aster' && (
        <Field label="Signer Address">
          <input className={inputClass} value={draft.signerAddress} onChange={(e) => patch('signerAddress', e.target.value)} placeholder="Aster API wallet address" />
        </Field>
      )}
      {exchange === 'hyperliquid' && (
        <Field label="Vault Address (optional)">
          <input className={inputClass} value={draft.vaultAddress} onChange={(e) => patch('vaultAddress', e.target.value)} placeholder="Use when trading a vault/subaccount" />
        </Field>
      )}
      <Field label="Private Key">
        <input className={inputClass} type="password" value={draft.privateKey} onChange={(e) => patch('privateKey', e.target.value)} placeholder="0x..." />
      </Field>
      {exchange === 'lighter' && (
        <>
          <Field label="Account Index">
            <input className={inputClass} type="number" min={0} value={draft.accountIndex} onChange={(e) => patch('accountIndex', e.target.value)} placeholder="0" />
          </Field>
          <Field label="API Key Index">
            <input className={inputClass} type="number" min={0} value={draft.apiKeyIndex} onChange={(e) => patch('apiKeyIndex', e.target.value)} placeholder="0" />
          </Field>
        </>
      )}
      <Field label="API URL (optional)">
        <input className={inputClass} value={draft.apiUrl} onChange={(e) => patch('apiUrl', e.target.value)} placeholder="Override default endpoint" />
      </Field>
    </>
  )
}

function DexAccountCredentialsSection({ accountDraft, exchange, onPatch }: {
  accountDraft: AccountConfig
  exchange: DexExchange
  onPatch: (field: keyof AccountConfig, value: unknown) => void
}) {
  return (
    <>
      <Field label={exchange === 'lighter' ? 'Wallet Address (optional)' : 'Wallet Address'}>
        <input className={inputClass} value={accountDraft.walletAddress || ''} onChange={(e) => onPatch('walletAddress', e.target.value)} placeholder="0x..." />
      </Field>
      {exchange === 'aster' && (
        <Field label="Signer Address">
          <input className={inputClass} value={accountDraft.signerAddress || ''} onChange={(e) => onPatch('signerAddress', e.target.value)} placeholder="Aster API wallet address" />
        </Field>
      )}
      {exchange === 'hyperliquid' && (
        <Field label="Vault Address (optional)">
          <input className={inputClass} value={accountDraft.vaultAddress || ''} onChange={(e) => onPatch('vaultAddress', e.target.value)} placeholder="Use when trading a vault/subaccount" />
        </Field>
      )}
      <Field label="Private Key">
        <input className={inputClass} type="password" value={accountDraft.privateKey || ''} onChange={(e) => onPatch('privateKey', e.target.value)} placeholder="Not configured" />
      </Field>
      {exchange === 'lighter' && (
        <>
          <Field label="Account Index">
            <input className={inputClass} type="number" min={0} value={accountDraft.accountIndex ?? 0} onChange={(e) => onPatch('accountIndex', Number(e.target.value || 0))} />
          </Field>
          <Field label="API Key Index">
            <input className={inputClass} type="number" min={0} value={accountDraft.apiKeyIndex ?? 0} onChange={(e) => onPatch('apiKeyIndex', Number(e.target.value || 0))} />
          </Field>
        </>
      )}
      <Field label="API URL (optional)">
        <input className={inputClass} value={accountDraft.apiUrl || ''} onChange={(e) => onPatch('apiUrl', e.target.value)} placeholder="Default endpoint" />
      </Field>
    </>
  )
}

function ExchangeInput({
  presets,
  cexPresets,
  dexPresets,
  value,
  onChange,
}: {
  presets: string[]
  cexPresets: string[]
  dexPresets: string[]
  value: string
  onChange: (value: string) => void
}) {
  const normalized = value.trim().toLowerCase()
  const availableCex = cexPresets.length > 0 ? cexPresets : presets.filter((p) => !dexPresets.includes(p))
  const hasDex = dexPresets.length > 0
  const [tab, setTab] = useState<'cex' | 'dex'>(() =>
    hasDex && dexPresets.includes(normalized) ? 'dex' : 'cex',
  )

  useEffect(() => {
    if (hasDex && dexPresets.includes(normalized)) {
      setTab('dex')
      return
    }
    if (availableCex.includes(normalized)) {
      setTab('cex')
    }
  }, [normalized, hasDex, dexPresets, availableCex])

  const activePresets = tab === 'dex' ? dexPresets : availableCex

  return (
    <div className="space-y-2">
      {hasDex && (
        <div className="inline-flex rounded-md border border-border overflow-hidden text-[11px]">
          <button
            type="button"
            onClick={() => setTab('cex')}
            className={`px-2.5 py-1 transition-colors ${tab === 'cex' ? 'bg-accent text-white' : 'bg-bg-secondary text-text-muted hover:text-text'}`}
          >
            CEX
          </button>
          <button
            type="button"
            onClick={() => setTab('dex')}
            className={`px-2.5 py-1 transition-colors ${tab === 'dex' ? 'bg-accent text-white' : 'bg-bg-secondary text-text-muted hover:text-text'}`}
          >
            DEX
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {activePresets.map((exchange) => (
          <button
            key={`${tab}-${exchange}`}
            type="button"
            onClick={() => onChange(exchange)}
            className={`px-2 py-1 rounded-md border text-[11px] transition-colors ${normalized === exchange ? 'border-accent text-accent bg-accent/10' : 'border-border text-text-muted hover:text-text hover:border-text-muted/40'}`}
          >
            {exchange}
          </button>
        ))}
      </div>

      <input
        className={inputClass}
        list="exchange-presets"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
        placeholder={tab === 'dex' ? 'hyperliquid' : 'binance'}
      />
      <datalist id="exchange-presets">
        {presets.map((exchange) => (
          <option key={exchange} value={exchange} />
        ))}
      </datalist>
    </div>
  )
}

function AlpacaConnectionFields({ draft, onPatch }: {
  draft: AlpacaPlatformConfig
  onPatch: (field: string, value: unknown) => void
}) {
  return (
    <>
      <label className="flex items-center gap-2.5 cursor-pointer">
        <Toggle checked={draft.paper} onChange={(v) => onPatch('paper', v)} />
        <span className="text-[13px] text-text">Paper Trading</span>
      </label>
      <p className="text-[11px] text-text-muted/60 mt-1">When enabled, orders are routed to Alpaca's paper trading environment.</p>
    </>
  )
}

// ==================== Delete Button ====================

function DeleteButton({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false)

  if (confirming) {
    return (
      <div className="flex items-center gap-2">
        <button onClick={() => { onConfirm(); setConfirming(false) }} className="text-[11px] text-red hover:text-red/80 font-medium transition-colors">
          Confirm
        </button>
        <button onClick={() => setConfirming(false)} className="text-[11px] text-text-muted hover:text-text transition-colors">
          Cancel
        </button>
      </div>
    )
  }

  return (
    <button onClick={() => setConfirming(true)} className="text-[11px] text-text-muted hover:text-red transition-colors">
      {label}
    </button>
  )
}
