import { useEffect, useState } from 'react'
import { FolderOpen, BookOpen, X } from 'lucide-react'
import type { AdaptationAction, AdaptationView } from '../core/adaptation'
import type { Profile, GuardDetail } from '../core/schema'
import { BUNDLED } from '../core/schema'
import { instructions } from '../core/research'
import { issueLabel } from '../core/recording'
import { Toggle } from './common'

export function Adaptation({
  revision,
  profile,
  automatic,
}: {
  revision: string
  profile: Profile
  automatic: boolean
}) {
  const [view, setView] = useState<AdaptationView>()
  const [waiting, setWaiting] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let stale = false
    let timer: number
    const update = async () => {
      try {
        const data = await window.gloss.adapt({ type: 'view' }, revision)
        if (!stale) {
          setView(data)
          timer = window.setTimeout(update, data.busy ? 1300 : 12000)
        }
      } catch {
        if (!stale) setProblem('Couldn’t load learning settings. Reopen Projects & memory to try again.')
      }
    }
    if (!waiting) void update()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [revision, waiting])
  async function change(action: AdaptationAction) {
    setWaiting(true)
    setProblem('')
    try {
      setView(await window.gloss.adapt(action, revision, view?.version))
    } catch {
      setProblem('Couldn’t make that change. Check the selected folder and secure storage, then try again.')
    } finally {
      setWaiting(false)
    }
  }
  if (!view)
    return problem ? (
      <p role="alert" className="error">
        {problem}
      </p>
    ) : null
  const external = profile.model !== BUNDLED
  const allowed =
    ['auto', 'prompt'].includes(profile.style) && (typeof profile.model === 'string' || profile.shareProject)
  const last = view.lastMatch
  const busy = waiting || view.busy
  return (
    <>
      <section className="surface pane learning">
        <h2>Find project notes</h2>
        <p className="profile-notes">
          Select a parent folder or a wiki with a projects folder. Name one project in an agent prompt and
          Gloss can read its latest Markdown and recall related dictations. Gloss only reads these notes.
        </p>
        <div className="row gap-8 learning-actions">
          <button
            className="secondary"
            disabled={busy || view.roots.length >= 4}
            onClick={() => void change({ type: 'choose', kind: 'projects' })}
          >
            <FolderOpen size={15} />
            Projects folder
          </button>
          <button
            className="secondary"
            disabled={busy || view.roots.length >= 4}
            onClick={() => void change({ type: 'choose', kind: 'wiki' })}
          >
            <BookOpen size={15} />
            Wiki folder
          </button>
        </div>
        {view.roots.map((root) => (
          <div key={root.id} className="row between project-status">
            <span>
              {root.kind === 'projects' ? 'Projects' : 'Wiki'} · {root.path}
            </span>
            <button
              className="icon-btn"
              aria-label={'Disconnect ' + root.path}
              disabled={busy}
              onClick={() => void change({ type: 'remove', id: root.id })}
            >
              <X size={15} />
            </button>
          </div>
        ))}
        {!!view.roots.length && (
          <>
            {!automatic && (
              <p className="profile-notes">Choose Auto-detect project above to use these folders.</p>
            )}
            {external && (
              <div className="row between project-status">
                <span>
                  {allowed
                    ? 'Share matching notes and earlier dictation excerpts with ' +
                      profile.name +
                      ' · ' +
                      (typeof profile.model === 'string' ? profile.model : profile.model.id)
                    : 'Enable project sharing for an agent profile to use these folders with its writer.'}
                </span>
                <Toggle
                  on={view.shared}
                  disabled={busy || !allowed}
                  label="Share discovered context"
                  onChange={() => void change({ type: 'share', enabled: !view.shared })}
                />
              </div>
            )}
            <p className="profile-notes">
              Only connect trusted folders. Changing folders resets sharing. Forget an entry in Dictations to
              remove it from recall.
            </p>
            {last && (
              <p className="profile-notes">
                Last match · {last.name} ·{' '}
                {last.withheld ? 'Notes withheld' : last.paths.join(' · ') || 'No matching notes'}
              </p>
            )}
          </>
        )}
      </section>
      <section className="surface pane learning">
        <div className="row between">
          <h2>Improve agent prompts</h2>
          <Toggle
            label="Improve agent prompts"
            disabled={waiting}
            on={view.learning}
            onChange={() => void change({ type: 'learn', enabled: !view.learning })}
          />
        </div>
        <p className="profile-notes">
          Improve API writing profiles with local tests on new agent dictations and sample prompts. Gloss
          checks changes while idle using the bundled model. Experiments use no API credits.
        </p>
        {(view.learning || view.rounds.length > 0) && (
          <>
            <div className="row between project-status">
              <span role="status">
                {view.busy
                  ? 'Testing on this device…'
                  : view.learning
                    ? view.samples + (view.samples === 1 ? ' eligible dictation' : ' eligible dictations')
                    : 'Learning off · Default instructions'}
              </span>
              <div className="row gap-8">
                {view.undo && (
                  <button className="link" disabled={busy} onClick={() => void change({ type: 'undo' })}>
                    Undo & pause
                  </button>
                )}
                {view.learning && (
                  <button className="secondary" disabled={busy} onClick={() => void change({ type: 'run' })}>
                    Run check
                  </button>
                )}
              </div>
            </div>
            <details className="recall">
              <summary>Experiment history · {view.rounds.length}</summary>
              {view.learning && view.active.map((h) => <p key={h}>Active instruction · {instructions[h]}</p>)}
              {Object.entries(view.guarded).map(([detail, count]) => (
                <p key={detail}>
                  {issueLabel('guarded', detail as GuardDetail)} · {count}
                </p>
              ))}
              {!view.rounds.length && (
                <p>
                  Checks start after a flagged prompt or three eligible dictations, at most once every six
                  hours. You can also run a check with sample prompts.
                </p>
              )}
              {view.rounds.map((r) => (
                <p key={r.at}>
                  {new Date(r.at).toLocaleString()} · {r.candidate.join(' + ')} ·{' '}
                  {r.promoted ? 'Applied' : 'Kept previous'}
                  <br />
                  {r.samples} personal examples · Practice {r.before} → {r.after} · Validation{' '}
                  {r.validationBefore} → {r.validationAfter} · {r.regressions} regressions
                </p>
              ))}
            </details>
          </>
        )}
        {(problem || view.warning) && (
          <p className="error" role="alert">
            {problem || view.warning}
          </p>
        )}
      </section>
    </>
  )
}
