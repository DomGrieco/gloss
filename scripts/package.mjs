import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { access, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { desktopFiles, hexRelease, models } from './assets.mjs'

const mac = process.platform === 'darwin'
const hex = hexRelease()
const binding = mac ? 'mac-arm64-metal' : (process.platform === 'win32' ? 'win-' : 'linux-') + process.arch
const files = [join('vendor', 'hex', hex.executable), ...models.map((m) => join('vendor', 'models', m.name))]
if (mac) files.push('assets/Gloss.icns')
for (const path of files)
  await access(path).catch(() => {
    throw new Error('Missing ' + path + '. Run npm run setup first.')
  })
// Compile both helpers before checking for their outputs. A previous
// installation may predate the text reader or use an older handoff protocol.
if (mac) {
  execFileSync(process.execPath, ['scripts/setup.mjs', '--runtime-only'], { stdio: 'inherit' })
  files.push('vendor/foreground', 'vendor/selection-text')
}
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
  ignore: [
    /^\/(?!dist(?:\/|$)|node_modules(?:\/|$)|package\.json$)/,
    // Keep the portable and AVX2 backends. Some Linux guests advertise
    // newer CPU features but trap when the selected kernel uses them.
    /\/linux-x64\/libggml-cpu-(?!x64\.|sse42\.|sandybridge\.|ivybridge\.|piledriver\.|haswell\.)[^/]+\.so$/,
  ],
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
  if (binding === 'linux-x64') {
    const bins = await readdir(
      join(contents, 'app', 'node_modules', '@node-llama-cpp', binding, 'bins', binding)
    )
    if (
      !bins.includes('libggml-cpu-haswell.so') ||
      !bins.includes('libggml-cpu-x64.so') ||
      bins.includes('libggml-cpu-zen4.so')
    )
      throw new Error('Unexpected Linux CPU backends')
  }
  if (mac) {
    // Electron's linker signatures cover the executables but leave their
    // bundle resources unsealed. Sign the nested bundles before the app.
    // Keep Hex's vendor signature intact and use no developer credentials.
    const frameworks = join(bundle, 'Contents', 'Frameworks')
    const nested = (await readdir(frameworks, { withFileTypes: true }))
      .filter((file) => file.isDirectory() && /\.(app|framework)$/.test(file.name))
      .map((file) => join(frameworks, file.name))
    for (const target of [...nested, bundle]) {
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', target], {
        stdio: 'inherit',
      })
    }
    for (const target of [bundle, join(contents, 'vendor/hex/Hex.app')]) {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], { stdio: 'inherit' })
    }
  }
  console.log('Ready at', bundle)
}
