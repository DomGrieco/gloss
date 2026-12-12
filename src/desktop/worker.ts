import { VocabularyWarmup } from './vocabulary-warmup'
import { createRunner } from './models'
import { refine, type Runner } from '../core/refine'
import type { Context, Pack, Profile } from '../core/schema'

const runner = createRunner(process.argv[2])
const port = process.parentPort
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
      port.postMessage({ request })
    }),
}
port.on('message', async ({ data }: { data: Job | Reply | Prepare }) => {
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
        (message) => port.postMessage({ message }),
        data.context
      )
    )
    port.postMessage({ result })
  } catch {
    port.postMessage({ failed: true })
  }
})
