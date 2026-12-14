import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../core/schema'

let listening = false
const api: Bridge = {
  load: () => ipcRenderer.invoke('load'),
  adapt: (action, revision, version) => ipcRenderer.invoke('adapt', action, revision, version),
  history: (action) => ipcRenderer.invoke('history', action),
  save: (s, revision, folder) => ipcRenderer.invoke('save', s, revision, folder),
  models: () => ipcRenderer.invoke('models'),
  catalog: (due) => ipcRenderer.invoke('catalog', due),
  connect: (input) => ipcRenderer.invoke('connect', input),
  refresh: (id) => ipcRenderer.invoke('refresh', id),
  addModel: (id, model, purpose) => ipcRenderer.invoke('add-model', id, model, purpose),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  transcribe: (samples, id, revision, grant) =>
    ipcRenderer.invoke('transcribe', samples, id, revision, grant),
  preview: (samples, id, revision, grant) => ipcRenderer.invoke('preview', samples, id, revision, grant),
  refine: (text, id, revision, destination, grant, take) =>
    ipcRenderer.invoke('refine', text, id, revision, destination, grant, take),
  recorder: (state) => ipcRenderer.send('recorder', state),
  onNavigate: (callback) => {
    const listener = (_: unknown, page: Parameters<typeof callback>[0]) => callback(page)
    ipcRenderer.on('navigate', listener)
    return () => {
      ipcRenderer.off('navigate', listener)
    }
  },
  endShortcut: (id, status) => ipcRenderer.send('end-shortcut', id, status),
  onRecorder: (callback) => {
    const listener = (_: unknown, ...args: Parameters<typeof callback>) => callback(...args)
    ipcRenderer.on('recorder-action', listener)
    return () => {
      ipcRenderer.off('recorder-action', listener)
    }
  },
  onShortcut: (callback) => {
    const listener = (_: unknown, ...args: Parameters<typeof callback>) => callback(...args)
    ipcRenderer.on('shortcut', listener)
    if (!listening) {
      listening = true
      ipcRenderer.send('listen-shortcuts')
    }
    return () => {
      ipcRenderer.off('shortcut', listener)
    }
  },
  returnDraft: (token, text, insert) => ipcRenderer.invoke('return-draft', token, text, insert),
  releaseTarget: (token) => ipcRenderer.send('release-target', token),
  protectDraft: (active) => ipcRenderer.send('protect-draft', active),
  shortcutReady: () => ipcRenderer.invoke('shortcut-ready'),
  unavailableShortcuts: () => ipcRenderer.invoke('unavailable-shortcuts'),
  chooseWiki: () => ipcRenderer.invoke('choose-wiki'),
  wikiPath: () => ipcRenderer.invoke('wiki-path'),
  fileNote: (id, text, revision) => ipcRenderer.invoke('file-note', id, text, revision),
  cancel: () => ipcRenderer.send('cancel'),
  copy: (text) => ipcRenderer.invoke('copy', text),
  exportPack: (id) => ipcRenderer.invoke('export-pack', id),
  onProgress: (callback) => {
    const listener = (_: unknown, s: string) => callback(s)
    ipcRenderer.on('progress', listener)
    return () => {
      ipcRenderer.off('progress', listener)
    }
  },
  platform: process.platform,
}
contextBridge.exposeInMainWorld('gloss', api)
