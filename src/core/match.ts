import { keyOf, type Entry, type Match, type Term } from './schema'

export type Embed = (s: string, dictionary: boolean) => Promise<readonly number[]>
export type Candidate = Match & { score: number; soundMatch?: boolean }

const stop = new Set(
  'a an above across after all also am an and any are as at be been before bit both but by can could did do does doing each even every exactly for from get give go had has have help how i if in into is it its just keep let like make me more my need no not of on one only or our out over please put really same should so some still take than that the them then there these they this those through to too try up use very want was way we when where which while will with without would you your'.split(
    ' '
  )
)
function words(s: string) {
  return new Set(
    (
      keyOf(s)
        .replace(/\b(two|twice|duplicate[ds]?|double|more than once)\b/g, 'duplicate')
        .match(/[\p{L}\p{N}]+/gu) ?? []
    )
      .filter((w) => w.length > 2 && !stop.has(w))
      .map((w) =>
        w
          .replace(/ies$/, 'y')
          .replace(/(ing|ed|ers|es|s)$/, '')
          .replace(/([a-z])\1$/, '$1')
      )
  )
}
function intersection(a: Set<string>, b: Set<string>) {
  let n = 0
  for (const w of a) if (b.has(w)) n++
  return n
}

export function termPattern(term: string) {
  const safe = term
    .replace(/[.*+?^`{}()|[\]\\]/g, '\\$&')
    .replace(/['’]/g, "['’]")
    .replace(/[ -]/g, '[ \\u2010-\\u2014-]')
  return new RegExp(`(?<![\\p{L}\\p{N}_])${safe}(?![\\p{L}\\p{N}_])`, 'iu')
}
export function termForms(entry: Term) {
  return new RegExp([entry.term, ...(entry.forms ?? [])].map((s) => termPattern(s).source).join('|'), 'iu')
}

// Speech can split a long word into several near-homophones. Use this as a
// retrieval hint only. Never auto-replace anything in the original transcript.
function soundHints(text: string) {
  const result = new Set<string>()
  const tokens = keyOf(text).match(/[a-z]+/g) ?? []
  for (let i = 0; i < tokens.length; i++) {
    let fragment = ''
    for (const token of tokens.slice(i, i + 3)) {
      fragment += token
      if (fragment.length >= 8 && fragment.length <= 30)
        result.add(fragment.replace(/[dt]/g, 't').replace(/[bp]/g, 'p'))
    }
  }
  return result
}

function segments(text: string) {
  const parts = text.match(/[^.!?\n]+[.!?]*/gu) ?? []
  const result: string[] = []
  for (const str of parts) {
    for (let tail = str.trim(); tail;) {
      const at = tail.length > 420 ? Math.max(240, tail.lastIndexOf(' ', 420)) : tail.length
      const phrase = tail.slice(0, at).trim()
      if (words(phrase).size >= 2) result.push(phrase)
      tail = tail.slice(at).trim()
    }
  }
  if (text.length < 520 && result.length > 1) result.push(text)
  return result.slice(0, 96)
}

function dot(a: readonly number[], b: readonly number[]) {
  let ab = 0,
    aa = 0,
    bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return ab / (Math.sqrt(aa * bb) || 1)
}

// These are the only strings that may enter the reusable vector cache.
// The input comes from the selected dictionary, never a recording.
export function dictionaryTexts(entry: Entry) {
  return [entry.example, entry.term + '. ' + entry.definition] as const
}

// Index examples as well as definitions. A speaker may describe a symptom
// without saying any word in the formal name. No transcript vectors are cached.
export async function rank(
  text: string,
  entries: Entry[],
  embed: Embed,
  signal?: AbortSignal
): Promise<Candidate[]> {
  if (!entries.length || words(text).size < 2) return []
  const clauses = segments(text)
  if (!clauses.length) return []
  const queries = []
  for (const evidence of clauses) {
    signal?.throwIfAborted()
    queries.push({
      evidence,
      tokens: words(evidence),
      hints: soundHints(evidence),
      vector: await embed(evidence, false),
    })
  }
  const candidates: Candidate[] = []
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (termForms(entry).test(text)) continue
    const tokens = words(`${entry.term} ${entry.example} ${entry.definition}`)
    const [example, meaning] = dictionaryTexts(entry)
    const vector = await embed(example, true)
    const definition = await embed(meaning, true)
    const sound = keyOf(entry.term).replace(/[ -]/g, '').replace(/[dt]/g, 't').replace(/[bp]/g, 'p')
    let best = -1,
      evidence = '',
      soundMatch = false
    for (const q of queries) {
      const common = intersection(q.tokens, tokens)
      const lexical = common / Math.max(4, Math.min(q.tokens.size, 10))
      const similarity = Math.max(dot(q.vector, vector), dot(q.vector, definition))
      const score = Math.max(q.hints.has(sound) ? 0.96 : 0, similarity + 0.24 * Math.min(1, lexical))
      if (q.hints.has(sound)) soundMatch = true
      if (score > best) {
        best = score
        evidence = q.evidence
      }
    }
    candidates.push({ ...entry, evidence, score: best, ...(soundMatch ? { soundMatch: true } : {}) })
  }
  return candidates.sort((a, b) => b.score - a.score)
}

export function shortlist(ranked: Candidate[]): Candidate[] {
  if (!ranked.length || ranked[0].score < 0.79) return []
  const covered = new Map<string, number>()
  return ranked
    .filter((c) => {
      const n = covered.get(c.evidence) ?? 0
      covered.set(c.evidence, n + 1)
      if (n < 3 && c.score >= 0.69 && (c.score >= 0.78 || ranked[0].score > 1.06)) return true
      return c.score >= Math.max(0.74, ranked[0].score - 0.18)
    })
    .slice(0, 10)
}
