import { VocabularyWarmup } from './vocabulary-warmup'
import { createRunner } from './models'
import { refine, type Runner } from '../core/refine'
import type { Context, Pack, Profile } from '../core/schema'

const runner = createRunner(process.argv[2])
process.once('disconnect', () => process.exit())
type Job = { text: string; profile: Profile; packs: Pack[]; context: Context }
type Reply = { reply: true; output?: unknown; failed?: boolean }
type Prepare = { dictionary: string[] }
const warmup = new VocabularyWarmup(runner.embed)
let waiting: ((message: Reply) => void) | undefined

// Each job is serial. Keep API credentials in the main process and pass
// through only the fixed input and the resulting JSON for this job.
const remote: Runner = {
  embed: runner.embed,
  complete: (request) =>
    new Promise((resolve, reject) => {
      if (waiting) return reject(new Error('A request is already in progress'))
      waiting = (message) => {
        waiting = undefined
        if (message.failed) reject(new Error('Provider unavailable'))
        else resolve(message.output)
      }
      process.send?.({ request })
    }),
}
process.on('message', async (data: Job | Reply | Prepare) => {
  if ('reply' in data) {
    waiting?.(data)
    return
  }
  if ('dictionary' in data) return warmup.prepare(data.dictionary)
  try {
    const selected = typeof data.profile.model === 'string' ? runner : remote
    const result = await warmup.edit(() =>
      refine(
        data.text,
        data.profile,
        data.packs,
        selected,
        AbortSignal.timeout(1790000),
        (message) => process.send?.({ message }),
        data.context
      )
    )
    process.send?.({ result })
  } catch {
    process.send?.({ failed: true })
  }
})
