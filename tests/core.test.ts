import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { starter } from '../src/core/library'
import {
  decodePack,
  defaults,
  MAX_FILE,
  MAX_SECONDS,
  SAMPLE_RATE,
  selectedTerms,
  validateSettings,
  type Project,
} from '../src/core/schema'
import { destinationFor, messageBody, memoryFor, recall, resolveContext } from '../src/core/context'
import { historyOrigin } from '../src/core/history'
import { checkOutput, preservesDetails, chooseTerms } from '../src/core/editor'
import { refine, type Runner } from '../src/core/refine'
import { dictionaryTexts, rank, termPattern } from '../src/core/match'
import { assemble, batches, restoreParts, sectionFor, uniquePassages } from '../src/core/structured'
import { chunks, pcmWave } from '../src/core/audio'
import { WikiInbox } from '../src/desktop/wiki'
import { Preferences } from '../src/desktop/storage'
import { installed } from '../src/desktop/ollama'

const standard = defaults(starter),
  profile = standard.profiles[0]
const signal = new AbortController().signal
const disabled: Runner = {
  embed: async () => {
    throw new Error('No index')
  },
  complete: async () => {
    throw new Error('Offline')
  },
}
const localProject: Project = {
  id: 'atlas',
  name: 'Atlas',
  aliases: ['Map room'],
  remember: true,
  wiki: true,
  brief: 'An offline map.',
  history: [],
}
const tmp = async () => mkdtemp(join(await realpath(tmpdir()), 'gloss-check-'))

test('all shipped packs validate, round trip and have unique vocabulary', () => {
  const entries = selectedTerms(profile, starter)
  assert.equal(
    entries.length,
    starter.reduce((n, pack) => n + pack.vocabulary.length, 0)
  )
  assert.deepEqual(validateSettings(standard, starter), standard)
  for (const pack of starter) assert.deepEqual(decodePack(JSON.stringify(pack)), pack)
  assert.deepEqual(selectedTerms({ ...profile, vocabulary: false }, starter), [])
  assert.equal(
    selectedTerms({ ...profile, packIds: [starter[0].id] }, starter).length,
    starter[0].vocabulary.length
  )
})
test('pack imports reject settings, hidden text, tags, oversized inputs, repeated terms and reserved IDs', () => {
  const first = starter[0]
  for (const bad of [
    { ...first, schema: 'other' },
    { ...first, apiKey: 'should never exist' },
    { ...first, name: 'invisible\u202etext' },
    { ...first, description: '<script>' },
    { ...first, id: '../test' },
    { ...first, id: 'constructor' },
    { ...first, vocabulary: [first.vocabulary[0], first.vocabulary[0]] },
  ]) {
    assert.throws(() => decodePack(JSON.stringify(bad)))
  }
  assert.throws(() => decodePack('x'.repeat(MAX_FILE + 1)), /256/)
  assert.throws(() => validateSettings({ ...standard, installed: [first] }, starter), /already installed/)
  assert.throws(
    () => validateSettings({ ...standard, profiles: [{ ...profile, packIds: ['not-installed'] }] }, starter),
    /missing pack/
  )
})
test('recording can prepare the vocabulary index using only reusable dictionary text', async () => {
  const profile = defaults(starter).profiles[0]
  const entries = selectedTerms(profile, starter).slice(0, 4)
  const dictionary = entries.flatMap(dictionaryTexts)
  const cached: string[] = []
  const live: string[] = []
  await rank('A customer tried the button twice.', entries, async (text, reusable) => {
    if (reusable) cached.push(text)
    else live.push(text)
    return [1, 0]
  })
  assert.deepEqual(cached, dictionary)
  assert.ok(live.length > 0)
  assert.ok(live.every((q) => !dictionary.includes(q)))
  assert.deepEqual(selectedTerms({ ...profile, vocabulary: false }, starter).flatMap(dictionaryTexts), [])
  assert.deepEqual(selectedTerms({ ...profile, style: 'verbatim' }, starter).flatMap(dictionaryTexts), [])
})

test('literal matching accepts spelling variants and treats a term as data', () => {
  assert.ok(termPattern('bit-for-bit').test('Bit–for–bit identical'))
  assert.ok(termPattern('N+1 queries').test('N+1 queries'))
  assert.ok(!termPattern('N+1 queries').test('NNN1 queries'))
  assert.ok(!termPattern('State').test('Statement'))
  assert.ok(termPattern('A.B').test('A.B'))
  assert.ok(!termPattern('A.B').test('AxB'))
})
test('automatic routing uses focused app, explicit intent and manual overrides', () => {
  for (const name of ['Antigravity', 'Claude', 'ChatGPT', 'Codex', 'Hermes', 'Cursor'])
    assert.equal(destinationFor('Review this design.', { name, bundleId: 'app' }), 'prompt')
  for (const name of ['Mail', 'Messages', 'Signal', 'WhatsApp', 'Slack', 'Discord'])
    assert.equal(destinationFor('Can we refactor the service?', { name, bundleId: 'app' }), 'message')
  for (const name of ['X', 'LinkedIn', 'Bluesky', 'Twitter'])
    assert.equal(destinationFor('This feature works!', { name, bundleId: 'app' }), 'social')
  assert.equal(destinationFor('Can you write a post for X about the change?'), 'social')
  assert.equal(destinationFor('Please text Sam that I’ll be home by 5.'), 'message')
  assert.equal(destinationFor('Could you pick up the groceries?'), 'message')
  assert.equal(
    resolveContext('Atlas', { ...profile, style: 'message' }, [localProject], 'atlas', {
      name: 'Claude',
      bundleId: 'example',
    }).route.style,
    'message'
  )
})
test('reopening dictations keeps routing hints without a paste target, project or filing permission', () => {
  const text = 'Running late for dinner after the Atlas meeting.'
  const shared = { ...profile, shareProject: true, model: { id: 'test', connection: crypto.randomUUID() } }
  for (const [name, style] of [
    ['Messages', 'message'],
    ['LinkedIn', 'social'],
    ['Codex', 'prompt'],
    [undefined, 'prompt'],
  ] as const) {
    const origin = historyOrigin(name)
    assert.equal(origin.token, undefined)
    assert.equal(origin.canInsert, undefined)
    for (const choice of ['auto', 'atlas']) {
      const context = resolveContext(text, shared, [localProject], choice, origin)
      assert.deepEqual(context, { route: { style, app: name } })
    }
  }
  const forced = resolveContext(
    text,
    { ...shared, style: 'prompt' },
    [localProject],
    'auto',
    historyOrigin('Messages')
  )
  assert.equal(forced.route.projectId, undefined)
})
test('project matching is explicit, unambiguous and scoped to agent prompts', () => {
  const projects = [localProject, { ...localProject, name: 'Sky', id: 'sky', aliases: ['Other tool'] }]
  assert.equal(resolveContext('Atlas changes', profile, projects, 'auto').route.projectId, 'atlas')
  assert.equal(resolveContext('Look at the map room', profile, projects, 'auto').route.projectId, 'atlas')
  assert.equal(resolveContext('Atlas and Sky', profile, projects, 'auto').brief, undefined)
  assert.equal(resolveContext('Atlas and Sky', profile, projects, 'sky').route.projectId, 'sky')
  assert.equal(resolveContext('Atlas', profile, projects, 'none').route.projectId, undefined)
  assert.equal(
    resolveContext('Atlas', profile, projects, 'atlas', { name: 'Messages', bundleId: 'test' }).brief,
    undefined
  )
  assert.equal(
    resolveContext('Atlas', profile, projects, 'atlas', { name: 'X', bundleId: 'test' }).route.projectId,
    undefined
  )
  assert.equal(
    resolveContext('Atlas', profile, projects, 'auto', { name: 'Mail', bundleId: 'test' }).memories,
    undefined
  )
})
test('recall keeps two topical excerpts and ignores disabled projects, unrelated notes and sensitive text', async () => {
  for (const sensitive of [
    'a@b.example',
    'token=REDACTED',
    'api key: example',
    'Bearer ABCDEFGHIJ',
    'https://a.test/?code=test',
  ])
    assert.equal(memoryFor(sensitive), undefined)
  const long = memoryFor('Some saved task. ' + 'Word '.repeat(700) + 'Last line.')!
  assert.ok(long.excerpt.length <= 1800 && long.excerpt.endsWith('Last line.'))
  const history = [
    'Reduce search latency.',
    'Review search latency in maps.',
    'Improve map search latency.',
    'Different billing system.',
  ].map((x) => memoryFor(x)!)
  const source = 'Improve Atlas map search latency.'
  const ctx = resolveContext(source, profile, [{ ...localProject, history }], 'auto')
  const recalled = await recall(ctx, source, async () => [1, 0])
  assert.equal(recalled.memories?.length, 2)
  assert.ok(recalled.route.evidence!.every((s) => !s.includes('billing')))
  assert.deepEqual(
    resolveContext(source, profile, [{ ...localProject, history, remember: false }], 'auto').memories,
    []
  )
})
test('preserve question form, exact identifiers, quoted strings, time and negatives', () => {
  for (const [a, b] of [
    ['Can you pick it up? I am free later.', 'Pick it up. I am free later.'],
    ['Please keep 12:05 exactly.', 'Please keep 12:50 exactly.'],
    ['Update `route.ts` without changing the API.', 'Update `router.ts` without changing the API.'],
    ['Do not update this.', 'Please update this.'],
    ['Please set the label to "Retry".', 'Please set the label to "Continue".'],
    ['Edit the example.', 'Here is the revised text.'],
  ])
    assert.equal(preservesDetails(a, b), false)
  assert.ok(preservesDetails('Can we try 3 times?', 'Could we try 3 times?'))
})
test('no tool calls on raw, literal or exact rename selection, no unsupported terminology', async () => {
  const { route } = resolveContext('x', profile, [], 'none')
  const exact = 'Please change the title to "Confirm".'
  assert.deepEqual(await chooseTerms(exact, profile, starter, disabled, signal, { route }), [])
  assert.equal(
    (await refine('literal words', standard.profiles.at(-1)!, starter, disabled, signal)).reason,
    'raw'
  )
  for (const text of ['{"a":1}', '`code`', 'https://example.org/test', '```\nhello\n```'])
    assert.equal((await refine(text, profile, starter, disabled, signal)).reason, 'literal')
  assert.equal(
    checkOutput('Update the service.', { text: 'Update the service with idempotency.' }, [], starter, 'test')
      .reason,
    'guarded'
  )
  assert.equal(
    (await refine('Write a proposal for the service.', profile, starter, disabled, signal)).reason,
    'unavailable'
  )
})
test('term retrieval excludes terms already present and keeps a line of evidence', async () => {
  const entries = selectedTerms(profile, starter).filter((t) => t.term === 'Idempotency')
  const embed = async () => [1, 1]
  assert.equal((await rank('Use idempotency on retry.', entries, embed)).length, 0)
  const matches = await rank('Do not charge the customer twice on retry.', entries, embed)
  assert.match(matches[0].evidence, /customer/)
})

test('long dictation batching retains punctuation-free input and last constraints', () => {
  const text =
    Array.from({ length: 9000 }, (_, i) => 'word' + i).join(' ') +
    '. Do not edit the local database. No deployment.'
  const groups = batches(text)
  assert.ok(groups.length > 15)
  assert.ok(groups.every((lines) => lines.length <= 25 && lines.join('').length <= 2900))
  assert.equal(groups.flat().join(' ').replace(/\s+/g, ' '), text)
})
test('only verbatim repeated passages can be folded before organization', () => {
  const line = 'The customer should see a helpful message on checkout. Leave 42 orders in the queue. '
  const text = line + line + line.replace('42', '39') + 'Actually, make that 24.'
  const result = uniquePassages(text)
  assert.equal(result.split('42').length, 2)
  assert.equal(result.split('39').length, 2)
  assert.match(result, /Actually, make that 24/)
})
test('incomplete model output preserves every missing or damaged line, future and tentative ideas stay separate', () => {
  const lines = [
    'The goal is to redesign the map.',
    'Do not touch the API.',
    'Maybe add a button.',
    'Eventually include a gallery.',
    'Actually, make that 3 colors.',
  ]
  const proposal = {
    s1: { section: 'goal', text: 'Redesign the map.' },
    s2: { section: 'work', text: 'Touch the API.' },
    s3: { section: 'work', text: 'Add a button.' },
    s4: { section: 'work', text: 'Eventually include a gallery.' },
    s5: { section: 'work', text: 'Actually, make that 3 colors.' },
  }
  const out = assemble(restoreParts(lines, proposal, [], starter, 'test', true), 'Atlas')
  assert.ok(out.retained >= 2)
  assert.match(out.text, /## Objective · Atlas/)
  assert.match(out.text, /## Constraints\n- Do not touch the API/)
  assert.match(out.text, /## Open questions\n- Maybe add a button/)
  assert.match(out.text, /## Later ideas\n- Eventually/)
  assert.match(out.text, /## Corrections to earlier details\n- Actually/)
  const fallback = restoreParts(lines, {}, [], [], 'test', true)
  assert.deepEqual(
    fallback.map((t) => t.text),
    lines
  )
  assert.equal(sectionFor('Give me a plan only.'), 'constraints')
})
test('abort after completion does not return an outdated result', async () => {
  const abort = new AbortController()
  const r = {
    ...disabled,
    complete: async () => {
      abort.abort()
      return { text: 'Result' }
    },
  }
  await assert.rejects(refine('Do the next step.', { ...profile, vocabulary: false }, [], r, abort.signal), {
    name: 'AbortError',
  })
})
test('local Ollama discovery excludes remote, cloud and embedding entries', () => {
  const item = { size: 2000000000 }
  assert.deepEqual(
    installed({
      models: [
        { ...item, name: 'qwen4:35b-a3b' },
        { ...item, name: 'embedding' },
        { ...item, name: 'remote:cloud' },
        { ...item, name: 'remote', remote_host: 'remote' },
        { ...item, name: 'other', remote_model: 'cloud-model' },
        { name: 'tiny', size: 123 },
      ],
    }),
    ['qwen4:35b-a3b']
  )
})
test('a full 90-minute buffer splits without drops or overlaps and avoids loud cut points', () => {
  const samples = new Float32Array(SAMPLE_RATE * MAX_SECONDS)
  samples.fill(0.25, 29 * SAMPLE_RATE, 30 * SAMPLE_RATE)
  const pieces = chunks(samples)
  let next = 0
  assert.ok(pieces[0].length < 29 * SAMPLE_RATE)
  for (const p of pieces) {
    assert.equal(p.byteOffset, next * 4)
    assert.ok(p.length <= 30 * SAMPLE_RATE)
    next += p.length
  }
  assert.equal(next, samples.length)
})
test('PCM encoder sets the sample rate, mono and saturates out-of-range samples', () => {
  const wav = pcmWave(new Float32Array([-2, 0, 2]))
  const view = new DataView(wav.buffer)
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString(), 'RIFF')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getInt16(44, true), -32768)
  assert.equal(view.getInt16(48, true), 32767)
})
test('file storage round trips settings and refuses to overwrite corrupt data', async (t) => {
  const dir = await tmp()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const storage = new Preferences(dir)
  await storage.open()
  assert.ok(storage.firstRun)
  await storage.save({ ...standard, projects: [localProject] })
  const other = new Preferences(dir)
  await other.open()
  assert.deepEqual(other.current.projects[0], localProject)
  const file = join(dir, 'preferences.json')
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  await writeFile(file, 'broken')
  const readonly = new Preferences(dir)
  await readonly.open()
  assert.equal(readonly.readable, false)
  assert.equal(await readonly.save(standard), false)
  assert.equal(await readFile(file, 'utf8'), 'broken')
})
test('wiki notes require opt-in and a chosen directory, never modify existing content, fence raw Markdown', async (t) => {
  const dir = await tmp()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const wiki = join(dir, 'wiki')
  await mkdir(wiki)
  await writeFile(join(wiki, 'index.md'), 'Untouched')
  const prefs = new Preferences(dir)
  const service = new WikiInbox(prefs)
  assert.equal(await service.write(localProject, 'Example input.'), false)
  const choice = await service.choose(wiki)
  assert.equal(service.destination(), null)
  assert.equal(await prefs.save(standard, service.rootFor(choice!.token)), true)
  assert.equal(service.destination(), choice!.path)
  const changed = await service.choose(dir)
  assert.equal(service.destination(), choice!.path)
  assert.throws(() => service.rootFor(choice!.token))
  await assert.rejects(prefs.save({}, service.rootFor(changed!.token)))
  const after = new Preferences(dir)
  await after.open()
  assert.equal(after.wikiRoot, wiki)
  assert.equal(await service.write({ ...localProject, wiki: false }, 'Some text.'), false)
  assert.equal(await service.write(localProject, 'user@example.org'), false)
  const draft = 'Draft a prompt.\n```md\n![[link]]\n```'
  assert.equal(await service.write(localProject, draft), true)
  assert.equal(await service.write(localProject, draft), true)
  assert.equal(await readFile(join(wiki, 'index.md'), 'utf8'), 'Untouched')
  const files = await readdir(wiki, { recursive: true })
  const notes = files.filter((s) => s.endsWith('.md') && s !== 'index.md')
  assert.equal(notes.length, 2)
  assert.ok((await readFile(join(wiki, notes[0]), 'utf8')).includes('````text\n' + draft + '\n````'))
})
test(
  'wiki refuses a symlink masquerading as an inbox path',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await tmp()
    t.after(() => rm(dir, { recursive: true, force: true }))
    const prefs = new Preferences(dir)
    const service = new WikiInbox(prefs)
    const folder = join(dir, 'wiki')
    await mkdir(folder)
    await prefs.save(standard, service.rootFor((await service.choose(folder))!.token))
    await symlink(dir, join(folder, 'projects'))
    assert.equal(await service.write(localProject, 'Nothing should be filed.'), false)
    assert.deepEqual((await readdir(dir)).sort(), ['preferences.json', 'wiki'])
  }
)

test('remove only explicit dictation wrappers from a message or post', async () => {
  assert.equal(messageBody('Tell Sam and Jo that I am on my way.', 'message'), 'I am on my way.')
  assert.equal(
    messageBody('Please text Jamie that I’m running ten minutes late.', 'message'),
    'I’m running ten minutes late.'
  )
  assert.equal(
    messageBody(
      'Write a post for X about how I want to try making a game this weekend. Keep it short.',
      'social'
    ),
    'I want to try making a game this weekend.'
  )
  assert.equal(messageBody('The post for X needs a photo.', 'social'), 'The post for X needs a photo.')
  assert.equal(
    messageBody('Write a post for X about my game.', 'prompt'),
    'Write a post for X about my game.'
  )
  assert.equal(destinationFor('Could you tell me how to fix the app?'), 'prompt')
  const runner = { ...disabled, complete: async () => ({ text: 'A different thought?' }) }
  const result = await refine('Text Jamie: Do you want to meet at 7?', profile, starter, runner, signal)
  assert.equal(result.text, 'Do you want to meet at 7?')
  assert.equal(result.route?.style, 'message')
})
test('a refused first edit does not trigger another billed request', async () => {
  let calls = 0
  const runner: Runner = {
    embed: async () => [1, 2],
    complete: async (request) => {
      calls++
      return request.task === 'choose' ? { selected: [1] } : { text: 'Lost details.' }
    },
  }
  const result = await refine(
    'If I click retry, ensure I am only charged once. It must work for 5 orders.',
    { ...profile, model: { connection: crypto.randomUUID(), id: 'remote-writer' } },
    starter,
    runner,
    signal
  )
  assert.equal(calls, 1)
  assert.equal(result.reason, 'guarded')
})

test('messages with names, modifiers or project mentions never attach project notes', () => {
  const shared = { ...profile, shareProject: true, model: { id: 'example', connection: crypto.randomUUID() } }
  for (const text of [
    'Can you send an email to Alice about Atlas?',
    'Send a quick message to Alice about Atlas.',
    'Please text my friend about Atlas.',
    'I need to send a message to Alice about Atlas.',
    'I want to send a text to Matt about Atlas.',
    'Send a quick note to Alice about Atlas.',
    'Could you please draft a brief e-mail about Atlas?',
    'Please reply to Alice about Atlas.',
  ]) {
    const result = resolveContext(text, shared, [localProject], 'auto', {
      name: 'Codex',
      bundleId: 'example',
    })
    assert.equal(result.route.style, 'message', text)
    assert.equal(result.brief, undefined)
    assert.equal(result.route.projectId, undefined)
  }
  assert.equal(destinationFor('Text input validation for Atlas needs work.'), 'prompt')
  assert.equal(destinationFor('Tell me how to rebuild Atlas.'), 'prompt')
})
test('secret-looking speech, pasted settings and tokens do not enter memory or wiki', () => {
  for (const text of [
    '{"password":"synthetic-value"}',
    '{"api_key": "example"}',
    '{"token":"synthetic-value"}',
    'My password is synthetic-value.',
    'Set the password to synthetic-value.',
    'Use PIN 1234 to log in.',
    'The API key is synthetic-value.',
    'The verification code is 1493.',
    'Use this key AIza' + 'x'.repeat(35),
    'The access token is demo.',
  ])
    assert.equal(memoryFor(text), undefined)
  assert.ok(memoryFor('Implement a password reset page for Atlas.'))
})
test('a file too large to reopen cannot displace the previous settings', async (t) => {
  const folder = await tmp()
  t.after(() => rm(folder, { recursive: true, force: true }))
  const storage = new Preferences(folder)
  await storage.save(standard)
  const history = Array.from({ length: 32 }, (_, i) => ({
    id: 'item-' + i,
    title: 'Example',
    created: 1,
    excerpt: '\u0001'.repeat(1800),
  }))
  const projects = Array.from({ length: 24 }, (_, i) => ({
    ...localProject,
    id: 'demo-' + i,
    name: 'Demo ' + i,
    history,
    brief: '\u0001'.repeat(6000),
  }))
  assert.equal(await storage.save({ ...standard, projects }), false)
  const after = new Preferences(folder)
  await after.open()
  assert.deepEqual(after.current, standard)
  assert.ok(after.readable)
})

test('critical details stay paired with their instructions', () => {
  for (const [source, result] of [
    ['Do not deploy to production. Deploy to staging.', 'Deploy to production. Do not deploy to staging.'],
    ['Delete the archive, not the database.', 'Delete the database, not the archive.'],
    ['Do not deploy to production, deploy to staging.', 'Do not deploy to staging, deploy to production.'],
    ['Do not email Bob.', 'Do not email Sam.'],
    [
      'Send invoice 150 to Alice and invoice 259 to Noah.',
      'Send invoice 259 to Alice and invoice 150 to Noah.',
    ],
    [
      'Send invoice 150 to Alice and invoice 259 to Noah.',
      'Send invoice 150 to Noah and invoice 259 to Alice.',
    ],
    ['Maybe postpone the release.', 'Postpone the release.'],
    ['Eventually, add a gallery.', 'Add a gallery.'],
    [
      'Delete the staging build but do not delete production.',
      'Delete production but do not delete the staging build.',
    ],
  ])
    assert.equal(checkOutput(source, { text: result }, [], starter, 'test').reason, 'guarded', source)
  assert.ok(preservesDetails('Please do not email Bob.', 'Do not email Bob.'))
  assert.ok(
    preservesDetails(
      'Please do not ship to production. Deploy to staging.',
      'Deploy to staging. Do not ship to production.'
    )
  )
})
test('organization distinguishes exact case, internal whitespace and differing sources', () => {
  const lines = [
    'Use "US".',
    'Use "us".',
    'Set the label to "Space  here".',
    'Set the label to "Space here".',
  ]
  const result = assemble(restoreParts(lines, {}, [], starter, 'test', true))
  for (const line of lines) assert.ok(result.text.includes(line))
  const repeated =
    lines[2] +
    ' Leave the rest of this entire paragraph completely alone. ' +
    lines[3] +
    ' Leave the rest of this entire paragraph completely alone.'
  assert.equal(uniquePassages(repeated), repeated)
})

test('correction cues stay with their instructions even across model batches', () => {
  const prefix = restoreParts(['One last correction.'], {}, [], [], 'test', false)
  const tail = restoreParts(
    ['Use blue instead of red.', 'Keep the current API.'],
    {
      s1: { section: 'work', text: 'Use blue instead of red.' },
      s2: { section: 'constraints', text: 'Keep the current API.' },
    },
    [],
    [],
    'test',
    false
  )
  const out = assemble([...prefix, ...tail])
  assert.match(out.text, /## Corrections to earlier details\n- Use blue instead of red\./)
  assert.doesNotMatch(out.text, /## What to do/)
  assert.match(out.text, /## Constraints\n- Keep the current API\./)
  const cancel = assemble(restoreParts(['Scratch that.', 'Keep the banner.'], {}, [], [], 'test', false))
  assert.match(cancel.text, /Scratch that\. Keep the banner\./)
})
test('equivalent edits from the same source are folded while distinct originals survive', () => {
  const line = 'Do not introduce a new library.'
  const rows = restoreParts(
    [line, line, 'Do not introduce a dependency.'],
    {
      s1: { section: 'constraints', text: line },
      s2: { section: 'constraints', text: 'Do not add a library.' },
      s3: { section: 'constraints', text: 'Do not introduce a dependency.' },
    },
    [],
    [],
    'test',
    false
  )
  const output = assemble(rows)
  assert.equal(output.text.split('\n- ').length, 3)
})
