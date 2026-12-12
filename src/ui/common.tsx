import { useEffect, useId, useRef, type ReactNode } from 'react'
import {
  X,
  Boxes,
  ShieldCheck,
  CodeXml,
  PanelsTopLeft,
  Type,
  Gamepad2,
  Gauge,
  MousePointer2,
  BookOpen,
  ChevronDown,
  Check,
  AudioLines,
} from 'lucide-react'
import { type Profile, type Settings, type Pack } from '../core/schema'

export type Save = (s: Settings, wikiToken?: string) => Promise<boolean>
export type Notice = (message: string) => void

const icons: Record<string, typeof Boxes> = {
  architecture: Boxes,
  reliability: ShieldCheck,
  verification: CodeXml,
  interaction: PanelsTopLeft,
  visual: Type,
  game: Gamepad2,
  performance: Gauge,
  product: MousePointer2,
}
export function PackIcon({ id, size = 17 }: { id: string; size?: number }) {
  const Icon = icons[id] ?? BookOpen
  return <Icon className={'pack-icon ink-' + id} size={size} aria-hidden />
}
export function Mark() {
  return (
    <svg className="wordmark" width="33" height="32" viewBox="0 0 36 34" fill="none" aria-hidden>
      <g stroke="currentColor" strokeWidth="3.5" strokeLinecap="round">
        <path d="M3 15v6M9 9v16M15 4v26M21 8v18M27 5v17M33 12v5" />
      </g>
    </svg>
  )
}
export function Modal({
  title,
  children,
  onClose,
  roomy = false,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  roomy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId()
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={roomy ? 'roomy' : ''}
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
            onClose()
        }
      }}
    >
      <div className="dialog-content">
        <header className="dialog-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Toggle({
  on,
  label,
  onChange,
  disabled = false,
}: {
  on: boolean
  label: string
  onChange: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      className="toggle"
      aria-label={label}
      aria-checked={on}
      onClick={onChange}
      disabled={disabled}
    >
      <span />
    </button>
  )
}
export function ProfilePicker({
  settings,
  choose,
  disabled,
}: {
  settings: Settings
  choose: (id: string) => void
  disabled?: boolean
}) {
  return (
    <label className="profile-picker">
      <AudioLines size={17} />
      <select
        value={settings.active}
        aria-label="Active voice profile"
        disabled={disabled}
        onChange={(e) => choose(e.target.value)}
      >
        {settings.profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <ChevronDown size={15} />
    </label>
  )
}

export function PackChoices({
  packs,
  profile,
  change,
}: {
  packs: Pack[]
  profile: Profile
  change: (patch: Partial<Profile>) => void
}) {
  const enabled = profile.vocabulary
  return (
    <section className="choices">
      <div className="toggle-row">
        <div>
          <h3>Use vocabulary</h3>
          <p>Introduce a term only when it fits what you said.</p>
        </div>
        <Toggle label="Use vocabulary" on={enabled} onChange={() => change({ vocabulary: !enabled })} />
      </div>
      {enabled && (
        <>
          <div className="choices-head">
            <span>Domain packs</span>
            <button
              type="button"
              className="link"
              onClick={() =>
                change({ packIds: profile.packIds.length === packs.length ? [] : packs.map((p) => p.id) })
              }
            >
              {profile.packIds.length === packs.length ? 'Clear all' : 'Select all'}
            </button>
          </div>
          <div className="pack-choices">
            {packs.map((p) => {
              const on = profile.packIds.includes(p.id)
              return (
                <button
                  type="button"
                  className="pack-choice"
                  role="checkbox"
                  aria-checked={on}
                  key={p.id}
                  onClick={() =>
                    change({
                      packIds: on ? profile.packIds.filter((v) => v !== p.id) : [...profile.packIds, p.id],
                    })
                  }
                >
                  <PackIcon id={p.id} />
                  <span>{p.name}</span>
                  <span className="checkbox">{on && <Check size={13} strokeWidth={3} />}</span>
                </button>
              )
            })}
          </div>
          {!profile.packIds.length && (
            <p className="hint">No packs selected. Prompts will use your own words.</p>
          )}
        </>
      )}
    </section>
  )
}
