import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, type Profile } from '../src/core/schema'
import { starter } from '../src/core/library'
import { refine, type Completion, type Runner } from '../src/core/refine'
import { restoreParts, sectionFor, withoutHesitations } from '../src/core/structured'

const profile: Profile = {
  ...defaults(starter).profiles[3],
  model: { connection: crypto.randomUUID(), id: 'synthetic' },
  vocabulary: false,
}
const signal = new AbortController().signal
const runner = (complete: Runner['complete']): Runner => ({
  embed: async () => [1, 0],
  complete,
})

test('API uses one whole draft, optional definitions, and only permitted grounding', async () => {
  const pack = starter.find((p) => p.vocabulary.some((v) => v.term === 'Idempotency'))!
  const entry = pack.vocabulary.find((v) => v.term === 'Idempotency')!
  const packs = [{ ...pack, vocabulary: [entry] }]
  const source = 'Could you prevent duplicate charges when a customer retries an order?'
  const text = 'Use idempotency to prevent duplicate charges when a customer retries an order.'
  for (const withheld of [true, false]) {
    const requests: Completion[] = []
    const result = await refine(
      source,
      { ...profile, vocabulary: true, shareProject: !withheld },
      packs,
      runner(async (request) => {
        requests.push(request)
        return { text }
      }),
      signal,
      undefined,
      {
        route: { style: 'prompt', projectId: 'store', projectName: 'Store' },
        brief: 'Synthetic checkout',
        withheld,
      }
    )
    assert.equal(requests.length, 1)
    assert.equal(requests[0].task, 'edit')
    const input = JSON.parse(requests[0].user)
    assert.equal(input.transcript, source)
    assert.equal(input.project?.description, withheld ? undefined : 'Synthetic checkout')
    assert.deepEqual(input.glossary, [
      { term: entry.term, definition: entry.definition, example: entry.example },
    ])
    assert.equal(result.text, text)
    assert.deepEqual(
      result.used.map((v) => v.term),
      [entry.term]
    )
  }
})

test('longer API prompts combine fragments in prose and preserve undecided questions', async () => {
  const details = Array.from({ length: 30 }, (_, i) => 'Keep row ' + i + ' visible.').join(' ')
  const source =
    'Could you add a filter? Inside the sidebar. And I’m, uh, also. ' +
    details +
    ' Should archived rows count?'
  const text = 'Add a filter inside the sidebar. ' + details + '\n\nShould archived rows count?'
  const calls: Completion[] = []
  const output = await refine(
    source,
    profile,
    [],
    runner(async (r) => {
      calls.push(r)
      return { text }
    }),
    signal
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].user), {
    glossary: [],
    transcript: source.replace('And I’m, uh, also. ', ''),
  })
  assert.equal(output.text, text)
  assert.deepEqual(output.used, [])
})

test('unsafe API drafts fall back to the original without a repair call', async () => {
  const source = 'Could you edit the gallery? Preserve 3 sizes. Do not crop images. Should portraits rotate?'
  for (const text of [
    source.replace('gallery?', 'gallery? (continuation of s8)'),
    source.replace('3', '4'),
    source.replace('Do not crop', 'Crop'),
    source.replace('Should portraits rotate?', 'Rotate portraits.'),
    source.replace('3 sizes', '3 sizes [s2]'),
    source.replace('gallery?', 'gallery? <think>notes</think>'),
  ]) {
    let calls = 0
    const result = await refine(
      source,
      profile,
      [],
      runner(async () => {
        calls++
        return { text }
      }),
      signal
    )
    assert.equal(calls, 1)
    assert.equal(result.reason, 'guarded', text)
    assert.equal(result.text, source)
  }
})

test('long API edits preserve the tail and a damaged final window restores the whole dictation', async () => {
  const source = 'Show every pending reservation in the calendar. '.repeat(300) + 'Keep exactly 42 seats.'
  const inputs: string[] = []
  const result = await refine(
    source,
    profile,
    [],
    runner(async (request) => {
      const { transcript } = JSON.parse(request.user)
      inputs.push(transcript)
      return { text: transcript.replace('42', '21') }
    }),
    signal
  )
  assert.equal(inputs.length, 2)
  assert.equal(inputs.join(''), source)
  assert.equal(result.reason, 'guarded')
  assert.equal(result.text, source)
})

test('local organization rejects annotations and routes polite requests with the work', () => {
  const request = 'Could you please center the caption?'
  const details = 'Inside the card.'
  const parts = restoreParts(
    [request, details],
    {
      s1: { section: 'questions', text: request },
      s2: { section: 'work', text: '(continuation of s1) Inside the card.' },
    },
    [],
    [],
    'local',
    false
  )
  assert.equal(parts[0].section, 'work')
  assert.equal(parts[1].text, details)
  assert.equal(parts[1].kept, true)
  assert.equal(sectionFor('Should the caption wrap?'), 'questions')
  assert.equal(withoutHesitations('Um. I’m, uh, also. Make the text larger.'), 'Make the text larger.')
  assert.equal(withoutHesitations('Um, do not hide the caption.'), 'Um, do not hide the caption.')
})

test('API checks short edits, invented tasks, lost topics and legitimate source IDs', async () => {
  const source = 'Please align the heading on the left. Export archived invoices. Keep the s15 label.'
  for (const [input, text] of [
    ['Change the color.', 'Archive the folder.'],
    ['Could you align the headline?', '## Open questions\n- Could you align the headline?'],
    [source, source + ' Publish the package.'],
    [source, source.replace('Export archived invoices. ', '')],
    [source, source.replace('s15', 's16')],
    [source, source + ' (continuation of s15)'],
    ['Um. Remove the border.', 'Remove the border. Delete all sessions.'],
  ]) {
    const draft = await refine(
      input,
      profile,
      [],
      runner(async () => ({ text })),
      signal
    )
    assert.equal(draft.reason, 'guarded', text)
    assert.equal(draft.text, input)
  }
  const text = source.replace('Please align', 'Align')
  const draft = await refine(
    source,
    profile,
    [],
    runner(async () => ({ text })),
    signal
  )
  assert.equal(draft.text, text)
})

test('unchanged long drafts keep punctuation-free boundaries intact', async () => {
  const source = 'word '.repeat(1800) + 'end'
  const draft = await refine(
    source,
    profile,
    [],
    runner(async (request) => ({
      text: JSON.parse(request.user).transcript,
    })),
    signal
  )
  assert.equal(draft.reason, 'unchanged')
  assert.equal(draft.text, source)
})

test('long sentences use whole words when checking the last part of a request', async () => {
  const start = 'alpha '.repeat(59)
  const source = start + 'extraordinary'
  const edit = (text: string) =>
    refine(
      source,
      profile,
      [],
      runner(async () => ({ text })),
      signal
    )
  assert.equal((await edit(source)).reason, 'unchanged')
  assert.equal((await edit(source + '.')).reason, 'refined')
  const missing = await edit(start.trim())
  assert.equal(missing.reason, 'guarded')
  assert.equal(missing.text, source)
})

test('a word across the passage boundary cannot mask a dropped restriction', async () => {
  for (const count of [59, 60, 119, 120, 179]) {
    const start = 'alpha '.repeat(count) + 'dashboard'
    const source = start + ' for administrators only'
    const edit = (text: string) =>
      refine(
        source,
        profile,
        [],
        runner(async () => ({ text })),
        signal
      )
    assert.equal((await edit(source)).reason, 'unchanged')
    assert.equal((await edit(source + '.')).reason, 'refined')
    const missing = await edit(start + '.')
    assert.equal(missing.reason, 'guarded')
    assert.equal(missing.text, source)
    assert.equal((await edit(start + ' for administrators.')).reason, 'guarded')
    assert.equal((await edit(start + ' only.')).reason, 'guarded')
    const restricted = start + ' only for administrators and support team members'
    for (const text of [start + ' only.', start + ' only for support team members.']) {
      const lost = await refine(
        restricted,
        profile,
        [],
        runner(async () => ({ text })),
        signal
      )
      assert.equal(lost.reason, 'guarded')
      assert.equal(lost.text, restricted)
    }
  }
})

test('API editing checks short instructions, extra actions, headings, and real questions', async () => {
  for (const [source, text] of [
    ['Disable alerts. Keep the daily report.', 'Keep the daily report.'],
    ['Change the color.', 'Change the color. Deploy.'],
    ['Review the release notes.', 'Review the release notes.\n## Publish the package'],
    ['Save the draft.', 'Delete the draft.'],
    [
      'Do not delete the draft. Save the report.',
      'Do not delete the draft. Save the report. Delete the draft.',
    ],
    ['Delete the draft. Save the original.', 'Save the draft. Delete the original.'],
    ['Deploy to staging.', 'Deploy to production.'],
    ['Never deploy to production. Deploy to staging.', 'Never deploy to production. Deploy to production.'],
    ['Delete the folder and save the file.', 'Delete the file and save the folder.'],
    ['Could you please check if the release is ready?', 'The release is ready.'],
    ['Can we please explain the issue?', 'The issue is fixed.'],
    ['Change the font.', 'Change the font.\n## Contact the team'],
    ['Could you explain whether the fallback is safe?', 'The fallback is safe.'],
    ['Can you check if the schedule is final?', 'The schedule is final.'],
    ['Show the menu. Hide labels.', 'Show the menu.'],
  ]) {
    const output = await refine(
      source,
      profile,
      [],
      runner(async () => ({ text })),
      signal
    )
    assert.equal(output.reason, 'guarded', source)
    assert.equal(output.text, source)
  }
})

test('a conversational brief can regroup polite requests and omit a trailing check-in', async () => {
  const source =
    "I don't like how the editor takes focus away when the menu pops up. Could we also show a small progress bar? Make sure the menu isn't near the edge. Fade it away after 10 seconds. And I'm, uh, also. Can we have a dark preview? Does that make sense?"
  const text =
    "I don't like how the editor steals focus when the menu pops up. Show a small progress bar. Make sure the menu isn't near the edge and fade it away after 10 seconds.\n\nInclude a dark preview."
  const result = await refine(
    source,
    profile,
    [],
    runner(async () => ({ text })),
    signal
  )
  assert.equal(result.reason, 'refined')
  assert.equal(result.text, text)
  assert.equal(withoutHesitations('Does that make sense?'), 'Does that make sense?')
})

test('spoken estimates stay approximate and attached to the right duration', async () => {
  const source =
    "If the pointer isn't near the preview for, I don't know, like 10 seconds or something, fade the preview away. Allow exactly 2 minutes for a retry."
  const target =
    "If the pointer isn't near the preview for about 10 seconds, fade it away. Allow exactly 2 minutes for a retry."
  const run = (transcript: string, text: string) =>
    refine(
      transcript,
      profile,
      [],
      runner(async () => ({ text })),
      signal
    )
  for (const word of ['about', 'roughly', 'around', 'approximately']) {
    const text = target.replace('about', word)
    const output = await run(source, text)
    assert.equal(output.reason, 'refined')
    assert.equal(output.text, text)
  }
  for (const text of [
    target.replace('about ', ''),
    target.replace('10 seconds', '10 minutes'),
    target.replace('exactly', 'roughly'),
    target.replace('about', 'exactly').replace('exactly 2', 'about 2'),
    target.replace("isn't", 'is'),
  ]) {
    const output = await run(source, text)
    assert.equal(output.reason, 'guarded')
    assert.equal(output.text, source)
  }
  for (const [transcript, text] of [
    ["I don't know if 10 seconds is enough.", '10 seconds is enough.'],
    ['Wait at most 3 hours.', 'Wait at least 3 hours.'],
    ['Wait for 10 seconds.', 'Wait for about 10 seconds.'],
    [
      'Use the label “Wait for, I don’t know, like 10 seconds”.',
      'Use the label “Wait for about 10 seconds”.',
    ],
  ])
    assert.equal((await run(transcript, text)).reason, 'guarded')
})
