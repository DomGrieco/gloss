import type { Connections } from './providers/connections'
import type { Completion } from '../core/editor'
import { modelTitle, connectionIssue, ProviderError, type RewriteIssue } from '../core/providers'
import { utilityProcess } from 'electron'
import { join } from 'node:path'
import { dictionaryTexts } from '../core/match'
import {
  BUNDLED,
  BUNDLED_NAME,
  selectedTerms,
  type Context,
  type Pack,
  type Profile,
  type Rewrite,
} from '../core/schema'

// One foreground request. Inference never blocks window events. Kill only
// our own child on cancellation, timeout or close, including native model loads.
export class RewriteHost {
  private child?: Electron.UtilityProcess
  private idle?: NodeJS.Timeout
  constructor(
    private vendor: string,
    private connections: Connections
  ) {}

  private worker() {
    if (!this.child) {
      const child = utilityProcess.fork(
        join(import.meta.dirname, 'worker.mjs'),
        [join(this.vendor, 'models')],
        { serviceName: 'Gloss local model', stdio: 'ignore' }
      )
      this.child = child
      // A speculative worker can fail before a foreground job owns it.
      child.once('error', () => {
        if (this.child === child) this.child = undefined
      })
      child.once('exit', () => {
        if (this.child === child) this.child = undefined
      })
    }
    return this.child
  }

  // Prepare only local dictionary vectors. No recording, memory, app
  // context or credentials go to this process until a rewrite is requested.
  prepare(profile: Profile, packs: Pack[]) {
    if (typeof profile.model === 'string' || !profile.vocabulary) return
    const dictionary = selectedTerms(profile, packs).flatMap(dictionaryTexts)
    if (!dictionary.length) return
    try {
      this.worker().postMessage({ dictionary })
      clearTimeout(this.idle)
      this.idle = setTimeout(() => this.stop(), 120000)
    } catch {
      // Normal editing can recreate a worker if preparation failed.
      this.stop()
    }
  }

  keepWarm() {
    this.idle?.refresh()
  }

  run(
    text: string,
    profile: Profile,
    packs: Pack[],
    signal: AbortSignal,
    progress: (message: string) => void,
    context: Context,
    images: readonly string[] = [],
    accounts = this.connections.snapshot()
  ): Promise<Rewrite> {
    const fallback: Rewrite = {
      route: context.route,
      text,
      used: [],
      reason: 'unavailable',
      engine: profile.model === BUNDLED ? BUNDLED_NAME : modelTitle(profile.model),
    }
    if (profile.style === 'verbatim')
      return Promise.resolve({ ...fallback, reason: 'raw', engine: '', route: context.route })
    clearTimeout(this.idle)
    this.idle = undefined
    signal.throwIfAborted()
    const child = this.worker()
    return new Promise<Rewrite>((resolve, reject) => {
      let problem: { problem: string; issue: RewriteIssue } | undefined
      let closed = false
      const done = (result: Rewrite) => {
        if (closed) return
        closed = true
        signal.removeEventListener('abort', cancel)
        child.off('message', message)
        child.off('exit', failed)
        child.off('error', failed)
        this.idle = setTimeout(() => this.stop(), 120000)
        if (signal.aborted) reject(signal.reason)
        else resolve(problem ? { ...fallback, ...problem } : result)
      }
      const failed = () => done(fallback)
      const cancel = () => {
        this.stop()
        failed()
      }
      const sent = new Set<number>()
      const ask = async (request: Completion) => {
        if (typeof profile.model === 'string' || problem || signal.aborted)
          return { reply: true, failed: true }
        try {
          // Image bytes stay in main. The worker can refer only to the
          // current take's slots, once each, on a final editing request.
          const selected = (request.imageSlots ?? []).map((slot) => {
            if (request.task !== 'edit' || !Number.isInteger(slot) || !images[slot] || sent.has(slot))
              throw new ProviderError('Screen selection unavailable.', 'selection')
            sent.add(slot)
            return images[slot]
          })
          const output = await this.connections.complete(profile.model, request, signal, selected, accounts)
          return { reply: true, output }
        } catch (e) {
          problem = { problem: connectionIssue(e), issue: e instanceof ProviderError ? e.issue : 'provider' }
          return { reply: true, failed: true }
        }
      }
      const message = (data: { message?: string; result?: Rewrite; request?: Completion }) => {
        if (data.request)
          void ask(data.request)
            .then((reply) => {
              if (!closed && this.child === child && !signal.aborted) child.postMessage(reply)
            })
            .catch(failed)
        else if (data.message) progress(data.message)
        else done(data.result ?? fallback)
      }
      signal.addEventListener('abort', cancel, { once: true })
      child.on('message', message)
      child.once('exit', failed)
      child.once('error', failed)
      try {
        child.postMessage({ text, profile, packs, context })
      } catch {
        cancel()
      }
    })
  }
  stop() {
    clearTimeout(this.idle)
    this.idle = undefined
    this.child?.kill()
    this.child = undefined
  }
}
