import type { Connections } from './providers/connections'
import type { Completion } from '../core/editor'
import { modelTitle, connectionIssue } from '../core/providers'
import { utilityProcess } from 'electron'
import { join } from 'node:path'
import { BUNDLED, BUNDLED_NAME, type Context, type Pack, type Profile, type Rewrite } from '../core/schema'

// One foreground request. Inference never blocks window events. Kill only
// our own child on cancellation, timeout or close, including native model loads.
export class RewriteHost {
  private child?: Electron.UtilityProcess
  private idle?: NodeJS.Timeout
  constructor(
    private vendor: string,
    private connections: Connections
  ) {}

  run(
    text: string,
    profile: Profile,
    packs: Pack[],
    signal: AbortSignal,
    progress: (message: string) => void,
    context: Context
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
    signal.throwIfAborted()
    if (!this.child) {
      const child = utilityProcess.fork(
        join(import.meta.dirname, 'worker.mjs'),
        [join(this.vendor, 'models')],
        { serviceName: 'Gloss local model', stdio: 'ignore' }
      )
      this.child = child
      child.once('exit', () => {
        if (this.child === child) this.child = undefined
      })
    }
    const child = this.child
    return new Promise<Rewrite>((resolve, reject) => {
      let problem: string | undefined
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
        else resolve(problem ? { ...result, problem } : result)
      }
      const failed = () => done(fallback)
      const cancel = () => {
        this.stop()
        failed()
      }
      const ask = async (request: Completion) => {
        if (typeof profile.model === 'string' || problem || signal.aborted)
          return { reply: true, failed: true }
        try {
          const output = await this.connections.complete(profile.model, request, signal)
          return { reply: true, output }
        } catch (e) {
          problem = connectionIssue(e)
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
    this.child?.kill()
    this.child = undefined
  }
}
