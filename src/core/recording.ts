import { z } from 'zod'
import type { Destination, GuardDetail, Profile, Rewrite } from './schema'
import type { RewriteIssue } from './providers'

export const recorderState = z.strictObject({
  id: z.uuid(),
  profile: z.string().min(1).max(48),
  text: z.string().max(1200),
  message: z.string().max(120),
  seconds: z.number().int().min(0).max(5500),
  level: z.number().min(0).max(1),
  paused: z.boolean(),
  recording: z.boolean(),
  starting: z.boolean().optional(),
  sealed: z.boolean().optional(),
  external: z.boolean(),
})
export type RecorderState = z.infer<typeof recorderState>
export type SelectionView = {
  mode: 'image' | 'text'
  recipient: string
  external: boolean
  items: { id: string; preview: string; text?: string }[]
  notice: string
  reading: boolean
}
export const shortcutErrors = {
  empty: 'No speech detected. Try again.',
  unavailable: 'Check microphone access or choose another input.',
  incomplete: 'Recording interrupted. Review the transcript in Gloss.',
  interrupted: 'Recording interrupted before speech could be saved.',
  settings: 'Settings changed. Check your voice profile.',
  failed: 'Couldn’t finish. Check the transcript in Gloss.',
}
export type ShortcutEnd = 'complete' | 'cancel' | keyof typeof shortcutErrors
export type TrayPage = 'studio' | 'dictations' | 'profiles' | 'providers'
export type RecorderResult = {
  id: string
  profile: string
  text: string
  message: string
  warning: boolean
  terms: { start: number; end: number; term: string; definition: string }[]
}
export type RecorderAction = 'stop' | 'pause' | 'cancel'
export type ShortcutGrant = { id: string; profileId: string; revision: string; destination?: Destination }

export function issueFor(output: Rewrite): RewriteIssue | undefined {
  if (output.issue) return output.issue
  if (output.problem) return 'provider'
  if (output.reason === 'guarded' || output.reason === 'unavailable') return output.reason
}

export const issueLabels: Record<RewriteIssue, string> = {
  selection: 'Couldn’t read the selection',
  limit: 'Output limit reached',
  blocked: 'Provider blocked the reply',
  incomplete: 'Incomplete reply',
  timeout: 'Provider timed out',
  network: 'Connection failed',
  auth: 'Check provider access',
  credit: 'Check provider credit',
  quota: 'Rate or quota limit',
  request: 'Request rejected',
  provider: 'Provider error',
  unavailable: 'Model unavailable',
  guarded: 'Meaning may have changed',
}

const guardLabels: Record<GuardDetail, string> = {
  format: 'Unexpected reply format',
  length: 'Draft length changed too much',
  identifier: 'A quote or identifier may have changed',
  number: 'A number or duration may have changed',
  name: 'A name may have changed',
  uncertainty: 'A qualification may be missing',
  restriction: 'A constraint may have changed',
  action: 'An action or target may have changed',
  question: 'A question may have changed',
  coverage: 'Details may be missing or added',
  vocabulary: 'Unexpected glossary terms',
  selection: 'The draft may include private details',
}

export function issueLabel(issue: RewriteIssue, detail?: GuardDetail) {
  return issue === 'guarded' && detail ? guardLabels[detail] : issueLabels[issue]
}

export function canAutoInsert(profile: Profile, output: Rewrite) {
  return (
    profile.autoInsert === true &&
    !issueFor(output) &&
    !output.retained &&
    !output.reviewSelection &&
    !output.reviewProject &&
    ['refined', 'raw', 'unchanged', 'literal'].includes(output.reason) &&
    !!output.text.trim()
  )
}

export function forInsertion(output: Rewrite, profile: Profile) {
  if (!profile.capitalize || profile.style === 'verbatim' || output.reason === 'literal' || issueFor(output))
    return output.text
  // Keep code, identifiers, mixed-case names and literal dictation intact.
  return output.text.replace(
    /^(\s*)(\p{Ll})(?=\p{Ll}*(?:\s|[.!?,]|$))/u,
    (_, space, first) => space + first.toUpperCase()
  )
}

type Preview = {
  samples: Float32Array
  request: () => Promise<string>
  display: (text: string) => void
  unavailable: () => void
}

// One serial queue per recording. Keep only the newest waiting snapshot so
// speech that ends during model startup still appears without another sound.
export class RecordingQueue {
  private tail = Promise.resolve()
  private waiting?: Preview
  private generation = 0

  constructor(private signal: AbortSignal) {
    signal.addEventListener('abort', () => this.seal(), { once: true })
  }
  private seal() {
    this.generation++
    this.waiting?.samples.fill(0)
    this.waiting = undefined
  }
  preview(
    samples: Float32Array,
    request: () => Promise<string>,
    display: (text: string) => void,
    unavailable: () => void
  ) {
    if (this.signal.aborted) {
      samples.fill(0)
      return
    }
    const previous = this.waiting
    this.waiting = { samples, request, display, unavailable }
    if (previous) {
      previous.samples.fill(0)
      return
    }
    const generation = this.generation
    this.tail = this.tail.then(() => this.runPreview(generation))
  }
  private async runPreview(generation: number) {
    if (generation !== this.generation || !this.waiting) return
    const { samples, request, display, unavailable } = this.waiting
    this.waiting = undefined
    try {
      const text = await request()
      if (generation === this.generation && text.trim()) display(text.trim())
    } catch {
      if (generation === this.generation) unavailable()
    } finally {
      samples.fill(0)
    }
  }
  commit(samples: Float32Array, request: () => Promise<void>) {
    this.seal()
    this.tail = this.tail.then(async () => {
      try {
        if (!this.signal.aborted) await request()
      } finally {
        samples.fill(0)
      }
    })
    return this.tail
  }
  finish() {
    this.seal()
    return this.tail
  }
}
