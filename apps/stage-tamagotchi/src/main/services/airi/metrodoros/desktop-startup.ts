import type { CredentialIdentity, StoredCredential } from './credential-store'

export interface DesktopSettings {
  version: 1
  autoStart: boolean
  rememberToken: boolean
  autoConnect: boolean
  needsRegistration: boolean
  nodePath: string
  serverRoot: string
  dataDir: string
}

export function createDefaultDesktopSettings(): DesktopSettings {
  return {
    version: 1,
    autoStart: false,
    rememberToken: false,
    autoConnect: false,
    needsRegistration: false,
    nodePath: '',
    serverRoot: '',
    dataDir: '',
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1'
    || lower === 'localhost'
    || lower === '[::1]'
    || lower === '::1'
    || /^127(?:\.\d{1,3}){3}$/.test(lower)
}

/**
 * Checks whether an endpoint is a canonical non-loopback HTTPS origin without credentials, query, hash, or path.
 */
export function isRemoteHttpsEndpoint(endpoint?: string): boolean {
  if (typeof endpoint !== 'string' || !endpoint.trim())
    return false

  let url: URL
  try {
    url = new URL(endpoint)
  }
  catch {
    return false
  }

  if (url.protocol !== 'https:' || isLoopbackHost(url.hostname))
    return false

  if (url.username || url.password || url.search || url.hash)
    return false

  if (url.pathname !== '/' && url.pathname !== '')
    return false

  return endpoint === url.origin
}

const LOCAL_CONNECT_ATTEMPTS = 3
const CONNECT_RETRY_BASE_DELAY_MS = 1000
const CONNECT_RETRY_MAX_DELAY_MS = 30_000

export interface DesktopStartupOptions {
  profileEnabled: boolean
  autoStart: boolean
  autoConnect: boolean
  rememberToken: boolean
  needsRegistration: boolean
  endpoint?: string
}

export interface DesktopStartupPorts {
  startServer: () => Promise<void>
  loadCredential: () => Promise<StoredCredential | null>
  connect: (credential: StoredCredential, identity: CredentialIdentity, isCurrent: () => boolean) => Promise<void>
  /** Tells whether a user command connected the owner while the startup waited to retry. */
  isConnected: () => Promise<boolean>
}

/**
 * Run the opt-in desktop startup steps in order, with a stale-work guard between each step.
 * A local server that stays silent after three attempts needs the user. A remote server can come back
 * with the network, so transient failures keep retrying until the signal aborts.
 */
export async function runDesktopStartup(options: DesktopStartupOptions, ports: DesktopStartupPorts, signal?: AbortSignal): Promise<void> {
  const current = () => !signal?.aborted
  if (!options.profileEnabled || !current())
    return

  if (options.autoStart && !isRemoteHttpsEndpoint(options.endpoint))
    await ports.startServer()
  if (!current() || !options.autoConnect || !options.rememberToken || options.needsRegistration)
    return

  const credential = await ports.loadCredential()
  if (!credential || !current())
    return

  const identity: CredentialIdentity = {
    endpoint: credential.endpoint,
    userId: credential.userId,
    clientId: credential.clientId,
    storeGeneration: credential.storeGeneration,
  }
  const remote = isRemoteHttpsEndpoint(credential.endpoint)
  const maxAttempts = remote ? Number.POSITIVE_INFINITY : LOCAL_CONNECT_ATTEMPTS
  for (let attempt = 1; current(); attempt++) {
    try {
      await ports.connect(credential, identity, current)
      return
    }
    catch (error) {
      if (!current())
        return
      const retryable = error instanceof Error && [
        'memory.sync_required',
        'memory.forget_pending',
        'memory.deadline_exceeded',
        'memory.not_ready',
        'memory.unknown',
        // A proxy or tunnel answers with its own error page while the remote server is down.
        ...(remote ? ['memory.internal_error'] : []),
      ].includes(error.message)
      if (!retryable || attempt >= maxAttempts)
        throw error
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout>
        const finish = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', finish)
          resolve()
        }
        timer = setTimeout(finish, Math.min(CONNECT_RETRY_MAX_DELAY_MS, CONNECT_RETRY_BASE_DELAY_MS * 2 ** Math.min(attempt - 1, 5)))
        signal?.addEventListener('abort', finish, { once: true })
        if (!current())
          finish()
      })
      if (!current() || await ports.isConnected())
        return
    }
  }
}
