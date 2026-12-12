import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { globalShortcut } from 'electron'
import { z } from 'zod'
import type { Destination, Settings } from '../core/schema'

export const accelerator = 'Control+Alt+Space'
const record = z.strictObject({
  name: z.string().min(1).max(120),
  bundleId: z.string().min(1).max(255),
  canInsert: z.boolean(),
  accessDenied: z.boolean(),
})
type Target = { child: ChildProcessWithoutNullStreams; reply: Promise<string>; canInsert: boolean }
const targets = new Map<string, Target>()

export function releaseTarget(id: string) {
  const target = targets.get(id)
  targets.delete(id)
  if (target) target.child.stdin.end()
}
export function releaseAll() {
  for (const id of targets.keys()) releaseTarget(id)
}
export async function foreground(dir: string): Promise<Destination | undefined> {
  if (process.platform !== 'darwin') return
  // Only a helper started by an actual OS shortcut can become a target.
  const child = spawn(join(dir, 'foreground'), [], { stdio: 'pipe' })
  const token = randomUUID()
  child.stdin.on('error', () => {})
  child.on('error', () => {})
  const output = createInterface({ input: child.stdout })
  let report: (result: string) => void
  const reply = new Promise<string>((resolve) => {
    report = resolve
  })
  const first = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => {
      child.kill()
      resolve('')
    }, 2000)
    output.once('line', (value) => {
      clearTimeout(timer)
      output.once('line', report)
      resolve(value)
    })
    child.once('close', () => {
      clearTimeout(timer)
      resolve('')
      report('')
      targets.delete(token)
    })
  })
  try {
    const target = record.parse(JSON.parse(first))
    if (targets.size >= 4) releaseTarget(targets.keys().next().value!)
    targets.set(token, { child, reply, canInsert: target.canInsert })
    const ttl = setTimeout(() => releaseTarget(token), 3 * 60 * 60_000)
    ttl.unref()
    child.once('close', () => clearTimeout(ttl))
    return { ...target, token }
  } catch {
    child.stdin.end()
    return
  }
}

export async function returnTo(
  id: string,
  text: string,
  insert: boolean,
  automatic = false,
  signal?: AbortSignal
) {
  const target = targets.get(id)
  if (!target) return 'missing'
  targets.delete(id)
  const { child } = target
  const abort = () => {
    child.kill()
  }
  const timeout = setTimeout(abort, 3500)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) {
      abort()
      return 'missing'
    }
    // No draft content on the command line, in logs or synthetic key presses.
    if (automatic && (!insert || !target.canInsert)) {
      child.stdin.end()
      return 'missing'
    }
    const input =
      insert && target.canInsert ? { mode: automatic ? 'automatic' : 'insert', text } : { mode: 'return' }
    child.stdin.end(JSON.stringify(input) + '\n')
    const result = await target.reply
    switch (result) {
      case 'inserted':
      case 'copied':
      case 'returned':
      case 'missing':
      case 'unconfirmed':
      case 'copyFailed':
        return result
      default:
        // The helper may have timed out after submitting an edit.
        return insert && target.canInsert ? 'unconfirmed' : 'missing'
    }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

const registered = new Map<string, string | undefined>()
export function bindShortcuts(settings: Settings | undefined, onUse: (profileId?: string) => void) {
  const wanted = new Map<string, string | undefined>()
  if (settings?.shortcut) {
    wanted.set(accelerator, undefined)
    for (const p of settings.profiles) if (p.accelerator) wanted.set(p.accelerator, p.id)
  }
  for (const [key, id] of registered) {
    if (wanted.has(key) && wanted.get(key) === id) continue
    globalShortcut.unregister(key)
    registered.delete(key)
  }
  for (const [key, id] of wanted) {
    if (registered.has(key)) continue
    try {
      if (globalShortcut.register(key, () => onUse(id))) registered.set(key, id)
    } catch {
      /* The desktop may reserve this combination. */
    }
  }
  return {
    ready: registered.has(accelerator),
    unavailable: [...wanted.keys()].filter((key) => !registered.has(key) && key !== accelerator),
  }
}
