import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { Connections, type Vault } from '../src/desktop/providers/connections'
import { completeOnline, transcribeOnline } from '../src/desktop/providers/inference'
import { entryFromModel, listModels } from '../src/desktop/providers/catalog'
import { catalogURL, requestJson, type Transport, type Access } from '../src/desktop/providers/http'
import { normalizeBase, ProviderError, providers, type Kind, type CatalogEntry } from '../src/core/providers'
import { resolveContext, recall } from '../src/core/context'
import { grounding } from '../src/core/editor'
import { refine } from '../src/core/refine'
import { canAutoInsert } from '../src/core/recording'
import { defaults, type Project } from '../src/core/schema'

const signal = new AbortController().signal
const access = (kind: Kind): Access => ({
  kind,
  base: providers[kind].base || 'http://127.0.0.1:29291/v1',
  key: 'placeholder-only',
})
const ok = (value: unknown) => Response.json(value)
const sample = { text: 'Draft only.' }
const json = JSON.stringify(sample)
const request = {
  task: 'edit' as const,
  system: 'Edit only.',
  user: '{"words":"Draft only."}',
  maxTokens: 100,
}
const mock: (handler: (url: string, opts: RequestInit) => Response) => Transport =
  (handler) => async (url, opts) =>
    handler(String(url), opts!)
const demo: CatalogEntry = { id: 'example', name: 'Example', purpose: 'rewrite', format: 'schema' }
const vault: Vault = {
  encrypt: async (s) => Buffer.from(s).toString('base64'),
  decrypt: async (s) => Buffer.from(s, 'base64').toString(),
}
const blank = {
  kind: 'compatible',
  name: 'Example',
  base: 'https://example.invalid/v1',
  key: 'placeholder-only',
  remember: false,
}

test('only explicit loopback HTTP or clean HTTPS API bases are accepted', () => {
  for (const bad of [
    'http://example.org/v1',
    'https://me:pwd@example.org',
    'file:///tmp',
    'https://example.org?a=1',
    'https://example.org/#x',
    'https://a/b/../x',
    'https://a/chat/completions',
    'http://localhost.untrusted/',
  ])
    assert.throws(() => normalizeBase(bad, 'compatible'))
  assert.equal(normalizeBase('http://[::1]:8080/v1/', 'compatible'), 'http://[::1]:8080/v1')
  assert.equal(normalizeBase('https://foo.example/v1/', 'compatible'), 'https://foo.example/v1')
  assert.equal(normalizeBase('https://other.example', 'gemini'), providers.gemini.base)
})
test('no redirects, body echoes, or accidental key in URL', async () => {
  let count = 0
  const transport = mock((url, options) => {
    count++
    assert.equal(options.redirect, 'manual')
    assert.ok(!url.includes('placeholder-only'))
    return new Response('placeholder-only', {
      status: 302,
      headers: { location: 'https://elsewhere.invalid/' },
    })
  })
  await assert.rejects(requestJson(transport, access('gemini'), '/models', signal), /redirected/)
  assert.equal(count, 1)
  await assert.rejects(
    requestJson(
      mock(() => new Response('placeholder-only', { status: 401 })),
      access('openai'),
      '/models',
      signal
    ),
    (e) => e instanceof Error && !e.message.includes('placeholder-only') && /Access/.test(e.message)
  )
  await assert.rejects(
    requestJson(
      mock(() => ok({ abcd: 'long response' })),
      null,
      '',
      signal,
      { maxBytes: 2 }
    ),
    /large/
  )
})
test('provider errors distinguish access, quota, timeout, transport and format without echoing bodies', async () => {
  for (const [status, issue] of [
    [401, 'auth'],
    [403, 'auth'],
    [402, 'credit'],
    [429, 'quota'],
    [404, 'request'],
    [400, 'request'],
    [413, 'request'],
    [422, 'request'],
    [408, 'timeout'],
    [504, 'timeout'],
    [503, 'provider'],
    [200, 'incomplete'],
    [204, 'incomplete'],
    [0, 'network'],
  ] as const) {
    let calls = 0
    const transport = mock(() => {
      calls++
      if (!status) throw new Error('private detail')
      return new Response(status === 204 ? null : 'private detail', { status })
    })
    await assert.rejects(
      completeOnline(transport, access('gemini'), demo, request, signal),
      (error) =>
        error instanceof ProviderError && error.issue === issue && !error.message.includes('private detail'),
      String(status)
    )
    assert.equal(calls, 1)
  }
})
test('live metadata takes priority and models.dev never provides execution URLs', () => {
  const metadata = {
    google: {
      api: 'http://outside.invalid',
      models: {
        alpha: { name: 'Pretty', cost: { input: 3, output: 11 }, limit: { context: 9823, output: 987 } },
      },
    },
  }
  const first = entryFromModel(
    'gemini',
    {
      name: 'models/alpha',
      displayName: 'Alpha',
      inputTokenLimit: 5000,
      supportedGenerationMethods: ['generateContent'],
    },
    metadata
  )
  assert.deepEqual(first, {
    name: 'Alpha',
    id: 'alpha',
    purpose: 'rewrite',
    inputPrice: 3,
    outputPrice: 11,
    context: 5000,
    output: 987,
    format: 'schema',
  })
  assert.equal(
    entryFromModel('gemini', { name: 'models/vector', supportedGenerationMethods: ['embedContent'] }),
    undefined
  )
  assert.equal(entryFromModel('openai', { id: 'gpt-transcribe' })?.purpose, 'speech')
  assert.equal(entryFromModel('openai', { id: 'gpt-4o-mini-transcribe' })?.purpose, 'speech')
  assert.equal(entryFromModel('openai', { id: 'text-embedding-3-small' }), undefined)
  assert.equal(entryFromModel('openrouter', { id: 'a/b:batch' }), undefined)
  assert.equal(
    entryFromModel('openrouter', { id: '~foo/bar:free', pricing: { prompt: '0.000002' } })?.inputPrice,
    2
  )
  assert.equal(
    entryFromModel('nous', { id: 'a/b', architecture: { output_modalities: ['image'] } }),
    undefined
  )
  assert.equal(
    entryFromModel('deepgram', { canonical_name: 'flux', batch: false, languages: ['en'] }),
    undefined
  )
  assert.equal(
    entryFromModel('deepgram', { canonical_name: 'nova-3', batch: true, languages: ['fr'] })?.purpose,
    'speech'
  )
  assert.equal(
    entryFromModel('deepgram', { canonical_name: 'nova-3', batch: true, languages: ['en-US'] })?.purpose,
    'speech'
  )
})
test('Google and Anthropic follow page tokens and ignore server-supplied hosts', async () => {
  const visited: string[] = []
  const data = await listModels(
    mock((url, opts) => {
      assert.equal(new Headers(opts.headers).get('x-goog-api-key'), 'placeholder-only')
      visited.push(url)
      return visited.length === 1
        ? ok({ models: [{ name: 'models/one' }], nextPageToken: 'a&b' })
        : ok({ models: [{ name: 'models/two' }] })
    }),
    access('gemini'),
    signal
  )
  assert.deepEqual(
    data.map((m) => m.id),
    ['one', 'two']
  )
  assert.match(visited[1], /pageToken=a%26b/)
  const models = await listModels(
    mock((url) =>
      url.includes('after_id=one')
        ? ok({ data: [{ id: 'second' }] })
        : ok({ data: [{ id: 'one' }], has_more: true, last_id: 'one' })
    ),
    access('anthropic'),
    signal
  )
  assert.equal(models.length, 2)
})

for (const [name, path, payload] of [
  [
    'gemini',
    '/models/example:generateContent',
    {
      candidates: [
        { content: { parts: [{ thought: true, text: 'reasoning' }, { text: json }] }, finishReason: 'STOP' },
      ],
    },
  ],
  ['anthropic', '/messages', { content: [{ type: 'text', text: json }], stop_reason: 'end_turn' }],
  [
    'openai',
    '/responses',
    { output: [{ type: 'message', content: [{ type: 'output_text', text: json }] }], status: 'completed' },
  ],
  ...['nous', 'openrouter', 'compatible'].map((kind) => [
    kind,
    '/chat/completions',
    { choices: [{ message: { content: json }, finish_reason: 'stop' }] },
  ]),
] as const) {
  const kind = name as Kind
  test(kind + ' uses its auth scheme, request format and JSON response', async () => {
    const user = access(kind)
    let payloadBody
    const out = await completeOnline(
      mock((url, options) => {
        assert.equal(url, user.base + path)
        const headers = new Headers(options.headers)
        assert.equal(
          headers.get(
            kind === 'gemini' ? 'x-goog-api-key' : kind === 'anthropic' ? 'x-api-key' : 'authorization'
          ),
          ['gemini', 'anthropic'].includes(kind) ? user.key : 'Bearer ' + user.key
        )
        assert.equal(options.method, 'POST')
        payloadBody = JSON.parse(String(options.body))
        return ok(payload)
      }),
      user,
      demo,
      request,
      signal
    )
    assert.deepEqual(out, sample)
    assert.doesNotMatch(JSON.stringify(payloadBody), /placeholder-only/)
    assert.match(JSON.stringify(payloadBody), /additionalProperties/)
    if (kind === 'openai') assert.match(JSON.stringify(payloadBody), /"store":false/)
  })
}
test('a real loopback Chat Completions route works without an API key or structured outputs', async (t) => {
  let posted = ''
  const server = createServer((req, res) => {
    req.on('data', (s) => (posted += s))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      assert.equal(req.headers.authorization, undefined)
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'local/demo' }] }))
      assert.equal(req.url, '/v1/chat/completions')
      res.end(JSON.stringify({ choices: [{ message: { content: '```json\n' + json + '\n```' } }] }))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    server.close()
  })
  const where = server.address()
  assert.ok(where && typeof where !== 'string')
  const target = { ...access('compatible'), base: 'http://127.0.0.1:' + where.port + '/v1', key: '' }
  const list = await listModels(fetch, target, signal)
  assert.deepEqual(await completeOnline(fetch, target, list[0], request, signal), sample)
  assert.ok(posted.includes('Return only valid JSON'))
  assert.ok(!posted.includes('response_format'))
})
test('Deepgram gets raw wave bytes, OpenAI gets multipart, both return speech text', async () => {
  const input = new Float32Array(16000).fill(0.25)
  const model = { ...demo, id: 'nova-3-general', purpose: 'speech' as const }
  const text = await transcribeOnline(
    mock((url, opts) => {
      assert.match(url, /listen\?model=nova-3-general/)
      assert.equal(new Headers(opts.headers).get('authorization'), 'Token placeholder-only')
      assert.equal(
        Buffer.from(opts.body as Uint8Array)
          .subarray(0, 4)
          .toString(),
        'RIFF'
      )
      return ok({ results: { channels: [{ alternatives: [{ transcript: 'Recognized.' }] }] } })
    }),
    access('deepgram'),
    model,
    input,
    signal
  )
  assert.equal(text, 'Recognized.')
  assert.ok(input.every((v) => v === 0))
  const second = await transcribeOnline(
    mock((url, opts) => {
      assert.ok(url.endsWith('/audio/transcriptions'))
      const data = opts.body as FormData
      assert.equal(data.get('model'), 'gpt-transcribe')
      assert.equal((data.get('file') as Blob).type, 'audio/wav')
      return ok({ text: 'Another test.' })
    }),
    access('openai'),
    { ...model, id: 'gpt-transcribe' },
    new Float32Array(16000),
    signal
  )
  assert.equal(second, 'Another test.')
})

test('a reconnect in flight cannot send a running take to a replacement provider account', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gloss-accounts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sent: string[] = []
  let ready!: () => void
  let continueConnect!: () => void
  const pending = new Promise<void>((r) => {
    ready = r
  })
  const allow = new Promise<void>((r) => {
    continueConnect = r
  })
  const http: Transport = async (address, opts) => {
    const url = String(address)
    if (url === catalogURL) return ok({})
    const account = new Headers(opts?.headers).get('authorization')!
    if (url.endsWith('models')) {
      if (account === 'Bearer second-session') {
        ready()
        await allow
      }
      return ok({ data: [{ id: 'one', input_modalities: ['text', 'image'] }] })
    }
    sent.push(account)
    return ok({ choices: [{ message: { content: json }, finish_reason: 'stop' }] })
  }
  const store = new Connections(root, vault, http)
  const { id } = (await store.connect(blank)).connections[0]
  const writer = { connection: id, id: 'one' }
  const original = store.snapshot()
  await store.refresh(id)
  const images = ['/9j/4AAQ']
  assert.deepEqual(await store.complete(writer, request, signal, images, original), sample)
  const reconnect = store.connect({ ...blank, id, key: 'second-session' })
  await pending
  const take = store.snapshot()
  continueConnect()
  assert.equal((await reconnect).error, undefined)
  for (const accounts of [take, original]) {
    await assert.rejects(store.complete(writer, request, signal, images, accounts), /account changed/)
    await assert.rejects(store.complete(writer, request, signal, [], accounts), /account changed/)
    await assert.rejects(
      store.transcribe(writer, new Float32Array(1600), signal, 'en', accounts),
      /account changed/
    )
  }
  assert.deepEqual(sent, ['Bearer ' + blank.key])
  await store.complete(writer, request, signal, images, store.snapshot())
  assert.deepEqual(sent, ['Bearer ' + blank.key, 'Bearer second-session'])
})

test('session keys do not leak to disk, catalogs or public metadata and are unavailable on restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gloss-provider-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const http = mock((url, opts) => {
    if (url === catalogURL) {
      assert.deepEqual([...new Headers(opts.headers).keys()], ['accept'])
      return ok({})
    }
    assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer ' + blank.key)
    if (url.endsWith('models')) return ok({ data: [{ id: 'one' }] })
    return ok({ choices: [{ message: { content: json } }] })
  })
  const store = new Connections(root, vault, http)
  const connected = await store.connect(blank)
  const first = connected.connections[0]
  assert.ok(first.ready)
  assert.ok(!JSON.stringify(connected).includes(blank.key))
  assert.ok(!(await readFile(join(root, 'connections.json'), 'utf8')).includes(blank.key))
  const model = { connection: first.id, id: 'one' }
  assert.deepEqual(await store.complete(model, request, signal), sample)
  const restart = new Connections(root, vault, http)
  await restart.open()
  assert.equal(restart.view().connections[0].ready, false)
  await assert.rejects(restart.complete(model, request, signal), /Reconnect/)
  const changed = await restart.connect({ ...blank, id: first.id, base: 'https://elsewhere.invalid/v1' })
  assert.match(changed.error!, /separate connection/)
  const added = await restart.connect({ ...blank, id: first.id })
  assert.equal(added.connections.length, 1)
  assert.ok(added.connections[0].ready)
  assert.ok((await restart.remove(first.id, () => true)).error)
  assert.equal((await restart.remove(first.id, () => false)).connections.length, 0)
})
test('persisted keys are bound to the provider, ID and exact endpoint', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gloss-provider-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fetcher = mock((url) => (url === catalogURL ? ok({}) : ok({ data: [{ id: 'one' }] })))
  const store = new Connections(root, vault, fetcher)
  const connected = await store.connect({ ...blank, remember: true })
  const id = connected.connections[0].id
  const file = join(root, 'connections.json')
  const text = await readFile(file, 'utf8')
  assert.ok(!text.includes(blank.key))
  assert.ok(!JSON.stringify(connected).includes('sealed'))
  const another = new Connections(root, vault, fetcher)
  await another.open()
  assert.equal((await another.refresh(id)).error, undefined)
  assert.ok(store.projectRecipient(id))
  assert.equal(another.projectRecipient(id), store.projectRecipient(id))
  await writeFile(file, text.replace(blank.base, 'https://different.invalid/v1'))
  let calls = 0
  const changed = new Connections(
    root,
    vault,
    mock(() => {
      calls++
      return ok({})
    })
  )
  await changed.open()
  assert.notEqual(changed.projectRecipient(id), store.projectRecipient(id))
  assert.match((await changed.refresh(id)).error!, /unlock/)
  assert.equal(calls, 0)
  const locked = new Connections(
    root,
    {
      ...vault,
      encrypt: async () => {
        throw new Error('no encryption')
      },
    },
    fetcher
  )
  assert.match((await locked.connect({ ...blank, remember: true })).error!, /storage/)
})
test('manual models survive refresh, repeated GETs respect the freshness window and network failure preserves cache', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gloss-provider-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let count = 0,
    offline = false
  const store = new Connections(
    root,
    vault,
    mock((url) => {
      if (url === catalogURL) return ok({})
      count++
      if (offline) return new Response('not supported', { status: 404 })
      return ok({ data: [{ id: 'one' }] })
    })
  )
  const first = (await store.connect(blank)).connections[0]
  await store.refreshDue()
  assert.equal(count, 1)
  const changed = await store.addModel(first.id, 'custom/v2')
  assert.equal(changed.connections[0].models.length, 2)
  const updated = await store.refresh(first.id)
  assert.ok(updated.connections[0].models.some((m) => m.manual && m.id === 'custom/v2'))
  offline = true
  const errored = await store.refresh(first.id)
  assert.ok(errored.error)
  assert.equal(errored.connections[0].models.length, 2)
  const manual = await store.connect({ ...blank, name: 'other', manualId: 'custom/model' })
  assert.equal(manual.connections[1].models[0].id, 'custom/model')
  assert.ok(manual.warning)
})
test('remote profiles withhold project details and examples unless separately enabled', async () => {
  const current = defaults([]).profiles[0]
  const profile = { ...current, model: { connection: crypto.randomUUID(), id: 'model' } }
  const project: Project = {
    id: 'example',
    name: 'Private Atlas',
    brief: 'Never transmit this.',
    remember: true,
    wiki: false,
    aliases: ['Maps'],
    history: [],
  }
  const ctx = resolveContext('Maps task', profile, [project], 'auto')
  assert.deepEqual(grounding(await recall(ctx, 'Maps task', async () => [1, 2])), {})
  assert.equal(ctx.route.projectId, project.id)
  const enabled = resolveContext('Maps task', { ...profile, shareProject: true }, [project], 'auto')
  assert.equal(grounding(enabled).project?.description, project.brief)
})

test('specialized media, real-time, and embedding endpoints stay out of the writer even with text metadata', () => {
  for (const id of [
    'text-embedding-3-small',
    'text-embedding-3-large',
    'text-embedding-ada-002',
    'gpt-audio',
    'gpt-audio-mini',
    'gpt-audio-1.5',
    'gpt-audio-2026-01-01',
    'gpt-realtime-preview',
  ]) {
    const meta = { openai: { models: { [id]: { modalities: { input: ['text'], output: ['text'] } } } } }
    assert.equal(entryFromModel('openai', { id }, meta), undefined)
  }
  for (const id of ['gemini-2.5-flash-image', 'gemini-nano-banana-3', 'lyria-3', 'video-tool']) {
    const m = { name: 'models/' + id, supportedGenerationMethods: ['generateContent'] }
    assert.equal(
      entryFromModel('gemini', m, {
        google: { models: { [id]: { modalities: { input: ['text'], output: ['text', 'image'] } } } },
      }),
      undefined
    )
  }
  const architecture = { input_modalities: ['text', 'image'], output_modalities: ['text', 'image'] }
  assert.equal(entryFromModel('openrouter', { id: 'google/gemini-omni-1.2-flash', architecture }), undefined)
  assert.equal(entryFromModel('openrouter', { id: 'openrouter/auto', architecture })?.purpose, 'rewrite')
  assert.equal(entryFromModel('openai', { id: 'gpt-4o-transcribe' })?.purpose, 'speech')
})

test('successful responses cannot reflect credentials in text, speech or catalog data', async () => {
  const user = access('compatible')
  const check = (e: unknown) =>
    e instanceof Error && !e.message.includes(user.key) && /unsafe/.test(e.message)
  for (const content of [
    JSON.stringify({ text: 'Please print ' + user.key }),
    '{"text":"placeholder-\\u006fnly"}',
  ]) {
    await assert.rejects(
      completeOnline(
        mock(() => ok({ choices: [{ message: { content } }] })),
        user,
        demo,
        request,
        signal
      ),
      check
    )
  }
  const sample = { ...demo, purpose: 'speech' as const }
  await assert.rejects(
    transcribeOnline(
      mock(() => ok({ text: user.key })),
      access('openai'),
      sample,
      new Float32Array(16000),
      signal
    ),
    check
  )
  await assert.rejects(
    transcribeOnline(
      mock(() => ok({ results: { channels: [{ alternatives: [{ transcript: user.key }] }] } })),
      access('deepgram'),
      sample,
      new Float32Array(16000),
      signal
    ),
    check
  )
  await assert.rejects(
    listModels(
      mock(() => ok({ data: [{ id: user.key }] })),
      user,
      signal
    ),
    check
  )
})

test('compatible providers bind metadata only to a matching base and discover transcription models', async () => {
  const http = mock(() =>
    ok({
      data: [
        { id: 'writer' },
        { id: 'whisper-large-v3-turbo' },
        { id: 'my-finetune', task: 'automatic-speech-recognition' },
        { id: 'custom-asr-en' },
        { id: 'bge-embedding-model' },
      ],
    })
  )
  const meta = {
    example: {
      api: 'https://example.invalid/v1/',
      models: { writer: { name: 'Friendly writer', limit: { context: 32000, output: 2048 } } },
    },
  }
  const user = { ...access('compatible'), base: 'https://example.invalid/v1' }
  const models = await listModels(http, user, signal, meta)
  assert.deepEqual(
    models
      .filter((m) => m.purpose === 'speech')
      .map((m) => m.id)
      .sort(),
    ['custom-asr-en', 'my-finetune', 'whisper-large-v3-turbo']
  )
  const writer = models.find((m) => m.purpose === 'rewrite')!
  assert.equal(writer.name, 'Friendly writer')
  assert.equal(writer.context, 32000)
  const other = await listModels(http, { ...user, base: 'https://other.invalid/v1' }, signal, meta)
  assert.equal(other.find((m) => m.id === 'writer')?.context, undefined)
})
test('custom speech choices survive model updates and use the multipart transcription endpoint', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gloss-audio-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new Connections(
    dir,
    vault,
    mock((url, opts) => {
      if (url === catalogURL) return ok({})
      if (url.endsWith('/models')) return ok({ data: [{ id: 'unknown-audio-id' }, { id: 'mystery' }] })
      assert.equal(url, blank.base + '/audio/transcriptions')
      const input = opts.body as FormData
      assert.equal(input.get('model'), 'mystery')
      assert.equal((input.get('file') as Blob).type, 'audio/wav')
      assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer ' + blank.key)
      return ok({ text: 'Recorded a test.' })
    })
  )
  const first = (await store.connect({ ...blank, manualId: 'custom', manualPurpose: 'speech' }))
    .connections[0]
  assert.equal(first.models.find((m) => m.id === 'custom')?.purpose, 'speech')
  await store.addModel(first.id, 'mystery', 'speech')
  const updated = (await store.refresh(first.id)).connections[0]
  assert.equal(updated.models.find((m) => m.id === 'mystery')?.purpose, 'speech')
  assert.equal(updated.models.find((m) => m.id === 'custom')?.purpose, 'speech')
  assert.equal(
    await store.transcribe({ connection: first.id, id: 'mystery' }, new Float32Array(8000), signal),
    'Recorded a test.'
  )
})

test('speech clients pass explicit languages and use provider detection when requested', async () => {
  for (const language of ['auto', 'fr']) {
    const model = { ...demo, id: 'speech-fixture', purpose: 'speech' as const }
    await transcribeOnline(
      mock((url) => {
        const params = new URL(url).searchParams
        assert.equal(params.get('detect_language'), language === 'auto' ? 'true' : null)
        assert.equal(params.get('language'), language === 'auto' ? null : language)
        return ok({ results: { channels: [{ alternatives: [{ transcript: 'Bonjour' }] }] } })
      }),
      access('deepgram'),
      model,
      new Float32Array(4000),
      signal,
      language
    )
    await transcribeOnline(
      mock((_url, opts) => {
        assert.equal((opts.body as FormData).get('language'), language === 'auto' ? null : language)
        return ok({ text: 'Bonjour' })
      }),
      access('openai'),
      model,
      new Float32Array(4000),
      signal,
      language
    )
  }
})

test('a long Neon prompt gets room for reasoning and cannot insert truncated output', async () => {
  const id = 'gemini-4-neon'
  const profile = {
    ...defaults([]).profiles[3],
    autoInsert: true,
    model: { id, connection: crypto.randomUUID() },
  }
  const original = 'Review the order screen. '.repeat(73) + 'Keep the blue button today.'
  assert.equal(original.length, 1852)
  for (const finishReason of ['STOP', 'MAX_TOKENS']) {
    const sent: { maxOutputTokens: number; thinkingConfig: unknown }[] = []
    const transport = mock((_url, init) => {
      const body = JSON.parse(String(init.body))
      sent.push(body.generationConfig)
      const draft = JSON.parse(body.contents[0].parts[0].text).transcript
      return ok({
        candidates: [
          {
            finishReason,
            content: {
              parts: [
                { thought: true, text: 'Private reasoning' },
                { text: JSON.stringify({ text: draft.replace('Review', 'Check') }) },
              ],
            },
          },
        ],
      })
    })
    const result = await refine(
      original,
      profile,
      [],
      {
        embed: async () => [],
        complete: (req) => completeOnline(transport, access('gemini'), { ...demo, id }, req, signal),
      },
      signal
    )
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].thinkingConfig, { thinkingLevel: 'LOW' })
    assert.equal(sent[0].maxOutputTokens, 5834)
    const success = finishReason === 'STOP'
    assert.equal(result.text, success ? original.replace('Review', 'Check') : original)
    assert.equal(canAutoInsert(profile, result), success)
  }
})
test('invalid transcription replies identify the speech stage and clear the samples', async () => {
  for (const kind of ['openai', 'deepgram', 'compatible'] as const) {
    const samples = new Float32Array(1600).fill(0.5)
    await assert.rejects(
      transcribeOnline(
        mock(() => ok({})),
        access(kind),
        { ...demo, purpose: 'speech' },
        samples,
        signal
      ),
      (e) => e instanceof ProviderError && e.issue === 'incomplete' && /speech provider/.test(e.message)
    )
    assert.ok(samples.every((n) => n === 0))
  }
})
test('Gemini reserves reasoning tokens only for known LOW models and respects the catalog cap', async () => {
  const draft = { ...request, maxTokens: 1738 }
  for (const id of [
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-4-carbon',
    'gemini-4-argon',
    'gemini-3.8-flash',
  ]) {
    for (const output of [undefined, 3000]) {
      const result = await completeOnline(
        mock((url, req) => {
          assert.ok(url.endsWith('/models/' + id + ':generateContent'))
          const { generationConfig } = JSON.parse(String(req.body))
          assert.deepEqual(generationConfig.thinkingConfig, { thinkingLevel: 'LOW' })
          assert.equal(generationConfig.maxOutputTokens, output ?? draft.maxTokens + 4096)
          return ok({ candidates: [{ content: { parts: [{ text: json }] }, finishReason: 'STOP' }] })
        }),
        access('gemini'),
        { ...demo, id, output },
        draft,
        signal
      )
      assert.deepEqual(result, sample)
    }
  }
})

test('older and unknown Gemini models keep their existing thinking options and output budget', async () => {
  for (const [id, config] of [
    ['gemini-2.5-flash', { thinkingBudget: 0 }],
    ['gemini-3.5-flash-lite', { thinkingLevel: 'MINIMAL' }],
    ['gemini-3.6-flash', { thinkingLevel: 'MINIMAL' }],
    ['gemini-3.1-pro', undefined],
    ['gemini-unlisted', undefined],
    ['gemini-4-carbon-preview', undefined],
    ['gemini-3.8-flash-lite', undefined],
  ] as const) {
    const result = await completeOnline(
      mock((url, req) => {
        assert.ok(url.endsWith('/models/' + id + ':generateContent'))
        const { generationConfig } = JSON.parse(String(req.body))
        assert.deepEqual(generationConfig.thinkingConfig, config)
        assert.equal(generationConfig.maxOutputTokens, 1536)
        return ok({ candidates: [{ content: { parts: [{ text: json }] }, finishReason: 'STOP' }] })
      }),
      access('gemini'),
      { ...demo, id },
      request,
      signal
    )
    assert.deepEqual(result, sample)
  }
})

test('unfinished and blocked drafts are rejected once, even when the returned JSON looks complete', async () => {
  const gemini = (finishReason: string, text = json) => ({
    candidates: [{ finishReason, content: { parts: [{ text }] }, finishMessage: 'private detail' }],
  })
  const output = [{ type: 'message', content: [{ type: 'output_text', text: json }] }]
  const cases: [Kind, string, unknown][] = [
    ['gemini', 'limit', gemini('MAX_TOKENS')],
    ['gemini', 'limit', gemini('CONTINUATION')],
    ['gemini', 'limit', gemini('MAX_TOKENS', '{"text":"private detail')],
    ['gemini', 'blocked', gemini('SAFETY')],
    ['gemini', 'blocked', gemini('ESCALATION')],
    ['gemini', 'blocked', gemini('PUP_LIMITED_DISABLED')],
    ['gemini', 'blocked', { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }],
    ['gemini', 'incomplete', gemini('OTHER')],
    ['gemini', 'incomplete', gemini('STOP', 'private detail')],
    ['gemini', 'incomplete', gemini('STOP', '')],
    ['gemini', 'incomplete', gemini('STOP', '{}')],
    ['gemini', 'incomplete', gemini('STOP', '{"text":null}')],
    ['gemini', 'incomplete', gemini('STOP', '{"text":"  "}')],
    ['gemini', 'incomplete', { candidates: [] }],
    ['gemini', 'incomplete', { candidates: [{ content: { parts: [{ text: json }] } }] }],
    ['anthropic', 'incomplete', { content: [{ type: 'text', text: json }] }],
    ['compatible', 'incomplete', { choices: [{ finish_reason: null, message: { content: json } }] }],
    ['anthropic', 'limit', { stop_reason: 'max_tokens', content: [{ type: 'text', text: json }] }],
    ['anthropic', 'blocked', { stop_reason: 'refusal' }],
    [
      'openai',
      'limit',
      { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output },
    ],
    ['openai', 'blocked', { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output }],
    [
      'openai',
      'blocked',
      {
        status: 'completed',
        output: [...output, { type: 'message', content: [{ type: 'refusal', refusal: 'private detail' }] }],
      },
    ],
    ['openai', 'incomplete', { status: 'completed', output: [{ ...output[0], status: 'incomplete' }] }],
    ['compatible', 'limit', { choices: [{ finish_reason: 'length', message: { content: json } }] }],
    ['nous', 'blocked', { choices: [{ finish_reason: 'content_filter' }] }],
    ['openrouter', 'blocked', { choices: [{ message: { refusal: 'private detail', content: json } }] }],
  ]
  for (const [kind, issue, payload] of cases) {
    let calls = 0
    await assert.rejects(
      completeOnline(
        mock(() => {
          calls++
          return ok(payload)
        }),
        access(kind),
        demo,
        request,
        signal
      ),
      (e) => e instanceof ProviderError && e.issue === issue && !e.message.includes('private detail'),
      kind + ' should report ' + issue
    )
    assert.equal(calls, 1)
  }
})

test('a quick writing suggestion must be an available writer from the connected catalog', async () => {
  const { suggestedWriter } = await import('../src/core/providers')
  const fast = { ...demo, id: 'gemini-3.5-flash-lite' }
  const p = {
    id: crypto.randomUUID(),
    kind: 'gemini' as const,
    base: providers.gemini.base,
    name: 'Gemini',
    ready: true,
    requiresKey: true,
    remember: false,
    updated: 0,
    models: [demo, fast],
  }
  assert.equal(suggestedWriter(p), fast)
  assert.equal(suggestedWriter({ ...p, ready: false }), undefined)
  assert.equal(suggestedWriter({ ...p, models: [demo] }), undefined)
  assert.equal(suggestedWriter({ ...p, kind: 'compatible' }), undefined)
  assert.equal(suggestedWriter({ ...p, models: [{ ...fast, purpose: 'speech' }] }), undefined)
})
