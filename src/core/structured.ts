import { modelTitle } from '../core/providers'
import { distributeCues, screenInput } from './screen-cues'
import { z } from 'zod'
import {
  BUNDLED,
  BUNDLED_NAME,
  MAX_OUTPUT,
  keyOf,
  type Context,
  type Match,
  type Pack,
  type Profile,
  type Rewrite,
} from './schema'
import {
  checkOutput,
  chooseTerms,
  editShort,
  fidelity,
  grounding,
  tentative,
  postponed,
  politeRequest,
  correction,
  type Runner,
} from './editor'
import { headings, type Heading } from './formats'
import type { Candidate } from './match'

const partSchema = z.strictObject({
  section: z.enum(Object.keys(headings) as Heading[]),
  text: z.string().trim().min(1),
})
type Part = { source?: string; section: Heading; text: string; used: Match[]; kept: boolean }

// Every source unit is assigned exactly once. Batches never discard a tail,
// even when the dictation has no punctuation or a single very long sentence.
export function batches(source: string, limit = 2900) {
  const result: string[][] = []
  let batch: string[] = [],
    used = 0
  const push = (s: string) => {
    if (!s) return
    if (batch.length && (used + s.length > limit || batch.length >= 25)) {
      result.push(batch)
      batch = []
      used = 0
    }
    batch.push(s)
    used += s.length
  }
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  for (const { segment } of segmenter.segment(source)) {
    let s = segment.trim()
    while (s.length > 540) {
      const at = s.lastIndexOf(' ', 530)
      const cut = at >= 200 ? at : 529
      push(s.slice(0, cut))
      s = s.slice(cut).trim()
    }
    push(s)
  }
  if (batch.length) result.push(batch)
  return result
}

// Drop exact repeated passages before a model can rephrase each copy
// differently. Keep adjacent corrections, near matches and isolated clauses.
// Compare full source rather than embeddings so a changed digit always survives.
export function uniquePassages(source: string) {
  const lines = [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(source)].map(
    (s) => s.segment
  )
  const seen = new Set<string>()
  const repeat = Array<boolean>(lines.length).fill(false)
  const normalized = lines.map((s) => s.trim())
  for (let i = 0; i + 1 < lines.length; i++) {
    const pair = normalized[i] + '\n' + normalized[i + 1]
    if (pair.length < 60 || correction.test(pair)) continue
    if (seen.has(pair)) repeat[i] = repeat[i + 1] = true
    else seen.add(pair)
  }
  return lines.filter((_, i) => !repeat[i]).join('')
}

// Only discard entire hesitation fragments. Never strip words from a
// sentence that carries a subject, action, qualification or quoted text.
export function withoutHesitations(source: string) {
  const hesitation =
    /^(?:(?:and|but|so|also|i|i['’]m|we|we['’]re|um+|uh+|erm+|hmm+|you know|i mean)[,\s. …-]*)+$/i
  const lines = [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(source)]
  let closingQuote = ''
  return (
    lines
      .filter(({ segment }, index) => {
        // A dictated quotation may span several sentences. Keep it intact
        // before the editor checks exact wording against the cleaned input.
        const quoted = !!closingQuote
        for (const mark of segment.match(/["“”`]/g) ?? []) {
          if (mark === closingQuote) closingQuote = ''
          else if (!closingQuote) closingQuote = mark === '“' ? '”' : mark
        }
        if (quoted) return true
        const line = segment.trim()
        // A trailing conversational check-in adds no new decision to
        // a brief. A standalone question still belongs to the speaker.
        if (
          index > 0 &&
          index === lines.length - 1 &&
          /^(?:does (?:that|this) make sense|(?:do )?you (?:know|see) what I mean)\??$/i.test(line)
        )
          return false
        return line.length > 80 || !/\b(?:um+|uh+|erm+|hmm+|i mean)\b/i.test(line) || !hesitation.test(line)
      })
      .map(({ segment }) => segment)
      .join('')
      .trim() || source
  )
}

const test =
  /\b(verify|regression|unit test|acceptance criteria|benchmark|smoke test|make sure it works|test (?:it|this|the|that))\b/i
const limits =
  /\b(must|avoid|don['’]t|do not|only|please keep|never|without|keep the|no changes|unchanged|make sure)\b/i
export function sectionFor(s: string, first = false): Heading {
  if (correction.test(s)) return 'correction'
  if (postponed.test(s)) return 'later'
  if (tentative.test(s) || (s.endsWith('?') && !politeRequest.test(s))) return 'questions'
  if (test.test(s)) return 'check'
  if (limits.test(s)) return 'constraints'
  if (first || /\b(the (?:main )?goal|what I want to achieve)\b/i.test(s)) return 'goal'
  if (/\b(currently|right now|used to|because|previously|the problem)\b/i.test(s)) return 'context'
  return 'work'
}

function covered(sentences: string[], text: string) {
  const tokens = new Set(keyOf(text).match(/[\p{L}\p{N}]{4,}/gu))
  return sentences.every((s) => {
    const anchors = keyOf(s).match(/[\p{L}\p{N}]{4,}/gu) ?? []
    if (anchors.length < 2) return true
    return anchors.filter((w) => tokens.has(w)).length >= Math.max(1, anchors.length * 0.22)
  })
}

export function restoreParts(
  sentences: string[],
  raw: unknown,
  terms: Candidate[],
  packs: Pack[],
  engine: string,
  first: boolean,
  cues?: Context['screen']
): Part[] {
  const parts: Part[] = []
  const proposals = z.record(z.string(), z.unknown()).safeParse(raw)
  for (const [i, source] of sentences.entries()) {
    const value = proposals.success ? proposals.data['s' + (i + 1)] : undefined
    const parsed = partSchema.safeParse(value)
    const retain = () =>
      parts.push({
        source,
        section: sectionFor(source, first && i === 0),
        text: source,
        used: [],
        kept: true,
      })
    if (!parsed.success) {
      retain()
      continue
    }
    const { section, text } = parsed.data
    const output = checkOutput(source, { text }, terms, packs, engine, false, cues)
    const correctionHere = correction.test(source)
    const valid =
      output.reason !== 'guarded' &&
      covered([source], text) &&
      (!tentative.test(source) || tentative.test(text) || text.endsWith('?')) &&
      (!postponed.test(source) || postponed.test(text) || section === 'later') &&
      (!correctionHere || correction.test(text) || section === 'correction')
    if (!valid) retain()
    else {
      let kind = section
      if (correctionHere) kind = 'correction'
      else if (postponed.test(source)) kind = 'later'
      else if (tentative.test(source) && !['questions', 'later', 'context'].includes(kind)) kind = 'questions'
      else if (kind === 'questions' && politeRequest.test(source) && !tentative.test(source))
        kind = sectionFor(source, first && i === 0)
      else if (test.test(source) && kind === 'work') kind = 'check'
      else if (
        /\b(?:only (?:a )?(?:plan|proposal|outline)|(?:plan|proposal|outline) only|do not|must not|don't)\b/i.test(
          source
        ) &&
        kind === 'work'
      )
        kind = 'constraints'
      else if (kind === 'goal' && !first) kind = 'work'
      parts.push({ source, section: kind, text, used: output.used, kept: false })
    }
  }
  return parts
}

// Speech engines often turn a pause after a correction cue into a full
// stop. Rejoin the instruction before regrouping, even across model batches.
const correctionCue =
  /^(?:(?:okay|wait|so|actually|no)[.,\s]+)?(?:(?:one |a )?(?:(?:last|small|quick|final|minor) )?correction|change of plan|on second thought|scratch that|ignore what I said)[,.!:\s]*$/i
function groupCorrections(parts: Part[]) {
  const output: Part[] = []
  for (let i = 0; i < parts.length; i++) {
    const current = parts[i],
      next = parts[i + 1]
    const cue = current.source ?? current.text
    if (!next || !correctionCue.test(cue) || correctionCue.test(next.source ?? next.text)) {
      output.push(current)
      continue
    }
    const preface = /\b(?:scratch|ignore)\b/i.test(cue) ? cue + ' ' : ''
    output.push({
      ...next,
      section: 'correction',
      text: preface + next.text,
      source: cue + ' ' + (next.source ?? next.text),
    })
    i++
  }
  return output
}

export function assemble(input: Part[], projectName?: string, keepRepeats = false) {
  const parts = groupCorrections(input)
  const seen = new Set<string>(),
    sections: string[] = []
  const used = new Map<string, Match>()
  let retained = 0
  for (const section of [
    'goal',
    'correction',
    'context',
    'work',
    'constraints',
    'check',
    'questions',
    'later',
  ] as const) {
    const lines: string[] = []
    for (const p of parts) {
      if (p.section !== section) continue
      // Fold only verbatim repetitions in the same section. Distinct
      // source instructions can lead to the same model output.
      const id = JSON.stringify([section, p.source ?? p.text])
      if (!keepRepeats && seen.has(id)) continue
      seen.add(id)
      if (p.kept) retained++
      lines.push(p.text)
      for (const m of p.used) used.set(m.term, m)
    }
    if (!lines.length) continue
    const title = section === 'goal' && projectName ? headings.goal + ' · ' + projectName : headings[section]
    const paragraph = section === 'goal' && lines.length <= 2
    sections.push(
      '## ' + title + '\n' + (paragraph ? lines.join(' ') : lines.map((s) => '- ' + s).join('\n'))
    )
  }
  return { text: sections.join('\n\n'), used: [...used.values()], retained, sections: sections.length }
}

const organizer = `You are a meticulous line editor for voice prompts. For each numbered line s1, s2, etc, return the SAME key containing its section and edited text. One source per line. Edit only the content of that line. Do not move information between lines. Never add assumptions, new steps, tests or questions. Remove filler, false starts and repetition. Use the provided terminology only on the line that describes it. Preserve the exact intent. Never include a line ID, continuation note or editing annotation in the text.
Section tags: goal = desired outcome, context = background, work = requested actions, constraints = limits, check = verification, questions = unresolved decisions only (polite requests belong with work), later = deferred ideas, correction = change to earlier details. Use only relevant tags.
Input {"s1":"Um, let's wait until images scroll into view before loading them.","s2":"And then maybe eventually add a gallery."} with term "lazy loading"
Output {"s1":{"section":"work","text":"Use lazy loading so images load when they scroll into view."},"s2":{"section":"later","text":"Consider a gallery later."}}`

export async function organize(
  source: string,
  profile: Profile,
  packs: Pack[],
  runner: Runner,
  signal: AbortSignal,
  context: Context,
  progress: (msg: string) => void,
  structured: boolean
): Promise<Rewrite> {
  const engine = profile.model === BUNDLED ? BUNDLED_NAME : modelTitle(profile.model)
  // “Move this event” can refer to a different card each time.
  const keepRepeats = !!context.screen?.length
  const groups = batches(structured && !keepRepeats ? uniquePassages(source) : source)
  const selections = distributeCues(
    context.screen,
    groups.map((lines) => lines.join(' '))
  )
  const parts: Part[] = []
  let successful = 0
  for (const [i, sentences] of groups.entries()) {
    signal.throwIfAborted()
    progress(`${structured ? 'Organizing' : 'Editing'} part ${i + 1} of ${groups.length}…`)
    const chunk = sentences.join(' ')
    try {
      if (!structured) {
        const output = await editShort(
          chunk,
          profile,
          packs,
          runner,
          signal,
          { ...context, screen: selections[i] },
          () => {}
        )
        parts.push({
          text: output.text,
          used: output.used,
          section: 'work',
          kept: output.reason === 'guarded',
        })
        successful++
        continue
      }
      const terms = await chooseTerms(chunk, profile, packs, runner, signal, context)
      const screen = screenInput(selections[i])
      const input = {
        ...grounding(context),
        ...screen.data,
        terms: terms.map((t) => t.term),
        sentences: Object.fromEntries(sentences.map((text, j) => ['s' + (j + 1), text])),
      }
      const output = await runner.complete(
        {
          task: 'organize',
          size: sentences.length,
          system: [organizer, fidelity, screen.instruction].filter(Boolean).join('\n'),
          user: JSON.stringify(input),
          maxTokens: Math.max(900, Math.min(4600, chunk.length + 500)),
        },
        modelTitle(profile.model),
        signal
      )
      const restored = restoreParts(sentences, output, terms, packs, engine, i === 0, selections[i])
      if (restored.some((p) => !p.kept)) successful++
      parts.push(...restored)
    } catch {
      signal.throwIfAborted()
      // On a failed chunk preserve source and keep working. If the model
      // never came up, avoid retrying it for every remaining window.
      if (i === 0 && !successful) throw new Error('Model unavailable')
      parts.push(...restoreParts(sentences, null, [], packs, engine, i === 0))
    }
  }
  signal.throwIfAborted()
  const result = structured
    ? assemble(parts, context.route.projectName, keepRepeats)
    : {
        text: parts.map((p) => p.text).join('\n\n'),
        used: parts.flatMap((p) => p.used),
        retained: parts.filter((p) => p.kept).length,
      }
  if (!successful || !result.text || result.text.length > MAX_OUTPUT)
    return {
      reason: 'guarded',
      guardDetail: result.text.length > MAX_OUTPUT ? 'length' : 'coverage',
      text: source,
      used: [],
      engine,
    }
  return { ...result, reason: 'refined', engine }
}
