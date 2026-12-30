import type { UseStore } from 'idb-keyval'

import type { MemorySnapshot } from './contracts'
import type { DesktopStoredCredential } from './owner-desktop-credentials'

import { describe, expect, it, vi } from 'vitest'

import { emptyMemorySnapshot } from './contracts'
import { restoreWebMemoryConnection } from './web'
import { shouldForgetAfterRestoreFailure, WebCredentialStore } from './web-credentials'

const ENDPOINT = 'https://memory.example.test'

/** An in-memory object store with the request shape that idb-keyval reads. */
function memoryStore(): { store: UseStore, values: Map<IDBValidKey, unknown> } {
  const values = new Map<IDBValidKey, unknown>()
  const settle = <T>(result: T) => {
    const request: { result: T, onsuccess?: () => void, oncomplete?: () => void } = { result }
    queueMicrotask(() => {
      request.onsuccess?.()
      request.oncomplete?.()
    })
    return request
  }
  const store: UseStore = async (_mode, callback) => {
    const objectStore = {
      get: (key: IDBValidKey) => settle(values.get(key)),
      put: (value: unknown, key: IDBValidKey) => {
        values.set(key, value)
      },
      delete: (key: IDBValidKey) => {
        values.delete(key)
      },
      get transaction() {
        return settle(undefined)
      },
    }
    // The fake implements only the members that idb-keyval calls.
    return callback(objectStore as never)
  }
  return { store, values }
}

function memorySettings(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const values = new Map<string, string>()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
    removeItem: (key) => {
      values.delete(key)
    },
  }
}

function credential(overrides: Partial<DesktopStoredCredential> = {}): DesktopStoredCredential {
  return {
    installationId: 'install-1',
    endpoint: ENDPOINT,
    userId: 'user-1',
    clientId: 'client-1',
    storeGeneration: 'generation-1',
    token: 'secret-token',
    ...overrides,
  }
}

function credentialStore(installationId = 'install-1', shared = memoryStore(), settings = memorySettings()) {
  return { credentials: new WebCredentialStore(installationId, { store: shared.store, settings }), shared, settings }
}

describe('webCredentialStore', () => {
  it('keeps nothing until the user opts in', async () => {
    const { credentials, shared } = credentialStore()

    await credentials.save(credential())

    expect(shared.values.size).toBe(0)
    expect(await credentials.load(ENDPOINT)).toBeNull()
    expect(await credentials.snapshot()).toEqual({ credentialAvailable: true, rememberToken: false, credentialSaved: false })
  })

  it('stores the token encrypted and restores it with the saved identity', async () => {
    const { credentials, shared } = credentialStore()
    await credentials.setRememberToken(true)

    await credentials.save(credential())

    const record = shared.values.get('credential') as { data: ArrayBuffer }
    expect(new TextDecoder().decode(record.data)).not.toContain('secret-token')
    expect(await credentials.load(ENDPOINT)).toEqual({
      token: 'secret-token',
      expectedIdentity: { endpoint: ENDPOINT, userId: 'user-1', clientId: 'client-1', storeGeneration: 'generation-1' },
    })
    expect((await credentials.snapshot()).credentialSaved).toBe(true)
  })

  it('returns nothing for another endpoint and keeps the record', async () => {
    const { credentials, shared } = credentialStore()
    await credentials.setRememberToken(true)
    await credentials.save(credential())

    expect(await credentials.load('https://other.example.test')).toBeNull()
    expect(shared.values.has('credential')).toBe(true)
  })

  it('deletes a record that another installation cannot decrypt', async () => {
    const first = credentialStore('install-1')
    await first.credentials.setRememberToken(true)
    await first.credentials.save(credential())
    const second = credentialStore('install-2', first.shared, first.settings)

    expect(await second.credentials.load(ENDPOINT)).toBeNull()
    expect(first.shared.values.size).toBe(0)
  })

  it('refuses a credential for another installation', async () => {
    const { credentials } = credentialStore()
    await credentials.setRememberToken(true)

    await expect(credentials.save(credential({ installationId: 'install-2' }))).rejects.toThrow('memory.credential_store_invalid')
  })

  it('deletes the token and its key when the option is turned off', async () => {
    const { credentials, shared } = credentialStore()
    await credentials.setRememberToken(true)
    await credentials.save(credential())

    await credentials.setRememberToken(false)

    expect(shared.values.size).toBe(0)
    expect(credentials.rememberToken).toBe(false)
  })
})

describe('restoreWebMemoryConnection', () => {
  function owner(snapshot: Partial<MemorySnapshot>, connect: () => Promise<MemorySnapshot> = async () => emptyMemorySnapshot()) {
    const base = emptyMemorySnapshot()
    const value: MemorySnapshot = { ...base, ...snapshot, profile: { ...base.profile, endpoint: ENDPOINT, enabled: true, ...snapshot.profile } }
    return {
      command: vi.fn(async (command: { kind: string }) => command.kind === 'connect' ? connect() : value),
    }
  }

  function saved() {
    return {
      rememberToken: true,
      load: vi.fn(async () => ({ token: 'secret-token', expectedIdentity: { endpoint: ENDPOINT, userId: 'user-1', clientId: 'client-1', storeGeneration: 'generation-1' } })),
      forget: vi.fn(async () => {}),
    }
  }

  it('connects with the saved token and expects the saved identity', async () => {
    const memory = owner({})
    const credentials = saved()

    await restoreWebMemoryConnection(memory, credentials)

    expect(credentials.load).toHaveBeenCalledWith(ENDPOINT)
    expect(memory.command).toHaveBeenLastCalledWith(
      { kind: 'connect', token: 'secret-token' },
      { expectedIdentity: { endpoint: ENDPOINT, userId: 'user-1', clientId: 'client-1', storeGeneration: 'generation-1' } },
    )
  })

  it('does nothing when memory is turned off or the user did not opt in', async () => {
    const disabled = owner({ profile: { ...emptyMemorySnapshot().profile, endpoint: ENDPOINT, enabled: false } })
    await restoreWebMemoryConnection(disabled, saved())
    expect(disabled.command).toHaveBeenCalledTimes(1)

    const notChosen = owner({})
    const credentials = { ...saved(), rememberToken: false }
    await restoreWebMemoryConnection(notChosen, credentials)
    expect(notChosen.command).not.toHaveBeenCalled()
  })

  it('deletes the token when the server no longer accepts it', async () => {
    const credentials = saved()
    const rejected = owner({}, async () => {
      throw new Error('memory.saved_identity_mismatch')
    })
    await restoreWebMemoryConnection(rejected, credentials)
    expect(credentials.forget).toHaveBeenCalledOnce()
  })

  it('keeps the token after a network failure', async () => {
    const credentials = saved()
    const offline = owner({}, async () => {
      throw new Error('memory.network_unavailable')
    })
    await restoreWebMemoryConnection(offline, credentials)
    expect(credentials.forget).not.toHaveBeenCalled()
  })
})

describe('shouldForgetAfterRestoreFailure', () => {
  it('forgets only after authentication or identity failures', () => {
    expect(shouldForgetAfterRestoreFailure(new Error('memory.unauthorized'))).toBe(true)
    expect(shouldForgetAfterRestoreFailure(new Error('memory.store_changed'))).toBe(true)
    expect(shouldForgetAfterRestoreFailure(new Error('memory.deadline_exceeded'))).toBe(false)
  })
})
