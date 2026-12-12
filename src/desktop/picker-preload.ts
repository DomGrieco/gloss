import { ipcRenderer } from 'electron'
import { dragRegion, pointRegion, type Point, type Rect } from '../core/screen-region'
import type { ScreenTarget } from './screen-take'

// No bridge or page scripts. Draw a single frozen frame locally and return
// only coordinates in its intrinsic pixel space, including on Retina displays.
window.addEventListener('DOMContentLoaded', () => {
  const canvas = document.querySelector('canvas')!
  const box = document.getElementById('highlight')!
  const dimensions = document.getElementById('dimensions')!
  const hint = document.querySelector('aside')!
  const cancel = () => ipcRenderer.send('picker-choice', null)
  document.getElementById('cancel')!.addEventListener('click', cancel)
  window.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    cancel()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cancel()
  })
  ipcRenderer.once(
    'picker-frame',
    async (_e, bytes: Uint8Array<ArrayBuffer>, target: ScreenTarget, escape: boolean) => {
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        bytes.fill(0)
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        ctx.drawImage(bitmap, 0, 0)
        bitmap.close()
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height)
        // Desktop portals can return a display with a different aspect ratio.
        // Use the actual painted rectangle for both the outline and the crop.
        const fit = Math.min(innerWidth / frame.width, innerHeight / frame.height)
        canvas.style.width = frame.width * fit + 'px'
        canvas.style.height = frame.height * fit + 'px'
        const area = canvas.getBoundingClientRect()
        document.querySelector('kbd')!.hidden = !escape
        document.getElementById('recipient')!.textContent = target.external
          ? (target.mode === 'image' ? 'Selected image' : 'Text in the selection') +
            ' goes to ' +
            target.recipient +
            ' when you stop.'
          : 'Only selected text is used. Processing stays on this Mac.'
        let start: { point: Point; region: Rect; id: number } | undefined
        const position = (event: PointerEvent) => ({
          x: ((event.clientX - area.left) * frame.width) / area.width,
          y: ((event.clientY - area.top) * frame.height) / area.height,
        })
        function draw(r: Rect) {
          box.hidden = false
          const top = area.top + (r.y * area.height) / frame.height
          box.style.left = area.left + (r.x * area.width) / frame.width + 'px'
          box.style.top = top + 'px'
          box.style.width = (r.width * area.width) / frame.width + 'px'
          box.style.height = (r.height * area.height) / frame.height + 'px'
          hint.classList.toggle('low', top < 110)
          dimensions.textContent = r.width + ' × ' + r.height
        }
        function region(event: PointerEvent) {
          const p = position(event)
          if (!start) return pointRegion(frame, p, frame.width / area.width)
          const drag =
            Math.hypot(
              ((p.x - start.point.x) * area.width) / frame.width,
              ((p.y - start.point.y) * area.height) / frame.height
            ) >= 3
          document.body.classList.toggle('dragging', drag)
          return drag ? dragRegion(start.point, p, frame) : start.region
        }
        canvas.onpointermove = (e) => draw(region(e))
        canvas.onpointerleave = () => {
          if (!start) box.hidden = true
        }
        canvas.onpointerdown = (e) => {
          if (!e.isTrusted || e.button !== 0 || start) return
          const rect = region(e)
          draw(rect)
          start = { point: position(e), region: rect, id: e.pointerId }
          canvas.setPointerCapture(e.pointerId)
        }
        canvas.onpointercancel = cancel
        canvas.onpointerup = (e) => {
          if (!e.isTrusted || !start || e.pointerId !== start.id || e.button !== 0) return
          const rect = region(e)
          start = undefined
          document.body.classList.remove('dragging')
          if (rect.width < 4 || rect.height < 4) {
            box.hidden = true
            return
          }
          draw(rect)
          ipcRenderer.send('picker-choice', rect)
        }
        ipcRenderer.send('picker-choice', 'ready')
      } catch {
        cancel()
      }
    }
  )
})
