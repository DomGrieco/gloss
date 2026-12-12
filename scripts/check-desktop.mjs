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
  const own = await app.evaluate(({ app, dialog, globalShortcut, clipboard, Tray }) => {
    const setMenu = Tray.prototype.setContextMenu
    Tray.prototype.setContextMenu = function (menu) {
      globalThis.testMenu = menu
      return setMenu.call(this, menu)
    }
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
  const trayAction = (label) =>
    app.evaluate((_e, label) => {
      const entry = globalThis.testMenu.items.find((item) => item.label === label)
      if (!entry?.enabled) throw Error('Unavailable tray item ' + label)
      entry.click()
    }, label)
  await trayAction('Dictations')
  await main.getByRole('heading', { name: 'Dictations', exact: true }).waitFor()
  await trayAction('Open Gloss')
  await button('Start recording').waitFor()
  assert.equal(
    await app.evaluate(
      () => globalThis.testMenu.items.find((item) => item.label === 'Copy last dictation').enabled
    ),
    false
  )
  console.log(
    'Verified tray navigation, isolated pill, temporary profile shortcut, cancel and default restoration'
  )
  // A delayed microphone grant must not leave a mic open after release.
  const delayMic = () =>
    main.evaluate(() => {
      window.grantMic = undefined
      const open = navigator.mediaDevices.getUserMedia
      navigator.mediaDevices.getUserMedia = async () => {
        navigator.mediaDevices.getUserMedia = open
        const stream = await open()
        window.pendingTrack = stream.getAudioTracks()[0]
        return new Promise((resolve) => {
          window.grantMic = () => resolve(stream)
        })
      }
    })
  await delayMic()
  await trigger(chord)
  await main.waitForFunction(() => !!window.grantMic)
  await trigger(chord)
  await main.waitForFunction(async () => !document.querySelector('.progress'))
  await main.evaluate(() => window.grantMic())
  await main.waitForFunction(() => window.pendingTrack.readyState === 'ended')
  assert.equal(await button('Stop recording').count(), 0)
  await delayMic()
  await main.getByRole('textbox', { name: 'Your transcript' }).focus()
  await button('Start recording').hover()
  await main.mouse.down()
  await main.waitForFunction(() => !!window.grantMic)
  await main.waitForTimeout(520)
  await main.mouse.up()
  await main.evaluate(() => window.grantMic())
  await main.waitForFunction(() => window.pendingTrack.readyState === 'ended')
  await button('Start recording').waitFor()
  assert.equal(await button('Stop recording').count(), 0)
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await main.keyboard.down(modifier)
  await main.keyboard.down('r')
  await button('Stop recording').waitFor()
  await main.evaluate(() => window.dispatchEvent(new Event('blur')))
  await main.keyboard.up('r')
  await main.keyboard.up(modifier)
  await button('Start recording').waitFor()
  assert.equal(
    await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
    0
  )
  await main.keyboard.press(modifier + '+r')
  await button('Stop recording').waitFor()
  await click('Cancel')
  await button('Start recording').waitFor()
  console.log('Verified release before permission, interrupted hold and tap to toggle')
  if (withSpeech) {
    const input = main.getByRole('textbox', { name: 'Your transcript' })
    const waitForLiveWords = async () => {
      await button('Stop recording').waitFor()
      await panel
        .locator('#words')
        .filter({ hasText: /order|customer|charge|twice/i })
        .waitFor({ timeout: 90000 })
    }
    // Closing Studio must leave the shortcut, recording and final result
    // available without activating either window.
    const visible = () =>
      app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
        const pill = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().endsWith('/recorder.html')
        )
        return [main?.isVisible(), pill?.isVisible(), pill?.isFocused()]
      })
    await click('Voice profiles')
    await main.getByLabel('Hide the finished pill').selectOption('3')
    await main.waitForFunction(async () => (await window.gloss.load()).settings.pillSeconds === 3)
    await click('Prompt studio')
    await app.evaluate(({ BrowserWindow, screen }) => {
      const studio = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
      const panel = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/recorder.html')
      )
      const read = screen.getCursorScreenPoint.bind(screen)
      globalThis.testPoint = 'initial'
      screen.getCursorScreenPoint = () => {
        const { x, y } = panel.getBounds()
        return globalThis.testPoint === 'initial'
          ? read()
          : { x: x - (globalThis.testPoint === 'near' ? 16 : 200), y }
      }
      studio.close()
    })
    assert.deepEqual(await visible(), [false, false, false])
    await trigger(chord)
    await waitForLiveWords()
    assert.deepEqual(await visible(), [false, true, false])
    await app.evaluate(() => {
      globalThis.testPoint = 'near'
    })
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
    await panel.locator('#copy').waitFor()
    assert.equal(await panel.locator('#words').innerText(), await input.inputValue())
    await main.waitForTimeout(3350)
    assert.deepEqual(await visible(), [false, true, false])
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (value) => {
        globalThis.copiedDraft = value
      }
      globalThis.testPoint = 'far'
    })
    await trayAction('Copy last dictation')
    assert.equal(await app.evaluate(() => globalThis.copiedDraft), await input.inputValue())
    await app.evaluate(() => {
      globalThis.copiedDraft = undefined
    })
    await panel.locator('#copy').click()
    await panel.locator('#copy').filter({ hasText: 'Copied' }).waitFor()
    assert.equal(await app.evaluate(() => globalThis.copiedDraft), await input.inputValue())
    await main.waitForTimeout(3500)
    assert.deepEqual(await visible(), [false, false, false])
    await app.evaluate(({ app }) => {
      globalThis.testPoint = 'initial'
      app.emit('second-instance')
    })
    await main.waitForFunction(() => !document.hidden)
    console.log('Verified hidden Studio, non-activating recorder, nearby pointer, copy and timed dismissal')
    console.log('Verified local Parakeet speech before and after Stop through the native shortcut handler')
    // Keep physical desktop typing away from the synthetic draft while
    // automation edits it. Assert its exact value before recording as well.
    await app.evaluate(({ BrowserWindow }) => {
      const studio = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
      if (process.platform === 'darwin') studio.setFocusable(false)
    })
    await click('Edit prompt')
    const draftField = main.getByRole('textbox', { name: 'Edit refined prompt' })
    await draftField.fill('Keep this edited draft.')
    assert.equal(await draftField.inputValue(), 'Keep this edited draft.')
    await click('Done')
    assert.equal(await main.locator('.output').innerText(), 'Keep this edited draft.')
    await click('Voice profiles')
    await click('Raw dictation')
    await main.getByRole('switch', { name: 'Live text' }).click()
    await click('Automatic')
    await click('Prompt studio')
    await trigger(chord)
    assert.equal(await main.locator('dialog[open]').count(), 0)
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
    await click('New prompt')
    await click('Undo')
    assert.equal(await main.locator('.output').innerText(), 'Keep this edited draft.')
    await click('New prompt')
    await click('Voice profiles')
    await click('Raw dictation')
    await main.getByRole('switch', { name: 'Live text' }).click()
    await click('Prompt studio')
    // Hold-to-talk deliberately cancels when Studio loses window focus.
    // Restore a focusable window before exercising real pointer holds.
    if (process.platform === 'darwin') {
      await app.evaluate(({ BrowserWindow }) => {
        const studio = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().endsWith('/index.html')
        )
        // A physical mouse move with no button pressed can release the
        // simulated pointer. Accept the test driver's input in this window.
        studio.setIgnoreMouseEvents(true)
        studio.setFocusable(true)
        studio.focus()
      })
    }
    await button('Start recording').hover()
    await main.mouse.down()
    await waitForLiveWords()
    await main.mouse.up()
    await main.locator('.output').waitFor({ timeout: 60000 })
    assert.match(await main.locator('.output').innerText(), /order|customer|charge|twice/i)
    assert.equal(
      await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
      2
    )
    const initial = await input.inputValue()
    await button('Add recording').hover()
    await main.mouse.down()
    await waitForLiveWords()
    await main.mouse.move(20, 20)
    await main.mouse.up()
    await main.locator('.output').waitFor({ timeout: 60000 })
    const combined = await input.inputValue()
    assert.ok(combined.startsWith(initial) && combined.length > initial.length)
    assert.equal(
      await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
      3
    )
    await main.keyboard.down(modifier)
    await main.keyboard.down('r')
    await waitForLiveWords()
    await main.keyboard.up('r')
    await main.keyboard.up(modifier)
    await main.locator('.output').waitFor({ timeout: 60000 })
    assert.ok((await input.inputValue()).length > combined.length)
    console.log('Verified hold-to-talk on both mic buttons and the Studio keyboard shortcut')

    // A second press after a result is a new take even before the pill fades.
    // Neither a saved take nor a cancelled take may replace a typed draft.
    await click('New prompt')
    if (process.platform === 'darwin') {
      await app.evaluate(({ BrowserWindow }) => {
        const studio = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().endsWith('/index.html')
        )
        studio.setIgnoreMouseEvents(false)
        studio.setFocusable(false)
      })
    }
    await input.fill('Keep this unfinished text.')
    await app.evaluate(({ BrowserWindow }) => {
      globalThis.testPoint = 'near'
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().endsWith('/index.html'))
        .close()
    })
    await trigger(chord)
    await waitForLiveWords()
    await trigger(chord)
    await panel.locator('#copy').waitFor({ timeout: 60000 })
    assert.equal(await input.inputValue(), 'Keep this unfinished text.')
    assert.deepEqual(await visible(), [false, true, false])
    const saved = await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items)
    assert.equal(saved[0].draft, await panel.locator('#words').innerText())
    await trigger(chord)
    await panel.locator('#stop').waitFor()
    assert.equal(await panel.locator('#copy').isVisible(), false)
    assert.equal(await main.locator('dialog[open]').count(), 0)
    await trigger('Escape')
    await main.waitForFunction(
      () =>
        !document.querySelector('.source')?.disabled &&
        document.querySelector('.source')?.value === 'Keep this unfinished text.'
    )
    assert.equal(await input.inputValue(), 'Keep this unfinished text.')
    assert.deepEqual(await visible(), [false, false, false])
    assert.equal(
      await main.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
      saved.length
    )
    console.log('Verified instant restart from a result and preservation of a separate typed draft')
  }
  assert.deepEqual(errors, [])
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true })
}
