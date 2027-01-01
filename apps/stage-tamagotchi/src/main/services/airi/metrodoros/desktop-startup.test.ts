import type { DesktopStartupPorts } from './desktop-startup'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDefaultDesktopSettings, isRemoteHttpsEndpoint, runDesktopStartup } from './desktop-startup'

const isConnected = async () => false
const credential = {
  installationId: '10000000-0000-4000-8000-000000000001',
  endpoint: 'http://127.0.0.1:47831',
  userId: '20000000-0000-4000-8000-000000000002',
  clientId: '30000000-0000-4000-8000-000000000003',
  storeGeneration: '40000000-0000-4000-8000-000000000004',
  token: 'encrypted-store-output-only',
}

describe('desktop startup options', () => {
  it('keeps launch, credential storage, and automatic connection off by default', async () => {
    const settings = createDefaultDesktopSettings()
    const startServer = vi.fn(async () => {})
    const loadCredential = vi.fn(async () => credential)
    const connect = vi.fn(async () => {})

    expect(settings.autoStart).toBe(false)
    expect(settings.rememberToken).toBe(false)
    expect(settings.autoConnect).toBe(false)
    await runDesktopStartup({
      profileEnabled: true,
      autoStart: settings.autoStart,
      autoConnect: settings.autoConnect,
      rememberToken: settings.rememberToken,
      needsRegistration: false,
    }, { startServer, loadCredential, connect, isConnected })

    expect(startServer).not.toHaveBeenCalled()
    expect(loadCredential).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('runs launch then verified-identity credential connection after restart', async () => {
    const order: string[] = []
    const ports = {
      startServer: vi.fn(async () => {
        order.push('start')
      }),
      loadCredential: vi.fn(async () => {
        order.push('load')
        return credential
      }),
      connect: vi.fn(async (_credential, identity, isCurrent) => {
        order.push('connect')
        expect(identity).toEqual({ endpoint: credential.endpoint, userId: credential.userId, clientId: credential.clientId, storeGeneration: credential.storeGeneration })
        expect(isCurrent()).toBe(true)
      }),
      isConnected,
    }
    const options = { profileEnabled: true, autoStart: true, autoConnect: true, rememberToken: true, needsRegistration: false }

    await runDesktopStartup(options, ports)

    expect(order).toEqual(['start', 'load', 'connect'])
    expect(ports.connect).toHaveBeenCalledWith(credential, expect.any(Object), expect.any(Function))
  })

  it('does not read credentials after launch settings change during startup', async () => {
    const controller = new AbortController()
    const loadCredential = vi.fn(async () => credential)
    const connect = vi.fn(async () => {})

    await runDesktopStartup({
      profileEnabled: true,
      autoStart: true,
      autoConnect: true,
      rememberToken: true,
      needsRegistration: false,
    }, {
      startServer: async () => controller.abort(),
      loadCredential,
      connect,
      isConnected,
    }, controller.signal)

    expect(loadCredential).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('retries a transient initial synchronization failure with the same stored identity', async () => {
    vi.useFakeTimers()
    const connect = vi.fn<DesktopStartupPorts['connect']>()
      .mockRejectedValueOnce(new Error('memory.sync_required'))
      .mockResolvedValue(undefined)
    try {
      const startup = runDesktopStartup({ profileEnabled: true, autoStart: false, autoConnect: true, rememberToken: true, needsRegistration: false }, {
        startServer: async () => {},
        loadCredential: async () => credential,
        connect,
        isConnected,
      }).then(() => true, () => false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(await startup).toBe(true)
      expect(connect).toHaveBeenCalledTimes(2)
      expect(connect.mock.calls[0][1]).toEqual(connect.mock.calls[1][1])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('does not retry rejected credentials during automatic startup', async () => {
    const connect = vi.fn(async () => {
      throw new Error('memory.unauthenticated')
    })
    await expect(runDesktopStartup({ profileEnabled: true, autoStart: false, autoConnect: true, rememberToken: true, needsRegistration: false }, {
      startServer: async () => {},
      loadCredential: async () => credential,
      connect,
      isConnected,
    })).rejects.toThrow('memory.unauthenticated')
    expect(connect).toHaveBeenCalledOnce()
  })

  it('skips local server launch when endpoint is a canonical remote HTTPS origin', async () => {
    const remoteCredential = { ...credential, endpoint: 'https://bridge.example.com' }
    const startServer = vi.fn(async () => {})
    const loadCredential = vi.fn(async () => remoteCredential)
    const connect = vi.fn(async () => {})

    await runDesktopStartup({
      profileEnabled: true,
      autoStart: true,
      autoConnect: true,
      rememberToken: true,
      needsRegistration: false,
      endpoint: 'https://bridge.example.com',
    }, { startServer, loadCredential, connect, isConnected })

    expect(startServer).not.toHaveBeenCalled()
    expect(loadCredential).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledWith(remoteCredential, expect.objectContaining({ endpoint: 'https://bridge.example.com' }), expect.any(Function))
  })
})

describe('automatic connection retries', () => {
  const remoteCredential = { ...credential, endpoint: 'https://bridge.example.com' }
  const options = { profileEnabled: true, autoStart: false, autoConnect: true, rememberToken: true, needsRegistration: false }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function start(stored: typeof credential, connect: DesktopStartupPorts['connect'], connected = isConnected, signal?: AbortSignal) {
    return runDesktopStartup(options, { startServer: async () => {}, loadCredential: async () => stored, connect, isConnected: connected }, signal)
      .then(() => 'finished', (error: Error) => error.message)
  }

  // ROOT CAUSE: Three one-second attempts ended before a cold remote connection opened. AIRI then stayed offline until the user acted.
  it('keeps retrying a remote server until it answers', async () => {
    const connect = vi.fn<DesktopStartupPorts['connect']>()
    for (let attempt = 0; attempt < 7; attempt++)
      connect.mockRejectedValueOnce(new Error('memory.deadline_exceeded'))
    connect.mockRejectedValueOnce(new Error('memory.internal_error'))
    connect.mockResolvedValue(undefined)
    const startup = start(remoteCredential, connect)
    // 1 + 2 + 4 + 8 + 16 + 30 + 30 + 30 seconds.
    await vi.advanceTimersByTimeAsync(120_999)
    expect(connect).toHaveBeenCalledTimes(8)
    await vi.advanceTimersByTimeAsync(1)
    expect(await startup).toBe('finished')
    expect(connect).toHaveBeenCalledTimes(9)
  })

  it('gives up on a silent local server after three attempts', async () => {
    const connect = vi.fn(async () => {
      throw new Error('memory.deadline_exceeded')
    })
    const startup = start(credential, connect)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(await startup).toBe('memory.deadline_exceeded')
    expect(connect).toHaveBeenCalledTimes(3)
  })

  it('does not retry a remote server that rejects the credential', async () => {
    const connect = vi.fn(async () => {
      throw new Error('memory.unauthenticated')
    })
    expect(await start(remoteCredential, connect)).toBe('memory.unauthenticated')
    expect(connect).toHaveBeenCalledOnce()
  })

  it('stops when the user connects or cancels while it waits', async () => {
    const connect = vi.fn(async () => {
      throw new Error('memory.deadline_exceeded')
    })
    const connected = start(remoteCredential, connect, async () => true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await connected).toBe('finished')
    expect(connect).toHaveBeenCalledOnce()

    const controller = new AbortController()
    const cancelled = start(remoteCredential, connect, isConnected, controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    expect(await cancelled).toBe('finished')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(connect).toHaveBeenCalledTimes(2)
  })
})

describe('isRemoteHttpsEndpoint', () => {
  it('accepts canonical non-loopback HTTPS origins and rejects loopback or malformed URLs', () => {
    expect(isRemoteHttpsEndpoint('https://bridge.example.com')).toBe(true)
    expect(isRemoteHttpsEndpoint('https://bridge.example.com:8443')).toBe(true)

    expect(isRemoteHttpsEndpoint('http://127.0.0.1:47831')).toBe(false)
    expect(isRemoteHttpsEndpoint('http://bridge.example.com')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://127.0.0.1:47831')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://localhost:47831')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://[::1]:47831')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://user:pass@bridge.example.com')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://bridge.example.com/')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://bridge.example.com/path')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://bridge.example.com?q=1')).toBe(false)
    expect(isRemoteHttpsEndpoint('https://bridge.example.com#frag')).toBe(false)
    expect(isRemoteHttpsEndpoint('')).toBe(false)
    expect(isRemoteHttpsEndpoint(undefined)).toBe(false)
  })
})
