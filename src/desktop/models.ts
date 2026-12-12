import { join } from 'node:path'
import {
  getLlama,
  LlamaChatSession,
  LlamaLogLevel,
  type LlamaEmbeddingContext,
  type LlamaModel,
} from 'node-llama-cpp'
import type { Runner } from '../core/refine'
import { formatFor } from '../core/formats'
import { BUNDLED } from '../core/schema'
import { ollama } from './ollama'

export const CHAT_FILE = 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
export const EMBED_FILE = 'bge-small-en-v1.5-q8_0.gguf'

export function createRunner(dir: string): Runner & { dispose: () => Promise<void> } {
  let backend: ReturnType<typeof getLlama> | undefined
  const llama = () =>
    (backend ??= getLlama({ build: 'never', skipDownload: true, logLevel: LlamaLogLevel.disabled }))
  let encoder: LlamaEmbeddingContext | undefined
  let writer: LlamaModel | undefined
  const vocabulary = new Map<string, readonly number[]>()
  return {
    async embed(text, dictionary) {
      const cached = dictionary && vocabulary.get(text)
      if (cached) return cached
      if (!encoder) {
        const model = await (await llama()).loadModel({ modelPath: join(dir, EMBED_FILE) })
        encoder = await model.createEmbeddingContext({ contextSize: 512 })
      }
      const { vector } = await encoder.getEmbeddingFor(text)
      if (dictionary) {
        if (vocabulary.size >= 4500) vocabulary.clear()
        vocabulary.set(text, vector)
      }
      return vector
    },
    async complete(request, model, signal) {
      if (model !== BUNDLED) return ollama(request, model, signal)
      const l = await llama()
      writer ??= await l.loadModel({ modelPath: join(dir, CHAT_FILE), loadSignal: signal })
      const promptSize = writer.tokenize(request.system).length + writer.tokenize(request.user).length
      const needed = promptSize + request.maxTokens + 256
      if (needed > 24576) throw new Error('Prompt too long')
      const context = await writer.createContext({
        contextSize: Math.max(4096, needed),
        createSignal: signal,
      })
      try {
        const session = new LlamaChatSession({
          contextSequence: context.getSequence(),
          systemPrompt: request.system,
        })
        const grammar = await l.createGrammarForJsonSchema<ReturnType<typeof formatFor>>(
          formatFor(request.task, request.size)
        )
        const res = await session.prompt(request.user, {
          grammar,
          temperature: 0,
          signal,
          maxTokens: request.maxTokens,
        })
        return grammar.parse(res)
      } finally {
        await context.dispose()
      }
    },
    async dispose() {
      if (backend) await (await backend).dispose()
    },
  }
}
