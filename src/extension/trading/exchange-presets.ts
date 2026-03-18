export const CEX_EXCHANGE_PRESETS = [
  'binance',
  'binanceusdm',
  'bybit',
  'okx',
  'bitget',
  'gateio',
  'kucoin',
  'mexc',
  'kraken',
  'coinbase',
] as const

// Based on NoFx exchange taxonomy: exchange_type + type('dex') includes these values.
export const DEX_EXCHANGE_PRESETS = [
  'hyperliquid',
  'aster',
  'lighter',
] as const

export const EXCHANGE_PRESETS = [...CEX_EXCHANGE_PRESETS, ...DEX_EXCHANGE_PRESETS] as const

export type ExchangePreset = (typeof EXCHANGE_PRESETS)[number]

export function normalizeExchange(value: string): string {
  return value.trim().toLowerCase()
}
