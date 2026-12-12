import { useEffect, useRef, useState } from 'react'
import { MAX_CHARS, type Destination, type Profile, type Rewrite } from '../core/schema'
import { RecordingQueue, type ShortcutGrant } from '../core/recording'
import { chunks } from '../core/audio'
import { startRecording, decodeAudio, type Recording } from './record'

type Phase = 'ready' | 'asking' | 'recording' | 'transcribing' | 'refining'
type Take = {
  id: string
  signal: AbortSignal
  queue: RecordingQueue
  profile: Profile
  grant?: ShortcutGrant
  base: string
  heard: string[]
  failed: number
  problem?: string
  interrupted?: string
  app?: Destination
  device?: Recording
  press?: AbortController
  duration?: number
  mic?: boolean
  refining?: boolean
}
export function useStudio(profile: Profile, revision: string, microphone?: string) {
  const [text, setText] = useState('')
  const [committed, setCommitted] = useState('')
  const [partial, setPartial] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const [result, setResult] = useState<Rewrite>()
  const [resultProfile, setResultProfile] = useState<Profile>()
  const [historyWarning, setHistoryWarning] = useState('')
  const [phase, setPhase] = useState<Phase>('ready')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [seconds, setSeconds] = useState(0)
  const [level, setLevel] = useState(0)
  const [paused, setPaused] = useState(false)
  const [destination, setDestination] = useState<Destination>()
  useEffect(
    () => () => {
      if (destination?.token) window.gloss.releaseTarget(destination.token)
    },
    [destination?.token]
  )
  const active = useRef<Take | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const busy = phase !== 'ready'
  const isRecording = phase === 'recording'
  useEffect(
    () =>
      window.gloss.onProgress((s) => {
        if (controller.current && (!active.current || active.current.refining)) setProgress(s)
      }),
    []
  )
  useEffect(
    () => () => {
      active.current?.press?.abort()
      controller.current?.abort()
      window.gloss.recorder(null)
    },
    []
  )

  const begin = (stage: Phase, label: string) => {
    if (controller.current) return
    const op = (controller.current = new AbortController())
    setPhase(stage)
    setProgress(label)
    setError('')
    setPreviewFailed(false)
    setHistoryWarning('')
    return op.signal
  }
  function finish(signal: AbortSignal, review = true) {
    if (controller.current?.signal !== signal) return
    const take = active.current
    take?.press?.abort()
    if (take?.mic) window.gloss.recorder(null)
    if (take?.grant) window.gloss.endShortcut(take.grant.id, review)
    active.current = undefined
    controller.current = undefined
    setPhase('ready')
    setProgress('')
    setPartial('')
    setCommitted('')
    setPaused(false)
  }
  function change(next: string, reset = false) {
    setText(next)
    setResult(undefined)
    setError('')
    if (!next || reset) setDestination(undefined)
  }
  function cancel() {
    const op = controller.current
    if (!op) return
    const take = active.current
    op.abort()
    window.gloss.cancel()
    if (take?.mic && !take.refining) {
      if (take.app?.token && take.app !== destination) window.gloss.releaseTarget(take.app.token)
    }
    finish(op.signal, !!take?.refining)
  }
  async function run(
    draft = text,
    signal = begin('refining', 'Preparing…'),
    app: Destination | null | undefined = destination,
    take?: Take
  ) {
    if (!signal) return
    let inserted = false
    try {
      if (!draft.trim()) return
      if (take) take.refining = true
      setPhase('refining')
      setProgress('Preparing…')
      const used = take?.profile ?? profile
      const output = await window.gloss.refine(draft, used.id, revision, app ?? undefined, take?.grant?.id)
      if (signal.aborted) return
      inserted = !!output.inserted
      if (output.inserted !== undefined) setDestination(undefined)
      setResultProfile(used)
      setResult({ ...output, revision })
      if (take?.mic && take.duration)
        void window.gloss
          .history({
            type: 'add',
            entry: {
              id: take.id,
              created: Date.now(),
              profile: used.name,
              app: take.app?.name,
              seconds: take.duration,
              transcript: take.heard.join(' '),
              draft: output.text,
            },
          })
          .then((view) => setHistoryWarning(view.warning ?? ''))
          .catch(() => setHistoryWarning('Couldn’t add this dictation to history. Your draft is still here.'))
    } catch {
      if (!signal.aborted) setError('Couldn’t refine this prompt. Your original is still here.')
    } finally {
      finish(signal, !inserted)
    }
  }

  function newTake(
    signal: AbortSignal,
    app = destination,
    fresh = false,
    selected = profile,
    grant?: ShortcutGrant
  ): Take {
    return (active.current = {
      id: crypto.randomUUID(),
      signal,
      queue: new RecordingQueue(signal),
      profile: selected,
      grant,
      base: fresh ? '' : text.trimEnd(),
      heard: [],
      failed: 0,
      app: fresh ? undefined : app,
    })
  }
  function preview(take: Take, samples: Float32Array) {
    take.queue.preview(
      samples,
      () => window.gloss.preview(samples, take.profile.id, revision, take.grant?.id),
      (words) => {
        setPartial(words)
        setPreviewFailed(false)
      },
      () => setPreviewFailed(true)
    )
  }
  function updateTranscript(take: Take) {
    const current = [take.base, ...take.heard].filter(Boolean).join(' ')
    // Until Stop, the prior draft and its handoff token still belong to the
    // user. Canceling even a many-segment recording restores both unchanged.
    if (take.mic) setCommitted(current)
    else {
      setText(current)
      setResult(undefined)
    }
  }
  function add(take: Take, samples: Float32Array) {
    return take.queue.commit(samples, async () => {
      try {
        if (samples.length < 1600 || take.problem) return
        const { transcript: segment, problem } = await window.gloss.transcribe(
          samples,
          take.profile.id,
          revision,
          take.grant?.id
        )
        if (take.signal.aborted) return
        if (problem) {
          take.problem = problem
          take.failed++
          setError(problem + ' The recording could not be completed.')
          if (take.device) void stop()
          return
        }
        if (!segment.trim()) return
        take.heard.push(segment.trim())
        updateTranscript(take)
      } catch {
        if (!take.signal.aborted) {
          take.failed++
          take.heard.push('[Audio could not be transcribed]')
          updateTranscript(take)
          setError('Part of the audio couldn’t be transcribed. Check the marked passage before refining.')
        }
      } finally {
        if (!take.signal.aborted) setPartial('')
      }
    })
  }
  async function complete(take: Take) {
    const { signal } = take
    await take.queue.finish()
    if (signal.aborted) return
    if (take.mic && take.heard.length) {
      setText([take.base, ...take.heard].filter(Boolean).join(' '))
      setResult(undefined)
      setDestination(take.app)
    } else if (take.mic && take.app?.token && take.app !== destination) {
      window.gloss.releaseTarget(take.app.token)
    }
    if (take.problem) setError(take.problem + ' The recording could not be completed.')
    else if (take.interrupted)
      setError(
        take.interrupted +
          (take.heard.length
            ? ' Review the partial transcript before refining.'
            : ' No speech could be recovered.')
      )
    else if (!take.heard.length) setError('No speech detected. Please try again.')
    else if (!take.failed) {
      const draft = [take.base, ...take.heard].filter(Boolean).join(' ')
      if (draft.length > MAX_CHARS)
        setError('The full transcript is here. Split it into smaller prompts before refining.')
      else return run(draft, signal, take.app ?? null, take)
    }
    finish(signal)
  }
  async function transcribe(file: Blob) {
    const signal = begin('transcribing', 'Reading audio…')
    if (!signal) return
    const take = newTake(signal)
    try {
      const data = await decodeAudio(file)
      signal.throwIfAborted()
      const pieces = chunks(data)
      for (const [i, piece] of pieces.entries()) {
        signal.throwIfAborted()
        setProgress(pieces.length > 1 ? `Transcribing part ${i + 1} of ${pieces.length}…` : 'Transcribing…')
        await add(take, piece)
        if (take.problem) break
        if (take.failed >= 2)
          throw new Error('Transcription failed. Try another speech model in Voice profiles.')
      }
      await complete(take)
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'Could not read this audio.')
      finish(signal)
    }
  }
  async function stop() {
    const take = active.current
    if (!take?.device || take.signal.aborted) return
    take.press?.abort()
    const device = take.device
    take.device = undefined
    setPhase('transcribing')
    setProgress('Finishing transcript…')
    take.interrupted = await device.stop().catch(() => 'Recording ended unexpectedly.')
    take.duration = device.seconds()
    await complete(take)
  }
  async function record(app?: Destination, fresh = false, selected = profile, grant?: ShortcutGrant) {
    if (isRecording) return stop()
    const signal = begin('asking', 'Waiting for microphone…')
    if (!signal) {
      if (grant) window.gloss.endShortcut(grant.id, false)
      if (app?.token) window.gloss.releaseTarget(app.token)
      return
    }
    const take = newTake(signal, app, fresh, selected, grant)
    take.mic = true
    if (fresh) take.app = app
    setLevel(0)
    setSeconds(0)
    try {
      const rec = (take.device = await startRecording(
        signal,
        (a) => void add(take, a),
        () => {
          if (!signal.aborted) void stop()
        },
        selected.live === false ? undefined : (samples) => preview(take, samples),
        microphone
      ))
      signal.throwIfAborted()
      setPhase('recording')
      const interval = setInterval(() => {
        if (signal.aborted || take.device !== rec) {
          clearInterval(interval)
          return
        }
        setSeconds(Math.floor(rec.seconds()))
        setLevel(rec.level())
      }, 100)
    } catch {
      if (app?.token) window.gloss.releaseTarget(app.token)
      if (!signal.aborted)
        setError(
          microphone
            ? 'Selected microphone unavailable. Choose another input or check microphone access.'
            : 'Microphone unavailable. Check microphone access for Gloss or import an audio file.'
        )
      finish(signal)
    }
  }
  // Start on press so we don't wait out the hold threshold before listening.
  // A tap keeps recording until the next click or shortcut.
  function press(input: number | 'keyboard', start: number) {
    if (controller.current || isRecording) return
    void record()
    const take = active.current
    if (!take) return
    const hold = (take.press = new AbortController())
    const options = { capture: true, signal: hold.signal }
    const abort = () => {
      if (active.current === take) cancel()
    }
    const release = (event: Event) => {
      hold.abort()
      if (active.current !== take || event.timeStamp - start < 400) return
      if (take.device) void stop()
      else cancel() // Released while waiting for microphone permission.
    }
    // Element blur fires when a click moves focus onto the mic itself.
    window.addEventListener('blur', abort, { signal: hold.signal })
    if (input === 'keyboard') {
      window.addEventListener(
        'keyup',
        (event) => {
          if (
            event.key.toLowerCase() === 'r' ||
            event.key === (window.gloss.platform === 'darwin' ? 'Meta' : 'Control')
          )
            release(event)
        },
        options
      )
    } else {
      window.addEventListener(
        'pointerup',
        (event) => {
          if (event.pointerId === input) release(event)
        },
        options
      )
      const interrupted = (event: PointerEvent) => {
        if (event.pointerId === input) abort()
      }
      window.addEventListener('pointercancel', interrupted, options)
      window.addEventListener('lostpointercapture', interrupted, options)
    }
  }

  async function pause() {
    const take = active.current
    if (!take?.device) return
    try {
      await take.device.pause(!paused)
      if (active.current === take && take.device) setPaused(!paused)
    } catch {
      if (active.current === take) setError('Couldn’t pause the microphone. Stop recording to finish.')
    }
  }
  useEffect(() =>
    window.gloss.onRecorder((id, action) => {
      if (active.current?.id !== id) return
      if (action === 'pause') void pause()
      else if (action === 'stop') void stop()
      else if (action === 'cancel') cancel()
    })
  )
  const recordingProfile = active.current?.profile ?? profile
  const capture = active.current
  const liveText =
    capture?.mic && !capture.refining
      ? recordingProfile.live === false
        ? capture.base
        : [committed || capture.base, partial].filter(Boolean).join(' ')
      : text
  const caption = paused
    ? 'Paused'
    : recordingProfile.live === false
      ? 'Live text off'
      : previewFailed
        ? 'Preview unavailable'
        : 'Listening'
  useEffect(() => {
    const take = active.current
    if (!take?.mic) return
    const p = take.profile
    window.gloss.recorder({
      id: take.id,
      profile: p.name,
      paused,
      seconds,
      level,
      recording: isRecording,
      message: (isRecording ? caption : progress).slice(0, 120),
      text: p.live === false ? '' : [...take.heard.slice(-2), partial].filter(Boolean).join(' ').slice(-1200),
      external: typeof p.speech !== 'string' || (p.style !== 'verbatim' && typeof p.model !== 'string'),
    })
  }, [caption, phase, partial, committed, text, progress, seconds, level, paused, isRecording])
  return {
    text,
    liveText,
    caption,
    recordingProfile,
    historyWarning,
    resultProfile,
    result,
    change,
    phase,
    busy,
    isRecording,
    paused,
    pause,
    progress,
    error,
    seconds,
    level,
    record,
    press,
    cancel,
    run,
    transcribe,
    setResult,
    destination,
    release: () => setDestination(undefined),
  }
}
export type StudioState = ReturnType<typeof useStudio>
