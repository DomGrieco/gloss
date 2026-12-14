import { useEffect, useRef, useState } from 'react'
import { MAX_CHARS, type Destination, type Profile, type Rewrite } from '../core/schema'
import {
  forInsertion,
  issueFor,
  RecordingQueue,
  type ShortcutGrant,
  type ShortcutEnd,
} from '../core/recording'
import { chunks } from '../core/audio'
import { RECENT_LIMIT } from '../core/history'
import { startRecording, decodeAudio, type Recording } from './record'

export type Recovery = { id: string; text: string; name: string; app?: string }
type Phase = 'ready' | 'asking' | 'recording' | 'transcribing' | 'refining' | 'saving'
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
  preserve?: boolean
  sealed?: boolean
}
export function useStudio(profile: Profile, revision: string, microphone?: string) {
  const [text, setText] = useState('')
  const [committed, setCommitted] = useState('')
  const [partial, setPartial] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const [result, setResult] = useState<Rewrite>()
  const [resultProfile, setResultProfile] = useState<Profile>()
  const [historyWarning, setHistoryWarning] = useState('')
  const [recoveries, setRecoveries] = useState<Recovery[]>([])
  const dismissRecovery = (id: string) => setRecoveries((entries) => entries.filter((item) => item.id !== id))
  const recover = (take: Take) => {
    const partial = take.heard.join(' ').trim()
    if (!partial || !take.grant) return
    const entry = { id: take.id, text: partial, name: take.profile.name, app: take.app?.name }
    setRecoveries((items) => [entry, ...items.filter((i) => i.id !== entry.id)].slice(0, RECENT_LIMIT))
  }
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
  const savedTake = useRef<Rewrite | undefined>(undefined)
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
  function finish(signal: AbortSignal, status: ShortcutEnd = 'failed') {
    if (controller.current?.signal !== signal) return
    const take = active.current
    take?.press?.abort()
    if (take?.grant) {
      if (status === 'incomplete' || status === 'failed') recover(take)
      window.gloss.endShortcut(take.grant.id, status)
      if (take.preserve && take.app?.token) window.gloss.releaseTarget(take.app.token)
    } else if (take?.mic) window.gloss.recorder(null)
    active.current = undefined
    controller.current = undefined
    setPhase('ready')
    setProgress('')
    setPartial('')
    setCommitted('')
    setPaused(false)
  }
  function change(next: string, origin?: Destination | null) {
    setText(next)
    setResult(undefined)
    setError('')
    // A cut followed by Undo is still the same private draft. Only an
    // explicit new prompt or project selection lifts its project restriction.
    if (origin !== undefined || (!next && !destination?.withoutProject)) {
      setHistoryWarning('')
      setDestination(origin ?? undefined)
    }
  }
  function allowProject() {
    if (!destination?.withoutProject) return
    setDestination((current) => {
      if (current !== destination) return current
      return current.name ? { name: current.name, bundleId: '' } : undefined
    })
  }
  function cancel() {
    const op = controller.current
    if (!op || active.current?.sealed) return
    const take = active.current
    op.abort()
    window.gloss.cancel()
    if (take?.mic && !take.refining) {
      if (take.app?.token && take.app !== destination) window.gloss.releaseTarget(take.app.token)
    }
    finish(op.signal, 'cancel')
  }
  async function run(
    draft = text,
    signal = begin('refining', 'Preparing…'),
    app: Destination | null | undefined = destination,
    take?: Take
  ) {
    if (!signal) return
    let status: ShortcutEnd = 'failed'
    try {
      if (!draft.trim()) return
      if (take) take.refining = true
      setPhase('refining')
      setProgress('Preparing…')
      const used = take?.profile ?? profile
      const output = await window.gloss.refine(
        draft,
        used.id,
        revision,
        app ?? undefined,
        take?.grant?.id,
        take?.mic ? { id: take.id, seconds: take.duration ?? 0, prefix: take.base.length } : undefined
      )
      if (signal.aborted) return
      status = 'complete'
      const next = { ...output, revision }
      if (!take?.preserve) {
        if (output.delivery && app?.canInsert) setDestination(undefined)
        setResultProfile(used)
        setResult(next)
      }
      if (take?.mic && take.duration) {
        take.sealed = true
        const issue = issueFor(output)
        setPhase('saving')
        setProgress('Saving dictation…')
        await window.gloss
          .history({
            type: 'add',
            entry: {
              id: take.id,
              created: Date.now(),
              profile: used.name,
              app: take.app?.name || undefined,
              seconds: take.duration,
              transcript: take.heard.join(' '),
              draft: issue ? draft : forInsertion(output, used),
              issue,
              guardDetail: output.guardDetail,
            },
          })
          .then((view) => {
            const saved = view.items.some((item) => item.id === take.id)
            if (!take.preserve && saved) savedTake.current = next
            // A privacy skip resolves normally but leaves no history row.
            if (take.preserve && !saved) recover(take)
            setHistoryWarning(view.warning ?? '')
          })
          .catch(() => {
            if (take.preserve) recover(take)
            setHistoryWarning(
              take.preserve
                ? 'History unavailable. Look in Dictations for the recovered transcript.'
                : 'Couldn’t add this dictation to history. Your draft is still here.'
            )
          })
      }
    } catch {
      if (!signal.aborted && !take?.preserve)
        setError('Couldn’t refine this prompt. Your original is still here.')
    } finally {
      finish(signal, status)
    }
  }

  function newTake(
    signal: AbortSignal,
    app = destination,
    fresh = false,
    selected = profile,
    grant?: ShortcutGrant,
    preserve = false
  ): Take {
    return (active.current = {
      id: grant?.id ?? crypto.randomUUID(),
      preserve,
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
    if (take.mic && take.heard.length && !take.preserve) {
      setText([take.base, ...take.heard].filter(Boolean).join(' '))
      setResult(undefined)
      setDestination(take.app)
    } else if (take.mic && !take.heard.length && take.app?.token && take.app !== destination) {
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
    finish(
      signal,
      take.heard.length
        ? 'incomplete'
        : take.problem || take.interrupted || take.failed
          ? 'interrupted'
          : 'empty'
    )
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
  async function record(
    app?: Destination,
    fresh = false,
    selected = profile,
    grant?: ShortcutGrant,
    preserve = false
  ) {
    if (isRecording) return stop()
    const signal = begin('asking', 'Waiting for microphone…')
    if (!signal) {
      if (grant) window.gloss.endShortcut(grant.id, 'cancel')
      if (app?.token) window.gloss.releaseTarget(app.token)
      return
    }
    // The shortcut is a separate take. Do not replace typed text, an
    // edited result, or another unsaved draft even if this take succeeds.
    const keep = preserve || (!!grant && !!text.trim() && (!result || result !== savedTake.current))
    const take = newTake(signal, app, fresh, selected, grant, keep)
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
      if (!signal.aborted && !take.preserve)
        setError(
          microphone
            ? 'Selected microphone unavailable. Choose another input or check microphone access.'
            : 'Microphone unavailable. Check microphone access for Gloss or import an audio file.'
        )
      finish(signal, 'unavailable')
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
      starting: phase === 'asking',
      sealed: phase === 'saving',
      message: (isRecording ? caption : progress).slice(0, 120),
      text: p.live === false ? '' : [...take.heard.slice(-2), partial].filter(Boolean).join(' ').slice(-1200),
      external: typeof p.speech !== 'string' || (p.style !== 'verbatim' && typeof p.model !== 'string'),
    })
  }, [caption, phase, partial, committed, text, progress, seconds, level, paused, isRecording])
  return {
    text,
    liveText,
    shortcutActive: !!capture?.grant,
    caption,
    recordingProfile,
    historyWarning,
    recoveries,
    dismissRecovery,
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
    allowProject,
    release: () => setDestination(undefined),
  }
}
export type StudioState = ReturnType<typeof useStudio>
