import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, guardDetail, validateSettings, type Rewrite } from '../src/core/schema'
import { defaultPillSeconds, fadeMs, nearPill, PillLifetime, resultForPill } from '../src/core/pill'
import { canAutoInsert, issueFor, issueLabel, issueLabels } from '../src/core/recording'
import { rewriteIssue } from '../src/core/providers'
const settings = defaults([])
const profile = settings.profiles[0]
const draft: Rewrite = {
  text: 'Use idempotent retries for checkout.',
  engine: 'test',
  reason: 'refined',
  used: [
    {
      term: 'Idempotency',
      forms: ['idempotent'],
      definition: 'Repeated requests have the same effect as one request.',
      example: 'Retry a checkout.',
      evidence: 'never charge twice',
      packId: 'checkout',
    },
  ],
}
test('the completed pill only exposes matched text and definitions', () => {
  const result = resultForPill('take', profile, { ...draft, delivery: 'copied' })
  assert.equal(result.message, 'Copied to clipboard')
  assert.equal(result.terms.length, 1)
  const span = result.terms[0]
  assert.equal(result.text.slice(span.start, span.end), 'idempotent')
  assert.equal(span.definition, draft.used[0].definition)
  assert.equal('evidence' in span, false)
  assert.equal('example' in span, false)
  assert.equal(resultForPill('take', profile, { ...draft, text: 'Plain English.' }).terms.length, 0)
  assert.equal(resultForPill('take', profile, { ...draft, delivery: 'inserted' }).message, 'Inserted')
  assert.equal(resultForPill('take', profile, { ...draft, reason: 'guarded' }).warning, true)
})
test('a clipboard fallback or unconfirmed edit never reports insertion', () => {
  for (const delivery of ['access', 'noField', 'unconfirmed', 'copyFailed'] as const) {
    const receipt = resultForPill('take', profile, { ...draft, delivery })
    assert.equal(receipt.warning, true)
    assert.doesNotMatch(receipt.message, /inserted/i)
    assert.equal(receipt.text, draft.text)
    assert.equal(receipt.message.startsWith('Copied'), ['access', 'noField'].includes(delivery))
  }
  assert.match(resultForPill('take', profile, { ...draft, delivery: 'access' }).message, /Accessibility/)
  assert.match(resultForPill('take', profile, { ...draft, delivery: 'noField' }).message, /⌘V/)
  assert.equal(resultForPill('take', profile, draft).message, 'Ready to copy')
})
test('the pill and history use safe categories and never insert a failed rewrite', () => {
  const active = { ...profile, autoInsert: true, capitalize: true }
  const original = 'please keep the last sentence.'
  for (const issue of rewriteIssue.options) {
    const failure: Rewrite = {
      text: original,
      engine: 'test',
      reason: 'unavailable',
      used: [],
      problem: 'private server details',
      issue,
    }
    const pill = resultForPill('take', active, failure)
    assert.equal(pill.warning, true)
    assert.equal(pill.text, original)
    assert.equal(pill.message, issueLabels[issue] + ' · Original kept')
    assert.ok(!JSON.stringify(pill).includes('private server details'))
    assert.equal(canAutoInsert(active, failure), false)
    assert.equal(canAutoInsert(active, { ...draft, issue }), false)
  }
  assert.equal(issueFor({ ...draft, reason: 'guarded' }), 'guarded')
  assert.equal(issueFor({ ...draft, reason: 'unavailable' }), 'unavailable')
  assert.equal(issueFor(draft), undefined)
})
test('the pointer can approach or read a result indefinitely and reverse the fade', () => {
  const panel = { x: -500, y: 300, width: 450, height: 190 }
  assert.equal(nearPill({ x: -515, y: 285 }, panel), true)
  assert.equal(nearPill({ x: -60, y: 525 }, panel), false)
  const life = new PillLifetime(defaultPillSeconds, 0)
  assert.equal(life.phase(9999, false), 'visible')
  assert.equal(life.phase(10000, false), 'fading')
  assert.equal(life.phase(10050, true), 'visible')
  assert.equal(life.phase(90000, true), 'visible')
  assert.equal(life.phase(99999, false), 'visible')
  assert.equal(life.phase(100000, false), 'fading')
  assert.equal(life.phase(100000 + fadeMs, false), 'hidden')
  assert.equal(new PillLifetime(0, 0).phase(8_000_000, false), 'visible')
})
test('existing profiles get a ten-second result and opt-in insertion is unchanged', () => {
  const prior = validateSettings(settings, [])
  assert.equal(prior.pillSeconds ?? defaultPillSeconds, 10)
  assert.equal(prior.profiles[0].autoInsert, undefined)
  for (const value of [0, 3, 10, 60])
    assert.equal(validateSettings({ ...settings, pillSeconds: value }, []).pillSeconds, value)
  for (const value of [-1, 0.5, 121, '10'])
    assert.throws(() => validateSettings({ ...settings, pillSeconds: value }, []))
  assert.throws(() => validateSettings({ ...settings, startInTray: 'yes' }, []))
})

test('guard notices identify the check without quoting the draft or changing older notices', () => {
  const labels = new Set<string>()
  for (const detail of guardDetail.options) {
    const output: Rewrite = { ...draft, reason: 'guarded', guardDetail: detail, used: [] }
    const pill = resultForPill('take', profile, output)
    const label = issueLabel('guarded', detail)
    labels.add(label)
    assert.equal(pill.message, label + ' · Original kept')
    assert.doesNotMatch(pill.message, /idempotent|checkout/i)
    assert.equal(pill.warning, true)
    assert.equal(canAutoInsert({ ...profile, autoInsert: true }, output), false)
    assert.equal(issueLabel('timeout', detail), issueLabels.timeout)
  }
  assert.equal(labels.size, guardDetail.options.length)
  assert.equal(issueLabel('guarded'), 'Meaning may have changed')
  assert.equal(issueLabel('guarded', 'question'), 'A question may have changed')
})
