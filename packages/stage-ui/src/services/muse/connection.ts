import type { MuseBridgeConnection } from './contracts'

let installed: MuseBridgeConnection | undefined
const listeners = new Set<(connection: MuseBridgeConnection | undefined) => void>()

/** Install one Muse bridge connection per renderer. Stage can mount before or after app startup. */
export function installMuseBridgeConnection(connection: MuseBridgeConnection): () => void {
  installed = connection
  for (const listener of listeners)
    listener(connection)
  return () => {
    if (installed !== connection)
      return
    installed = undefined
    for (const listener of listeners)
      listener(undefined)
  }
}

export function observeMuseBridgeConnection(listener: (connection: MuseBridgeConnection | undefined) => void): () => void {
  listeners.add(listener)
  listener(installed)
  return () => listeners.delete(listener)
}

/** Web targets and isolated tests keep running when no Electron Muse bridge is installed. */
export function getOptionalMuseBridgeConnection(): MuseBridgeConnection | undefined {
  return installed
}
