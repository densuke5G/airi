import type { UseStore } from 'idb-keyval'

import type { DesktopCredentialIdentity, DesktopStoredCredential } from './owner-desktop-credentials'

import { errorMessageFrom } from '@moeru/std'
import { createStore, del, get, set } from 'idb-keyval'
import { shallowRef } from 'vue'

const REMEMBER_TOKEN_KEY = 'metrodoros:remember-token'
const RECORD_KEY = 'credential'
const WRAPPING_KEY = 'wrapping-key'

interface EncryptedCredentialRecord {
  version: 1
  iv: Uint8Array<ArrayBuffer>
  data: ArrayBuffer
}

/** Web connection settings exposed to the shared UI. No secret is returned. */
export interface WebMemoryCredentialSnapshot {
  /** IndexedDB and Web Crypto are present in this browser. */
  credentialAvailable: boolean
  /** The user opted in to keep the connection token on this device. */
  rememberToken: boolean
  /** An encrypted token is stored now. */
  credentialSaved: boolean
}

export interface WebMemoryCredentialFacade {
  snapshot: () => Promise<WebMemoryCredentialSnapshot>
  /** Turning the option off deletes the stored token and its key. */
  configure: (rememberToken: boolean) => Promise<WebMemoryCredentialSnapshot>
}

export const webMemoryCredentialFacade = shallowRef<WebMemoryCredentialFacade | null>(null)

/** Registers controls only from the web app entry point. */
export function registerWebMemoryCredentials(facade: WebMemoryCredentialFacade): () => void {
  webMemoryCredentialFacade.value = facade
  return () => {
    if (webMemoryCredentialFacade.value === facade)
      webMemoryCredentialFacade.value = null
  }
}

/** A saved credential split into the token and the identity that the owner checks on reconnect. */
export interface WebRestoredCredential {
  token: string
  expectedIdentity: DesktopCredentialIdentity
}

function isCredential(value: unknown): value is DesktopStoredCredential {
  if (typeof value !== 'object' || value === null)
    return false
  const record = value as Record<string, unknown>
  return ['installationId', 'endpoint', 'userId', 'clientId', 'storeGeneration', 'token']
    .every(key => typeof record[key] === 'string' && (record[key] as string).length > 0)
}

/**
 * Keeps the Metrodoros connection token of the web app on this device, only after the user opts in.
 *
 * Use when:
 * - A phone opens the web app as a home screen app, and the browser discards the page between uses.
 *
 * Expects:
 * - The AES-GCM key is created as non-extractable and stays in IndexedDB. Script on this origin can still use it,
 *   so this protects the token from storage dumps and backups, not from code running in the page.
 * - The installation ID is bound as additional data, so a record copied to another installation fails to decrypt.
 */
export class WebCredentialStore {
  private readonly store: UseStore
  private readonly settings: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  private readonly storeInjected: boolean

  constructor(
    private readonly installationId: string,
    options: { store?: UseStore, settings?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> } = {},
  ) {
    this.storeInjected = options.store !== undefined
    this.store = options.store ?? createStore('airi-metrodoros-credentials', 'records')
    this.settings = options.settings ?? localStorage
  }

  get available(): boolean {
    return (this.storeInjected || typeof indexedDB !== 'undefined') && typeof globalThis.crypto?.subtle?.encrypt === 'function'
  }

  get rememberToken(): boolean {
    return this.settings.getItem(REMEMBER_TOKEN_KEY) === 'true'
  }

  async setRememberToken(rememberToken: boolean): Promise<void> {
    if (rememberToken && !this.available)
      throw new Error('memory.credential_store_unavailable')
    if (rememberToken) {
      this.settings.setItem(REMEMBER_TOKEN_KEY, 'true')
      return
    }
    this.settings.removeItem(REMEMBER_TOKEN_KEY)
    await this.forget()
  }

  async snapshot(): Promise<WebMemoryCredentialSnapshot> {
    const available = this.available
    return {
      credentialAvailable: available,
      rememberToken: this.rememberToken,
      credentialSaved: available && (await get<EncryptedCredentialRecord>(RECORD_KEY, this.store)) !== undefined,
    }
  }

  /** Saves a credential that a manual connection verified. Does nothing unless the user opted in. */
  async save(credential: DesktopStoredCredential): Promise<void> {
    if (!this.rememberToken || !this.available)
      return
    if (!isCredential(credential) || credential.installationId !== this.installationId)
      throw new Error('memory.credential_store_invalid')
    const key = await this.key(true)
    if (!key)
      throw new Error('memory.credential_store_unavailable')
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: this.additionalData() },
      key,
      new TextEncoder().encode(JSON.stringify(credential)),
    )
    await set(RECORD_KEY, { version: 1, iv, data } satisfies EncryptedCredentialRecord, this.store)
  }

  /**
   * Returns the saved credential for this endpoint.
   *
   * Returns:
   * - `null` when nothing is saved, the option is off, or the record belongs to another endpoint.
   *   A record that fails to decrypt or parse is deleted.
   */
  async load(endpoint: string): Promise<WebRestoredCredential | null> {
    if (!this.rememberToken || !this.available)
      return null
    const record = await get<EncryptedCredentialRecord>(RECORD_KEY, this.store)
    if (!record)
      return null
    let credential: unknown
    try {
      const key = await this.key(false)
      if (!key || record.version !== 1)
        throw new Error('memory.credential_store_invalid')
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: this.additionalData() }, key, record.data)
      credential = JSON.parse(new TextDecoder().decode(plain))
    }
    catch {
      await this.forget()
      return null
    }
    if (!isCredential(credential) || credential.installationId !== this.installationId) {
      await this.forget()
      return null
    }
    if (credential.endpoint !== endpoint)
      return null
    const { token, endpoint: savedEndpoint, userId, clientId, storeGeneration } = credential
    return { token, expectedIdentity: { endpoint: savedEndpoint, userId, clientId, storeGeneration } }
  }

  async forget(): Promise<void> {
    if (!this.available)
      return
    await del(RECORD_KEY, this.store)
    await del(WRAPPING_KEY, this.store)
  }

  private additionalData(): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(`airi-metrodoros:${this.installationId}`)
  }

  private async key(create: boolean): Promise<CryptoKey | undefined> {
    const existing = await get<CryptoKey>(WRAPPING_KEY, this.store)
    if (existing || !create)
      return existing
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    await set(WRAPPING_KEY, key, this.store)
    return key
  }
}

/** Errors after which the saved token cannot work again and is deleted. */
export function shouldForgetAfterRestoreFailure(error: unknown): boolean {
  const code = (errorMessageFrom(error) ?? '').toLowerCase()
  return code.includes('unauthorized')
    || code.includes('unauthenticated')
    || code.includes('forbidden')
    || code.includes('token_invalid')
    || code.includes('saved_identity_mismatch')
    || code.includes('store_changed')
}
