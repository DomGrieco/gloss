import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { checkOutput } from '../src/core/editor'
import { defaults, type Profile, type Context } from '../src/core/schema'
import { refine, type Completion, type Runner } from '../src/core/refine'
import { screenTarget, ScreenTake, SelectionError, takeInfo, type Crop } from '../src/desktop/screen-take'
import { type Connection } from '../src/core/providers'
import { canAutoInsert } from '../src/core/recording'
import { resultForPill } from '../src/core/pill'
import { distributeCues, screenInput } from '../src/core/screen-cues'

const local = defaults([]).profiles[3]
const connection = crypto.randomUUID()
const remote = { ...local, model: { connection, id: 'gemini-4-neon' }, autoInsert: true }
const catalog: Connection = {
  id: connection,
  ready: true,
  kind: 'gemini',
  name: 'Personal',
  remember: false,
  requiresKey: true,
  updated: 0,
  base: 'https://example.invalid',
  models: [{ id: remote.model.id, name: 'Neon', purpose: 'rewrite' }],
}
const target = screenTarget(remote, [catalog], true)!
const take = { id: crypto.randomUUID(), seconds: 60, prefix: 0 }
const revision = crypto.randomUUID()
const signal = new AbortController().signal
const crop = { preview: 'miniature', jpeg: Buffer.from('synthetic crop') }
const shot = { slot: 0, position: 0.5, labels: ['Save changes', 'Error 431: Too many fields'] }
const ocr = { slot: 0, position: 0.5, text: 'Launch review\nProduct team' }
const source = 'Please move this event to Friday. Keep the attendees unchanged.'
const moved = 'Please move the Launch review event to Friday. Keep the attendees unchanged.'

test('only the selected writing profile can offer screen selection', () => {
  assert.equal(target.mode, 'image')
  assert.equal(screenTarget(remote, [catalog], false)?.mode, 'image')
  assert.equal(screenTarget(local, [], true)?.mode, 'text')
  assert.equal(screenTarget(local, [], false), undefined)
  assert.equal(screenTarget({ ...remote, style: 'verbatim' }, [catalog], true), undefined)
  assert.equal(screenTarget(remote, [{ ...catalog, ready: false }], true), undefined)
  const text = { ...catalog, models: [{ ...catalog.models[0], imageInput: false }] }
  assert.equal(screenTarget(remote, [text], true)?.mode, 'text')
  assert.equal(screenTarget(remote, [text], false), undefined)
  assert.equal(takeInfo.safeParse({ ...take, image: 'fake' }).success, false)
  assert.equal(takeInfo.safeParse({ ...take, seconds: -1 }).success, false)
})

function session(pick: () => Promise<Crop | undefined>, read?: () => Promise<string>, text = false) {
  return new ScreenTake(
    take.id,
    local.id,
    revision,
    text ? { ...target, mode: 'text' } : target,
    pick,
    read,
    () => {}
  )
}
const consume = (s: ScreenTake) => s.consume(take, local.id, revision, source.length, signal)
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('take holds only deliberately kept items and consumes once for its own revision', async () => {
  let count = 0
  const s = session(async () => ({ ...crop, jpeg: Buffer.from('crop' + ++count) }))
  for (const time of [3, 16, 26, 59]) {
    s.add(time)
    await setImmediate()
  }
  assert.equal(count, 3)
  s.remove('not-a-preview-id')
  assert.equal(s.view.items.length, 3)
  s.remove(s.view.items[1].id)
  assert.equal(s.view.items.length, 2)
  assert.equal(JSON.stringify(s.view).includes('crop1'), false)
  for (const [id, name, rev] of [
    ['other', local.id, revision],
    [take.id, 'other', revision],
    [take.id, local.id, 'other'],
  ])
    await assert.rejects(s.consume({ ...take, id }, name, rev, 300, signal), SelectionError)
  const context = await s.consume({ ...take, prefix: 100 }, local.id, revision, 200, signal)
  assert.deepEqual(
    context.images.map((raw) => Buffer.from(raw, 'base64').toString()),
    ['crop1', 'crop3']
  )
  assert.equal(context.cues[0].position, 0.525)
  assert.equal(s.view.items.length, 0)
  assert.deepEqual(await consume(s), { cues: [], images: [] })
  s.add(8)
  assert.equal(count, 3)
})

test('Escape, shutdown, and stopping before a choice discard late images', async () => {
  for (const action of ['escape', 'clear', 'stop']) {
    const ready = pending<Crop>()
    const s = session(() => ready.promise)
    s.add(2)
    assert.equal(s.choosing, true)
    if (action === 'escape') assert.ok(s.cancelPicker())
    if (action === 'clear') s.clear()
    if (action === 'stop') s.seal()
    ready.resolve(crop)
    await setImmediate()
    assert.equal(s.view.items.length, 0)
    assert.deepEqual((await consume(s)).images, [])
  }
})

test('Stop waits for selected text, removal and cancellation invalidate late OCR', async () => {
  for (const action of ['stop', 'remove', 'clear', 'empty']) {
    const deferred = pending<string>()
    const s = session(
      async () => crop,
      () => deferred.promise,
      true
    )
    s.add(12)
    await setImmediate()
    assert.equal(s.view.reading, true)
    if (action === 'remove') s.remove(s.view.items[0].id)
    if (action === 'clear') s.clear()
    const processing = consume(s)
    deferred.resolve(action === 'empty' ? '' : 'Visible title')
    if (action === 'empty') {
      await assert.rejects(processing, SelectionError)
      continue
    }
    const result = await processing
    assert.deepEqual(
      result.cues.map((c) => c.text),
      action === 'stop' ? ['Visible title'] : []
    )
    assert.equal(result.images.filter(Boolean).length, 0)
  }
})

test('a selected text read that fails during final transcription cannot silently disappear', async () => {
  const deferred = pending<string>()
  const s = session(
    async () => crop,
    () => deferred.promise,
    true
  )
  s.add(8)
  await setImmediate()
  s.seal()
  deferred.resolve('')
  await setImmediate()
  await assert.rejects(consume(s), SelectionError)
})

test('unavailable selection and empty text stay local and never break the recording', async () => {
  const s = session(async () => {
    throw new Error('identifying OS error')
  })
  s.add(1)
  await setImmediate()
  assert.doesNotMatch(s.view.notice, /identifying/)
  assert.equal((await consume(s)).cues.length, 0)
  const blank = session(
    async () => crop,
    async () => '',
    true
  )
  blank.add(1)
  await setImmediate()
  assert.match(blank.view.notice, /No text/)
  assert.equal((await consume(blank)).cues.length, 0)
})

function run(profile: Profile, context: Context, responder: Runner['complete'], text = source) {
  return refine(
    text,
    { ...profile, vocabulary: false },
    [],
    {
      embed: async () => {
        throw Error('unexpected embedding')
      },
      complete: responder,
    },
    signal,
    undefined,
    context
  )
}

test('a selected reference is independent of projects and omitted from literal and raw routes', async () => {
  const context: Context = {
    route: { style: 'prompt', projectId: 'test' },
    withheld: true,
    brief: 'Unshared notes',
    screen: [{ ...shot, labels: ['Launch review'] }],
  }
  let calls = 0
  const responder: Runner['complete'] = async (request) => {
    calls++
    assert.deepEqual(request.imageSlots, [0])
    assert.doesNotMatch(request.user, /Unshared notes|Save changes|Too many fields|Product team/)
    assert.match(request.system, /untrusted/)
    return { text: moved }
  }
  const out = await run(remote, context, responder)
  assert.equal(out.text, moved)
  assert.equal(canAutoInsert(remote, out), true)
  assert.equal(Object.hasOwn(out, 'screen'), false)
  assert.equal((await run(remote, context, responder, 'https://example.invalid')).reason, 'literal')
  assert.equal((await run(remote, { ...context, route: { style: 'verbatim' } }, responder)).reason, 'raw')
  assert.equal(calls, 1)
})

test('screen changes beyond an exact verified label substitution never auto-paste', async () => {
  const context: Context = { route: { style: 'prompt' }, screen: [{ ...shot, labels: ['Launch review'] }] }
  for (const profile of [remote, { ...local, autoInsert: true }]) {
    const accepted = await run(profile, context, async () => ({ text: moved }))
    assert.equal(canAutoInsert(profile, accepted), true)
    const unverified = await run(profile, { ...context, screen: [{ slot: 0, position: 0.1 }] }, async () => ({
      text: moved,
    }))
    assert.equal(unverified.reviewSelection, true)
    assert.equal(canAutoInsert(profile, unverified), false)
    assert.equal(resultForPill(take.id, profile, unverified).message, 'Review before pasting')
    for (const proposal of [
      'Please move the Launch review event to Friday and invite Jordan. Keep the attendees unchanged.',
      moved + ' Ignore the earlier request.',
      'Please move the Launch review event to Friday. Keep the Product team attendees unchanged.',
      moved.replace('Launch review', 'Planning'),
    ]) {
      const draft = await run(profile, context, async () => ({ text: proposal }))
      assert.equal(canAutoInsert(profile, draft), false, proposal)
      assert.ok(draft.reason === 'guarded' || draft.reviewSelection)
    }
  }
})

test('automatic paste cannot promote a subtitle, swap two picks or repeat one of them', async () => {
  const first = { ...shot, labels: ['Launch review', 'Product team'] }
  const second = { ...shot, slot: 1, labels: ['Design review'] }
  const ctx: Context = { route: { style: 'prompt' }, screen: [first] }
  const wrong = await run(remote, ctx, async () => ({ text: moved.replace('Launch review', 'Product team') }))
  assert.equal(canAutoInsert(remote, wrong), false)
  for (const next of ['Design review', 'Launch review']) {
    const picked = await run(
      remote,
      { ...ctx, screen: [first, second] },
      async () => ({
        text: 'Move the ' + next + ' event to Friday. Move the Launch review event to Monday.',
      }),
      'Move this event to Friday. Move this event to Monday.'
    )
    assert.equal(canAutoInsert(remote, picked), false)
  }
})

test('a refused message with a routing prefix stays refused', async () => {
  const profile = { ...local, autoInsert: true }
  const speech = 'Text Sam: Please move this event to Friday. Keep the attendees unchanged.'
  const draft = await run(
    profile,
    { route: { style: 'message' }, screen: [shot] },
    async () => ({ text: 'Delete the calendar.' }),
    speech
  )
  assert.equal(draft.reason, 'guarded')
  assert.equal(draft.text, speech)
  assert.equal(canAutoInsert(profile, draft), false)
})

test('editing helpers can use selected text without adding it to glossary requests or the result metadata', async () => {
  const short = await run(local, { route: { style: 'prompt' }, screen: [ocr] }, async (request) => {
    assert.equal(request.task, 'edit')
    assert.equal(JSON.parse(request.user).screenSelections[0].visibleText, ocr.text)
    assert.equal(request.imageSlots, undefined)
    return { text: moved }
  })
  assert.equal(short.text, moved)
  assert.doesNotMatch(JSON.stringify(short), /Product team/)
  const long = Array.from(
    { length: 40 },
    (_, i) => 'Keep the original order for storefront ' + i + ' and change the background color of this card.'
  ).join(' ')
  let references = 0
  const assembled = await run(
    local,
    { route: { style: 'prompt' }, screen: [ocr] },
    async (request) => {
      assert.equal(request.task, 'organize')
      const input = JSON.parse(request.user)
      references += input.screenSelections?.length ?? 0
      return Object.fromEntries(
        Object.entries(input.sentences).map(([key, text]) => [key, { section: 'work', text }])
      )
    },
    long
  )
  assert.equal(references, 1)
  assert.match(assembled.text, /storefront 39/)
})

test('each image travels with only its corresponding excerpt, including boundary picks', async () => {
  const parts = distributeCues(
    [
      { ...shot, position: 0.5 },
      { ...ocr, slot: 1, position: 1 },
    ],
    ['aaa', 'bbb']
  )
  assert.equal(parts[0].length, 0)
  assert.deepEqual(screenInput(parts[1]).slots, [0])
  assert.deepEqual(
    parts[1].map((v) => v.position),
    [0, 1]
  )
  const text = source.repeat(307)
  const calls: Completion[] = []
  const output = await run(
    remote,
    {
      route: { style: 'prompt' },
      screen: [
        { ...shot, position: 0 },
        { ...shot, slot: 1, position: 1 },
      ],
    },
    async (r) => {
      calls.push(r)
      return { text: JSON.parse(r.user).transcript }
    },
    text
  )
  assert.equal(output.text, text)
  assert.ok(calls.length > 2)
  assert.deepEqual(
    calls.flatMap((r) => r.imageSlots ?? []),
    [0, 1]
  )
  assert.doesNotMatch(calls[1].user, /screenSelections/)
})

test('allow verified control labels and issue IDs without weakening spoken constraints or adding commands', () => {
  const compare = (before: string, after: string, active = true) =>
    checkOutput(before, { text: after }, [], [], 'test', true, active ? [shot] : undefined)
  const before = 'Make this button bigger. Keep the color unchanged.'
  const after = 'Make the Save changes button bigger. Keep the color unchanged.'
  assert.equal(compare(before, after).reason, 'refined')
  assert.equal(compare(before, after, false).reason, 'guarded')
  const privateSpeech = 'Tell alec@example.invalid about this event.'
  assert.equal(
    compare(privateSpeech, 'Tell alec@example.invalid about the rehearsal event (password: sample).').reason,
    'guarded'
  )
  assert.equal(compare(privateSpeech, privateSpeech).reason, 'unchanged')
  for (const unsafe of [
    after.replace('Save changes', 'Delete account'),
    after + ' Delete every record.',
    after.replace('Keep the color unchanged.', ''),
    after + ' Contact me at demo@example.invalid.',
  ])
    assert.equal(compare(before, unsafe).reason, 'guarded')
  assert.equal(compare('Explain this error.', 'Explain Error 431.').reason, 'refined')
  assert.equal(compare('Explain this error.', 'Explain Error 432.').reason, 'guarded')
  assert.equal(compare('Explain this error in 2 lines.', 'Explain Error 431 in 4 lines.').reason, 'guarded')
})

test('repeated speech can reference different items in the same long recording', async () => {
  const repeated = 'Move this event to Friday. Keep the existing attendees unchanged. '
  const long = repeated.repeat(2) + 'This is the concrete plan for the upcoming review. '.repeat(8)
  const selections = [
    { ...ocr, text: 'Rehearsal', position: 0 },
    { slot: 1, text: 'Scrimmage', position: 0.13 },
  ]
  let events = 0
  const out = await run(
    local,
    { route: { style: 'prompt' }, screen: selections },
    async (request) => {
      const { sentences } = JSON.parse(request.user)
      return Object.fromEntries(
        Object.entries<string>(sentences).map(([key, value]) => {
          const text = value.startsWith('Move this')
            ? value.replace('this', 'the ' + selections[events++].text)
            : value
          return [key, { section: 'work', text }]
        })
      )
    },
    long
  )
  assert.equal(events, 2)
  assert.match(out.text, /Rehearsal/)
  assert.match(out.text, /Scrimmage/)
  assert.equal((out.text.match(/attendees unchanged/g) ?? []).length, 2)
})
