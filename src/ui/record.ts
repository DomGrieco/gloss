import { MAX_SECONDS, SAMPLE_RATE } from '../core/schema'
import { chunks } from '../core/audio'

export interface Recording {
  stop: () => Promise<string | undefined>
  level: () => number
  pause: (paused: boolean) => Promise<void>
  seconds: () => number
}

export async function startRecording(
  signal: AbortSignal,
  consume: (a: Float32Array) => void,
  ended: () => void,
  preview?: (a: Float32Array) => void,
  microphone?: string
): Promise<Recording> {
  signal.throwIfAborted()
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, ...(microphone ? { deviceId: { exact: microphone } } : {}) },
    video: false,
  })
  const tracks = stream.getTracks()
  let context: AudioContext | undefined
  let closed = false
  const cleanup = () => {
    if (closed) return
    closed = true
    for (const t of tracks) t.stop()
    void context?.close().catch(() => {})
  }
  // The user can release a hold or cancel while Web Audio is still starting.
  // Close the track even if the worklet or audio device never becomes ready.
  let rejectStartup!: (reason: unknown) => void
  const canceled = new Promise<never>((_, reject) => {
    rejectStartup = reject
  })
  const abortStartup = () => {
    cleanup()
    rejectStartup(signal.reason)
  }
  signal.addEventListener('abort', abortStartup, { once: true })
  try {
    signal.throwIfAborted()
    const audio = (context = new AudioContext({ sampleRate: SAMPLE_RATE }))
    await Promise.race([audio.audioWorklet.addModule('./speech-worklet.js'), canceled])
    signal.throwIfAborted()
    const node = new AudioWorkletNode(audio, 'gloss-input')
    const source = audio.createMediaStreamSource(stream)
    let count = 0,
      volume = 0
    // A fixed buffer holds at most 30 seconds and one worklet block.
    const buffer = new Float32Array(30 * SAMPLE_RATE + 2048)
    let buffered = 0,
      nextPreview = SAMPLE_RATE,
      voiced = false
    let finish: () => void
    let interrupted: string | undefined
    let done: Promise<string | undefined> | undefined
    const stop = () => {
      if (!done) {
        done = new Promise<string | undefined>((resolve) => {
          const unflushed = () => {
            interrupted ??= 'The recorder couldn’t confirm the last part of your audio.'
            finish()
          }
          const deadline = setTimeout(unflushed, 2000)
          let flushed = false
          finish = () => {
            if (flushed) return
            flushed = true
            clearTimeout(deadline)
            node.port.onmessage = null
            source.disconnect()
            node.disconnect()
            cleanup()
            if (buffered && !signal.aborted) consume(buffer.slice(0, buffered))
            buffer.fill(0)
            buffered = 0
            resolve(interrupted)
          }
          if (signal.aborted || audio.state === 'closed') {
            unflushed()
            return
          }
          if (audio.state === 'suspended') void audio.resume().catch(unflushed)
          source.disconnect()
          node.port.postMessage('flush')
        })
      }
      return done
    }
    node.port.onmessage = ({ data }: { data: Float32Array | null }) => {
      if (!data) {
        finish()
        return
      }
      if (signal.aborted) return
      let sum = 0
      for (const n of data) sum += n * n
      volume = Math.min(1, Math.sqrt(sum / data.length) * 6)
      count += data.length
      buffer.set(data, buffered)
      buffered += data.length
      if (buffered > 30 * SAMPLE_RATE) {
        const [piece, tail] = chunks(buffer.subarray(0, buffered))
        consume(piece.slice())
        buffer.copyWithin(0, piece.length, buffered)
        buffered = tail.length
        nextPreview = count + SAMPLE_RATE
        voiced = false
      }
      // Only preview the current uncommitted segment. No interim text is
      // used for rewriting. Don't keep running inference on silence.
      if (preview && !done) {
        if (volume > 0.012) voiced = true
        if (voiced && count >= nextPreview && buffered >= SAMPLE_RATE) {
          preview(buffer.slice(0, buffered))
          nextPreview = count + Math.round(1.15 * SAMPLE_RATE)
          voiced = false
        }
      }
      data.fill(0)
      if (count >= MAX_SECONDS * SAMPLE_RATE && !done) ended()
    }
    const interrupt = (message: string) => {
      interrupted = message
      if (!done) ended()
    }
    node.onprocessorerror = () => interrupt('Recording stopped because of an audio error.')
    tracks[0].onended = () => interrupt('The microphone disconnected.')
    source.connect(node)
    node.connect(audio.destination)
    await Promise.race([audio.resume(), canceled])
    signal.throwIfAborted()
    if (tracks[0].readyState === 'ended' || interrupted) throw new Error('Microphone disconnected')
    signal.addEventListener('abort', stop, { once: true })
    return {
      stop,
      level: () => volume,
      pause: (p) => (p ? audio.suspend() : audio.resume()),
      seconds: () => count / SAMPLE_RATE,
    }
  } catch (e) {
    cleanup()
    throw e
  } finally {
    signal.removeEventListener('abort', abortStartup)
  }
}

export async function decodeAudio(file: Blob) {
  if (!file.size) throw new Error('This file has no audio.')
  if (file.size > 256 * 1024 * 1024) throw new Error('Choose an audio file under 256 MB.')
  const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  const decoded = await decoder.decodeAudioData(await file.arrayBuffer()).catch(() => null)
  if (!decoded) throw new Error('Could not read the audio. Try a WAV, MP3 or WebM file.')
  if (decoded.duration > MAX_SECONDS) throw new Error('Choose a recording up to 90 minutes long.')
  if (decoded.duration < 0.25) throw new Error('The recording was too short. Try again.')
  const samples = new Float32Array(decoded.length)
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    const source = decoded.getChannelData(ch)
    for (let i = 0; i < samples.length; i++) samples[i] += source[i] / decoded.numberOfChannels
  }
  return samples
}
