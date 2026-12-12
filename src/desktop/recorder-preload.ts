import { ipcRenderer } from 'electron'
import type { RecorderState } from '../core/recording'

// This window has no Studio bridge, network, or microphone access. Its
// isolated preload only paints text and sends controls for the current take.
window.addEventListener('DOMContentLoaded', () => {
  const get = (key: string) => document.getElementById(key)!
  const words = get('words')
  const wave = Array.from(document.querySelectorAll('i'))
  const icon = document.querySelector('#pause path')!
  const time = document.querySelector('time')!
  let id: string | undefined
  for (const action of ['pause', 'stop', 'cancel']) {
    get(action).addEventListener('click', () => {
      if (id) ipcRenderer.send('pill-action', id, action)
    })
  }
  let lastHeight = 0
  const resize = () => {
    const height = Math.ceil(document.body.getBoundingClientRect().height)
    if (id && height !== lastHeight) ipcRenderer.send('pill-height', id, height)
    lastHeight = height
  }
  ipcRenderer.on('pill-state', (_e, state: RecorderState | null, escape: boolean) => {
    if (state?.id !== id) lastHeight = 0
    id = state?.id
    if (!state) {
      get('profile').textContent = words.textContent = get('message').textContent = time.textContent = ''
      return
    }
    if (words.textContent !== state.text) {
      words.textContent = state.text
      words.scrollTop = words.scrollHeight
    }
    get('message').textContent = state.message
    get('profile').textContent = state.profile
    get('external').hidden = !state.external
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
