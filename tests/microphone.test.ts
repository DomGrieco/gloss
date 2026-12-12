import assert from 'node:assert/strict'
import test from 'node:test'
import { startRecording } from '../src/ui/record'

for (const stage of ['addModule', 'resume']) {
  test('cancel closes an acquired mic immediately during ' + stage, async (t) => {
    const op = new AbortController()
    const track = { stop: t.mock.fn(), readyState: 'live' }
    const close = t.mock.fn(async () => {})
    let reached!: () => void
    const ready = new Promise<void>((resolve) => {
      reached = resolve
    })
    const pause = () => {
      reached()
      return new Promise<void>(() => {})
    }
    const node = () => ({ port: {}, connect() {}, disconnect() {} })
    const install = (key: string, value: unknown) => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else Reflect.deleteProperty(globalThis, key)
      })
    }
    install('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } })
    install(
      'AudioContext',
      class {
        audioWorklet = { addModule: stage === 'addModule' ? pause : async () => {} }
        createMediaStreamSource = node
        resume = pause
        close = close
      }
    )
    install(
      'AudioWorkletNode',
      class {
        port = {}
        connect() {}
        disconnect() {}
      }
    )
    const job = startRecording(op.signal, () => assert.fail('unexpected audio'), assert.fail)
    await ready
    op.abort()
    assert.equal(track.stop.mock.callCount(), 1)
    assert.equal(close.mock.callCount(), 1)
    await assert.rejects(job, { name: 'AbortError' })
    assert.equal(track.stop.mock.callCount(), 1)
    assert.equal(close.mock.callCount(), 1)
  })
}
