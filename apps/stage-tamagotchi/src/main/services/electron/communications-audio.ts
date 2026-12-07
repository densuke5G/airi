import type { ChildProcessWithoutNullStreams } from 'node:child_process'

import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { env, platform } from 'node:process'
import { createInterface } from 'node:readline'

import { useLogg } from '@guiiai/logg'

import source from './communications-audio.cs?raw'

/** Keeps one Windows communications stream open only while the stage is recording Push-to-Talk. */
export function createCommunicationsAudio() {
  const log = useLogg('communications-audio').useGlobalConfig()
  let helper: ChildProcessWithoutNullStreams | undefined
  let ready = false
  let active = false

  function prepare() {
    if (platform !== 'win32' || helper || !env.SystemRoot)
      return

    // Compile once, then keep the idle helper ready for the next button press.
    const executable = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = '$ErrorActionPreference = "Stop"; Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))); [AiriCommunicationsAudio]::Run()'
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    helper = child

    function reset() {
      if (helper !== child)
        return
      helper = undefined
      ready = false
    }

    child.once('error', (error) => {
      log.withError(error).warn('Could not start Windows communications audio')
      reset()
    })
    child.once('close', reset)
    child.stdin.on('error', error => log.withError(error).warn('Could not control Windows communications audio'))
    createInterface({ input: child.stderr }).on('line', line => log.warn(line))
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (helper !== child || line !== 'ready')
        return
      ready = true
      // A short press may have ended while the helper was still starting.
      if (active)
        child.stdin.write('start\n')
    })
    child.stdin.write(`${Buffer.from(source).toString('base64')}\n`)
  }

  function setActive(next: boolean) {
    if (next === active)
      return
    active = next
    if (next)
      prepare()
    if (ready)
      helper?.stdin.write(next ? 'start\n' : 'stop\n')
  }

  function dispose() {
    helper?.stdin.end()
    helper = undefined
    ready = false
    active = false
  }

  return { prepare, setActive, dispose }
}
