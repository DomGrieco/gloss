// Real recorder, isolated model endpoints, synthetic microphone and screen.
// Never start a picker in this check without replacing desktopCapturer first.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

const root = await mkdtemp(join(await realpath(tmpdir()), 'gloss-pick-'))
const speech = 'Please move this event to Friday. Keep the attendees unchanged.'
const result = 'Please move the Launch review event to Friday. Keep the attendees unchanged.'
const requests = []
let audio = 0
const server = createServer(async (req, res) => {
  const parts = []
  for await (const chunk of req) parts.push(chunk)
  const raw = Buffer.concat(parts)
  const reply = (body) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(body))
  }
  if (req.url === '/v1/audio/transcriptions') {
    audio++
    assert.equal(raw.includes('image/jpeg'), false)
    assert.equal(raw.includes('Launch review'), false)
    return reply({ text: speech })
  }
  if (req.url === '/v1/chat/completions') {
    const content = JSON.parse(raw.toString()).messages[1].content
    const input = JSON.parse(typeof content === 'string' ? content : content[0].text)
    const images = typeof content === 'string' ? [] : content.slice(1).map((part) => part.image_url.url)
    requests.push({ input, images })
    const text = input.screenSelections ? result : input.transcript
    return reply({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ text }) } }] })
  }
  res.writeHead(404).end()
})
let app
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const connection = randomUUID()
  const model = (id) => ({ id, connection })
  const base = 'http://127.0.0.1:' + server.address().port + '/v1'
  const profile = {
    id: 'automatic',
    name: 'Automatic',
    style: 'auto',
    vocabulary: false,
    packIds: [],
    speech: model('speech'),
    model: model('visual'),
    live: false,
  }
  const settings = {
    schema: 'gloss.settings/1',
    active: profile.id,
    profiles: [profile, { ...profile, id: 'local-text', name: 'Text only', model: model('plain') }],
    installed: [],
    projects: [],
    project: 'none',
    shortcut: false,
    startInTray: false,
  }
  await writeFile(join(root, 'preferences.json'), JSON.stringify(settings))
  await writeFile(
    join(root, 'connections.json'),
    JSON.stringify({
      schema: 'gloss.connections/1',
      items: [
        {
          id: connection,
          name: 'Screen fixture',
          base,
          kind: 'compatible',
          remember: false,
          requiresKey: false,
          updated: Date.now(),
          models: [
            { id: 'visual', name: 'Visual', purpose: 'rewrite', imageInput: true },
            { id: 'plain', name: 'Plain', purpose: 'rewrite', imageInput: false },
            { id: 'speech', name: 'Voice', purpose: 'speech' },
          ],
        },
      ],
    })
  )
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
  const studio = await app.firstWindow()
  await studio.getByRole('heading', { name: 'Prompt studio' }).waitFor()
  const fixture = await studio.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1920
    canvas.height = 1080
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f9fafc'
    ctx.fillRect(0, 0, 1920, 1080)
    ctx.font = 'bold 42px sans-serif'
    ctx.fillStyle = '#202635'
    ctx.fillText('This week', 380, 220)
    for (const [i, day] of ['Tuesday', 'Wednesday', 'Thursday'].entries()) {
      const x = 380 + i * 400
      ctx.fillStyle = '#51596b'
      ctx.font = '26px sans-serif'
      ctx.fillText(day, x, 326)
      ctx.fillStyle = '#d5d7dc'
      ctx.fillRect(x - 16, 280, 2, 512)
    }
    ctx.fillStyle = '#e2dbf8'
    ctx.fillRect(780, 420, 360, 132)
    ctx.fillStyle = '#433069'
    ctx.font = 'bold 32px sans-serif'
    ctx.fillText('Launch review', 804, 475)
    ctx.font = '24px sans-serif'
    ctx.fillText('Product team', 804, 518)
    ctx.fillStyle = '#ffe1c6'
    ctx.fillRect(1180, 420, 360, 132)
    ctx.fillStyle = '#633211'
    ctx.fillText('Outside the selection', 1198, 478)
    return canvas.toDataURL()
  })
  const isolated = await app.evaluate(
    (
      {
        app,
        clipboard,
        dialog,
        desktopCapturer,
        nativeImage,
        screen,
        globalShortcut,
        systemPreferences,
        Tray,
      },
      png
    ) => {
      // The system pointer can move over a newly opened full-screen picker
      // between the test's hover and click. Keep only Chromium's test input.
      if (process.platform === 'darwin')
        app.on('browser-window-created', (_event, win) => win.setIgnoreMouseEvents(true))
      const setMenu = Tray.prototype.setContextMenu
      Tray.prototype.setContextMenu = function (menu) {
        globalThis.testMenu = menu
        return setMenu.call(this, menu)
      }
      dialog.showMessageBoxSync = () => 1
      clipboard.writeText = () => {
        throw Error('Unexpected copy')
      }
      globalThis.samples = 0
      globalThis.denyScreen = false
      const display = screen.getPrimaryDisplay()
      screen.getAllDisplays = () => [display]
      const capture = async () => {
        globalThis.samples++
        if (globalThis.holdScreen)
          await new Promise((done) => {
            globalThis.releaseScreen = done
          })
        return globalThis.denyScreen
          ? []
          : [{ display_id: String(display.id), thumbnail: nativeImage.createFromDataURL(png) }]
      }
      desktopCapturer.getSources = capture
      const media = systemPreferences.getMediaAccessStatus?.bind(systemPreferences)
      if (media)
        systemPreferences.getMediaAccessStatus = (type) =>
          type === 'screen' ? (globalThis.denyScreen ? 'denied' : 'granted') : media(type)
      globalShortcut.register = (key, callback) => {
        if (key === 'Escape') globalThis.escape = callback
        return key === 'Escape'
      }
      globalShortcut.unregister = () => {}
      return [
        app.getPath('userData'),
        desktopCapturer.getSources === capture,
        app.commandLine.hasSwitch('use-fake-device-for-media-stream'),
      ]
    },
    fixture
  )
  assert.deepEqual(isolated, [root, true, true])
  await studio.evaluate(() => {
    const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await mic(options)
      window.testTrack = stream.getAudioTracks()[0]
      return stream
    }
  })
  assert.equal(await studio.evaluate(async () => (await window.gloss.load()).readable), true)
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  const start = () => button(studio, 'Start recording').click()
  const pending = app.waitForEvent('window')
  await start()
  const pill = await pending
  pill.setDefaultTimeout(6500)
  const select = button(pill, 'Select area')
  await select.waitFor()
  const shot = async (page, name) => {
    if (!process.env.GLOSS_TEST_SHOTS) return
    await mkdir(process.env.GLOSS_TEST_SHOTS, { recursive: true })
    await page.screenshot({
      path: join(process.env.GLOSS_TEST_SHOTS, name + '.png'),
      scale: 'css',
      omitBackground: true,
    })
  }
  const open = async () => {
    const next = app.waitForEvent('window', { timeout: 7500 })
    await select.click()
    const picker = await next
    await picker.waitForFunction(
      () => document.querySelector('canvas')?.width === 1920 && !document.hidden,
      undefined,
      { timeout: 9000 }
    )
    assert.equal(await picker.evaluate(() => typeof window.gloss), 'undefined')
    assert.equal(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().endsWith('/picker.html'))
          .isFocused()
      ),
      false
    )
    return picker
  }
  const point = async (picker, x, y) => {
    const area = await picker.locator('canvas').boundingBox()
    assert.ok(Math.abs(area.width / area.height - 1920 / 1080) < 0.001)
    return [area.x + (area.width * x) / 1920, area.y + (area.height * y) / 1080]
  }
  // Committing a crop destroys its renderer immediately. Some platforms
  // close the page before the pointer-up acknowledgement arrives.
  const commitCrop = async (picker, choose) => {
    try {
      await choose()
    } catch (error) {
      if (!picker.isClosed() || !/has been closed/.test(error.message)) throw error
    }
    if (!picker.isClosed()) await picker.waitForEvent('close', { timeout: 6500 })
  }
  const pickCard = async (name) => {
    const picker = await open()
    const p = await point(picker, 970, 501)
    await picker.mouse.move(...p)
    await picker.locator('#highlight').waitFor({ timeout: 4000 })
    const highlight = await picker.locator('#highlight').boundingBox()
    const origin = await point(picker, 780, 420)
    const end = await point(picker, 1140, 552)
    assert.ok(Math.abs(highlight.x - origin[0]) < 1 && Math.abs(highlight.y - origin[1]) < 1)
    assert.ok(
      Math.abs(highlight.width - end[0] + origin[0]) < 1 &&
        Math.abs(highlight.height - end[1] + origin[1]) < 1
    )
    if (name) await shot(picker, name)
    await commitCrop(picker, () => picker.mouse.click(...p))
    await pill.locator('.crop').last().waitFor()
  }
  assert.equal(await app.evaluate(() => globalThis.samples), 0)
  await shot(pill, 'empty')
  const stablePicker = await open()
  const metrics = (keys) =>
    app.evaluate(({ screen }, keys) => {
      screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), keys)
    }, keys)
  await metrics(['workArea'])
  assert.equal(await stablePicker.locator('canvas').isVisible(), true)
  await metrics(['workArea', 'scaleFactor'])
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2)
  await select.waitFor()
  assert.equal(await pill.locator('.crop').count(), 0)
  await open()
  await app.evaluate(() => globalThis.escape())
  await select.waitFor()
  assert.equal(await pill.locator('.crop').count(), 0)
  await open()
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'))
  await pill.waitForFunction(() => !document.hidden)
  assert.equal(await pill.locator('.crop').count(), 0)
  await app.evaluate(() => {
    globalThis.holdScreen = true
  })
  await select.click()
  assert.equal(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().endsWith('/recorder.html'))
        .isVisible()
    ),
    false
  )
  for (let i = 0; i < 50 && !(await app.evaluate(() => !!globalThis.releaseScreen)); i++)
    await studio.waitForTimeout(50)
  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('suspend')
    globalThis.holdScreen = false
    globalThis.releaseScreen()
  })
  await pill.waitForFunction(() => !document.hidden)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2)
  await pickCard('selection')
  await shot(pill, 'attached')
  await button(pill, 'Preview selection 1').hover()
  await pill.locator('#selection-preview img').waitFor()
  await shot(pill, 'preview')
  const drag = await open()
  await drag.mouse.move(...(await point(drag, 1510, 540)))
  await drag.mouse.down()
  await drag.mouse.move(...(await point(drag, 1190, 430)), { steps: 6 })
  await commitCrop(drag, () => drag.mouse.up())
  await button(pill, 'Remove selection 2').click()
  assert.equal(await pill.locator('.crop').count(), 1)
  assert.equal(requests.length, 0)
  await button(pill, 'Stop').click()
  await studio.getByText(result, { exact: true }).first().waitFor({ timeout: 16000 })
  assert.equal(requests.length, 1)
  assert.equal(audio, 1)
  const [{ input, images }] = requests
  assert.equal(input.screenSelections.length, 1)
  assert.equal(images.length, 1)
  const size = await app.evaluate(
    ({ nativeImage }, src) => nativeImage.createFromDataURL(src).getSize(),
    images[0]
  )
  assert.deepEqual(size, { width: 360, height: 132 })
  assert.equal(input.transcript, speech)
  const history = await studio.evaluate(() => window.gloss.history({ type: 'list' }))
  assert.equal(history.items[0].draft, result)
  assert.doesNotMatch(JSON.stringify(history), /data:image|screenSelections|outside the selection/i)
  await button(studio, 'Refine again').click()
  await studio.getByText(speech, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 10000 })
  assert.equal(requests.length, 2)
  assert.equal(requests[1].input.screenSelections, undefined)
  assert.deepEqual(requests[1].images, [])
  console.log(
    'Picker, Escape, hover, reverse drag, removal, exact crop, one-shot delivery and history passed'
  )
  await button(studio, 'New prompt').click()
  await start()
  await app.evaluate(() => {
    globalThis.denyScreen = true
  })
  await select.click()
  await pill.locator('#selection-notice').waitFor()
  await app.evaluate(() => {
    globalThis.denyScreen = false
  })
  await pickCard()
  await pill.locator('#cancel').click()
  await button(studio, 'Start recording').waitFor()
  assert.equal(requests.length, 2)
  assert.equal(audio, 1)
  await start()
  await pickCard()
  await open()
  await studio.evaluate(() => window.testTrack.dispatchEvent(new Event('ended')))
  await studio.getByRole('alert').filter({ hasText: 'microphone disconnected' }).waitFor()
  assert.equal(requests.length, 2)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2)
  await studio.locator('.source').fill('')
  // Hold exactly one preferences write while the new voice profile is
  // already selected in Studio. Its predecessor must never be offered.
  await app.evaluate(() => {
    const fs = process.getBuiltinModule('fs/promises')
    const { syncBuiltinESMExports } = process.getBuiltinModule('module')
    const rename = fs.rename
    fs.rename = async (...args) => {
      if (args[1].endsWith('preferences.json')) {
        fs.rename = rename
        syncBuiltinESMExports()
        await new Promise((done) => {
          globalThis.finishSettings = done
        })
      }
      return rename(...args)
    }
    syncBuiltinESMExports()
  })
  await studio.getByLabel('Active voice profile', { exact: true }).selectOption('local-text')
  await start()
  await pill.locator('#stop').waitFor()
  assert.equal(await select.isVisible(), false)
  await app.evaluate(() => globalThis.finishSettings())
  await studio.waitForFunction(async () => (await window.gloss.load()).settings.active === 'local-text')
  if (process.platform === 'darwin') {
    await pickCard()
    await pill.getByText(/Text to 127/).waitFor({ timeout: 16000 })
    await pill.locator('#stop').click()
    await studio.getByText(result, { exact: true }).first().waitFor({ timeout: 16000 })
    assert.equal(requests.length, 3)
    assert.deepEqual(requests[2].images, [])
    const selections = requests[2].input.screenSelections
    assert.equal(selections.length, 1)
    assert.match(selections[0].visibleText, /Launch review/i)
    assert.doesNotMatch(selections[0].visibleText, /outside the selection/i)
    console.log('Mac on-device OCR sent only selected text to the text-only writer')
  } else {
    assert.equal(await select.isVisible(), false)
    await pill.locator('#cancel').click()
    await button(studio, 'Start recording').waitFor()
  }
  console.log('Denial, cancel, lock, suspend, device loss and profile save during start passed')
  const total = requests.length
  await app.evaluate(({ BrowserWindow }) => {
    const studio = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
    studio.close()
  })
  const studioHidden = () =>
    app.evaluate(
      ({ BrowserWindow }) =>
        !BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().endsWith('/index.html'))
          .isVisible()
    )
  assert.equal(await studioHidden(), true)
  await app.evaluate(() => {
    globalThis.testMenu.items
      .find((item) => item.label === 'Dictate with')
      .submenu.items.find((item) => item.label.startsWith('Automatic'))
      .click()
  })
  await select.waitFor()
  await pickCard()
  await button(pill, 'Pause recording').click()
  await button(pill, 'Resume recording').waitFor()
  const other = await open()
  const nextCard = await point(other, 1265, 487)
  await commitCrop(other, () => other.mouse.click(...nextCard))
  await button(pill, 'Preview selection 2').waitFor()
  await button(pill, 'Resume recording').click()
  assert.equal(await studioHidden(), true)
  await studio.waitForTimeout(500)
  await app.evaluate(() => globalThis.testMenu.items.find((item) => item.label === 'Stop recording').click())
  await pill.getByText(result, { exact: true }).waitFor({ timeout: 16000 })
  assert.equal(await studioHidden(), true)
  assert.equal(requests.length, total + 1)
  assert.equal(requests.at(-1).images.length, 2)
  assert.notEqual(...requests.at(-1).images)
  assert.equal(await pill.locator('.crop').count(), 0)
  console.log('Menu bar recording with Studio hidden, pause, two selections and Stop passed')
} finally {
  await app?.close()
  server.close()
  await rm(root, { recursive: true, force: true })
}
