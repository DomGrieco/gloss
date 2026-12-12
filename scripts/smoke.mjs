import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { _electron } from 'playwright'

const root = await mkdtemp(join(await realpath(tmpdir()), 'gloss-sandbox-'))
const data = join(root, 'test-profile')
const noteDir = join(root, 'wiki')
const exportFile = join(root, 'pack.json')
const screenshotDir = resolve('output/playwright')
await mkdir(screenshotDir, { recursive: true })
await mkdir(noteDir)
let sample = process.env.GLOSS_TEST_WAV
if (!sample) {
  sample = join(root, 'sample.wav')
  execFileSync('say', [
    '--file-format=WAVE',
    '--data-format=LEI16@16000',
    '-r',
    '159',
    '-o',
    sample,
    'If the order times out and we retry the request, make sure the customer is never charged twice.',
  ])
}
const executablePath = process.env.GLOSS_APP
const options = {
  ...(executablePath ? { executablePath: resolve(executablePath) } : {}),
  args: [
    '--user-data-dir=' + data,
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve(sample),
    ...(executablePath ? [] : ['.']),
  ],
  timeout: 90000,
}
let app, page, mockServer
const errors = []
async function start(restart = false) {
  app = await _electron.launch(options)
  page = await app.firstWindow()
  if (restart) {
    await page.waitForLoadState()
    const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())
    if (process.platform !== 'linux') assert.equal(visible, false, 'Reopening should start in the tray')
    await app.evaluate(({ app }) => {
      app.emit('second-instance')
    })
    await page.waitForFunction(() => !document.hidden)
    console.log('Reopened Studio from the background')
  }
  page.setDefaultTimeout(9000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text().slice(0, 200))
  })
  const actual = await app.evaluate(
    ({ app, clipboard, dialog, Tray }, [path, directory]) => {
      const setMenu = Tray.prototype.setContextMenu
      Tray.prototype.setContextMenu = function (menu) {
        globalThis.testMenu = menu
        return setMenu.call(this, menu)
      }
      clipboard.writeText = (s) => {
        globalThis.testCopy = s
      }
      dialog.showMessageBoxSync = () => 1
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
      return [app.getPath('userData'), app.commandLine.hasSwitch('use-fake-device-for-media-stream')]
    },
    [exportFile, noteDir]
  )
  assert.deepEqual(actual, [data, true])
  await page.getByRole('heading', { name: 'Prompt studio' }).waitFor()
}
const button = (name) => page.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const pick = async (label, value) => {
  await page.getByLabel(label, { exact: true }).selectOption(value)
  await page.waitForFunction(
    async ([key, value]) => {
      const { settings } = await window.gloss.load()
      const selected = { 'Active voice profile': settings.active, 'Project context': settings.project }
      return selected[key] === value
    },
    [label, value]
  )
}
const fill = (label, value) => page.getByRole('textbox', { name: label, exact: true }).fill(value)
const screenshot = async (name) => {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(screenshotDir, name + '.png'), scale: 'css' })
}
const result = async () => {
  await page.locator('.output,[role=alert]').first().waitFor({ timeout: 150000 })
  if (await page.getByRole('alert').count())
    throw new Error(await page.getByRole('alert').first().innerText())
  const text = await page.locator('.output').innerText()
  console.log('Output', text.slice(0, 210))
  return text
}
const clear = async () => {
  await click('New prompt')
  assert.equal(await page.locator('dialog[open]').count(), 0)
}
try {
  await start()
  await screenshot('studio')
  const model = await page.evaluate(async () => {
    const { settings } = await window.gloss.load()
    return settings.profiles[0].model
  })
  console.log('Default local model', model)
  await pick('Active voice profile', 'raw-dictation')
  // macOS Chromium builds may produce silence for fake device capture.
  // Use a known media stream, including a real sample-rate conversion, and
  // run the unmodified capture, worklet, IPC and transcription paths.
  const mockMic = async () =>
    page.evaluate(
      async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        navigator.mediaDevices.getUserMedia = async () => {
          const source = new AudioContext({ sampleRate: 48000 })
          const signal = source.createBufferSource()
          signal.buffer = await source.decodeAudioData(bytes.buffer.slice(0))
          const stream = source.createMediaStreamDestination()
          signal.connect(stream)
          await source.resume()
          signal.start(source.currentTime + 0.25)
          signal.onended = () => signal.disconnect()
          const track = stream.stream.getAudioTracks()[0]
          window.testTrack = track
          const stop = track.stop.bind(track)
          track.stop = () => {
            stop()
            void source.close()
          }
          return stream.stream
        }
      },
      (await readFile(sample)).toString('base64')
    )
  await mockMic()
  const newPanel = app.waitForEvent('window')
  const recordingStarted = Date.now()
  await click('Start recording')
  await button('Stop recording').waitFor()
  const pill = await newPanel
  pill.setDefaultTimeout(12000)
  await pill.waitForURL(/recorder\.html$/)
  const source = page.getByRole('textbox', { name: 'Your transcript' })
  const live = async () => {
    await page.waitForFunction(() =>
      /order|request|customer|charge|retry/i.test(document.querySelector('.source')?.value)
    )
    assert.ok(await button('Stop recording').isVisible())
  }
  await live()
  console.log('First preview before Stop', Date.now() - recordingStarted, 'ms')
  await pill
    .locator('#words')
    .filter({ hasText: /order|request|customer|retry/i })
    .waitFor()
  assert.equal(await pill.evaluate(() => typeof window.gloss), 'undefined')
  assert.equal(await pill.locator('#profile').innerText(), 'Raw dictation')
  const state = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/recorder.html'))
    return [w.isVisible(), w.isAlwaysOnTop(), w.isFocused()]
  })
  assert.deepEqual(state, [true, true, false])
  await page.waitForFunction(
    () => /customer|charged/i.test(document.querySelector('.source')?.value),
    undefined,
    { timeout: 15000 }
  )
  await page.waitForFunction(() => /twice/i.test(document.querySelector('.source')?.value), undefined, {
    timeout: 12000,
  })
  await screenshot('live')
  await pill.screenshot({ path: join(screenshotDir, 'recorder.png'), omitBackground: true })
  await pill.getByRole('button', { name: 'Pause recording' }).click()
  await button('Resume').waitFor()
  await screenshot('paused')
  await pill.getByRole('button', { name: 'Resume recording' }).click()
  await button('Pause').waitFor()
  await page.waitForTimeout(900)
  await pill.getByRole('button', { name: 'Stop', exact: true }).click()
  const raw = await result()
  assert.match(raw, /customer|charge|retry/i)
  assert.equal((raw.match(/order/gi) ?? []).length, 1)
  assert.equal(await source.inputValue(), raw)
  await pill.waitForFunction(() => !document.getElementById('words').textContent)
  console.log('Pill, local live preview, pause, resume, final replacement passed')
  await clear()
  await click('Start recording')
  await live()
  await pill.getByRole('button', { name: /Cancel/ }).click()
  await button('Start recording').waitFor()
  assert.equal(await source.inputValue(), '')
  assert.equal(await page.locator('.output').count(), 0)
  await click('Dictations')
  await page.locator('.history-row').first().waitFor()
  assert.equal(await page.locator('.history-row').count(), 1)
  assert.equal(
    await page.getByRole('switch', { name: 'Keep history on this device' }).getAttribute('aria-checked'),
    'false'
  )
  await click('Copy dictation')
  assert.equal(await app.evaluate(() => globalThis.testCopy), raw)
  await screenshot('dictations')
  await click('Prompt studio')
  await fill('Your transcript', 'Clear me after cancellation.')
  await click('Keep original')
  await result()
  await clear()
  await pick('Active voice profile', 'automatic')
  await click('Start recording')
  await button('Stop recording').waitFor()
  await page.waitForTimeout(4000)
  await page.evaluate(() => window.testTrack.dispatchEvent(new Event('ended')))
  const recovered = page.getByRole('alert').filter({ hasText: 'microphone disconnected' })
  await recovered.waitFor({ timeout: 45000 })
  assert.match(await source.inputValue(), /order|retry|request/i)
  assert.equal(await page.locator('.output').count(), 0)
  await source.fill('')
  await page.locator('input[type=file]').setInputFiles(sample)
  assert.match(await result(), /customer|charge|retry/i)
  await screenshot('speech')
  assert.match(await page.locator('.result-foot').innerText(), /Agent prompt/i)
  if (model !== 'bundled') assert.match(await page.locator('.output').innerText(), /idempoten/i)
  assert.doesNotMatch(await page.locator('.result-foot').innerText(), /couldn’t finish|couldn’t refine/i)
  await clear()
  await page.locator('.example').last().click()
  assert.match(await result(), /jump/i)
  await screenshot('example')
  assert.match(await page.locator('.output').innerText(), /coyote time/i)
  assert.doesNotMatch(await page.locator('.result-foot').innerText(), /couldn’t finish/i)
  await clear()
  const sendShortcut = (dest) =>
    app.evaluate(
      ({ BrowserWindow }, dest) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().endsWith('/index.html'))
          .webContents.send('shortcut', dest),
      dest
    )
  await sendShortcut({ name: 'Messages', bundleId: 'com.apple.iChat', token: 'synthetic-target' })
  await button('Stop recording').waitFor()
  await page.waitForTimeout(6500)
  await sendShortcut(undefined)
  await result()
  assert.match(await page.locator('.engine-name').innerText(), /Message/)
  assert.equal(await page.locator('.term-link').count(), 0)
  await button('Copy & return').waitFor()
  await clear()
  await click('Vocabulary')
  await page.getByRole('searchbox').fill('idempotency')
  await page.locator('.entry').filter({ hasText: 'Idempotency' }).first().click()
  await page.getByRole('dialog', { name: 'Idempotency' }).waitFor()
  await click('Close')
  await click('New pack')
  await fill('Pack name', 'Studio terms')
  await fill('Description', 'Local examples for testing pack exchange')
  await fill('Term', 'Continuity edit')
  await fill('Meaning', 'Editing cuts so actions remain coherent across shots.')
  await fill('Example in your words', 'Keep the actor moving in the same direction across both shots.')
  await click('Create pack')
  await page.getByRole('heading', { name: 'Studio terms' }).waitFor()
  await click('Add term')
  await fill('Term', 'J cut')
  await fill('Meaning', 'Audio from the next shot arrives before the image changes.')
  await fill('Example in your words', 'Start the train sound before cutting away from the house.')
  await click('Save term')
  await page.locator('.entry').filter({ hasText: 'J cut' }).click()
  await click('Edit')
  await fill('Term', 'J-cut')
  await click('Save term')
  await page.locator('.entry').filter({ hasText: 'J-cut' }).waitFor()
  await click('Export')
  await page.getByText('Exported Studio terms.').waitFor()
  const exported = JSON.parse(await readFile(exportFile, 'utf8'))
  assert.equal(exported.vocabulary[1].term, 'J-cut')
  assert.deepEqual(Object.keys(exported).sort(), [
    'description',
    'id',
    'name',
    'schema',
    'version',
    'vocabulary',
  ])
  await click('Remove pack')
  await click('Remove')
  // The saved selection remounts the import field when removal completes.
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByLabel('Import pack file').setInputFiles(exportFile)
  await click('Install pack')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Studio terms', exact: true }).waitFor()
  await page.getByLabel('Import pack file').setInputFiles(exportFile)
  await page
    .getByRole('alert')
    .getByText(/already installed/)
    .or(page.getByRole('alert').filter({ hasText: 'already installed' }))
    .first()
    .waitFor()
  await click('Voice profiles')
  if (await button('Dismiss').count()) await click('Dismiss')
  await screenshot('profiles')
  await click('New profile')
  await fill('Profile name', 'Review')
  await page.getByRole('dialog').getByLabel('Output style').selectOption('prompt')
  await click('Post-processing model')
  await page.locator('.model-row').filter({ hasText: 'Qwen3 4B' }).click()
  await click('Transcription model')
  await page.locator('.model-row').filter({ hasText: 'Parakeet v3' }).click()
  await page.getByRole('dialog').getByRole('checkbox', { name: 'Studio terms' }).click()
  await click('Create & use')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(
    await page.getByRole('checkbox', { name: 'Studio terms' }).getAttribute('aria-checked'),
    'false'
  )
  assert.match(await button('Transcription model').innerText(), /Parakeet v3/)
  assert.match(await button('Post-processing model').innerText(), /Qwen3 4B/)
  assert.equal(await button('Review').getAttribute('aria-pressed'), 'true')
  await page.getByLabel('Spoken language').selectOption('fr')
  await page.getByLabel('Spoken language').selectOption('en')
  await click(process.platform === 'darwin' ? 'Set shortcuts & apps' : 'Set shortcut')
  await click('Record shortcut')
  await page.keyboard.press('j')
  if (process.platform === 'darwin') await fill('Associated apps', 'Fixture editor')
  await click('Save bindings')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const bound = await page.evaluate(async () => (await window.gloss.load()).settings.profiles.at(-1))
  assert.equal(bound.accelerator, 'Control+Alt+J')
  if (process.platform === 'darwin') assert.deepEqual(bound.apps, ['Fixture editor'])
  assert.equal(bound.language, 'en')
  if (await button('Dismiss').count()) await click('Dismiss')
  await screenshot('profile-options')
  await click('Prompt studio')
  await page.locator('input[type=file]').setInputFiles(sample)
  assert.match(await result(), /customer|charge|retry/i)
  await screenshot('bundled')
  assert.match(await page.locator('.result-foot').innerText(), /Qwen3 4B/)
  assert.doesNotMatch(await page.locator('.result-foot').innerText(), /couldn’t finish/i)
  await clear()
  await click('Projects & memory')
  await click('New project')
  await fill('Project name', 'Atlas')
  await fill('Other names', 'Map editor')
  await fill('Project context', 'Atlas is the offline route editor. An itinerary is a saved route.')
  await page.getByRole('switch', { name: 'Remember copied prompts' }).click()
  await page.getByRole('switch', { name: 'File copied prompts in my wiki' }).click()
  await click('Choose wiki folder')
  await page.getByText(/projects\/gloss\/inbox$/).waitFor()
  await click('Save project')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Atlas' }).waitFor()
  const originalInbox = await page.evaluate(() => window.gloss.wikiPath())
  assert.equal(originalInbox, join(noteDir, 'projects', 'gloss', 'inbox'))
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, root)
  await click('Edit project')
  await click('Change folder for all projects')
  await page.getByText('Saving this project changes the folder', { exact: false }).waitFor()
  await click('Cancel')
  assert.equal(await page.evaluate(() => window.gloss.wikiPath()), originalInbox)
  await click('Prompt studio')
  await pick('Active voice profile', 'automatic')
  await fill(
    'Your transcript',
    'For Atlas, let me change the order of saved stops on a route. Keep the offline map available. Do not touch the API.'
  )
  await click('Refine prompt')
  await result()
  await click('Edit prompt')
  const approved =
    'For Atlas, let me reorder saved stops on a route. Keep the offline map available. Do not touch the API.'
  await page.waitForFunction(() => document.querySelector('.capture')?.inert)
  await fill('Edit refined prompt', approved)
  await click('Done')
  await click('Copy prompt')
  await page.getByText(/Filed in wiki inbox/).waitFor()
  assert.equal(await app.evaluate(() => globalThis.testCopy), approved)
  const notes = await readdir(noteDir, { recursive: true })
  const notesOnly = notes.filter((p) => p.endsWith('.md'))
  assert.equal(notesOnly.length, 1)
  assert.ok((await readFile(join(noteDir, notesOnly[0]), 'utf8')).includes(approved))
  await clear()
  await fill(
    'Your transcript',
    'In Atlas, I want people to be able to undo a change to the order of saved stops on a route. Please keep the offline map available.'
  )
  await click('Refine prompt')
  await result()
  await page.locator('.recall').waitFor()
  await screenshot('memory')
  await pick('Project context', 'none')
  await click('Copy prompt')
  await page.getByText(/Skipped memory and wiki because settings changed/).waitFor()
  assert.equal((await readdir(noteDir, { recursive: true })).filter((x) => x.endsWith('.md')).length, 1)
  await pick('Project context', 'auto')
  await clear()
  await click('Projects & memory')
  await click('1 saved excerpt')
  assert.ok((await page.locator('.memory p').innerText()).includes('reorder saved stops'))
  await click('Close')
  await app.close()
  await start(true)
  const persisted = await page.evaluate(async () => (await window.gloss.load()).settings)
  assert.equal(persisted.installed[0].vocabulary[1].term, 'J-cut')
  assert.equal(persisted.profiles.at(-1).name, 'Review')
  assert.equal(persisted.projects[0].history.length, 1)
  assert.equal(persisted.active, 'automatic')
  assert.equal(
    await page.evaluate(async () => (await window.gloss.history({ type: 'list' })).items.length),
    0
  )
  assert.equal(await page.evaluate(() => window.gloss.wikiPath()), originalInbox)
  console.log('Pack, model, project, selective recall and inbox checks passed')
  if (process.env.GLOSS_TEST_LONG) {
    const start = Date.now()
    await page.locator('input[type=file]').setInputFiles(process.env.GLOSS_TEST_LONG)
    await page.locator('.output,[role=alert]').first().waitFor({ timeout: 1200000 })
    const text = await result()
    const input = await page.getByRole('textbox', { name: 'Your transcript' }).inputValue()
    console.log(
      'Long audio',
      Math.round((Date.now() - start) / 1000) + ' s',
      input.split(/\s+/).length,
      'words in',
      text.split(/\s+/).length,
      'out'
    )
    for (const line of [
      /17 stores/i,
      /42 devices/i,
      /blue checkout button/i,
      /plan only|only (?:a )?plan/i,
      /(?:do not|don't) write (?:any )?code/i,
      /public API/i,
    ]) {
      assert.match(input, line)
      assert.match(text, line)
    }
    assert.match(text, /Later ideas/i)
    await screenshot('long')
    await clear()
  }
  const vendorCalls = []
  let audioRequests = 0
  let speechText = 'Um, please keep the source recording local next time.'
  let truncateNext = false
  const dummy = 'synthetic-session-token'
  mockServer = createServer((req, res) => {
    let input = ''
    req.on('data', (buf) => (input += buf))
    req.on('end', () => {
      const respond = (value) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(value))
      }
      if (req.headers.authorization !== 'Bearer ' + dummy) {
        res.statusCode = 401
        return respond({})
      }
      if (req.url === '/v1/models')
        return respond({
          data: [{ id: 'local/test-chat', name: 'Test writer', context_length: 8192 }, { id: 'other' }],
        })
      if (req.url === '/v1/audio/transcriptions') {
        assert.match(req.headers['content-type'], /^multipart\/form-data/)
        assert.match(input, /RIFF/)
        assert.match(input, /manual-speech/)
        audioRequests++
        return respond({ text: speechText })
      }
      if (req.url !== '/v1/chat/completions') {
        res.statusCode = 404
        return respond({})
      }
      const body = JSON.parse(input)
      const data = JSON.parse(body.messages[1].content)
      vendorCalls.push(data)
      assert.ok(Array.isArray(data.glossary))
      if (truncateNext) {
        truncateNext = false
        return respond({ choices: [{ message: { content: '{"text":"Partial' }, finish_reason: 'length' }] })
      }
      const output = { text: data.transcript.replace('Um, please', 'Please') }
      respond({ choices: [{ message: { content: JSON.stringify(output) }, finish_reason: 'stop' }] })
    })
  })
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + mockServer.address().port + '/v1'
  await click('Providers')
  await screenshot('Providers')
  await page.locator('.provider-option.compatible,.provider-option:has(.compatible)').click()
  await fill('Connection name', 'Fixture server')
  await fill('API base URL', base)
  await page.getByLabel('API key (optional)').fill(dummy)
  await click('Connect')
  await page.getByText('Fixture server', { exact: true }).waitFor({ timeout: 35000 })
  await click('Add model by ID')
  await fill('Model ID', 'manual-speech')
  await page.getByLabel('Use model for').selectOption('speech')
  await click('Add model')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await click('Refresh Fixture server')
  await page.getByText('Models refreshed.').waitFor({ timeout: 35000 })
  await page.getByRole('navigation', { name: 'Workspace' }).getByText('Voice profiles').click()
  await click('Transcription model')
  await page.locator('.model-row').filter({ hasText: 'manual-speech' }).click()
  await click('Use model')
  await click('Post-processing model')
  await page.getByRole('searchbox').fill('test-chat')
  await page.locator('.model-row').filter({ hasText: 'Test writer' }).click()
  await click('Use model')
  assert.equal(
    await page.getByRole('switch', { name: 'Share project context' }).getAttribute('aria-checked'),
    'false'
  )
  await click('Prompt studio')
  await page.locator('input[type=file]').setInputFiles(sample)
  assert.equal(await result(), 'Please keep the source recording local next time.')
  assert.equal(audioRequests, 1)
  await clear()
  await mockMic()
  await click('Start recording')
  await live()
  assert.equal(audioRequests, 1)
  await click('Stop recording')
  assert.equal(await result(), 'Please keep the source recording local next time.')
  assert.equal(audioRequests, 2)
  console.log('Local previews made zero extra external audio requests')
  await clear()
  const original =
    'Um, please check all.' +
    Array.from(
      { length: 20 },
      (_, i) =>
        ` For route ${i + 1}, show the stop names on the offline map and preserve the saved order of stops.`
    ).join('')
  assert.equal(original.length, 1852)
  speechText = original
  truncateNext = true
  const beforeLimit = vendorCalls.length
  await click('Start recording')
  await live()
  await click('Stop recording')
  assert.equal(await result(), original)
  assert.match(await page.locator('.result-foot').innerText(), /output limit/i)
  assert.equal(audioRequests, 3)
  assert.equal(vendorCalls.length, beforeLimit + 1)
  assert.equal(vendorCalls.at(-1).transcript, original)
  const transcript = page.getByRole('textbox', { name: 'Your transcript' })
  assert.equal(await transcript.inputValue(), original)
  await clear()
  const latest = await page.evaluate(async () => (await window.gloss.history({ type: 'list' })).items[0])
  assert.equal(latest.issue, 'limit')
  assert.equal(latest.transcript, original)
  assert.equal(latest.draft, original)

  const unrelated = 'Leave this unfinished paragraph alone.'
  await fill('Your transcript', unrelated)
  const openLatest = async () => {
    await click('Dictations')
    await page.locator('.history-row .history-text').first().click()
    await page
      .getByRole('dialog')
      .getByText(/Output limit reached/)
      .waitFor()
    await page.getByRole('button', { name: 'Copy original', exact: true }).waitFor()
    await click('Open in Studio')
  }
  await openLatest()
  await click('Keep working')
  await click('Prompt studio')
  assert.equal(await transcript.inputValue(), unrelated)
  await openLatest()
  await click('Replace draft')
  assert.equal(await transcript.inputValue(), original)
  assert.equal(await page.locator('.output').count(), 0)
  assert.equal(vendorCalls.length, beforeLimit + 1)
  assert.equal(audioRequests, 3)
  await click('Refine prompt')
  assert.equal(await result(), original.replace('Um, please', 'Please'))
  assert.equal(vendorCalls.length, beforeLimit + 2)
  assert.equal(vendorCalls.at(-1).transcript, original)
  assert.equal(audioRequests, 3)
  console.log('Output limit preserved the dictation and Studio required an explicit retry')
  await clear()
  await fill('Your transcript', 'Um, please add a note to the saved route in Atlas. Keep the original map.')
  await click('Refine prompt')
  assert.equal(await result(), 'Please add a note to the saved route in Atlas. Keep the original map.')
  assert.ok(vendorCalls.length)
  assert.ok(vendorCalls.every((v) => !v.project))
  const n = vendorCalls.length
  await clear()
  await click('Voice profiles')
  await page.getByRole('switch', { name: 'Share project context' }).click()
  await click('Prompt studio')
  await fill('Your transcript', 'Um, please label the saved route on the Atlas map.')
  await click('Refine prompt')
  await result()
  assert.ok(vendorCalls.slice(n).some((v) => v.project?.description.includes('offline route editor')))
  const prefix = await transcript.inputValue()
  speechText = 'Leave the other controls where they are.'
  truncateNext = true
  await click('Add recording')
  await live()
  await click('Stop recording')
  const combined = prefix + ' ' + speechText
  assert.equal(await result(), combined)
  await clear()
  await openLatest()
  assert.equal(await transcript.inputValue(), combined)
  assert.equal(await page.getByLabel('Project context', { exact: true }).inputValue(), 'none')
  await transcript.fill('')
  await transcript.fill(combined)
  assert.equal(await page.getByLabel('Project context', { exact: true }).inputValue(), 'none')
  await click('Refine prompt')
  await result()
  assert.equal(vendorCalls.at(-1).project, undefined)
  await clear()
  await click('Undo')
  assert.equal(await page.getByLabel('Project context', { exact: true }).inputValue(), 'none')
  await pick('Project context', 'auto')
  await page.waitForFunction(() => document.querySelector('.project-picker select').value === 'auto')
  await click('Refine again')
  await result()
  assert.ok(vendorCalls.at(-1).project?.description.includes('offline route editor'))
  await clear()
  console.log('Reopening an appended take kept the full input and required explicit project selection')

  // A privacy skip returns a valid list without the new entry. Even with
  // another unsaved draft, the spoken words must outlive the floating pill.
  const latestId = await page.evaluate(async () => (await window.gloss.history({ type: 'list' })).items[0].id)
  await fill('Your transcript', unrelated)
  speechText = 'Use the sample address test@example.invalid for this exercise.'
  truncateNext = true
  await app.evaluate(() => {
    globalThis.testMenu.items
      .find((item) => item.label === 'Dictate with')
      .submenu.items.find((item) => item.label.startsWith('Automatic'))
      .click()
  })
  await live()
  await click('Stop recording')
  await page.waitForFunction((s) => {
    const input = document.querySelector('.source')
    return !input?.disabled && input?.value === s
  }, unrelated)
  assert.equal(
    await page.evaluate(async () => (await window.gloss.history({ type: 'list' })).items[0].id),
    latestId
  )
  await click('Dictations')
  await page.getByText('Review transcript', { exact: true }).click()
  assert.equal(await page.getByLabel('Recovered transcript').inputValue(), speechText)
  await click('Dismiss')
  await page.locator('.recovery').waitFor({ state: 'detached' })
  await click('Prompt studio')
  assert.equal(await transcript.inputValue(), unrelated)
  await transcript.fill('')
  assert.equal(audioRequests, 5)
  console.log(
    'Skipped private take stayed recoverable in memory without replacing a draft or entering history'
  )
  assert.ok(!(await readFile(join(data, 'connections.json'), 'utf8')).includes(dummy))
  const before = vendorCalls.length
  const protectedCalls = await page.evaluate(async () => {
    const { settings, revision } = await window.gloss.load()
    const rejected = crypto.randomUUID()
    const stale = crypto.randomUUID()
    const id = settings.active
    const safe = async (fn) => {
      try {
        await fn()
        return false
      } catch {
        return true
      }
    }
    const blocked = await safe(() => window.gloss.refine('Do not send this.', id, stale))
    const save = await window.gloss.save({ ...settings, active: 'invalid' }, rejected)
    return [
      blocked,
      save,
      await safe(() => window.gloss.refine('Do not send this.', id, rejected)),
      await safe(() => window.gloss.refine('Do not send this.', id, revision)),
      await safe(() => window.gloss.transcribe(new Float32Array(16000), id, rejected)),
    ]
  })
  assert.deepEqual(protectedCalls, [true, false, true, true, true])
  assert.equal(vendorCalls.length, before)
  assert.equal(audioRequests, 5)
  await app.close()
  await start(true)
  assert.equal(await page.evaluate(async () => (await window.gloss.catalog()).connections[0].ready), false)
  await fill('Your transcript', 'Um, please write this test note.')
  await click('Refine prompt')
  assert.equal(await result(), 'Um, please write this test note.')
  assert.match(await page.locator('.result-foot').innerText(), /Reconnect/)
  console.log('Custom provider, context sharing and session expiry passed')
  assert.deepEqual(errors, [])
  console.log('Desktop smoke passed')
} catch (e) {
  if (page && !page.isClosed()) {
    await screenshot('failure')
    console.log((await page.locator('main').innerText()).slice(-520), errors)
  }
  throw e
} finally {
  mockServer?.close()
  await app?.close()
  await rm(root, { recursive: true, force: true })
}
