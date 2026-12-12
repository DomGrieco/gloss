import { ipcRenderer } from 'electron'
import type { RecorderResult, RecorderState, SelectionView } from '../core/recording'
import { maxSelections } from '../core/screen-cues'

// No Studio bridge, network, or microphone here. Only the main process
// supplies copyable results. Provider content is always inserted as text.
window.addEventListener('DOMContentLoaded', () => {
  const get = (key: string) => document.getElementById(key)!
  const words = get('words')
  const wave = Array.from(document.querySelectorAll('i'))
  const icon = document.querySelector('#pause path')!
  const time = document.querySelector('time')!
  const copy = document.querySelector('#copy span')!
  const definition = get('definition')
  let id: string | undefined
  let finished = false
  let selected: HTMLElement | undefined
  let pinned = false
  let lastHeight = 0
  let hideTimer: number | undefined
  const send = (action: string) => {
    if (id) ipcRenderer.send('pill-action', id, action)
  }
  for (const action of ['pause', 'stop', 'cancel', 'copy', 'dismiss', 'history']) {
    get(action).addEventListener('click', () => send(action))
  }
  document.body.addEventListener('mouseenter', () => send('enter'))
  document.body.addEventListener('mouseleave', () => send('leave'))
  const resize = () => {
    const height = Math.ceil(document.body.getBoundingClientRect().height)
    if (id && height !== lastHeight) ipcRenderer.send('pill-height', id, height)
    lastHeight = height
  }
  new ResizeObserver(resize).observe(document.body)
  const hide = () => {
    clearTimeout(hideTimer)
    selected?.setAttribute('aria-expanded', 'false')
    selected = undefined
    pinned = false
    get('term').textContent = get('meaning').textContent = ''
    definition.hidden = true
  }
  const later = () => {
    clearTimeout(hideTimer)
    if (!pinned) hideTimer = window.setTimeout(hide, 230)
  }
  definition.addEventListener('mouseenter', () => clearTimeout(hideTimer))
  definition.addEventListener('mouseleave', later)
  get('unpin').addEventListener('click', hide)
  function termButton(text: string, match: RecorderResult['terms'][number]) {
    const button = document.createElement('button')
    button.className = 'term'
    button.textContent = text
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-controls', 'definition')
    const show = (pin: boolean) => {
      clearTimeout(hideTimer)
      if (pinned && !pin) return
      if (pin && selected === button && pinned) return hide()
      selected?.setAttribute('aria-expanded', 'false')
      selected = button
      pinned = pin
      button.setAttribute('aria-expanded', 'true')
      get('term').textContent = match.term
      get('meaning').textContent = match.definition
      get('unpin').hidden = !pin
      definition.hidden = false
      definition.scrollTop = 0
    }
    button.addEventListener('mouseenter', () => show(false))
    button.addEventListener('mouseleave', later)
    button.addEventListener('focus', () => show(false))
    button.addEventListener('blur', later)
    button.addEventListener('click', () => show(true))
    return button
  }
  const select = get('select') as HTMLButtonElement
  const preview = get('selection-preview')
  let previewTimer: number | undefined
  let shown: string | undefined
  let pinnedPreview = false
  const clearPreview = () => {
    clearTimeout(previewTimer)
    shown = undefined
    pinnedPreview = false
    preview.replaceChildren()
    preview.hidden = true
  }
  const leavePreview = () => {
    clearTimeout(previewTimer)
    if (!pinnedPreview) previewTimer = window.setTimeout(clearPreview, 240)
  }
  preview.addEventListener('mouseenter', () => clearTimeout(previewTimer))
  preview.addEventListener('mouseleave', leavePreview)
  select.addEventListener('click', (e) => {
    if (e.isTrusted && id && !finished && !select.hidden && !select.disabled)
      ipcRenderer.send('pill-select', id)
  })
  const selections = (view?: SelectionView) => {
    clearPreview()
    const captures = get('captures')
    captures.replaceChildren()
    select.hidden = !view
    get('selections').hidden = !view?.items.length
    get('selection-notice').hidden = !view?.notice
    get('selection-notice').textContent = view?.notice ?? ''
    get('sharing').textContent = ''
    if (!view) return
    const format = view.mode === 'image' ? 'Image' : 'Text'
    const label = view.external ? format + ' to ' + view.recipient : 'Text on this Mac'
    get('sharing').textContent = view.reading && view.mode === 'text' ? 'Reading text…' : label
    get('sharing').title = label
    select.disabled = view.reading || view.items.length >= maxSelections
    select.title =
      view.items.length >= maxSelections
        ? 'Remove a selection to add another'
        : 'Click an item or drag an area · ' + label
    view.items.forEach(({ id: item, preview: thumbnail, text }, index) => {
      const chip = document.createElement('div')
      chip.className = 'crop'
      const open = document.createElement('button')
      open.setAttribute('aria-label', 'Preview selection ' + (index + 1))
      const image = document.createElement('img')
      image.src = 'data:image/jpeg;base64,' + thumbnail
      image.alt = ''
      image.draggable = false
      open.append(image)
      const show = (pin = false) => {
        clearTimeout(previewTimer)
        if (shown === item && pinnedPreview && pin) return clearPreview()
        if (pinnedPreview && !pin) return
        if (shown !== item) {
          clearPreview()
          shown = item
          if (text) preview.textContent = text
          else preview.append(image.cloneNode())
          preview.hidden = false
          preview.scrollTop = 0
        }
        pinnedPreview = pin
      }
      const hover = () => {
        clearTimeout(previewTimer)
        if (shown !== item) previewTimer = window.setTimeout(() => show(), 110)
      }
      open.addEventListener('mouseenter', hover)
      open.addEventListener('focus', hover)
      open.addEventListener('click', () => show(true))
      open.addEventListener('blur', leavePreview)
      chip.addEventListener('mouseleave', leavePreview)
      const remove = document.createElement('button')
      remove.textContent = '×'
      remove.title = 'Remove selection ' + (index + 1)
      remove.setAttribute('aria-label', remove.title)
      remove.addEventListener('click', (e) => {
        if (e.isTrusted && id && !finished) ipcRenderer.send('pill-select', id, item)
      })
      chip.append(open, remove)
      captures.append(chip)
    })
  }
  ipcRenderer.on('pill-selections', (_e, key, view?: SelectionView) => {
    if (key === id && !finished) selections(view)
  })
  function reset(next: string | undefined, done: boolean) {
    selections()
    id = next
    finished = done
    lastHeight = 0
    hide()
    document.body.className = done ? 'finished' : ''
    words.replaceChildren()
    get('profile').textContent = get('message').textContent = time.textContent = ''
    get('history').hidden = get('dismiss').hidden = get('copy').hidden = !done
    get('external').hidden = get('stop').hidden = get('pause').hidden = true
    get('cancel').hidden = done
    copy.textContent = 'Copy'
  }
  ipcRenderer.on('pill-fade', (_e, key, fading) => {
    if (key === id && finished) document.body.classList.toggle('fading', fading)
  })
  ipcRenderer.on('pill-copied', (_e, key, ok) => {
    if (key === id && finished) copy.textContent = ok ? 'Copied' : 'Try again'
  })
  ipcRenderer.on('pill-result', (_e, result: RecorderResult) => {
    reset(result.id, true)
    document.body.classList.toggle('warning', result.warning)
    get('profile').textContent = result.profile
    get('message').textContent = result.message
    get('copy').hidden = !result.text
    let cursor = 0
    for (const match of result.terms) {
      if (match.start < cursor) continue
      words.append(
        result.text.slice(cursor, match.start),
        termButton(result.text.slice(match.start, match.end), match)
      )
      cursor = match.end
    }
    words.append(result.text.slice(cursor))
    words.scrollTop = 0
    resize()
  })
  ipcRenderer.on('pill-state', (_e, state: RecorderState | null, escape: boolean) => {
    if (!state || state.id !== id || finished) reset(state?.id, false)
    if (!state) return
    if (words.textContent !== state.text) {
      words.textContent = state.text
      words.scrollTop = words.scrollHeight
    }
    get('message').textContent = state.message
    get('profile').textContent = state.profile
    get('external').hidden = !state.external
    get('cancel').hidden = !!state.sealed
    get('stop').hidden = get('pause').hidden = !state.recording
    get('pause').setAttribute('aria-label', state.paused ? 'Resume recording' : 'Pause recording')
    get('pause').title = state.paused ? 'Resume' : 'Pause'
    icon.setAttribute('d', state.paused ? 'M4 2L14 8L4 14Z' : 'M4 3h3v10H4zM9 3h3v10H9z')
    document.querySelector('kbd')!.hidden = !escape
    time.textContent = Math.floor(state.seconds / 60) + ':' + String(state.seconds % 60).padStart(2, '0')
    const level = state.paused || !state.recording ? 0 : Math.sqrt(state.level)
    wave.forEach((bar, i) => {
      bar.style.height = 3 + Math.round([6, 11, 15, 9, 13, 8, 5][i] * level) + 'px'
    })
    resize()
  })
})
