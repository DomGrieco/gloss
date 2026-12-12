import assert from 'node:assert/strict'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { create } from '@kitlangton/hex'
import { getLlama } from 'node-llama-cpp'
import { desktopFiles, hexRelease } from './assets.mjs'

const release = hexRelease()
for (const path of desktopFiles) await access(join('dist', path))
if (process.platform === 'darwin') {
  await access('vendor/foreground')
  await access('vendor/selection-text')
}

// Exercise the embedded service without preparing weights or using a microphone.
const root = await mkdtemp(join(tmpdir(), 'gloss-check-'))
try {
  const host = await create({
    command: [resolve('vendor', 'hex', release.executable), 'service', '--embedded'],
    env: { HEX_APPLICATION_SUPPORT_DIR: root, HEX_RETAIN_DICTATION_AUDIO: undefined },
  })
  try {
    const request = { signal: AbortSignal.timeout(30000) }
    assert.equal((await host.client.health(request)).apiVersion, '2')
    assert((await host.client.capabilities(request)).audioFormats.includes('audio/wav'))
  } finally {
    await host.close()
  }
} finally {
  await rm(root, { recursive: true, force: true })
}

const llama = await getLlama({ build: 'never', skipDownload: true })
await llama.dispose()
console.log(
  'Verified desktop build, Hex service and local inference runtime on',
  process.platform,
  process.arch
)
