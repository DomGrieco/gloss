import { ProviderError, type CatalogEntry } from '../../core/providers'
import { pcmWave } from '../../core/audio'
import { formatFor } from '../../core/formats'
import type { Completion } from '../../core/editor'
import { obj, str } from './catalog'
import { requestJson, withoutEcho, type Access, type Transport } from './http'

const invalid = () =>
  new ProviderError('The model did not return a complete draft. Try another model or split the input.')
const items = (raw: unknown) => (Array.isArray(raw) ? raw.map(obj) : [])
const schemaFor = (request: Completion) => {
  // Some compatible and Anthropic models reject maxItems. The local
  // validator enforces the three-term limit for every model.
  const result = formatFor(request.task, request.size)
  if (request.task === 'choose')
    return { ...result, properties: { selected: { type: 'array', items: { type: 'integer' } } } }
  return result
}
function extract(raw: unknown, access: Access) {
  const payload = obj(raw)
  switch (access.kind) {
    case 'gemini': {
      const choice = items(payload.candidates)[0]
      if (!choice || (choice.finishReason && choice.finishReason !== 'STOP')) throw invalid()
      return items(obj(choice.content).parts)
        .filter((p) => !p.thought)
        .map((p) => str(p.text))
        .join('')
    }
    case 'anthropic': {
      if (
        payload.stop_reason &&
        payload.stop_reason !== 'end_turn' &&
        payload.stop_reason !== 'stop_sequence'
      )
        throw invalid()
      return items(payload.content)
        .filter((c) => c.type === 'text')
        .map((c) => str(c.text))
        .join('')
    }
    case 'openai': {
      if (payload.status !== 'completed') throw invalid()
      return items(payload.output)
        .filter((c) => c.type === 'message')
        .flatMap((c) => items(c.content))
        .filter((c) => c.type === 'output_text')
        .map((c) => str(c.text))
        .join('')
    }
    default: {
      const first = items(payload.choices)[0]
      if (!first || (first.finish_reason && first.finish_reason !== 'stop')) throw invalid()
      const message = obj(first.message)
      if (message.refusal) throw invalid()
      return str(message.content)
    }
  }
}

// Keep the provider default on unknown releases and on Pro models,
// where requesting minimal reasoning can be an invalid argument.
function flashConfig(id: string) {
  if (/^gemini-2\.5-flash(?:-lite)?$/.test(id)) return { thinkingBudget: 0 }
  if (/^gemini-(?:3-flash-preview|3\.1-flash-lite|3\.5-flash-lite|3\.6-flash)$/.test(id))
    return { thinkingLevel: 'MINIMAL' }
  return undefined
}

export async function completeOnline(
  fetcher: Transport,
  access: Access,
  model: CatalogEntry,
  request: Completion,
  signal: AbortSignal
) {
  if (model.purpose !== 'rewrite' || access.kind === 'deepgram')
    throw new ProviderError('Choose a text model for writing.')
  const schema = schemaFor(request)
  const strict = model.format === 'schema'
  const system = strict
    ? request.system
    : request.system +
      '\nReturn only valid JSON matching this schema, without code fences.\n' +
      JSON.stringify(schema)
  const budget = Math.min(model.output ?? 16384, Math.max(1536, request.maxTokens + 1024))
  const id = model.id
  let path: string, body: unknown
  switch (access.kind) {
    case 'gemini': {
      path = '/models/' + encodeURIComponent(id) + ':generateContent'
      body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: request.user }] }],
        generationConfig: {
          maxOutputTokens: budget,
          thinkingConfig: flashConfig(id),
          ...(strict ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}),
        },
      }
      break
    }
    case 'anthropic': {
      path = '/messages'
      body = {
        model: id,
        system,
        max_tokens: budget,
        messages: [{ role: 'user', content: request.user }],
        ...(strict ? { output_config: { format: { type: 'json_schema', schema } } } : {}),
      }
      break
    }
    case 'openai': {
      path = '/responses'
      body = {
        model: id,
        instructions: system,
        input: request.user,
        max_output_tokens: budget,
        store: false,
        ...(strict
          ? { text: { format: { type: 'json_schema', name: 'gloss_' + request.task, strict: true, schema } } }
          : {}),
      }
      break
    }
    default: {
      path = '/chat/completions'
      const format = strict
        ? { type: 'json_schema', json_schema: { name: 'gloss_' + request.task, strict: true, schema } }
        : model.format === 'json'
          ? { type: 'json_object' }
          : undefined
      body = {
        model: id,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: request.user },
        ],
        max_tokens: budget,
        stream: false,
        ...(format ? { response_format: format } : {}),
      }
    }
  }
  const raw = await requestJson(fetcher, access, path, signal, {
    body: JSON.stringify(body),
    mime: 'application/json',
  })
  // Never execute tools, pick a different vendor or retry a billable call.
  const value = extract(raw, access)
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1')
  let decoded: unknown
  try {
    decoded = JSON.parse(value)
  } catch {
    throw invalid()
  }
  return withoutEcho(decoded, access.key)
}

export async function transcribeOnline(
  fetcher: Transport,
  access: Access,
  model: CatalogEntry,
  samples: Float32Array,
  signal: AbortSignal,
  language = 'en'
) {
  if (model.purpose !== 'speech') throw new ProviderError('Select a transcription model.')
  const wave = pcmWave(samples)
  try {
    if (access.kind === 'deepgram') {
      const params = new URLSearchParams({
        model: model.id,
        ...(language === 'auto' ? { detect_language: 'true' } : { language }),
        punctuate: 'true',
        smart_format: 'true',
      })
      const response = obj(
        await requestJson(fetcher, access, '/listen?' + params, signal, { body: wave, mime: 'audio/wav' })
      )
      const channel = items(obj(response.results).channels)[0]
      const best = items(channel?.alternatives)[0]
      if (typeof best?.transcript !== 'string') throw invalid()
      return best.transcript.trim()
    }
    if (access.kind === 'openai' || access.kind === 'compatible') {
      const form = new FormData()
      form.set('file', new Blob([wave], { type: 'audio/wav' }), 'dictation.wav')
      form.set('model', model.id)
      if (language !== 'auto') form.set('language', language)
      if (access.kind === 'openai' && model.id.includes('diarize')) form.set('chunking_strategy', 'auto')
      const answer = obj(await requestJson(fetcher, access, '/audio/transcriptions', signal, { body: form }))
      if (typeof answer.text !== 'string') throw invalid()
      return answer.text.trim()
    }
    throw new ProviderError('Unsupported speech provider.')
  } finally {
    wave.fill(0)
    samples.fill(0)
  }
}
