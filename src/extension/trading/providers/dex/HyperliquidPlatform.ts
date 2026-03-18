import type { IPlatform, PlatformCredentials } from '../../platform.js'
import { HyperliquidAccount } from './HyperliquidAccount.js'

export interface HyperliquidPlatformConfig {
  id: string
  label?: string
  sandbox?: boolean
  apiUrl?: string
}

export class HyperliquidPlatform implements IPlatform {
  readonly id: string
  readonly label: string
  readonly providerType = 'hyperliquid'

  constructor(private readonly config: HyperliquidPlatformConfig) {
    this.id = config.id
    this.label = config.label ?? `Hyperliquid ${config.sandbox ? 'Testnet' : 'Mainnet'}`
  }

  createAccount(credentials: PlatformCredentials): HyperliquidAccount {
    return new HyperliquidAccount({
      id: credentials.id,
      label: credentials.label,
      walletAddress: credentials.walletAddress,
      privateKey: credentials.privateKey,
      vaultAddress: credentials.vaultAddress,
      sandbox: this.config.sandbox ?? false,
      apiUrl: credentials.apiUrl ?? this.config.apiUrl,
    })
  }
}