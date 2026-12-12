import assert from 'node:assert/strict'
import test from 'node:test'
import { canAutoInsert, forInsertion, recorderState, RecordingQueue } from '../src/core/recording'
import { defaults, type Rewrite } from '../src/core/schema'
import { languagesFor, previewEngine } from '../src/core/languages'

const controller = () => new AbortController()
const samples = () => new Float32Array(12).fill(0.4)
test('a committed segment invalidates a slow preview and preserves every final in order', async () => {
  const q = new RecordingQueue(controller().signal)
  const a = samples(),
    b = samples(),
    c = samples(),
    d = samples()
  const log: string[] = []
  let resolve!: (s: string) => void
  const promise = new Promise<string>((r) => {
    resolve = r
  })
  q.preview(
    a,
    () => promise,
    (x) => log.push(x),
    assert.fail
  )
  await Promise.resolve()
  q.preview(
    b,
    async () => 'redundant',
    (x) => log.push(x),
    assert.fail
  )
  void q.commit(c, async () => {
    log.push('first')
  })
  assert.ok(b.every((x) => !x))
  void q.commit(d, async () => {
    log.push('second')
  })
  resolve('stale text')
  await q.finish()
  assert.deepEqual(log, ['first', 'second'])
  for (const pcm of [a, b, c, d]) assert.ok(pcm.every((x) => !x))
})
test('a slow first preview catches up with the last words even if the speaker falls silent', async () => {
  const q = new RecordingQueue(controller().signal)
  const first = samples(),
    outdated = samples(),
    latest = samples()
  const log: string[] = []
  const display = (text: string) => {
    log.push(text)
  }
  let done!: (text: string) => void
  q.preview(
    first,
    () =>
      new Promise<string>((resolve) => {
        done = resolve
      }),
    display,
    assert.fail
  )
  await Promise.resolve()
  q.preview(outdated, async () => 'outdated', display, assert.fail)
  q.preview(latest, async () => 'the entire phrase', display, assert.fail)
  assert.ok(outdated.every((x) => !x))
  done('the')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(log, ['the', 'the entire phrase'])
  assert.ok([...first, ...latest].every((x) => !x))
})

test('a preview from the next segment survives an earlier final and is cleared on cancel', async () => {
  const ac = controller(),
    q = new RecordingQueue(ac.signal)
  const log: string[] = []
  const next = samples(),
    discarded = samples()
  void q.commit(samples(), async () => {
    log.push('first final')
  })
  q.preview(
    next,
    async () => 'new segment',
    (x) => log.push(x),
    assert.fail
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(log, ['first final', 'new segment'])
  q.preview(discarded, async () => 'stale', assert.fail, assert.fail)
  ac.abort()
  assert.ok(discarded.every((x) => !x))
  await q.finish()
})

test('cancel discards in-flight text and pending final audio', async () => {
  const ac = controller(),
    q = new RecordingQueue(ac.signal)
  const a = samples(),
    b = samples()
  q.preview(a, async () => 'discard', assert.fail, assert.fail)
  await Promise.resolve()
  ac.abort()
  await q.commit(b, async () => assert.fail('unexpected final'))
  assert.ok([...a, ...b].every((x) => !x))
})
test('a preview failure is recoverable and never becomes a final segment', async () => {
  const q = new RecordingQueue(controller().signal)
  let failures = 0
  q.preview(
    samples(),
    async () => {
      throw new Error('offline')
    },
    assert.fail,
    () => failures++
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(failures, 1)
  const log: string[] = []
  q.preview(
    samples(),
    async () => 'Interim',
    (x) => log.push(x),
    assert.fail
  )
  await new Promise((resolve) => setImmediate(resolve))
  await q.commit(samples(), async () => {
    log.push('Final')
  })
  assert.deepEqual(log, ['Interim', 'Final'])
})
test('the recorder display cannot receive unbounded text or unrelated fields', () => {
  const state = {
    id: crypto.randomUUID(),
    profile: 'Notes',
    message: 'Listening',
    seconds: 24,
    paused: false,
    level: 0.75,
    recording: true,
    external: false,
    text: 'Test',
  }
  assert.ok(recorderState.safeParse(state).success)
  for (const extra of [
    { token: 'test' },
    { text: 'x'.repeat(1201) },
    { level: Infinity },
    { seconds: -1 },
    { id: 'invalid' },
  ])
    assert.ok(!recorderState.safeParse({ ...state, ...extra }).success)
})
test('automatic capitalization leaves mixed-case words, literals and verbatim text intact', () => {
  const p = { ...defaults([]).profiles[0], capitalize: true }
  const out: Rewrite = { text: 'hello again', engine: '', reason: 'unchanged', used: [] }
  assert.equal(forInsertion(out, p), 'Hello again')
  assert.equal(forInsertion({ ...out, text: 'iPhone is here' }, p), 'iPhone is here')
  assert.equal(forInsertion({ ...out, reason: 'literal' }, p), out.text)
  assert.equal(forInsertion(out, { ...p, style: 'verbatim' }), out.text)
})
test('external speech uses a local preview engine with a matching language', () => {
  const p = { ...defaults([]).profiles[0], speech: { connection: crypto.randomUUID(), id: 'provider' } }
  for (const language of Object.keys(languagesFor(p.speech))) {
    const engine = previewEngine({ ...p, language })
    assert.ok(Object.hasOwn(languagesFor(engine), language))
  }
})

test('automatic insertion is opt-in and failed or partial rewrites always need review', () => {
  const p = defaults([]).profiles[0]
  const good: Rewrite = { text: 'Draft', engine: '', reason: 'refined', used: [] }
  assert.equal(canAutoInsert(p, good), false)
  p.autoInsert = true
  assert.equal(canAutoInsert(p, good), true)
  for (const bad of [
    { retained: 1 },
    { problem: 'Provider unavailable' },
    { reason: 'guarded' as const },
    { reason: 'unavailable' as const },
    { text: '  ' },
  ]) {
    assert.equal(canAutoInsert(p, { ...good, ...bad }), false)
  }
})
