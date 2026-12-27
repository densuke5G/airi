import type { MemoryProfile } from './contracts'

import { IndexedDbStorage } from '@metrodoros/airi-adapter'

import { installMemoryConnection, MemoryConnectionClient } from './connection'
import { MemoryOwner } from './owner'
import { registerWebMemoryCredentials, shouldForgetAfterRestoreFailure, WebCredentialStore } from './web-credentials'

/** The conversation owner shares one bridge with both settings pages in this tab. */
export function initializeWebMemoryConnection(): void {
  let installationId = localStorage.getItem('metrodoros:installation')
  if (!installationId) {
    installationId = crypto.randomUUID()
    localStorage.setItem('metrodoros:installation', installationId)
  }
  const actor = crypto.randomUUID()
  const credentials = new WebCredentialStore(installationId)
  const owner = new MemoryOwner({
    installationId,
    loadProfile: async () => JSON.parse(localStorage.getItem('metrodoros:settings') ?? 'null') as MemoryProfile | null,
    saveProfile: async (profile) => { localStorage.setItem('metrodoros:settings', JSON.stringify(profile)) },
    loadPrivateSessions: async () => {
      const value: unknown = JSON.parse(localStorage.getItem('metrodoros:private-sessions') ?? '[]')
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string'))
        throw new Error('memory.saved_settings_invalid')
      return value
    },
    rememberPrivateSession: async (sessionId) => {
      const value: unknown = JSON.parse(localStorage.getItem('metrodoros:private-sessions') ?? '[]')
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string'))
        throw new Error('memory.saved_settings_invalid')
      if (!value.includes(sessionId))
        localStorage.setItem('metrodoros:private-sessions', JSON.stringify([...value, sessionId]))
    },
    storage: async namespace => new IndexedDbStorage(`airi-metrodoros:${namespace}`),
    // Called only after a manual connection verified the token. The store ignores it unless the user opted in.
    onManualConnection: credential => credentials.save(credential),
  })
  const client = new MemoryConnectionClient({
    command: command => owner.command(command),
    prepare: (referenceId, input, deadlineAt) => owner.prepare(actor, referenceId, input, deadlineAt),
    gate: (referenceId, kind) => owner.gate(actor, referenceId, kind),
    cancel: referenceId => owner.cancel(actor, referenceId),
    report: (referenceId, report) => owner.report(actor, referenceId, report),
    displayed: assistantMessageId => owner.displayed(assistantMessageId),
    registerHost: async (role, stop, feed) => {
      await owner.registerHost(actor, role, stop, feed)
      return () => owner.unregisterHost(actor, role)
    },
    subscribe: listener => owner.subscribe(listener),
  })
  const uninstall = installMemoryConnection(client)
  const unregisterCredentials = registerWebMemoryCredentials({
    snapshot: () => credentials.snapshot(),
    configure: async (rememberToken) => {
      await credentials.setRememberToken(rememberToken)
      return credentials.snapshot()
    },
  })
  void restoreWebMemoryConnection(owner, credentials)
  addEventListener('pagehide', () => {
    unregisterCredentials()
    client.dispose()
    uninstall()
    void owner.dispose().catch(() => undefined)
  }, { once: true })
}

/**
 * Reconnects with the token that the user chose to keep on this device.
 *
 * The owner checks that the server still reports the saved user, client, and store generation.
 * A token that the server rejects, or that now belongs to another identity, is deleted.
 */
export async function restoreWebMemoryConnection(
  owner: Pick<MemoryOwner, 'command'>,
  credentials: Pick<WebCredentialStore, 'rememberToken' | 'load' | 'forget'>,
): Promise<void> {
  if (!credentials.rememberToken)
    return
  try {
    const snapshot = await owner.command({ kind: 'snapshot' })
    if (!snapshot.profile.enabled || snapshot.connected)
      return
    const saved = await credentials.load(snapshot.profile.endpoint)
    if (!saved)
      return
    await owner.command({ kind: 'connect', token: saved.token }, { expectedIdentity: saved.expectedIdentity })
  }
  catch (error) {
    if (shouldForgetAfterRestoreFailure(error))
      await credentials.forget().catch(() => undefined)
  }
}
