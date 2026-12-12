import { create, type ModelId, type Transcriber } from '@kitlangton/hex'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chunks, pcmWave } from '../core/audio'
import { SPEECH, type SpeechEngine } from '../core/schema'

export const files = {
  cohere_transcribe_2: 'cohere-transcribe-2.0-Q8_0.gguf',
  parakeet_v3: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
  vad: 'silero-vad-v6.2-F32.gguf',
} as const

// Hex 3.8.1 accepts this native ID. The 0.3.1 SDK forwards it unchanged,
// although its published TypeScript list still predates Transcribe 2.
const ids: Record<SpeechEngine, ModelId> = {
  // @ts-expect-error Remove this when the SDK includes the v2 catalog.
  cohere_transcribe_2: 'cohere_transcribe_2',
  parakeet_v3: 'parakeet_v3',
}

export class Speech {
  private host?: Transcriber
  private engine?: SpeechEngine
  private folder?: string
  private timer?: NodeJS.Timeout
  private warming?: { engine: SpeechEngine; language: string; cancel: AbortController; task: Promise<void> }
  constructor(private vendor: string) {}

  private async open(
    engine: SpeechEngine,
    language: string,
    signal: AbortSignal,
    progress: (s: string) => void
  ) {
    if (this.host && this.engine === engine && this.host.language === language) return this.host
    await this.dispose()
    signal.throwIfAborted()
    progress('Loading ' + SPEECH[engine] + '…')
    const platform = process.platform
    const bin = join(
      this.vendor,
      'hex',
      platform === 'darwin' ? 'Hex.app/Contents/MacOS/hex' : platform === 'win32' ? 'hex.exe' : 'hex'
    )
    const root = (this.folder = await mkdtemp(join(tmpdir(), 'gloss-hex-')))
    await mkdir(join(root, 'models'))
    // Hex writes verification receipts beside the weights. Its own ephemeral
    // directory avoids altering either the app bundle or an installed Hex.
    for (const name of [files[engine], files.vad]) {
      const source = join(this.vendor, 'models', name)
      const target = join(root, 'models', name)
      if (!(await stat(source)).isFile()) throw new Error('Speech model missing')
      if (platform === 'win32') await copyFile(source, target, constants.COPYFILE_FICLONE)
      else await symlink(source, target)
    }
    signal.throwIfAborted()
    this.engine = engine
    this.host = await create({
      command: [bin, 'service', '--embedded'],
      model: ids[engine],
      language,
      signal,
      env: { HEX_APPLICATION_SUPPORT_DIR: root, HEX_RETAIN_DICTATION_AUDIO: undefined },
    })
    return this.host
  }

  // The first launch verifies the native model. Load it before capturing the
  // first sentence, but never start the microphone or use a remote service.
  warm(engine: SpeechEngine, language = 'en') {
    if (this.warming || (this.host && this.engine === engine && this.host.language === language)) return
    const cancel = new AbortController()
    const timeout = setTimeout(() => cancel.abort(), 30000)
    const task = this.open(engine, language, cancel.signal, () => {})
      .then(() => {
        this.timer = setTimeout(() => void this.close().catch(() => {}), 120000)
      })
      .catch(() => this.dispose().catch(() => {}))
      .finally(() => {
        clearTimeout(timeout)
        this.warming = undefined
      })
    this.warming = { engine, language, cancel, task }
  }

  async transcribe(
    samples: Float32Array,
    engine: SpeechEngine,
    signal: AbortSignal,
    progress: (s: string) => void,
    language = 'en'
  ) {
    try {
      const loading = this.warming
      if (loading) {
        const cancel = () => loading.cancel.abort()
        signal.addEventListener('abort', cancel, { once: true })
        if (signal.aborted || loading.engine !== engine || loading.language !== language) cancel()
        try {
          await loading.task
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      }
      clearTimeout(this.timer)
      signal.throwIfAborted()
      const native = await this.open(engine, language, signal, progress)
      const pieces = chunks(samples)
      const results: string[] = []
      for (const [i, part] of pieces.entries()) {
        signal.throwIfAborted()
        progress(pieces.length > 1 ? `Transcribing ${i + 1} of ${pieces.length}…` : 'Transcribing…')
        const wave = pcmWave(part)
        try {
          const { transcript } = await native.transcribe(wave, { signal })
          if (transcript.trim()) results.push(transcript.trim())
        } finally {
          wave.fill(0)
        }
      }
      this.timer = setTimeout(() => void this.close().catch(() => {}), 120000)
      return results.join(' ')
    } catch (error) {
      await this.close()
      throw error
    } finally {
      samples.fill(0)
    }
  }

  async close() {
    this.warming?.cancel.abort()
    await this.warming?.task
    await this.dispose()
  }

  private async dispose() {
    clearTimeout(this.timer)
    const { host, folder } = this
    this.host = undefined
    this.engine = undefined
    this.folder = undefined
    try {
      await host?.close()
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true })
    }
  }
}
