// Real Studio with a disposable profile, mocked secure store, synthetic
// speech and a loopback writer. Requires the installed local model weights.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

const root = await mkdtemp(join(await realpath(tmpdir()), 'gloss-study-'))
const folder = join(root, 'library')
const doc = join(folder, 'Juniper', 'README.md')
const speech = 'Review the Juniper calendar layout and check the sidebar.'
const prompts = []
const server = createServer(async (req, res) => {
  const parts = []
  for await (const chunk of req) parts.push(chunk)
  const reply = (data) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  }
  if (req.url === '/v1/audio/transcriptions') return reply({ text: speech })
  if (req.url === '/v1/chat/completions') {
    const { messages } = JSON.parse(Buffer.concat(parts).toString())
    const data = JSON.parse(messages[1].content)
    prompts.push(data)
    return reply({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ text: data.transcript }) } }],
    })
  }
  res.writeHead(404).end()
})
let app
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  await mkdir(join(folder, 'Juniper'), { recursive: true })
  await writeFile(doc, 'Juniper is an offline calendar.')
  const connection = randomUUID()
  const active = 'automatic'
  const model = (id) => ({ id, connection })
  const profile = {
    id: active,
    name: 'Automatic',
    style: 'auto',
    vocabulary: false,
    packIds: [],
    speech: model('speech'),
    model: model('editor'),
    live: false,
    shareProject: true,
  }
  const settings = {
    schema: 'gloss.settings/1',
    active,
    profiles: [profile],
    installed: [],
    projects: [],
    project: 'auto',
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
          name: 'Fixture',
          base: 'http://127.0.0.1:' + server.address().port + '/v1',
          kind: 'compatible',
          remember: false,
          requiresKey: false,
          updated: Date.now(),
          models: [
            { id: 'editor', name: 'Writer', purpose: 'rewrite' },
            { id: 'speech', name: 'Speech', purpose: 'speech' },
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
  app.process().stderr?.on('data', (bytes) => {
    const status = String(bytes).match(
      /Gloss local check exited before replying \{ code: (?:null|-?\d+), signal: (?:null|'SIG[A-Z]+') \}/
    )
    if (status) console.log(status[0])
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByRole('heading', { name: 'Prompt studio' }).waitFor()
  assert.equal(
    await app.evaluate(({ app, dialog, clipboard, safeStorage }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBoxSync = () => 1
      dialog.showMessageBox = async () => ({ response: 1 })
      clipboard.writeText = () => {
        throw Error('Unexpected clipboard access')
      }
      safeStorage.isAsyncEncryptionAvailable = async () => true
      safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
      safeStorage.encryptStringAsync = async (s) => Buffer.from(s)
      safeStorage.decryptStringAsync = async (b) => ({ result: b.toString() })
      return app.getPath('userData')
    }, folder),
    root
  )
  const view = () =>
    page.evaluate(async () => window.gloss.adapt({ type: 'view' }, (await window.gloss.load()).revision))
  const refine = (text) =>
    page.evaluate(async (s) => {
      const { settings, revision } = await window.gloss.load()
      return window.gloss.refine(s, settings.active, revision)
    }, text)
  // Verify the packaged runtime can actually persist and page encrypted
  // history. These fixtures have no adaptation grants or private data.
  await button('Dictations').click()
  await page.getByRole('switch', { name: 'Keep history on this device' }).click()
  await button('Keep history').click()
  await page.locator('[aria-label="Keep history on this device"][aria-checked="true"]').waitFor()
  await page.evaluate(async () => {
    for (let i = 1; i <= 27; i++) {
      const text = 'Calendar sample number ' + i + '.'
      await window.gloss.history({
        type: 'add',
        entry: {
          id: crypto.randomUUID(),
          created: Date.now(),
          seconds: 3,
          profile: 'Automatic',
          transcript: text,
          draft: text,
        },
      })
    }
  })
  await button('Prompt studio').click()
  await button('Dictations').click()
  await page.getByText('1–20 of 27', { exact: true }).waitFor()
  await button('Older').click()
  await page.getByText('21–27 of 27', { exact: true }).waitFor()
  await page.getByText('Calendar sample number 1.', { exact: true }).click()
  await button('Open in Studio').waitFor()
  await page.keyboard.press('Escape')
  await button('Newer').click()
  await page.getByText('Calendar sample number 27.', { exact: true }).waitFor()
  console.log('Verified encrypted history, 27 dictations, older and newer pages and reopening the oldest.')
  await button('Projects & memory').click()
  await button('Projects folder').click()
  const sharing = page.getByRole('switch', { name: 'Share discovered context' })
  await sharing.waitFor()
  assert.equal((await view()).shared, false)
  await refine(speech)
  assert.equal(prompts.at(-1).project, undefined)
  await sharing.click()
  await page.locator('[aria-label="Share discovered context"][aria-checked="true"]').waitFor()
  await page.getByRole('switch', { name: 'Improve agent prompts' }).click()
  await button('Run check').waitFor()
  await button('Prompt studio').click()
  await button('Start recording').click()
  await button('Stop recording').waitFor()
  await page.waitForTimeout(1300)
  await button('Stop recording').click()
  await page.getByText(speech, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 18000 })
  await button('Refine again').waitFor()

  assert.equal(prompts.at(-1).project.description, 'Juniper is an offline calendar.')
  const recorded = await page.evaluate(async () => (await window.gloss.history({ type: 'list' })).items[0])
  assert.ok(recorded.experiment && recorded.sourceKey)
  await writeFile(doc, 'Juniper is now a shared calendar.')
  await refine('Check the Juniper calendar layout and sidebar spacing.')
  assert.equal(prompts.at(-1).project.description, 'Juniper is now a shared calendar.')
  assert.equal(prompts.at(-1).project.previousExamples[0], speech)
  await refine('Draft a short Slack message about Juniper.')
  assert.equal(prompts.at(-1).project, undefined)
  await button('Projects & memory').click()
  await button('Run check').click()
  await page.getByText('Testing on this device…').waitFor()
  const requests = prompts.length
  await page.getByText('Testing on this device…').waitFor({ state: 'hidden', timeout: 510000 })
  const summary = await view()
  assert.equal(summary.warning, undefined, summary.warning)
  assert.equal(summary.samples, 1)
  assert.equal(summary.rounds[0].samples, 1)
  assert.equal(requests, prompts.length)
  assert.ok(!(await readFile(join(root, 'learning.bin'), 'utf8')).includes(speech))
  if (process.env.GLOSS_TEST_SHOTS) {
    await mkdir(process.env.GLOSS_TEST_SHOTS, { recursive: true })
    await page.locator('.learning details summary').click()
    await page.screenshot({ path: join(process.env.GLOSS_TEST_SHOTS, 'learning.png') })
  }
  await page.evaluate((id) => window.gloss.history({ type: 'forget', id }), recorded.id)
  assert.equal((await view()).samples, 0)
  await refine('Check the Juniper calendar layout and sidebar spacing.')
  assert.equal(prompts.at(-1).project.previousExamples, undefined)
  await sharing.click()
  await page.locator('[aria-label="Share discovered context"][aria-checked="false"]').waitFor()
  await refine(speech)
  assert.equal(prompts.at(-1).project, undefined)
  console.log(
    'Passed folder permission, dictation, refreshed notes, recall, message isolation, local trial, forgetting and revocation.',
    summary.rounds[0]
  )
} finally {
  if (app) await app.close()
  server.close()
  await rm(root, { recursive: true, force: true })
}
