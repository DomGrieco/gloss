import { useEffect, useRef, useState } from 'react'
import {
  CornerUpLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FileAudio,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react'
import {
  BUNDLED,
  BUNDLED_NAME,
  MAX_CHARS,
  MAX_OUTPUT,
  styleNames,
  type Delivery,
  type Destination,
  type Rewrite,
  selectedTerms,
  type Match,
  type Pack,
  type Profile,
  type Settings,
  type Project,
} from '../core/schema'
import { forInsertion, issueLabel } from '../core/recording'
import { termForms } from '../core/match'
import { Modal, PackChoices, PackIcon, ProfilePicker } from './common'
import { PackArt, SoundArt } from './art'
import type { Connection } from '../core/providers'
import { Where } from './Providers'
import { ProjectPicker } from './Preferences'
import type { StudioState } from './useStudio'

type Props = {
  filing?: Project
  editing: boolean
  saveFailed: boolean
  connections: Connection[]
  studio: StudioState
  settings: Settings
  profile: Profile
  packs: Pack[]
  choose: (id: string) => void
  changeProfile: (patch: Partial<Profile>) => void
  editProfile: () => void
  manageProviders: () => void
  onExample: (s: string) => void
  setProject: (id: string) => void
  setMicrophone: (id: string | undefined) => void
  accept: (output: Rewrite) => Promise<void>
  setEditing: (yes: boolean) => void
}
const demos = [
  {
    id: 'reliability',
    title: 'Backend reliability',
    text: 'If the order times out and we retry, make sure we never charge the customer twice.',
  },
  {
    id: 'interaction',
    title: 'Interaction design',
    text: 'Show only the basic settings at first. Let people open the advanced options when they need them.',
  },
  {
    id: 'game',
    title: 'Game feel',
    text: 'Let the player jump for a split second after running off a ledge. Keep the jump height the same.',
  },
]
const mac = window.gloss.platform === 'darwin'
const mod = mac ? '⌘' : 'Ctrl'
const time = (v: number) => Math.floor(v / 60) + ':' + String(v % 60).padStart(2, '0')

function Highlights({ text, terms, select }: { text: string; terms: Match[]; select: (t: Match) => void }) {
  const pieces = []
  let cursor = 0
  const spans = terms
    .map((t) => ({ t, m: termForms(t).exec(text) }))
    .filter((x) => x.m)
    .sort((a, b) => a.m!.index - b.m!.index)
  for (const { m, t } of spans) {
    if (!m || m.index < cursor) continue
    pieces.push(text.slice(cursor, m.index))
    pieces.push(
      <button key={m.index} className="highlight" title={t.definition} onClick={() => select(t)}>
        {m[0]}
      </button>
    )
    cursor = m.index + m[0].length
  }
  return (
    <>
      {pieces}
      {text.slice(cursor)}
    </>
  )
}
const deliveryMessages: Record<Delivery, string> = {
  inserted: 'Inserted in the original app.',
  copied: 'Copied to clipboard.',
  access:
    'Copied. Allow Gloss in System Settings → Privacy & Security → Accessibility for automatic insertion.',
  noField: 'Copied. Focus the field you want and press ⌘V.',
  unconfirmed: 'Gloss couldn’t confirm the edit. Check the field before copying and pasting manually.',
  copyFailed: 'Clipboard unavailable. Try Copy again.',
}

const notes = {
  raw: 'Raw dictation passes your words through unchanged.',
  literal: 'Literal text kept as written.',
  guarded: 'The rewrite could have changed your meaning. Your original is shown instead.',
  unavailable:
    'The model couldn’t finish. Your original is here. Check the model in Voice profiles or try again.',
  unchanged: 'Your prompt already reads clearly.',
  refined: '',
}

function Result({
  filing,
  studio,
  packs,
  editProfile,
  accept,
  setEditing: reportEditing,
}: Pick<Props, 'filing' | 'studio' | 'packs' | 'editProfile' | 'accept' | 'setEditing'>) {
  const result = studio.result!
  const transfer = studio.resultProfile ? forInsertion(result, studio.resultProfile) : result.text
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    reportEditing(editing)
    return () => reportEditing(false)
  }, [editing, reportEditing])
  const [draft, setDraft] = useState(result.text)
  const [inspect, setInspect] = useState<Match>()
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    try {
      await window.gloss.copy(transfer)
      setCopied(true)
      setFailed(false)
      void accept(result)
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setFailed(true)
    }
  }
  const destination = studio.destination
  const [handoff, setHandoff] = useState('')
  const [returning, setReturning] = useState(false)
  const deliver = async () => {
    if (!destination?.token || returning) return
    setReturning(true)
    try {
      const state = await window.gloss.returnDraft(destination.token, transfer, !!destination.canInsert)
      studio.release()
      if (state === 'inserted' || state === 'copied' || state === 'noField') void accept(result)
      setHandoff(
        state === 'copied' ? 'Copied. Paste into ' + destination.name + ' with ⌘V.' : deliveryMessages[state]
      )
    } catch {
      setHandoff('Couldn’t return to that app. Copy the text and paste it manually.')
    } finally {
      setReturning(false)
    }
  }
  const fix = () => {
    studio.setResult({
      ...result,
      delivery: undefined,
      text: draft,
      used: result.used.filter((t) => termForms(t).test(draft)),
      reason: 'refined',
    })
    setEditing(false)
    setCopied(false)
  }
  const kept = ['guarded', 'unavailable'].includes(result.reason)
  const style = result.route?.style
  const isPersonal = style === 'message' || style === 'social'
  const label =
    style === 'message'
      ? 'Message'
      : style === 'social'
        ? 'Social post'
        : style === 'polish'
          ? 'Edited text'
          : 'Refined prompt'
  return (
    <section className="result-panel" aria-label="Prompt result">
      <header className="row between">
        <h2>{kept ? 'Original kept' : result.reason === 'raw' ? 'Transcript' : label}</h2>
        <div className="row gap-8">
          {editing ? (
            <>
              <button
                className="ghost"
                onClick={() => {
                  setDraft(result.text)
                  setEditing(false)
                }}
              >
                Cancel
              </button>
              <button className="primary" disabled={!draft.trim()} onClick={fix}>
                <Check size={16} />
                Done
              </button>
            </>
          ) : (
            <>
              <button
                className="icon-btn"
                title="Edit prompt"
                aria-label="Edit prompt"
                onClick={() => setEditing(true)}
              >
                <Pencil size={16} />
              </button>
              {destination?.token && (
                <button
                  className="primary handoff"
                  disabled={returning}
                  onClick={() => void deliver()}
                  title={
                    destination.canInsert
                      ? 'Insert in the original field if it is still available. Otherwise copy the draft.'
                      : 'Copy and return to ' + destination.name + '. Press ⌘ V there to paste.'
                  }
                >
                  <CornerUpLeft size={15} />
                  <span>{destination.canInsert ? 'Insert in ' + destination.name : 'Copy & return'}</span>
                </button>
              )}
              <button className={destination?.token ? 'secondary' : 'primary copy'} onClick={copy}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
                {copied
                  ? 'Copied'
                  : destination?.token || isPersonal || result.reason === 'raw'
                    ? 'Copy'
                    : 'Copy prompt'}
              </button>
            </>
          )}
        </div>
      </header>
      {editing ? (
        <textarea
          autoFocus
          className="result-editor"
          aria-label="Edit refined prompt"
          value={draft}
          maxLength={MAX_OUTPUT}
          onChange={(e) => setDraft(e.target.value)}
        />
      ) : (
        <div className="output" aria-live="polite">
          {result.sections ? (
            result.text.split('\n').map((line, i) => {
              if (line.startsWith('## ')) return <h3 key={i}>{line.slice(3)}</h3>
              if (!line) return null
              const bullet = line.startsWith('- ')
              return (
                <p key={i} className={bullet ? 'bullet' : ''}>
                  <Highlights text={bullet ? line.slice(2) : line} terms={result.used} select={setInspect} />
                </p>
              )
            })
          ) : (
            <Highlights text={result.text} terms={result.used} select={setInspect} />
          )}
        </div>
      )}
      {filing && (
        <p className="hint filing">
          Copying{destination?.canInsert ? ' or inserting' : ''} saves{' '}
          {[
            filing.remember ? 'an excerpt in ' + filing.name + ' memory' : '',
            filing.wiki ? 'the full draft in your wiki inbox' : '',
          ]
            .filter(Boolean)
            .join(' and ')}
          .
        </p>
      )}
      {handoff && (
        <p className="hint" role="status">
          {handoff}
        </p>
      )}
      {failed && (
        <p role="alert" className="error">
          Couldn’t copy. Select the text to copy it manually.
        </p>
      )}
      {!!result.retained && (
        <p className="hint">
          {result.retained} {result.retained === 1 ? 'passage kept' : 'passages kept'} in your original words.
        </p>
      )}
      {!!result.route?.evidence?.length && (
        <details className="recall">
          <summary>Project excerpts considered</summary>
          {result.route.evidence.map((title, i) => (
            <p key={i}>{title}</p>
          ))}
        </details>
      )}
      <div className="result-foot">
        <div>
          {(result.reason === 'guarded' &&
            result.guardDetail &&
            issueLabel(result.reason, result.guardDetail) + '. Review your original before trying again.') ||
            result.problem ||
            (result.delivery && deliveryMessages[result.delivery]) ||
            (result.reviewProject && 'Check details from project notes before copying.') ||
            (result.reviewSelection && 'Check details from the screen before copying.') ||
            notes[result.reason] ||
            (!result.used.length ? 'No new terms added.' : null)}
          {result.reason === 'unavailable' && (
            <button className="link" onClick={editProfile}>
              Choose model
            </button>
          )}
          {result.used.length > 0 && (
            <div className="term-links">
              <span>{result.used.length === 1 ? 'Term used' : 'Terms used'}</span>
              {result.used.map((t) => (
                <button key={t.term} className="term-link" onClick={() => setInspect(t)}>
                  <PackIcon id={t.packId} size={15} />
                  {t.term}
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </div>
          )}
        </div>
        <span className="engine-name">
          {[result.route?.projectName, style && styleNames[style], result.engine].filter(Boolean).join(' · ')}
        </span>
      </div>
      {inspect && (
        <Modal title={inspect.term} onClose={() => setInspect(undefined)}>
          <div className="category">
            <PackIcon id={inspect.packId} />
            {packs.find((p) => p.id === inspect.packId)?.name}
          </div>
          <p className="meaning">{inspect.definition}</p>
          <h3>From your transcript</h3>
          <blockquote>{inspect.evidence}</blockquote>
        </Modal>
      )}
    </section>
  )
}

function Microphones({
  device,
  choose,
  disabled,
}: {
  device?: string
  choose: Props['setMicrophone']
  disabled: boolean
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const media = navigator.mediaDevices
    if (!media?.enumerateDevices) return
    let live = true
    const refresh = async () => {
      const devices = await media.enumerateDevices().catch(() => [])
      if (live)
        setDevices(devices.filter((d) => d.kind === 'audioinput' && !!d.deviceId && d.deviceId !== 'default'))
    }
    void refresh()
    media.addEventListener('devicechange', refresh)
    return () => {
      live = false
      media.removeEventListener('devicechange', refresh)
    }
  }, [])
  return (
    <label className="input-device">
      <select
        aria-label="Microphone"
        value={device ?? ''}
        disabled={disabled}
        onChange={(e) => choose(e.target.value || undefined)}
      >
        <option value="">System microphone</option>
        {device && !devices.some((d) => d.deviceId === device) && (
          <option value={device}>Input unavailable</option>
        )}
        {devices.map((d, i) => (
          <option value={d.deviceId} key={d.deviceId}>
            {d.label || 'Microphone ' + (i + 1)}
          </option>
        ))}
      </select>
      <ChevronDown size={13} />
    </label>
  )
}
export function Studio({
  filing,
  editing,
  saveFailed,
  connections,
  studio: s,
  settings,
  profile,
  packs,
  choose,
  changeProfile,
  editProfile,
  manageProviders,
  onExample,
  setProject,
  setMicrophone,
  accept,
  setEditing,
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const capture = useRef<HTMLElement>(null)
  const pressedMic = useRef(false)
  // Both mic buttons share this section. It stays mounted when the compact
  // composer expands, including if the pointer moves away during a hold.
  const micControls = {
    onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
      if (!event.isPrimary || event.button !== 0) return
      pressedMic.current = !s.busy
      if (s.busy) return
      capture.current?.setPointerCapture(event.pointerId)
      s.press(event.pointerId, event.timeStamp)
    },
    onClick(event: React.MouseEvent<HTMLButtonElement>) {
      if (!event.detail || !pressedMic.current) void s.record()
      pressedMic.current = false
    },
  }
  const [config, setConfig] = useState(false)
  const [previous, setPrevious] = useState<{ text: string; result?: Rewrite; origin?: Destination }>()
  const active = selectedTerms(profile, packs).length
  const hasText = !!s.text.trim()
  useEffect(() => {
    if (hasText) setPrevious(undefined)
  }, [hasText])
  const [short, setShort] = useState(!!s.result || s.phase === 'refining')
  useEffect(() => {
    if (s.result || s.phase === 'refining') setShort(true)
    else if (!s.text) setShort(false)
  }, [s.text, s.phase, s.result])
  useEffect(() => {
    if (s.isRecording && field.current) field.current.scrollTop = field.current.scrollHeight
  }, [s.liveText, s.isRecording])
  const compact = short && hasText && !s.isRecording
  const raw = profile.style === 'verbatim'
  const showResult = s.result && (!s.busy || editing)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (editing || saveFailed || document.querySelector('dialog[open],.result-editor')) return
      if (e.key === 'Escape' && s.busy) s.cancel()
      if (!(mac ? e.metaKey : e.ctrlKey)) return
      if (e.key.toLowerCase() === 'r') {
        e.preventDefault()
        if (e.repeat) return
        if (s.isRecording) void s.record()
        else s.press('keyboard', e.timeStamp)
      }
      if (e.key === 'Enter' && !e.repeat && hasText && !s.busy) {
        e.preventDefault()
        void s.run()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <div className="page studio">
      <header className="page-head" inert={editing}>
        <h1>Prompt studio</h1>
        <div className="row gap-8">
          <ProfilePicker
            settings={s.busy ? { ...settings, active: profile.id } : settings}
            choose={choose}
            disabled={s.busy}
          />
          <button
            disabled={s.busy}
            className="icon-btn framed"
            onClick={editProfile}
            aria-label="Edit active voice profile"
            title="Edit active voice profile"
          >
            <SlidersHorizontal size={16} />
          </button>
        </div>
      </header>
      <Where profile={profile} connections={connections} />
      {!raw && typeof profile.model === 'string' && (
        <div className="writer-route" inert={editing || s.busy}>
          <span title={profile.model === BUNDLED ? BUNDLED_NAME : profile.model}>
            {profile.model === BUNDLED ? BUNDLED_NAME : profile.model} · Local writing
          </span>
          <button
            className="link"
            onClick={
              connections.some((p) => p.ready && p.models.some((m) => m.purpose === 'rewrite'))
                ? editProfile
                : manageProviders
            }
          >
            Use an API
          </button>
        </div>
      )}
      <section
        className={'capture' + (compact ? ' compact' : '') + (s.isRecording ? ' recording' : '')}
        ref={capture}
        aria-label="Dictation"
        inert={editing || saveFailed}
      >
        {(!compact || s.isRecording) && (
          <div className="audio-stage">
            <div className="sound">
              <SoundArt />
              <div
                className="mic-ring"
                style={{ transform: `scale(${1 + (s.isRecording ? s.level * 0.3 : 0)})` }}
              />
              <button
                aria-label={s.isRecording ? 'Stop recording' : 'Start recording'}
                title={s.isRecording ? 'Stop recording' : 'Click to start or hold to talk'}
                disabled={s.busy && !s.isRecording && s.phase !== 'asking'}
                className="mic"
                {...micControls}
              >
                {s.isRecording ? (
                  <Square size={23} fill="currentColor" strokeWidth={1.4} />
                ) : (
                  <Mic size={30} strokeWidth={1.8} />
                )}
              </button>
            </div>
            <div className="mic-caption">
              {s.isRecording ? (
                <>
                  <span className={'record-dot' + (s.paused ? ' paused' : '')} />
                  {s.paused ? 'Paused' : 'Recording'} · {time(s.seconds)}
                  <button className="link row" onClick={() => void s.pause()}>
                    {s.paused ? <Play size={14} /> : <Pause size={14} />}
                    {s.paused ? 'Resume' : 'Pause'}
                  </button>
                  <button className="link" onClick={s.cancel}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <Microphones device={settings.microphone} choose={setMicrophone} disabled={s.busy} />
                  <span>Tap or hold to talk</span>
                  <kbd>{mod} R</kbd>
                </>
              )}
            </div>
          </div>
        )}
        <div className="writing">
          {compact && !s.isRecording && (
            <header className="row between">
              <h3>Your transcript</h3>
              <button
                className="ghost small"
                disabled={s.busy}
                onClick={() => {
                  const origin = s.destination && {
                    name: s.destination.name,
                    bundleId: s.destination.bundleId,
                    withoutProject: s.destination.withoutProject,
                  }
                  setPrevious({ text: s.text, result: s.result, origin })
                  s.change('', null)
                  requestAnimationFrame(() => field.current?.focus())
                }}
              >
                <Plus size={15} />
                New prompt
              </button>
            </header>
          )}
          <textarea
            ref={field}
            className="source"
            aria-label="Your transcript"
            value={s.liveText}
            placeholder={
              s.isRecording
                ? s.caption === 'Listening'
                  ? 'Listening for speech…'
                  : s.caption === 'Paused'
                    ? 'Recording paused.'
                    : s.caption + '. Your transcript will be ready after you stop.'
                : 'Type or paste a rough prompt here…'
            }
            disabled={s.busy}
            maxLength={MAX_CHARS}
            onChange={(e) => s.change(e.target.value)}
          />
          <div className="compose-actions row between">
            <div className="row gap-8">
              {compact && !s.isRecording && (
                <button
                  className="icon-btn"
                  title={'Add recording · Click or hold to talk  ' + mod + ' R'}
                  aria-label="Add recording"
                  disabled={s.busy}
                  {...micControls}
                >
                  <Mic size={17} />
                </button>
              )}
              <button
                className="ghost audio-file"
                disabled={s.busy}
                onClick={() => input.current?.click()}
                title="Import audio"
                aria-label="Import audio"
              >
                <FileAudio size={17} />
                <span>Import audio</span>
              </button>
              <input
                ref={input}
                type="file"
                hidden
                accept="audio/*,.wav,.webm,.m4a,.mp3,.flac"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void s.transcribe(file)
                }}
              />
              <span className="divider" />
              <button
                className="ghost vocab"
                disabled={s.busy || raw}
                onClick={() => setConfig(true)}
                title={active + ' available terms'}
              >
                <BookOpen size={16} />
                {raw ? 'Verbatim' : active ? `${active} terms` : 'Vocabulary off'}
                {!raw && <ChevronDown size={14} />}
              </button>
            </div>
            {!s.busy && (
              <button
                className={showResult ? 'secondary' : 'primary'}
                disabled={!hasText}
                onClick={() => void s.run()}
              >
                {showResult ? (
                  <>
                    <RotateCcw size={15} />
                    {raw ? 'Restore' : 'Refine again'}
                  </>
                ) : (
                  <>
                    {raw ? 'Keep original' : 'Refine prompt'}
                    <ArrowRight size={16} />
                  </>
                )}
              </button>
            )}
            {s.busy && !s.isRecording && s.phase !== 'saving' && (
              <button className="ghost" onClick={s.cancel}>
                <X size={15} />
                Cancel
              </button>
            )}
          </div>
        </div>
      </section>
      {(s.destination || ['auto', 'prompt'].includes(profile.style)) && (
        <div className="scope row between" inert={editing}>
          <span>{s.destination?.name ? 'From ' + s.destination.name : ''}</span>
          {['auto', 'prompt'].includes(profile.style) && (
            <ProjectPicker
              settings={s.destination?.withoutProject ? { ...settings, project: 'none' } : settings}
              select={setProject}
              disabled={s.busy}
            />
          )}
        </div>
      )}
      {s.error && (
        <p role="alert" className="error">
          {s.error}
        </p>
      )}
      {s.busy && !s.isRecording && (
        <div role="status" className="progress">
          <LoaderCircle className="spin" size={18} />
          {s.progress}
        </div>
      )}
      {s.historyWarning && showResult && (
        <p className="hint" role="status">
          {s.historyWarning}
        </p>
      )}
      {showResult && (
        <Result
          filing={filing}
          studio={s}
          packs={packs}
          editProfile={editProfile}
          accept={accept}
          setEditing={setEditing}
        />
      )}
      {previous && !s.busy && !hasText && !s.result && (
        <div className="row gap-8 undo-draft" role="status">
          <span>New prompt started.</span>
          <button
            className="link"
            onClick={() => {
              s.change(previous.text, previous.origin ?? null)
              s.setResult(previous.result)
              setPrevious(undefined)
            }}
          >
            Undo
          </button>
        </div>
      )}
      {!s.busy && !hasText && !s.result && (
        <section className="examples" inert={saveFailed}>
          <h2>Try an example</h2>
          <div className="examples-grid">
            {demos.map((d) => (
              <button key={d.id} className={'example ink-' + d.id} onClick={() => onExample(d.text)}>
                <div className="row between">
                  <PackArt pack={d.id} />
                  <ArrowUpRight size={16} />
                </div>
                <h3>{d.title}</h3>
                <p>{d.text}</p>
              </button>
            ))}
          </div>
        </section>
      )}
      {config && (
        <Modal title={profile.name} onClose={() => setConfig(false)} roomy>
          <PackChoices packs={packs} profile={profile} change={changeProfile} />
          <footer className="actions">
            <button className="primary" onClick={() => setConfig(false)}>
              Done
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
