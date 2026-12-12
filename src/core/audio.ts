import { SAMPLE_RATE } from './schema'

// Prefer a quiet 40 ms window near each cut. Every sample belongs to exactly
// one chunk, including the samples before and after a detected pause.
export function chunks(samples: Float32Array) {
  const pieces: Float32Array[] = []
  const limit = 30 * SAMPLE_RATE
  let start = 0
  while (samples.length - start > limit) {
    let lowest = Infinity,
      cut = start + limit
    for (let end = cut; end >= start + 24 * SAMPLE_RATE; end -= 320) {
      let sum = 0
      for (let k = end - 640; k < end; k++) sum += samples[k] * samples[k]
      if (sum < lowest) {
        lowest = sum
        cut = end - 320
      }
      if (sum < 0.0005) break
    }
    pieces.push(samples.subarray(start, cut))
    start = cut
  }
  if (start < samples.length) pieces.push(samples.subarray(start))
  return pieces
}

export function pcmWave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const signature = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i))
  }
  signature(0, 'RIFF')
  view.setUint32(4, buffer.byteLength - 8, true)
  signature(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  signature(36, 'data')
  view.setUint32(40, samples.byteLength / 2, true)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.min(1, Math.max(-1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(v * (v < 0 ? 32768 : 32767)), true)
  }
  return new Uint8Array(buffer)
}
