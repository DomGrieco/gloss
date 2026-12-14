import assert from 'node:assert/strict'
import test from 'node:test'
import { hexRelease, linuxNode } from '../scripts/assets.mjs'

const targets = [
  ['darwin', 'arm64', 'macos-arm64.zip', 'Hex.app/Contents/MacOS/hex'],
  ['linux', 'x64', 'linux-x64', 'hex'],
  ['linux', 'arm64', 'linux-arm64', 'hex'],
  ['win32', 'x64', 'windows-x64.exe', 'hex.exe'],
  ['win32', 'arm64', 'windows-arm64.exe', 'hex.exe'],
]
for (const [platform, arch, asset, executable] of targets) {
  test(`Hex distribution for ${platform} ${arch}`, () => {
    const release = hexRelease(platform, arch)
    assert.equal(release.url, 'https://github.com/anomalyco/hex/releases/download/v3.8.1/hex-3.8.1-' + asset)
    assert.equal(release.executable, executable)
    assert.match(release.sha, /^[a-f0-9]{64}$/)
    assert.match(release.binarySha, /^[a-f0-9]{64}$/)
    assert.equal(release.binarySha === release.sha, platform !== 'darwin')
  })
}

test('Linux local inference uses a pinned standalone Node binary for each architecture', () => {
  for (const arch of ['arm64', 'x64']) {
    const node = linuxNode(arch)
    assert.equal(node.url, 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-' + arch + '.tar.xz')
    for (const hash of [node.sha, node.binarySha]) assert.match(hash, /^[a-f0-9]{64}$/)
  }
  assert.throws(() => linuxNode('ia32'))
})

test('unsupported platforms stop before downloading assets', () => {
  for (const [platform, arch] of [
    ['darwin', 'x64'],
    ['win32', 'ia32'],
    ['freebsd', 'x64'],
  ])
    assert.throws(() => hexRelease(platform, arch), /No pinned Hex release/)
})
