import { fork } from 'node:child_process'
import { join } from 'node:path'
import { TRIAL_TIMEOUT_MS, type Trial } from '../core/research'

export class ExperimentFailure extends Error {
  get notice() {
    if (this.message === 'timeout') return 'The local check took too long.'
    if (this.message === 'model') return 'The local model couldn’t finish the check.'
    return 'The local testing process stopped.'
  }
}

// Never service provider requests on this channel. Terminate the independent
// native model process as soon as foreground work takes priority.
export function localExperiment(vendor: string, trial: Trial, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<unknown>((resolve, reject) => {
    // Give the model loader an ordinary Node process, as in the local
    // research CLI. Its native binding checks start their own Node children.
    const child = fork(join(import.meta.dirname, 'research-worker.mjs'), [join(vendor, 'models')], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const timer = setTimeout(() => stop(undefined, 'timeout'), TRIAL_TIMEOUT_MS + 5000)
    let ended = false
    function stop(result?: unknown, reason = 'stopped') {
      if (ended) return
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      child.kill()
      if (result) resolve(result)
      else reject(new ExperimentFailure(reason))
    }
    function cancel() {
      stop()
    }
    child.once('exit', (code, signal) => {
      if (!ended) console.warn('Gloss local check exited before replying', { code, signal })
      stop(undefined, 'exit')
    })
    child.once('error', () => stop(undefined, 'launch'))
    child.once('message', (message) => {
      if (message === 'timeout') stop(undefined, 'timeout')
      else stop(message, 'model')
    })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      child.send(trial, (error) => {
        if (error) stop(undefined, 'launch')
      })
    } catch {
      stop()
    }
  })
}
