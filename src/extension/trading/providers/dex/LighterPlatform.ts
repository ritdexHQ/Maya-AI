import type { IPlatform, PlatformCredentials } from '../../platform.js'
import { LighterAccount } from './LighterAccount.js'

export interface LighterPlatformConfig {
  id: string
  label?: string
  apiUrl?: string
}

export class LighterPlatform implements IPlatform {
  readonly id: string
  readonly label: string
  readonly providerType = 'lighter'

  constructor(private readonly config: LighterPlatformConfig) {
    this.id = config.id
    this.label = config.label ?? 'Lighter'
  }

  createAccount(credentials: PlatformCredentials): LighterAccount {
    return new LighterAccount({
      id: credentials.id,
      label: credentials.label,
      walletAddress: credentials.walletAddress,
      privateKey: credentials.privateKey,
      accountIndex: credentials.accountIndex,
      apiKeyIndex: credentials.apiKeyIndex,
      apiUrl: credentials.apiUrl ?? this.config.apiUrl,
    })
  }
}