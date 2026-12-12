import { z } from 'zod'
import type { Destination, Profile, Rewrite } from './schema'

export const recorderState = z.strictObject({
  id: z.uuid(),
  profile: z.string().min(1).max(48),
  text: z.string().max(1200),
  message: z.string().max(120),
  seconds: z.number().int().min(0).max(5500),
  level: z.number().min(0).max(1),
  paused: z.boolean(),
  recording: z.boolean(),
  external: z.boolean(),
})
export type RecorderState = z.infer<typeof recorderState>
export type RecorderAction = 'stop' | 'pause' | 'cancel'
export type ShortcutGrant = { id: string; profileId: string; revision: string; destination?: Destination }

export function canAutoInsert(profile: Profile, output: Rewrite) {
  return (
    profile.autoInsert === true &&
    !output.problem &&
    !output.retained &&
    ['refined', 'raw', 'unchanged', 'literal'].includes(output.reason) &&
    !!output.text.trim()
  )
}

export function forInsertion(output: Rewrite, profile: Profile) {
  if (
    !profile.capitalize ||
    profile.style === 'verbatim' ||
    ['literal', 'unavailable', 'guarded'].includes(output.reason)
  )
    return output.text
  // Keep code, identifiers, mixed-case names and literal dictation intact.
  return output.text.replace(
    /^(\s*)(\p{Ll})(?=\p{Ll}*(?:\s|[.!?,]|$))/u,
    (_, space, first) => space + first.toUpperCase()
  )
}

// One serial queue per recording. Dropping preview work is fine, dropping a
// final segment is not. Sealing a segment invalidates any running preview.
export class RecordingQueue {
  private tail = Promise.resolve()
  private previewing = false
  private sealed = 0
  private pending = 0
  constructor(private signal: AbortSignal) {}
  preview(
    samples: Float32Array,
    request: () => Promise<string>,
    display: (text: string) => void,
    unavailable: () => void
  ) {
    if (this.pending || this.previewing || this.signal.aborted) {
      samples.fill(0)
      return
    }
    const generation = this.sealed
    const current = () => !this.signal.aborted && this.sealed === generation
    this.previewing = true
    this.tail = this.tail.then(async () => {
      try {
        if (!current()) return
        const text = await request()
        if (current() && text.trim()) display(text.trim())
      } catch {
        if (current()) unavailable()
      } finally {
        samples.fill(0)
        this.previewing = false
      }
    })
  }
  commit(samples: Float32Array, request: () => Promise<void>) {
    this.sealed++
    this.pending++
    this.tail = this.tail.then(async () => {
      try {
        if (!this.signal.aborted) await request()
      } finally {
        this.pending--
        samples.fill(0)
      }
    })
    return this.tail
  }
  finish() {
    this.sealed++
    return this.tail
  }
}
