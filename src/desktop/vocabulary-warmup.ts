import type { Embed } from '../core/match'

// The native encoder has one context. A draft takes priority over speculative
// indexing in either arrival order, even during cancellation or model load.
export class VocabularyWarmup {
  private pending = Promise.resolve()
  private generation = 0
  private editing = false

  constructor(private embed: Embed) {}

  prepare(dictionary: string[]) {
    if (this.editing) return
    const version = ++this.generation
    this.pending = this.pending
      .then(async () => {
        for (const text of dictionary) {
          if (version !== this.generation) return
          await this.embed(text, true)
        }
      })
      .catch(() => {
        // The real request handles any model failure and retains the transcript.
      })
  }

  async edit<T>(run: () => Promise<T>) {
    if (this.editing) throw new Error('A draft is already being edited.')
    this.editing = true
    this.generation++
    try {
      await this.pending
      return await run()
    } finally {
      this.editing = false
    }
  }
}
