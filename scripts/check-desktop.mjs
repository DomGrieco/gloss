// Exercise the actual global shortcut callback, temporary profile grant,
// recorder window and session lifecycle in a disposable application profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

const root = await mkdtemp(join(await realpath(tmpdir()), 'gloss-desktop-'))
const words = 'Please check the order and make sure the customer will never be charged twice.'
function speech() {
  const file = join(root, 'sample.wav')
  // Keep hosted macOS tests independent of installed system voices.
  const run = (command, args, env = process.env) =>
    execFileSync(command, args, { env, timeout: 20000, killSignal: 'SIGKILL' })
  if (process.platform === 'darwin' && !process.env.GITHUB_ACTIONS) {
    run('say', ['--file-format=WAVE', '--data-format=LEI16@16000', '-r', '150', '-o', file, words])
  } else if (process.platform === 'win32') {
    run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$ErrorActionPreference = "Stop"; Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile($env:GLOSS_SAMPLE); $s.Speak($env:GLOSS_PHRASE); $s.Dispose()',
      ],
      { ...process.env, GLOSS_SAMPLE: file, GLOSS_PHRASE: words }
    )
  } else run('espeak-ng', ['-w', file, '-s', '145', words])
  return readFile(file)
}
const withSpeech = process.argv.includes('--speech')
let app
try {
  const sample = withSpeech ? (await speech()).toString('base64') : null
  if (withSpeech) {
    assert.ok(sample.length > 20000, 'Failed to synthesize the test phrase')
    console.log('Prepared synthetic speech for the recorder')
  }
  const exe = process.env.GLOSS_APP
  app = await _electron.launch({
    ...(exe ? { executablePath: resolve(exe) } : {}),
    args: [
      '--user-data-dir=' + root,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...(exe ? [] : ['.']),
    ],
    timeout: 60000,
  })
  const main = await app.firstWindow()
  main.setDefaultTimeout(18000)
  const errors = []
  main.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => main.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  await main.getByRole('heading', { name: 'Prompt studio' }).waitFor()
  const own = await app.evaluate(({ app, dialog, globalShortcut, clipboard }) => {
    dialog.showMessageBoxSync = () => 1
    clipboard.writeText = () => {
      throw new Error('Unexpected clipboard write')
    }
    const shortcuts = new Map()
    const original = globalShortcut.register.bind(globalShortcut)
    const remove = globalShortcut.unregister.bind(globalShortcut)
    globalShortcut.register = (key, callback) => {
      if (key !== 'Control+Alt+J' && key !== 'Escape') return original(key, callback)
      shortcuts.set(key, callback)
      return true
    }
    globalShortcut.unregister = (key) => {
      if (!shortcuts.delete(key)) remove(key)
    }
    globalThis.testKeys = shortcuts
    return app.getPath('userData')
  })
  assert.equal(own, root)
  await main.evaluate(async (b64) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext()
      const dest = context.createMediaStreamDestination()
      const track = dest.stream.getAudioTracks()[0]
      if (b64) {
        const signal = context.createBufferSource()
        signal.buffer = await context.decodeAudioData(
          Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer
        )
        signal.connect(dest)
        signal.start(context.currentTime + 0.3)
      }
      const stop = track.stop.bind(track)
      track.stop = () => {
        stop()
        void context.close()
      }
      await context.resume()
      return dest.stream
    }
  }, sample)
  await click('Voice profiles')
  await click('Raw dictation')
  await click('Transcription model')
  await main.locator('.model-row').filter({ hasText: 'Parakeet v3' }).click()
  await click(process.platform === 'darwin' ? 'Set shortcuts & apps' : 'Set shortcut')
  await click('Record shortcut')
  await main.keyboard.press('j')
  await click('Save bindings')
  await main.getByRole('dialog').waitFor({ state: 'hidden' })
  await click('Automatic')
  await click('Prompt studio')
  await main.waitForFunction(async () => (await window.gloss.load()).settings.active === 'automatic')
  const trigger = (key) =>
    app.evaluate((_e, k) => {
      const callback = globalThis.testKeys.get(k)
      if (!callback) throw new Error('Missing shortcut ' + k)
      callback()
    }, key)
  const chord = 'Control+Alt+J'
  const waiting = app.waitForEvent('window', { timeout: 18000 })
  await trigger(chord)
  const panel = await waiting
  panel.setDefaultTimeout(18000)
  await panel.locator('#profile').filter({ hasText: 'Raw dictation' }).waitFor()
  assert.equal(await main.getByLabel('Active voice profile', { exact: true }).inputValue(), 'raw-dictation')
  assert.equal(await main.evaluate(async () => (await window.gloss.load()).settings.active), 'automatic')
  assert.equal(await panel.evaluate(() => typeof window.gloss), 'undefined')
  await button('Stop recording').waitFor()
  await trigger('Escape')
  await button('Start recording').waitFor()
  assert.equal(await main.getByLabel('Active voice profile', { exact: true }).inputValue(), 'automatic')
  assert.equal(await app.evaluate(() => globalThis.testKeys.has('Escape')), false)
  assert.equal(
    await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
    0
  )
  console.log('Verified isolated pill, temporary profile shortcut, cancel and default restoration')
  if (withSpeech) {
    await trigger(chord)
    const input = main.getByRole('textbox', { name: 'Your transcript' })
    await button('Stop recording').waitFor()
    await panel
      .locator('#words')
      .filter({ hasText: /order|customer|charge|twice/i })
      .waitFor({ timeout: 60000 })
    assert.match(await input.inputValue(), /order|customer|charge|twice/i)
    assert.ok(await button('Stop recording').isVisible())
    console.log('Saw live text in both windows')
    await main.waitForTimeout(5200)
    await trigger(chord)
    await main.locator('.output').waitFor({ timeout: 60000 })
    assert.match(await main.locator('.output').innerText(), /order|customer|charge|twice/i)
    assert.equal(await main.locator('.output').innerText(), await input.inputValue())
    assert.equal(await main.getByLabel('Active voice profile', { exact: true }).inputValue(), 'automatic')
    assert.equal(
      await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
      1
    )
    console.log('Verified local Parakeet speech before and after Stop through the native shortcut handler')
    await click('Edit prompt')
    await main.getByRole('textbox', { name: 'Edit refined prompt' }).fill('Keep this edited draft.')
    await click('Done')
    await click('Voice profiles')
    await click('Raw dictation')
    await main.getByRole('switch', { name: 'Live text' }).click()
    await click('Automatic')
    await click('Prompt studio')
    await trigger(chord)
    await main.getByRole('dialog').getByRole('button', { name: 'Start recording' }).click()
    await button('Stop recording').waitFor()
    await panel.locator('#message').filter({ hasText: 'Live text off' }).waitFor()
    // Keep the real worklet running past the 30 second commit boundary.
    await panel.waitForFunction(() => document.querySelector('time')?.textContent === '0:34', undefined, {
      timeout: 60000,
    })
    assert.equal(await input.inputValue(), '')
    assert.equal(await panel.locator('#words').innerText(), '')
    await trigger('Escape')
    await main.locator('.output').waitFor()
    assert.equal(await main.locator('.output').innerText(), 'Keep this edited draft.')
    assert.equal(
      await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
      1
    )
    console.log('Verified hidden text and previous draft recovery across a committed segment')
  }
  assert.deepEqual(errors, [])
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true })
}
