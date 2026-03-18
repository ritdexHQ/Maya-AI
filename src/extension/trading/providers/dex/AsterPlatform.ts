import type { IPlatform, PlatformCredentials } from '../../platform.js'
import { AsterAccount } from './AsterAccount.js'

export interface AsterPlatformConfig {
  id: string
  label?: string
  apiUrl?: string
}

export class AsterPlatform implements IPlatform {
  readonly id: string
  readonly label: string
  readonly providerType = 'aster'

  constructor(private readonly config: AsterPlatformConfig) {
    this.id = config.id
    this.label = config.label ?? 'Aster'
  }

  createAccount(credentials: PlatformCredentials): AsterAccount {
    return new AsterAccount({
      id: credentials.id,
      label: credentials.label,
      walletAddress: credentials.walletAddress,
      signerAddress: credentials.signerAddress,
      privateKey: credentials.privateKey,
      apiUrl: credentials.apiUrl ?? this.config.apiUrl,
    })
  }
}