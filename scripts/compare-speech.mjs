// macOS-only reproducible mini-benchmark. No microphone or user recordings.
import { execFileSync } from 'node:child_process'
import { create } from '@kitlangton/hex'
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const samples = [
  [
    'Samantha',
    182,
    'When the order service times out and we retry the same request, make sure we never charge the customer twice. Keep the existing database schema.',
  ],
  [
    'Daniel',
    179,
    'Before changing the API, compare blue green deployment with a feature flag. Do not write code yet.',
  ],
  [
    'Samantha',
    212,
    'In the checkout form, hide the advanced settings until people actually need them. Keep the keyboard shortcuts exactly as they are.',
  ],
  [
    'Daniel',
    165,
    'After the player runs off a ledge they should still be able to jump for a split second. Do not change the jump height.',
  ],
  [
    'Samantha',
    195,
    'If two workers pick up the same job, we need idempotency and an audit log. No extra database calls.',
  ],
  [
    'Daniel',
    205,
    'The numbers in our dashboard keep shifting sideways as the prices change. Could we use tabular numerals without changing the font?',
  ],
  [
    'Samantha',
    165,
    'The old parser is our test oracle. The new implementation has to produce bit for bit identical output for every input.',
  ],
  [
    'Daniel',
    180,
    'I want the sidebar to feel faster, but do not prefetch any customer data. Only change the animation.',
  ],
  [
    'Samantha',
    205,
    'When a request takes longer than five seconds please avoid retrying it forever. Leave the queue size alone.',
  ],
  [
    'Daniel',
    178,
    'We need to trace a request across all three services so we can find out where most of the time is spent.',
  ],
]
const root = await mkdtemp(join(tmpdir(), 'gloss-bench-'))
const words = (s) =>
  s
    .toLowerCase()
    .replace(/[-–—]/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .trim()
    .split(/\s+/)
const distance = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (const x of a) {
    const next = [row[0] + 1]
    b.forEach((y, i) => next.push(Math.min(next[i] + 1, row[i + 1] + 1, row[i] + Number(x !== y))))
    row = next
  }
  return row[b.length]
}
const models = {
  parakeet_v3: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
  cohere_transcribe_2: 'cohere-transcribe-2.0-Q8_0.gguf',
}
try {
  const recordings = []
  for (const [voice, rate, text] of samples) {
    const file = join(root, recordings.length + '.aiff')
    execFileSync('say', ['-v', voice, '-r', String(rate), '-o', file, text])
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      file,
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      file + '.wav',
    ])
    recordings.push([text, await readFile(file + '.wav')])
  }
  await mkdir(join(root, 'models'))
  for (const file of [...Object.values(models), 'silero-vad-v6.2-F32.gguf']) {
    await symlink(resolve('vendor/models', file), join(root, 'models', file))
  }
  for (const model of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(models)) {
    if (!Object.hasOwn(models, model)) throw new Error('Unknown benchmark model')
    const start = performance.now()
    const h = await create({
      command: [resolve('vendor/hex/Hex.app/Contents/MacOS/hex'), 'service', '--embedded'],
      model,
      language: 'en',
      env: { HEX_APPLICATION_SUPPORT_DIR: root },
      signal: AbortSignal.timeout(60000),
    })
    try {
      const setup = performance.now() - start
      let count = 0,
        edits = 0,
        ms = 0,
        duration = 0
      for (const [text, wav] of recordings) {
        const before = performance.now()
        const { transcript, durationMs } = await h.transcribe(wav)
        const elapsed = performance.now() - before
        const diff = distance(words(text), words(transcript))
        edits += diff
        count += words(text).length
        ms += elapsed
        duration += durationMs
        console.log(model, Math.round(elapsed) + 'ms', diff, transcript)
      }
      console.log(
        JSON.stringify({
          model,
          clips: recordings.length,
          words: count,
          wordEdits: edits,
          wer: +((100 * edits) / count).toFixed(2),
          totalAudioMs: duration,
          setupMs: Math.round(setup),
          meanClipMs: Math.round(ms / recordings.length),
        })
      )
    } finally {
      await h.close()
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
