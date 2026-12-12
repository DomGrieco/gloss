import { request } from 'node:http'
import { z } from 'zod'
import type { Completion } from '../core/refine'
import { formatFor } from '../core/formats'

// Fixed loopback target, no proxies, redirects, automatic pulls or hosted models.
function local(path: 'tags' | 'show' | 'chat', body: unknown, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: 11434,
        path: '/api/' + path,
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        signal,
        agent: false,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy()
          reject(new Error('Local model request failed'))
          return
        }
        let bytes = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 2 * 1024 * 1024) {
            res.destroy()
            reject(new Error('Response too large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(new Error('Invalid response'))
          }
        })
      }
    )
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}
const metadata = z.object({ remote_host: z.string().nullish(), remote_model: z.string().nullish() })
const tag = metadata.extend({ name: z.string(), size: z.number() })
const show = metadata.extend({ capabilities: z.array(z.string()) })
export function installed(value: unknown): string[] {
  const result = z.object({ models: z.array(tag) }).safeParse(value)
  if (!result.success) return []
  return result.data.models
    .filter(
      (m) =>
        m.size > 1_000_000 &&
        !m.remote_host &&
        !m.remote_model &&
        /^[a-zA-Z0-9][a-zA-Z0-9/._:-]{0,127}$/.test(m.name) &&
        !/cloud|embed/i.test(m.name)
    )
    .map((m) => m.name)
}

export async function localModels(signal = AbortSignal.timeout(2500)): Promise<string[]> {
  try {
    return installed(await local('tags', undefined, signal))
  } catch {
    return []
  }
}
export async function ollama(input: Completion, model: string, signal: AbortSignal) {
  if (!(await localModels(signal)).includes(model)) throw new Error('Model is not installed')
  const info = show.parse(await local('show', { model }, signal))
  if (info.remote_host || info.remote_model || !info.capabilities.includes('completion'))
    throw new Error('Local chat model required')
  const result = await local(
    'chat',
    {
      model,
      stream: false,
      format: formatFor(input.task, input.size),
      ...(info.capabilities.includes('thinking') ? { think: false } : {}),
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
      options: {
        temperature: 0,
        num_ctx: Math.max(8192, Math.min(24576, input.user.length + input.maxTokens + 1024)),
        num_predict: input.maxTokens,
      },
    },
    signal
  )
  const { message, done, done_reason } = z
    .object({
      done: z.boolean(),
      done_reason: z.string().optional(),
      message: z.object({ content: z.string() }),
    })
    .parse(result)
  if (!done || done_reason === 'length') throw new Error('Incomplete model output')
  return JSON.parse(message.content) as unknown
}
