import assert from 'node:assert/strict'
import test from 'node:test'
import { VocabularyWarmup } from '../src/desktop/vocabulary-warmup'

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('a draft interrupts indexing between entries without overlapping the native encoder', async () => {
  const first = gate()
  const opened = gate()
  const log: string[] = []
  const warmup = new VocabularyWarmup(async (text, dictionary) => {
    assert.ok(dictionary)
    log.push(text)
    opened.resolve()
    await first.promise
    log.push('released')
    return []
  })
  warmup.prepare(['first', 'skipped'])
  await opened.promise
  const edit = warmup.edit(async () => {
    log.push('draft')
    return 'done'
  })
  await Promise.resolve()
  assert.deepEqual(log, ['first'])
  first.resolve()
  assert.equal(await edit, 'done')
  assert.deepEqual(log, ['first', 'released', 'draft'])
})

test('a late preparation cannot interrupt an active draft and failure releases the encoder', async () => {
  const log: string[] = []
  const warmup = new VocabularyWarmup(async (text) => {
    log.push(text)
    throw Error('model loading')
  })
  const began = gate()
  const finish = gate()
  const draft = warmup.edit(async () => {
    began.resolve()
    await finish.promise
    throw Error('failed')
  })
  await began.promise
  warmup.prepare(['late'])
  await assert.rejects(
    warmup.edit(async () => 'overlap'),
    /already/
  )
  finish.resolve()
  await assert.rejects(draft, /failed/)
  warmup.prepare(['next'])
  await Promise.resolve()
  assert.equal(await warmup.edit(async () => 'recovered'), 'recovered')
  assert.deepEqual(log, ['next'])
})
