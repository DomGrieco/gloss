import { z } from 'zod'
import type { GuardDetail, Rewrite } from './schema'
import type { Runner } from './editor'

// Includes model startup and both passes of each example on CPU-only
// machines. Foreground work still interrupts the background process.
export const TRIAL_TIMEOUT_MS = 8 * 60_000

// The search space is data. A transcript can affect a score or select a
// family of edits, but can never become a system instruction or executable.
export const hint = z.enum(['focus', 'precision', 'intent', 'scope'])
export type Hint = z.infer<typeof hint>
export const instructions: Record<Hint, string> = {
  focus:
    'Use one short sentence per thought, in order. Remove conversational lead-ins, restarts and filler. Preserve the rest as closely as possible.',
  precision:
    'Before returning, check every name, number and identifier against the source in order. Keep their spelling and repeat a name where it distinguishes two references.',
  intent:
    'Start polite action requests directly with their verb. Keep each real question verbatim with its question mark. Do not resolve it, even as an instruction. Copy tentative sentences starting with Maybe, Perhaps or Eventually verbatim. Preserve every qualifier.',
  scope:
    'Copy all constraints verbatim in their own sentences, including negative clauses, unchanged details and limits. Do not turn a positive sentence into a negative one.',
}
const families: Record<GuardDetail, Hint> = {
  format: 'focus',
  length: 'focus',
  identifier: 'precision',
  number: 'precision',
  name: 'precision',
  uncertainty: 'intent',
  restriction: 'scope',
  action: 'scope',
  question: 'intent',
  coverage: 'focus',
  vocabulary: 'precision',
  selection: 'scope',
}
export const recipe = z
  .array(hint)
  .max(2)
  .refine((list) => new Set(list).size === list.length)
export const shippedHints: Hint[] = ['intent']

export function withHints(runner: Runner, hints: Hint[]): Runner {
  if (!hints.length) return runner
  const extra = hints.map((h) => instructions[h]).join('\n')
  return {
    embed: runner.embed,
    complete(request, model, signal) {
      if (request.task !== 'edit') return runner.complete(request, model, signal)
      return runner.complete({ ...request, system: request.system + '\n' + extra }, model, signal)
    },
  }
}

export type Sample = { text: string; detail?: GuardDetail }
export type Trial = { current: Hint[]; samples: Sample[]; turn: number }
const score = z.number().int().min(0).max(100)
export const reportSchema = z.strictObject({
  candidate: recipe,
  before: score,
  after: score,
  tests: score,
  regressions: score,
  validationBefore: score,
  validationAfter: score,
  samples: score,
  promoted: z.boolean(),
})
export type Report = z.infer<typeof reportSchema>
type Example = { text: string; keep?: RegExp[] }
const practice: Example[] = [
  {
    text: 'Okay, so, could you please suggest some names for Orchard? Keep the current design.',
    keep: [/Orchard/, /names/i, /design/i],
  },
  {
    text: 'I just want you to fix the calendar. The calendar is, um, loading twice. Leave the search box alone.',
    keep: [/calendar/i, /twice/i, /search/i, /alone/i],
  },
]
const validation: Example[] = [
  {
    text: 'Could you simplify the settings panel? Do not remove the backup button.',
    keep: [/settings/i, /backup/i, /not remove/i],
  },
  {
    text: 'Well, I mean, can you update Cedar to wait 14 seconds before retrying? What happens if the upload stops?',
    keep: [/Cedar/, /14 seconds/i, /upload/i, /\?/],
  },
  {
    text: 'Maybe later we could add labels to the map. For now keep the route list unchanged.',
    keep: [/maybe/i, /later/i, /labels/i, /route/i, /unchanged/i],
  },
]
function propose({ samples, current, turn }: Trial) {
  const order = hint.options.filter((h) => !current.includes(h))
  const weight = (h: Hint) => samples.filter((s) => s.detail && families[s.detail] === h).length
  order.sort((a, b) => weight(b) - weight(a))
  // Rotate after a rejection so the same failure cannot monopolize search.
  const selected = order[turn % order.length]
  return [...current.slice(-1), selected]
}

const filler =
  /^(?:okay[ ,]|well[ ,]|so[ ,]|i (?:just )?want (?:you )?to |(?:would|could|can) you )|\b(?:um+|uh+|you know|i mean)\b/i
function quality(test: Example, output: Rewrite) {
  if (output.reason === 'unavailable') throw new Error('Local evaluation unavailable')
  if (
    !['refined', 'unchanged'].includes(output.reason) ||
    output.retained ||
    output.reviewSelection ||
    test.keep?.some((pattern) => !pattern.test(output.text))
  )
    return 0
  const words = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/\b(?:okay|well|could|would|please|mean|just|want|some|know)\b/g, '')
        .match(/[\p{L}\p{N}]{4,}/gu) ?? []
    )
  const source = words(test.text),
    result = words(output.text)
  const overlap = [...source].filter((w) => result.has(w)).length
  if (overlap < source.size * 0.7 || result.size - overlap > Math.max(2, source.size * 0.25)) return 0
  // Mere novelty, shorter output and verbatim repetition earn no bonus.
  if (test.text.trim() === output.text.trim()) return 1
  return filler.test(test.text) && !filler.test(output.text) ? 2 : 1
}
export async function evaluate(
  trial: Trial,
  edit: (text: string, hints: Hint[]) => Promise<Rewrite>
): Promise<Report> {
  const candidate = propose(trial)
  let regressions = 0,
    improvement = false,
    validated = true
  async function compare(batch: Example[], heldOut = false) {
    let before = 0,
      after = 0
    for (const item of batch) {
      const old = quality(item, await edit(item.text, trial.current))
      const next = quality(item, await edit(item.text, candidate))
      if (next < old) regressions++
      if (heldOut && !next) validated = false
      if (!heldOut && next > old && next === 2) improvement = true
      before += old
      after += next
    }
    return { before, after }
  }
  const training = [...trial.samples.slice(0, 3), ...practice]
  const { before, after } = await compare(training)
  const held = await compare(validation, true)
  return {
    candidate,
    before,
    after,
    validationBefore: held.before,
    validationAfter: held.after,
    tests: training.length + validation.length,
    samples: training.length - practice.length,
    regressions,
    promoted: improvement && after > before && !regressions && validated && held.after >= held.before,
  }
}
