import type { ZenoSnapshot } from './contracts'

import { ContextUpdateStrategy } from '@proj-airi/server-sdk'

let clock: ZenoSnapshot['planningClock']

export function setZenoPlanningClock(snapshot?: ZenoSnapshot): void {
  clock = snapshot?.connected ? snapshot.planningClock : undefined
}

/** Compose the current time when chat sends a turn so midnight does not depend on a Zeno update. */
export function createZenoPlanningContext() {
  if (!clock)
    return

  const createdAt = Date.now()
  const current = new Date(createdAt + clock.offsetMs)
  let localTime: string
  try {
    localTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: clock.timeZone,
      dateStyle: 'full',
      timeStyle: 'long',
      hourCycle: 'h23',
    }).format(current)
  }
  catch {
    return
  }

  const contextId = 'context:zeno-planning-clock'
  return {
    id: contextId,
    contextId,
    strategy: ContextUpdateStrategy.ReplaceSelf,
    metadata: { source: { id: 'zeno' } },
    text: `Current time in Zeno's configured time zone (${clock.timeZone}): ${localTime}. Current UTC time: ${current.toISOString()}.`,
    createdAt,
  }
}
