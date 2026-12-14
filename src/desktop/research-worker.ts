import { runTrial } from './research'
import type { Trial } from '../core/research'

process.parentPort.once('message', async ({ data }: { data: Trial }) => {
  try {
    process.parentPort.postMessage(await runTrial(process.argv[2], data, AbortSignal.timeout(175000)))
  } catch {
    process.parentPort.postMessage(null)
  }
})
