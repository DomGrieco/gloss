// A local, empty Electron editor. No screen reader flags or preload scripts.
const { app, BrowserWindow, Menu } = require('electron')

app.whenReady().then(() => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'Edit', submenu: [{ role: 'copy' }, { role: 'paste' }] },
    ])
  )
  const editor = new BrowserWindow({ width: 520, height: 320, webPreferences: { spellcheck: false } })
  editor.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(`
    <!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'">
    <title>Gloss insertion test</title>
    <form autocomplete="off">
      <div id="rich" contenteditable="true" role="textbox" aria-multiline="true"><p><br></p></div>
      <textarea id="other">Sample</textarea>
      <input id="secure" type="password" autocomplete="new-password">
      <input id="locked" readonly>
      <button>Send</button>
    </form>
  `)
  )
})
app.on('window-all-closed', () => app.quit())
