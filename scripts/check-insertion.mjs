// macOS only. The opt-in paste test replaces the system clipboard. Never
// send a draft to the helper unless it identified our isolated foreground app.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { _electron } from 'playwright'

const paste = process.argv[2] === '--replace-clipboard'
if (process.platform !== 'darwin' || process.argv.length !== (paste ? 3 : 2))
  throw new Error('Usage on macOS: node scripts/check-insertion.mjs [--replace-clipboard]')
const root = await mkdtemp(join(tmpdir(), 'gloss-insertion-'))
const editor = join(root, 'Editor.app')
const id = 'local.gloss.test.editor.' + root.slice(-6).toLowerCase()
const helper = process.env.GLOSS_APP
  ? resolve(process.env.GLOSS_APP, '../../Resources/vendor/foreground')
  : resolve('vendor/foreground')
let app
try {
  // The production helper deliberately excludes the generic Electron app.
  execFileSync('/usr/bin/ditto', ['node_modules/electron/dist/Electron.app', editor])
  execFileSync('/usr/bin/plutil', [
    '-replace',
    'CFBundleIdentifier',
    '-string',
    id,
    join(editor, 'Contents/Info.plist'),
  ])
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', editor])
  app = await _electron.launch({
    executablePath: join(editor, 'Contents/MacOS/Electron'),
    args: ['--user-data-dir=' + join(root, 'profile'), resolve('scripts/fixtures/editor.cjs')],
  })
  const page = await app.firstWindow()
  await page.locator('#rich').waitFor({ state: 'attached' })
  await app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true })
    BrowserWindow.getAllWindows()[0].focus()
  })
  await page.evaluate(() => {
    window.counts = { paste: 0, enter: 0, send: 0 }
    document.addEventListener('paste', () => window.counts.paste++)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') window.counts.enter++
    })
    document.addEventListener('submit', (e) => {
      e.preventDefault()
      window.counts.send++
    })
  })
  const focus = async (selector) => {
    await page.locator(selector).focus()
    await page.waitForFunction((s) => document.hasFocus() && document.activeElement.matches(s), selector, {
      timeout: 2000,
    })
    await page.waitForTimeout(80)
  }
  const draft = 'Synthetic insertion.'
  async function capture(eligible, change, expected) {
    assert.ok(
      await app.evaluate(
        ({ app, BrowserWindow }) => app.isActive() && BrowserWindow.getAllWindows()[0].isFocused()
      ),
      'Test editor lost focus'
    )
    const child = spawn(helper, [], { stdio: 'pipe', timeout: 5000 })
    child.stdin.on('error', () => {})
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    try {
      const first = (await lines.next()).value
      assert.ok(first, 'No foreground report')
      const target = JSON.parse(first)
      assert.ok(target.bundleId === id, 'Wrong foreground app, stopping without a write')
      assert.equal(target.accessDenied, false, 'Runner lacks macOS Accessibility access')
      assert.equal(target.canInsert, eligible)
      if (expected) {
        assert.ok(paste, 'Clipboard changes require explicit opt-in')
        await change?.()
        await page.waitForTimeout(80)
        child.stdin.end(JSON.stringify({ mode: 'automatic', text: draft }) + '\n')
        assert.equal((await lines.next()).value, expected)
      }
    } finally {
      child.stdin.end()
    }
  }
  await focus('#rich')
  await capture(true, undefined, paste ? 'inserted' : undefined)
  if (paste) assert.ok((await page.locator('#rich').innerText()).trim() === draft, 'Unexpected editor text')
  for (const field of ['#secure', '#locked', 'button']) {
    await focus(field)
    await capture(false)
  }
  const select = (a, b) => page.locator('#other').evaluate((e, [a, b]) => e.setSelectionRange(a, b), [a, b])
  await focus('#other')
  await select(0, 3)
  await page.waitForTimeout(80)
  await capture(false)
  console.log('Verified cold editor discovery, secure and read-only fields, selection and non-text controls')
  if (paste) {
    for (const change of [
      () => select(0, 3),
      () => select(2, 2),
      () => focus('#rich'),
      () => focus('#secure'),
    ]) {
      await focus('#other')
      await select(0, 0)
      await page.waitForTimeout(80)
      await capture(true, change, 'returned')
    }
    assert.ok((await page.locator('#other').inputValue()) === 'Sample', 'Second field was edited')
    assert.ok((await page.locator('#rich').innerText()).trim() === draft, 'Unexpected editor text')
    assert.ok((await page.locator('#secure').inputValue()) === '', 'Secure field was edited')
    assert.deepEqual(await page.evaluate(() => window.counts), { paste: 1, enter: 0, send: 0 })
    console.log('Verified one real paste, no submit and no edit after a field, caret or selection change')

    // A handler can swallow a paste even when the OS reports success.
    await focus('#other')
    await page.evaluate(() =>
      document.addEventListener('paste', (event) => event.preventDefault(), { once: true })
    )
    await capture(true, undefined, 'unconfirmed')
    assert.ok((await page.locator('#other').inputValue()) === 'Sample', 'Ignored paste changed the field')
    await capture(true, () => app.evaluate(({ app }) => app.hide()), 'missing')
    assert.ok(await app.evaluate(({ app }) => app.isHidden() && !app.isActive()), 'Editor was reactivated')
    assert.deepEqual(await page.evaluate(() => window.counts), { paste: 2, enter: 0, send: 0 })
    console.log('Verified no retry after an ignored paste and no reactivation after an app switch')
  }
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true })
}
