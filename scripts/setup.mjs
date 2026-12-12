import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, rename, unlink } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { hexRelease, models } from './assets.mjs'

async function check(file, sha) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== sha)
    throw new Error('Checksum mismatch for ' + file + '. Move the invalid file aside and run setup again.')
  console.log('Verified', file)
}
async function install(file, url, sha, mode = 0o644) {
  if (existsSync(file)) return check(file, sha)
  const partial = file + '.download'
  console.log('Downloading', file)
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body || !response.url.startsWith('https:'))
    throw new Error('Download failed for ' + file + ' (' + response.status + ')')
  try {
    await pipeline(response.body, createWriteStream(partial, { mode }))
    await check(partial, sha)
    await rename(partial, file)
  } finally {
    await unlink(partial).catch(() => {})
  }
}
const runtimeOnly = process.argv[2] === '--runtime-only'
const speechCheck = process.argv[2] === '--speech-check'
if (process.argv.length > (runtimeOnly || speechCheck ? 3 : 2))
  throw new Error('Usage: node scripts/setup.mjs [--runtime-only | --speech-check]')
const release = hexRelease()
for (const dir of ['.cache', 'vendor/hex', 'vendor/models']) await mkdir(dir, { recursive: true })
const bin = join('vendor', 'hex', release.executable)
if (process.platform === 'darwin') {
  if (!existsSync(bin)) {
    await install('.cache/hex.zip', release.url, release.sha)
    execFileSync('/usr/bin/ditto', ['-x', '-k', '.cache/hex.zip', 'vendor/hex'])
  }
  await check(bin, release.binarySha)
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', 'vendor/hex/Hex.app'])
  for (const [source, output] of [
    ['Foreground', 'foreground'],
    ['SelectionText', 'selection-text'],
  ]) {
    execFileSync(
      'xcrun',
      ['swiftc', '-swift-version', '6', '-O', 'native/' + source + '.swift', '-o', 'vendor/' + output],
      { stdio: 'inherit' }
    )
  }
} else await install(bin, release.url, release.sha, 0o755)

if (runtimeOnly) {
  console.log('Native helpers are ready.')
} else {
  for (const model of models) {
    if (speechCheck && !/^(parakeet|silero)-/.test(model.name)) continue
    await install(join('vendor', 'models', model.name), model.url, model.sha)
  }
  console.log(
    speechCheck
      ? 'Parakeet is ready for the desktop check.'
      : 'Local transcription and rewriting models are ready.'
  )
}
