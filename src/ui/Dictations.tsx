import { useEffect, useState } from 'react'
import { Copy, History, Trash2 } from 'lucide-react'
import { issueLabel } from '../core/recording'
import {
  HISTORY_PAGE_SIZE,
  originalInput,
  type Dictation,
  type HistoryAction,
  type Recent,
} from '../core/history'
import { Modal, Toggle, type Notice } from './common'
import type { Recovery } from './useStudio'
import './dictations.css'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export function Dictations({
  notify,
  busy,
  recoveries,
  dismiss,
  openOriginal,
}: {
  notify: Notice
  busy: boolean
  recoveries: Recovery[]
  dismiss: (id: string) => void
  openOriginal: (text: string, app?: string) => void
}) {
  const [recent, setRecent] = useState<Recent>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [detail, setDetail] = useState<Dictation>()
  const [confirm, setConfirm] = useState<HistoryAction>()
  const update = async (action: HistoryAction) => {
    setPending(true)
    setError('')
    try {
      const view = await window.gloss.history(action)
      if (action.type !== 'list') setConfirm(undefined)
      if (action.type === 'forget' || action.type === 'clear') setDetail(undefined)
      if (action.type === 'forget' && recent?.offset && view.total > HISTORY_PAGE_SIZE) {
        const lastPage = Math.floor((view.total - 1) / HISTORY_PAGE_SIZE) * HISTORY_PAGE_SIZE
        try {
          setRecent(await window.gloss.history({ type: 'list', offset: Math.min(recent.offset, lastPage) }))
          return
        } catch {
          setError('Dictation removed. Couldn’t reload that page. Showing the latest dictations.')
        }
      }
      setRecent(view)
    } catch {
      setError(
        action.type === 'persist' && action.enabled
          ? 'Couldn’t enable encrypted storage. Check your operating system’s key store.'
          : 'Couldn’t update dictation history. Try again.'
      )
    } finally {
      setPending(false)
    }
  }
  useEffect(() => {
    if (!busy) void update({ type: 'list' })
  }, [busy])
  const items = recent?.items ?? []
  const { total = 0, offset = 0 } = recent ?? {}
  const { words, wpm } = recent?.stats ?? { words: 0, wpm: 0 }
  const copy = async (text: string) => {
    try {
      await window.gloss.copy(text)
      notify('Copied to clipboard.')
    } catch {
      notify('Couldn’t copy. Open the dictation to select the text.')
    }
  }
  const persistent = !!recent?.persistent
  const removal = confirm?.type === 'clear' || confirm?.type === 'forget'
  return (
    <div className="page dictations">
      <header className="page-head">
        <h1>Dictations</h1>
        <button
          className="secondary"
          disabled={!total || pending}
          onClick={() => setConfirm({ type: 'clear' })}
        >
          Clear history
        </button>
      </header>
      {recoveries.map((take) => (
        <section key={take.id} className="surface pane recovery">
          <h3>Recovered transcript · {take.name}</h3>
          <p className="hint">
            Review the words before refining. This transcript stays in memory until you dismiss it or quit
            Gloss.
          </p>
          <details>
            <summary>Review transcript</summary>
            <textarea readOnly aria-label="Recovered transcript" value={take.text} />
          </details>
          <div className="row gap-8">
            <button className="secondary" disabled={busy} onClick={() => openOriginal(take.text, take.app)}>
              Open in Studio
            </button>
            <button className="secondary" onClick={() => void copy(take.text)}>
              Copy transcript
            </button>
            <button className="ghost" onClick={() => dismiss(take.id)}>
              Dismiss
            </button>
          </div>
        </section>
      ))}
      <div className="surface pane">
        <div className="row between dictation-summary">
          <span>
            <strong>{total.toLocaleString()}</strong> {total === 1 ? 'dictation' : 'dictations'}
          </span>
          <span>
            <strong>{words.toLocaleString()}</strong> words
          </span>
          <span>
            <strong>{wpm || '–'}</strong> words per minute
          </span>
        </div>
        <div className="toggle-row">
          <div>
            <h3>Keep history on this device</h3>
            <p>
              {persistent
                ? 'Gloss keeps encrypted transcripts and drafts until you remove them. There’s no history limit.'
                : 'History clears when you quit Gloss.'}{' '}
              Audio is never saved.
            </p>
          </div>
          <Toggle
            label="Keep history on this device"
            disabled={!recent || pending || !!recent.warning}
            on={persistent}
            onChange={() => setConfirm({ type: 'persist', enabled: !persistent })}
          />
        </div>
      </div>
      {recent?.warning && (
        <p role="status" className="hint">
          {recent.warning}
        </p>
      )}
      {error && !confirm && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!items.length && !recoveries.length && recent && (
        <div className="history-empty">
          <History size={26} />
          <h2>No dictations yet</h2>
          <p>Record in Prompt studio or use the global shortcut. Finished dictations appear here.</p>
        </div>
      )}
      {total > HISTORY_PAGE_SIZE && (
        <nav className="row between history-pages" aria-label="Dictation history">
          <button
            className="secondary"
            disabled={pending || offset === 0}
            onClick={() => void update({ type: 'list', offset: Math.max(0, offset - HISTORY_PAGE_SIZE) })}
          >
            Newer
          </button>
          <span role="status">
            {(offset + 1).toLocaleString()}–{(offset + items.length).toLocaleString()} of{' '}
            {total.toLocaleString()}
          </span>
          <button
            className="secondary"
            disabled={pending || offset + items.length >= total}
            onClick={() => void update({ type: 'list', offset: offset + HISTORY_PAGE_SIZE })}
          >
            Older
          </button>
        </nav>
      )}
      {items.map((entry) => (
        <div className="history-row" key={entry.id}>
          <button className="history-text" onClick={() => setDetail(entry)}>
            <span>{entry.draft}</span>
            <small>
              {[
                entry.issue && issueLabel(entry.issue, entry.guardDetail),
                entry.profile,
                entry.app,
                when.format(entry.created),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </button>
          <button
            className="icon-btn"
            aria-label="Copy dictation"
            title="Copy dictation"
            onClick={() => void copy(entry.draft)}
          >
            <Copy size={16} />
          </button>
          <button
            className="icon-btn"
            aria-label="Forget dictation"
            title="Forget dictation"
            disabled={pending}
            onClick={() => setConfirm({ type: 'forget', id: entry.id })}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {detail && (
        <Modal title={detail.profile} onClose={() => setDetail(undefined)} roomy>
          <p className="hint">
            {when.format(detail.created)} · {Math.round(detail.seconds)} seconds
          </p>
          <div className="history-detail">
            {detail.issue && (
              <p role="status" className="hint">
                {issueLabel(detail.issue, detail.guardDetail)}. Open the original in Studio to review it and
                try again.
              </p>
            )}
            <h3>{detail.issue ? 'Original input' : 'Draft'}</h3>
            <p>{detail.draft}</p>
            {detail.draft !== detail.transcript && (
              <>
                <h3>{detail.issue ? 'Recorded portion' : 'Original dictation'}</h3>
                <p>{detail.transcript}</p>
              </>
            )}
          </div>
          <footer className="actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                setDetail(undefined)
                openOriginal(originalInput(detail), detail.app)
              }}
            >
              Open in Studio
            </button>
            {detail.draft !== detail.transcript && (
              <button className="secondary" onClick={() => void copy(detail.transcript)}>
                {detail.issue ? 'Copy recording text' : 'Copy original'}
              </button>
            )}
            <button className="primary" onClick={() => void copy(detail.draft)}>
              {detail.issue ? 'Copy original' : 'Copy draft'}
            </button>
          </footer>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={
            removal
              ? confirm.type === 'clear'
                ? 'Clear dictation history?'
                : 'Forget this dictation?'
              : persistent
                ? 'Stop keeping history?'
                : 'Keep dictations on this device?'
          }
          onClose={() => {
            if (!pending) setConfirm(undefined)
          }}
        >
          <p>
            {removal
              ? confirm.type === 'clear'
                ? 'This removes all dictations on every page. Project memories and wiki files stay as they are.'
                : 'Gloss will remove only this dictation. Project memories and wiki files stay as they are.'
              : persistent
                ? 'This removes the encrypted history from this device. Current entries stay in memory until you quit.'
                : 'Gloss will encrypt all current and future transcripts and drafts on this device and keep them after you quit. Other users of this login may see them in Gloss.'}
          </p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <footer className="actions">
            <button className="secondary" disabled={pending} onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button
              className={removal || persistent ? 'danger' : 'primary'}
              disabled={pending}
              onClick={() => void update(confirm)}
            >
              {removal
                ? confirm.type === 'clear'
                  ? 'Clear'
                  : 'Forget'
                : persistent
                  ? 'Stop keeping history'
                  : 'Keep history'}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
