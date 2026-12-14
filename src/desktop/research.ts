import { evaluate, type Trial } from '../core/research'
import { refine, type Runner } from '../core/refine'
import { BUNDLED, defaults } from '../core/schema'
import { createRunner } from './models'

// Exercise the same single-pass editor as an API profile. Both completion
// and embedding are bound to local weights. No provider accounts are loaded.
export async function runTrial(directory: string, trial: Trial, signal: AbortSignal) {
  const local = createRunner(directory)
  const runner: Runner = {
    embed: local.embed,
    complete: (request, _, abort) => local.complete(request, BUNDLED, abort),
  }
  const profile = {
    ...defaults([]).profiles[3],
    vocabulary: false,
    model: { connection: crypto.randomUUID(), id: 'offline-evaluation' },
  }
  try {
    return await evaluate(trial, async (text, hints) => {
      signal.throwIfAborted()
      return refine(text, profile, [], runner, signal, undefined, { route: { style: 'prompt' }, hints })
    })
  } finally {
    await local.dispose()
  }
}
