import { utilityProcess } from 'electron'
import { join } from 'node:path'
import type { Trial } from '../core/research'

// Never service provider requests on this channel. Terminate the independent
// native model process as soon as foreground work takes priority.
export function localExperiment(vendor: string, trial: Trial, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<unknown>((resolve, reject) => {
    const child = utilityProcess.fork(
      join(import.meta.dirname, 'research-worker.mjs'),
      [join(vendor, 'models')],
      { serviceName: 'Gloss prompt evaluation', stdio: 'ignore' }
    )
    const timer = setTimeout(stop, 180000)
    let ended = false
    function stop(result?: unknown) {
      if (ended) return
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      child.kill()
      if (result) resolve(result)
      else reject(new Error('Evaluation stopped'))
    }
    function cancel() {
      stop()
    }
    child.once('exit', cancel)
    child.once('error', cancel)
    child.once('message', stop)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      child.postMessage(trial)
    } catch {
      stop()
    }
  })
}
