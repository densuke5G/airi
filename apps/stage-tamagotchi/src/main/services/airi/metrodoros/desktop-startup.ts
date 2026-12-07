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
}

/** Run the opt-in desktop startup steps in order, with a stale-work guard between each step. */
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
  for (let attempt = 0; attempt < 3 && current(); attempt++) {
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
      ].includes(error.message)
      if (!retryable || attempt === 2)
        throw error
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout>
        const finish = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', finish)
          resolve()
        }
        timer = setTimeout(finish, 1000 * (attempt + 1))
        signal?.addEventListener('abort', finish, { once: true })
        if (!current())
          finish()
      })
    }
  }
}
