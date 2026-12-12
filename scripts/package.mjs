import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { desktopFiles, hexRelease, models } from './assets.mjs'

const mac = process.platform === 'darwin'
const hex = hexRelease()
const binding = mac ? 'mac-arm64-metal' : (process.platform === 'win32' ? 'win-' : 'linux-') + process.arch
const files = [join('vendor', 'hex', hex.executable), ...models.map((m) => join('vendor', 'models', m.name))]
if (mac) files.push('vendor/foreground', 'assets/Gloss.icns')
for (const path of files)
  await access(path).catch(() => {
    throw new Error('Missing ' + path + '. Run npm run setup first.')
  })
const { version } = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8'))
const app = JSON.parse(await readFile('package.json', 'utf8'))
const dirs = await packager({
  dir: '.',
  out: join('release', 'v' + app.version),
  name: 'Gloss',
  appBundleId: 'local.gloss.studio',
  electronVersion: version,
  platform: process.platform,
  arch: process.arch,
  overwrite: true,
  asar: false,
  prune: true,
  ignore: [/^\/(?!dist(?:\/|$)|node_modules(?:\/|$)|package\.json$)/],
  extraResource: [resolve('vendor'), resolve('licenses'), resolve('LICENSE')],
  ...(mac
    ? {
        icon: resolve('assets/Gloss.icns'),
        extendInfo: {
          LSMinimumSystemVersion: '15.0',
          NSMicrophoneUsageDescription:
            'Gloss uses the microphone when you record. Your voice profile controls where audio is transcribed.',
        },
        appCategoryType: 'public.app-category.productivity',
      }
    : {}),
})
if (!dirs.length) throw new Error('Failed to build the desktop app')
for (const path of dirs) {
  const bundle = mac ? join(path, 'Gloss.app') : path
  const contents = mac ? join(bundle, 'Contents', 'Resources') : join(bundle, 'resources')
  for (const f of files.filter((name) => name.startsWith('vendor'))) await access(join(contents, f))
  for (const file of desktopFiles) await access(join(contents, 'app', 'dist', file))
  for (const dependency of ['@kitlangton/hex', 'node-llama-cpp'])
    await access(join(contents, 'app', 'node_modules', dependency, 'package.json'))
  await access(
    join(contents, 'app', 'node_modules', '@node-llama-cpp', binding, 'bins', binding, 'llama-addon.node')
  )
  if (mac) {
    // Seal the local bundle ad hoc. Do not select a developer account or
    // change the embedded, separately signed Hex app.
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], {
      stdio: 'inherit',
    })
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', bundle], { stdio: 'inherit' })
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', join(contents, 'vendor/hex/Hex.app')])
  }
  console.log('Ready at', bundle)
}
