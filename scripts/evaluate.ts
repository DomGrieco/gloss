import { resolve } from 'node:path'
import { createRunner } from '../src/desktop/models'
import { starter } from '../src/core/library'
import { BUNDLED, defaults, selectedTerms } from '../src/core/schema'
import { rank, shortlist } from '../src/core/match'
import { refine } from '../src/core/refine'

import { scenarios } from './scenarios'
const model = process.env.GLOSS_EVAL_MODEL || BUNDLED
const runner = createRunner(resolve('vendor/models'))
const profile = { ...defaults(starter).profiles[0], model }
const entries = selectedTerms(profile, starter)
const count = Number(process.env.GLOSS_EVAL_COUNT) || scenarios.length
let hits = 0,
  checked = 0,
  abstentions = 0,
  correctAbstentions = 0
try {
  for (const [title, text, expected] of scenarios.slice(0, count)) {
    if (process.argv.includes('--rank') && !expected.length) continue
    checked++
    const start = performance.now()
    const ranked = await rank(text, entries, runner.embed)
    const near = shortlist(ranked)
    const found = expected.every((e) => near.some((c) => c.term === e))
    console.log(
      title,
      found ? 'ok' : 'MISS',
      Math.round(performance.now() - start) + 'ms',
      ranked
        .slice(0, 4)
        .map((m) => m.term + ' ' + m.score.toFixed(2))
        .join(' | '),
      expected
    )
    if (process.argv.includes('--rank')) {
      hits += Number(found)
      continue
    }
    const result = await refine(text, profile, starter, runner, AbortSignal.timeout(120000))
    const right =
      expected.length === result.used.length && expected.every((e) => result.used.some((m) => m.term === e))
    const success = right && !['guarded', 'unavailable'].includes(result.reason)
    if (success) hits++
    if (!expected.length) {
      abstentions++
      correctAbstentions += Number(success)
    }
    console.log(
      ' ',
      result.reason,
      Math.round(performance.now() - start) + 'ms',
      result.used.map((m) => m.term),
      result.text
    )
  }
  console.log(
    process.argv.includes('--rank') ? 'All wanted terms retrieved:' : 'Exact final term sets:',
    hits,
    'of',
    checked
  )
  if (abstentions) console.log('No added terminology requested:', correctAbstentions, 'of', abstentions)
} finally {
  await runner.dispose()
}
