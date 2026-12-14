import { runTrial } from './research'
import { TRIAL_TIMEOUT_MS, type Trial } from '../core/research'

process.once('disconnect', () => process.exit())
process.once('message', async (data: Trial) => {
  const signal = AbortSignal.timeout(TRIAL_TIMEOUT_MS)
  try {
    process.send?.(await runTrial(process.argv[2], data, signal))
  } catch {
    process.send?.(signal.aborted ? 'timeout' : null)
  }
})
