import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Adaptation, recipient, projectReview, passage, suggestFolder } from '../src/desktop/adaptation'
import { defaults, type Context, type Profile, type Rewrite } from '../src/core/schema'
import { type Dictation, type HistoryAction } from '../src/core/history'
import { canAutoInsert } from '../src/core/recording'
import { resolveContext } from '../src/core/context'
import { evaluate, withHints, shippedHints, type Trial } from '../src/core/research'

const vault = {
  encrypt: async (text: string) => Buffer.from(text).toString('base64'),
  decrypt: async (s: string) => Buffer.from(s, 'base64').toString(),
}
const settings = defaults([])
const profile: Profile = {
  ...settings.profiles[3],
  shareProject: true,
  model: { connection: randomUUID(), id: 'test' },
}
const target = recipient(profile, 'account')!
const utterance = 'Review Juniper calendar layouts for narrow screens.'
const example = (text: string, reason: Rewrite['reason'] = 'refined'): Rewrite => ({
  text,
  reason,
  engine: 'fixture',
  used: [],
})
async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'gloss-learning-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const roots = join(dir, 'repositories')
  await mkdir(join(roots, 'Juniper'), { recursive: true })
  await writeFile(join(roots, 'Juniper', 'README.md'), 'Juniper is a shared calendar.')
  const rows: Dictation[] = []
  const trials: Trial[] = []
  const run = async (job: Trial) => {
    trials.push(job)
    return evaluate(job, async (text, hints) =>
      example(
        hints.length > job.current.length
          ? text.replace(/^Okay, so, could you please suggest/, 'Suggest')
          : text
      )
    )
  }
  const open = async (trial = run) => {
    const scope = new Adaptation(
      dir,
      vault,
      async () => rows,
      trial,
      () => false
    )
    await scope.open()
    t.after(() => scope.interrupt())
    return scope
  }
  const scope = await open()
  const version = async () => (await scope.view()).version
  const attach = async () => {
    await scope.choose('projects', roots, await version())
    await scope.share(target, await version())
  }
  const add = async (text = utterance, guard = false) => {
    const id = randomUUID()
    const tags = await scope.prepare(
      text,
      profile,
      settings,
      { route: { style: 'prompt' } },
      undefined,
      target
    )
    const result = example(text, guard ? 'guarded' : 'refined')
    if (guard) result.guardDetail = 'number'
    scope.observe(id, text, result, tags)
    const action: HistoryAction = {
      type: 'add',
      entry: {
        id,
        transcript: text,
        draft: text,
        created: Date.now(),
        profile: 'Agent',
        seconds: 4,
        issue: guard ? 'guarded' : undefined,
      },
    }
    scope.bind(action)
    rows.unshift(action.entry)
    return action.entry
  }
  return { scope, version, open, dir, add, attach, roots, rows, trials }
}

test('automatic context needs separate recipient consent, uses matching takes and forgets with history', async (t) => {
  const { scope, attach, add, rows, open, version, dir } = await fixture(t)
  const prepare = async (recipient?: string) => {
    const c: Context = { route: { style: 'prompt' } }
    await scope.prepare(utterance, profile, settings, c, undefined, recipient)
    return c
  }
  await attach()
  assert.equal((await prepare()).brief, undefined)
  for (const other of [
    recipient(profile, 'other'),
    recipient({ ...profile, id: 'other' }, 'account'),
    recipient({ ...profile, shareProject: false }, 'account'),
    recipient({ ...profile, model: { connection: randomUUID(), id: 'new' } }, 'account'),
  ]) {
    assert.equal((await prepare(other)).brief, undefined)
  }
  const good = await add()
  assert.ok(good.sourceKey)
  assert.equal(good.experiment, undefined)
  assert.equal((await add('Check the Juniper calendar width.', true)).sourceKey, undefined)
  const ctx = await prepare(target)
  assert.match(ctx.brief!, /shared calendar/)
  assert.deepEqual(ctx.route.evidence, ['Juniper/README.md'])
  assert.deepEqual(
    ctx.memories?.map((m) => m.excerpt),
    [utterance]
  )
  assert.equal((await (await open()).view(target)).shared, true)
  rows.length = 0
  assert.deepEqual((await prepare(target)).memories, [])
  const record = JSON.parse(await vault.decrypt(await readFile(join(dir, 'learning.bin'), 'utf8')))
  assert.ok(!JSON.stringify(record).includes(utterance))
  assert.ok(!JSON.stringify(record).includes('shared calendar'))
  await scope.remove(record.roots[0].id, await version())
  assert.equal((await scope.view(target)).shared, false)
  assert.equal((await prepare(target)).brief, undefined)
})
test('private channels, sensitive words, screens, retries and manual projects stay isolated', async (t) => {
  const { scope, attach, version } = await fixture(t)
  await attach()
  await scope.learn(true, await version())
  const cases = [
    'Send a WhatsApp message to Jess about Juniper.',
    'Draft a Slack message about Juniper.',
    'Write a short tweet for Juniper.',
    'Well, I mean, write a short LinkedIn post promoting Juniper.',
    'Can you write a post about Juniper for LinkedIn?',
    'Post about Juniper on LinkedIn.',
    'The Juniper password is sample.',
    'Print my Juniper code john@example.invalid.',
    '{"Juniper":1}',
  ]
  for (const text of cases) {
    const c: Context = { route: { style: 'prompt' } }
    assert.equal(await scope.prepare(text, profile, settings, c, undefined, target), undefined, text)
    assert.equal(c.brief, undefined)
  }
  for (const app of [
    { name: 'Slack', bundleId: '' },
    { name: '', bundleId: '', withoutProject: true as const },
  ]) {
    assert.equal(
      await scope.prepare(utterance, profile, settings, { route: { style: 'prompt' } }, app, target),
      undefined
    )
  }
  const c: Context = { route: { style: 'prompt' }, screen: [{ slot: 0, position: 0.5 }] }
  assert.equal(await scope.prepare(utterance, profile, settings, c, undefined, target), undefined)
  for (const style of ['message', 'social', 'verbatim', 'polish'] as const)
    assert.equal(
      await scope.prepare(utterance, profile, settings, { route: { style } }, undefined, target),
      undefined
    )
  const next = {
    ...settings,
    projects: [
      {
        name: 'Juniper',
        id: 'manual',
        aliases: [],
        brief: 'A manual brief.',
        history: [],
        remember: false,
        wiki: false,
      },
    ],
  }
  for (const project of ['auto', 'none', 'manual']) {
    const route = resolveContext(utterance, profile, next.projects, project)
    await scope.prepare(utterance, profile, { ...next, project }, route, undefined, target)
    assert.equal(route.brief, project === 'none' ? undefined : 'A manual brief.')
  }
})
test('experiment activation is scoped to future eligible API takes, can roll back and keeps logs content-free', async (t) => {
  const { scope, version, add, open, dir, trials } = await fixture(t)
  await add()
  assert.equal((await scope.view()).samples, 0)
  await scope.learn(true, await version())
  const saved = await add(utterance, true)
  const forged: HistoryAction = { type: 'add', entry: { ...saved, transcript: 'Another subject.' } }
  scope.bind(forged)
  assert.ok(!forged.entry.sourceKey && !forged.entry.experiment)
  await add('Review this password is sample.')
  const long = await add('Test '.repeat(250))
  assert.ok(passage(long, 0).length <= 1200)
  assert.match(
    passage({ ...long, transcript: 'Intro. '.repeat(400) + 'Wait 13 seconds.', guardDetail: 'number' }, 0),
    /13 seconds/
  )
  assert.ok(long.experiment)
  await scope.run(false)
  const result = await scope.view()
  assert.deepEqual(result.guarded, { number: 1 })
  assert.deepEqual(trials[0].samples[0], { text: utterance, detail: 'number' })
  assert.equal(trials[0].samples.length, 2)
  assert.equal(result.rounds[0].promoted, true)
  assert.deepEqual(result.active, [...shippedHints, 'precision'])
  const disk = await vault.decrypt(await readFile(join(dir, 'learning.bin'), 'utf8'))
  assert.ok(!disk.includes(utterance))
  const restart = await open()
  const context: Context = { route: { style: 'prompt' } }
  await restart.prepare(utterance, profile, settings, context, undefined, target)
  assert.deepEqual(context.hints, result.active)
  const bundled: Context = { route: { style: 'prompt' } }
  const tag = await restart.prepare(utterance, settings.profiles[3], settings, bundled, undefined)
  assert.equal(tag?.experiment, undefined)
  assert.equal(bundled.hints, undefined)
  await restart.undo((await restart.view()).version)
  const reverted = await restart.view()
  assert.deepEqual(reverted.active, shippedHints)
  assert.equal(reverted.learning, false)
  assert.equal(reverted.samples, 0)
})
test('a single failed validation, regression, echo or provider error cannot be promoted', async () => {
  const trial = { samples: [], current: [], turn: 0 }
  for (const mode of ['pass', 'echo', 'validation', 'loss']) {
    const report = await evaluate(trial, async (text, hints) => {
      if (mode === 'echo') return example(text, hints.length ? 'unchanged' : 'guarded')
      if (text.startsWith('Maybe') && mode === 'validation') return example(text, 'guarded')
      if (hints.length && text.startsWith('I just') && mode === 'loss') return example(text, 'guarded')
      return example(hints.length ? text.replace(/^Okay, so, could you please suggest/, 'Suggest') : text)
    })
    assert.equal(report.promoted, mode === 'pass', mode)
  }
  await assert.rejects(evaluate(trial, async () => example('', 'unavailable')))
  const calls: string[] = []
  const runner = withHints({ embed: async () => [], complete: async (r) => calls.push(r.system) }, ['focus'])
  for (const task of ['choose', 'organize', 'edit'] as const)
    await runner.complete(
      { system: 'original', user: '', task, maxTokens: 8 },
      'test',
      new AbortController().signal
    )
  assert.deepEqual(calls.slice(0, 2), ['original', 'original'])
  assert.notEqual(calls[2], 'original')
})
test('project notes cannot trigger automatic handoff of reordered targets or changed symbols', () => {
  for (const [a, b] of [
    ['green to red', 'red to green'],
    ['< 10', '> 10'],
    ['€50', '$50'],
    ['v1.2', 'v12'],
  ]) {
    assert.ok(projectReview(a, b))
    assert.equal(
      canAutoInsert({ ...profile, autoInsert: true }, { ...example(b), reviewProject: projectReview(a, b) }),
      false
    )
  }
  assert.ok(!projectReview('Move the panel', 'Move the panel.'))
})
test('corrupt settings are preserved and a canceled trial cannot write a late win', async (t) => {
  const { dir, open, version, scope } = await fixture(t)
  await scope.learn(true, await version())
  let finish!: () => void
  const waiting = new Promise<void>((done) => {
    finish = done
  })
  const study = await open(async (trial) => {
    await waiting
    return evaluate(trial, async (text, hints) =>
      example(
        hints.length > trial.current.length
          ? text.replace(/^Okay, so, could you please suggest/, 'Suggest')
          : text
      )
    )
  })
  const run = study.run(true)
  await new Promise((resolve) => setImmediate(resolve))
  study.interrupt()
  finish()
  await run
  assert.deepEqual((await study.view()).rounds, [])
  const file = join(dir, 'learning.bin')
  await writeFile(file, 'unreadable')
  const locked = await open()
  const view = await locked.view()
  assert.match(view.warning!, /unlock/)
  await assert.rejects(locked.learn(true, view.version))
  assert.equal(await readFile(file, 'utf8'), 'unreadable')
})

test('folder picker suggests existing wiki projects and project roots', async (t) => {
  const { dir, roots } = await fixture(t)
  const docs = join(dir, 'documents')
  await mkdir(join(docs, 'wiki', 'projects'), { recursive: true })
  await mkdir(join(dir, 'projects'))
  assert.equal(await suggestFolder('projects', dir, docs), join(dir, 'projects'))
  assert.equal(await suggestFolder('wiki', dir, docs, roots), join(docs, 'wiki'))
  assert.equal(await suggestFolder('wiki', dir, docs, dir), dir)
})

test('idle trials wait for three takes, yield to foreground and use fresh samples after cooldown', async (t) => {
  const { scope, version, add, trials } = await fixture(t)
  await scope.learn(true, await version())
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise((done) => setImmediate(done))
    await scope.waitForWrites()
  }
  await add('Check calendar spacing.')
  await add('Check toolbar width.')
  scope.schedule()
  await advance(45000)
  assert.equal(trials.length, 0)
  await add('Check button height.')
  scope.schedule()
  await advance(20000)
  scope.interrupt()
  scope.schedule()
  await advance(44999)
  assert.equal(trials.length, 0)
  await advance(1)
  assert.equal(trials.length, 1)
  await advance(1)
  await add('Check the calendar after 16 minutes.', true)
  scope.schedule()
  await advance(6 * 3600_000 - 2)
  assert.equal(trials.length, 1)
  await advance(1)
  assert.equal(trials.length, 2)
  assert.equal(trials[1].samples[0].detail, 'number')
  assert.deepEqual(trials[1].current, [...shippedHints, 'focus'])
})
