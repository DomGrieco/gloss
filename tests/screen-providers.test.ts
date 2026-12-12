import assert from 'node:assert/strict'
import test from 'node:test'
import {
  catalogEntry,
  ProviderError,
  providers,
  supportsImages,
  type CatalogEntry,
  type Kind,
} from '../src/core/providers'
import { entryFromModel } from '../src/desktop/providers/catalog'
import { completeOnline } from '../src/desktop/providers/inference'
import type { Transport } from '../src/desktop/providers/http'

const model: CatalogEntry = {
  id: 'writer',
  name: 'Writer',
  purpose: 'rewrite',
  imageInput: true,
  format: 'schema',
}
const request = { task: 'edit' as const, system: 'Edit.', user: 'Make it clear.', maxTokens: 80 }
const images = ['/9j/4AAQ', '/9j/4QAR']
const signal = new AbortController().signal
const access = (kind: Kind) => ({ kind, base: providers[kind].base || 'http://127.0.0.1:8080/v1', key: '' })

test('live image capability overrides supplemental metadata and old catalog defaults', () => {
  const id = 'claude-sonnet-4-5'
  const metadata = { anthropic: { models: { [id]: { modalities: { input: ['text', 'image'] } } } } }
  assert.equal(entryFromModel('anthropic', { id }, metadata)?.imageInput, true)
  const live = entryFromModel(
    'anthropic',
    { id, capabilities: { image_input: { supported: false } } },
    metadata
  )!
  assert.equal(supportsImages('anthropic', catalogEntry.parse(live)), false)
  for (const input of [['text'], ['text', 'image']]) {
    assert.equal(
      entryFromModel('openrouter', { id, architecture: { input_modalities: input } })?.imageInput,
      input.includes('image')
    )
  }
  for (const [kind, id] of [
    ['gemini', 'gemini-4-neon'],
    ['gemini', 'gemini-4-hydrogen'],
    ['gemini', 'gemini-2.5-flash'],
    ['anthropic', 'claude-3-5-sonnet-latest'],
    ['openai', 'gpt-4o-mini'],
    ['openai', 'gpt-5'],
  ] as const) {
    const cached = catalogEntry.parse({ id, name: id, purpose: 'rewrite' })
    assert.equal(supportsImages(kind, cached), true)
    assert.equal(supportsImages(kind, { ...cached, imageInput: false }), false)
    assert.equal(supportsImages('compatible', cached), false)
  }
  assert.equal(supportsImages('openai', { ...model, imageInput: undefined }), false)
  assert.equal(supportsImages('deepgram', model), false)
  assert.equal(supportsImages('gemini', { ...model, purpose: 'speech' }), false)
})

for (const kind of ['gemini', 'anthropic', 'openai', 'openrouter', 'nous', 'compatible'] as const) {
  test(kind + ' sends ordered JPEGs only on the selected edit and never retries', async () => {
    const target = access(kind)
    const calls: { url: string; body: string }[] = []
    const transport: Transport = async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body) })
      return new Response(null, { status: 400 })
    }
    for (const attachments of [images, undefined])
      await assert.rejects(
        completeOnline(transport, target, model, request, signal, attachments),
        ProviderError
      )
    assert.equal(calls.length, 2)
    const body = JSON.parse(calls[0].body)
    const plain = JSON.parse(calls[1].body)
    const text = { type: 'text', text: request.user }
    const urls = images.map((data) => 'data:image/jpeg;base64,' + data)
    let path
    if (kind === 'gemini') {
      path = '/models/writer:generateContent'
      assert.deepEqual(body.contents, [
        {
          role: 'user',
          parts: [
            { text: request.user },
            ...images.map((data) => ({ inlineData: { mimeType: 'image/jpeg', data } })),
          ],
        },
      ])
      assert.deepEqual(plain.contents, [{ role: 'user', parts: [{ text: request.user }] }])
      body.contents = plain.contents
    } else if (kind === 'openai') {
      path = '/responses'
      assert.equal(body.store, false)
      assert.deepEqual(body.input, [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: request.user },
            ...urls.map((image_url) => ({ type: 'input_image', image_url, detail: 'auto' })),
          ],
        },
      ])
      assert.equal(plain.input, request.user)
      body.input = plain.input
    } else {
      path = kind === 'anthropic' ? '/messages' : '/chat/completions'
      const blocks =
        kind === 'anthropic'
          ? images.map((data) => ({
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data },
            }))
          : urls.map((url) => ({ type: 'image_url', image_url: { url } }))
      assert.deepEqual(body.messages.at(-1), { role: 'user', content: [text, ...blocks] })
      assert.equal(plain.messages.at(-1).content, request.user)
      body.messages.at(-1).content = request.user
    }
    assert.deepEqual(body, plain)
    for (const call of calls) assert.equal(call.url, target.base + path)
  })
}

test('invalid images, unsupported writers and non-edit tasks never reach transport', async () => {
  let calls = 0
  const transport: Transport = async () => {
    calls++
    throw new Error()
  }
  const run = (data: string[], writer = model, task: 'choose' | 'organize' | 'edit' = 'edit') =>
    assert.rejects(
      completeOnline(transport, access('gemini'), writer, { ...request, task }, signal, data),
      ProviderError
    )
  for (const data of [
    [''],
    ['YWJjZA=='],
    ['/9j/!AAA'],
    ['/9j/4A='],
    ['/9j/' + 'A'.repeat(2_000_000)],
    [...images, ...images],
  ])
    await run(data)
  await run(images, { ...model, imageInput: false })
  await run(images, model, 'choose')
  await run(images, model, 'organize')
  assert.equal(calls, 0)
})
