import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { maxSelections, type ScreenCue } from '../core/screen-cues'
import { supportsImages, providers, type Connection } from '../core/providers'
import { BUNDLED, BUNDLED_NAME, MAX_CHARS, type Profile } from '../core/schema'
import type { SelectionView } from '../core/recording'

export type ScreenTarget = { mode: 'image' | 'text'; recipient: string; external: boolean }
export type Crop = { jpeg: Buffer; preview: string }
export type Picker = (target: ScreenTarget, signal: AbortSignal) => Promise<Crop | undefined>
type ReadText = (jpeg: Buffer, signal: AbortSignal) => Promise<string>
type Item = { id: string; second: number; preview: string; text?: string; image?: string; labels?: string[] }
export type ScreenInput = { cues: ScreenCue[]; images: string[] }

export const takeInfo = z.strictObject({
  id: z.uuid(),
  seconds: z.number().min(0).max(5500),
  prefix: z.number().int().min(0).max(MAX_CHARS),
})

// Resolve from the authorized voice profile, never a model, URL or capability
// claimed by the recorder. A connection's kind and base cannot be edited in place.
export function screenTarget(
  profile: Profile,
  catalog: Connection[],
  mac: boolean
): ScreenTarget | undefined {
  if (profile.style === 'verbatim') return
  const model = profile.model
  if (typeof model === 'string')
    return mac
      ? { mode: 'text', recipient: model === BUNDLED ? BUNDLED_NAME : model, external: false }
      : undefined
  const connection = catalog.find((item) => item.id === model.connection && item.ready)
  const writer = connection?.models.find((entry) => entry.id === model.id && entry.purpose === 'rewrite')
  if (!connection || !writer) return
  const visual = supportsImages(connection.kind, writer)
  if (!visual && !mac) return
  const recipient =
    connection.kind === 'compatible' ? new URL(connection.base).host : providers[connection.kind].name
  return { mode: visual ? 'image' : 'text', recipient, external: true }
}

export function localText(vendor: string): ReadText {
  return (jpeg, signal) =>
    new Promise<string>((resolve, reject) => {
      const child = execFile(
        join(vendor, 'selection-text'),
        [],
        {
          signal,
          timeout: 8000,
          maxBuffer: 32768,
          encoding: 'utf8',
        },
        (err, output) => {
          if (err) reject(new Error('Selection unavailable'))
          else resolve(output.trim())
        }
      )
      child.stdin?.on('error', reject)
      child.stdin?.end(jpeg)
    })
}

export class SelectionError extends Error {}

// One recording owns all temporary images, OCR, and picker lifetime.
// The UI gets thumbnails and opaque removal IDs only.
export class ScreenTake {
  private items: Item[] = []
  private notice = ''
  private sealed = false
  private failedAfterStop = false
  private pending?: { controller: AbortController; item?: Item; task?: Promise<void> }

  constructor(
    readonly id: string,
    readonly profileId: string,
    readonly revision: string,
    private target: ScreenTarget,
    private pick: Picker,
    private read: ReadText | undefined,
    private changed: () => void
  ) {}

  get choosing() {
    return !!this.pending && !this.pending.item
  }
  get view(): SelectionView {
    return {
      ...this.target,
      items: this.items.map(({ id, preview, text }) => ({ id, preview, text })),
      notice: this.notice,
      reading: !!this.pending?.item,
    }
  }
  add(second: number) {
    if (this.sealed || this.pending || this.items.length >= maxSelections) return
    this.notice = ''
    this.pending = { controller: new AbortController() }
    this.changed()
    this.pending.task = this.capture(this.pending, second)
  }
  private async capture(job: NonNullable<ScreenTake['pending']>, second: number) {
    const { signal } = job.controller
    try {
      const crop = await this.pick(this.target, signal)
      if (!crop || signal.aborted || this.sealed) return
      const item: Item = { id: randomUUID(), second, preview: crop.preview }
      this.items.push(item)
      if (this.target.mode === 'image') item.image = crop.jpeg.toString('base64')
      if (!this.read && !item.image) {
        job.item = item
        throw new SelectionError('Couldn’t read text on this device.')
      }
      if (this.read) {
        job.item = item
        this.changed()
        const text = await this.read(crop.jpeg, signal).catch(() => '')
        if (signal.aborted) return
        // For visual models these short lines stay local. They let the
        // fidelity check recognize a UI label without trusting the writer.
        item.labels = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => (line.length <= 96 ? line : ''))
        if (!item.image) {
          if (!text.trim()) throw new SelectionError('No text found. Try a closer selection.')
          item.text = text.trim()
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (job.item) {
        this.items = this.items.filter((item) => item !== job.item)
        // The pill can no longer report a missing selection once Stop has
        // started. Remember a failure even if final transcription is slow.
        if (this.sealed) this.failedAfterStop = true
      }
      this.notice =
        error instanceof SelectionError
          ? error.message
          : job.item
            ? 'Couldn’t read that text. Try a different area.'
            : 'Couldn’t select an area. Try again.'
    } finally {
      if (this.pending === job) {
        this.pending = undefined
        this.changed()
      }
    }
  }
  cancelPicker() {
    if (!this.choosing) return false
    this.abort()
    this.changed()
    return true
  }
  remove(id: unknown) {
    if (this.sealed || typeof id !== 'string') return
    const item = this.items.find((value) => value.id === id)
    if (!item) return
    if (this.pending?.item === item) this.abort()
    this.items = this.items.filter((value) => value !== item)
    this.notice = ''
    this.changed()
  }
  private abort() {
    this.pending?.controller.abort()
    this.pending = undefined
  }
  seal() {
    this.sealed = true
    this.cancelPicker()
  }
  async consume(
    take: z.infer<typeof takeInfo>,
    profileId: string,
    revision: string,
    length: number,
    signal: AbortSignal
  ): Promise<ScreenInput> {
    if (
      take.id !== this.id ||
      this.profileId !== profileId ||
      this.revision !== revision ||
      take.prefix > length
    )
      throw new SelectionError()
    this.seal()
    const reading = this.pending?.item
    if (reading) {
      await this.pending?.task
      signal.throwIfAborted()
      if (!reading.text && !reading.image) throw new SelectionError()
    }
    if (this.failedAfterStop) throw new SelectionError()
    const items = this.items
    this.items = []
    const cues = items.map(({ second, text, labels }, slot) => {
      const elapsed = Math.min(1, second / Math.max(1, take.seconds))
      return { slot, text, labels, position: (take.prefix + elapsed * (length - take.prefix)) / length }
    })
    return { cues, images: items.map((item) => item.image ?? '') }
  }
  clear() {
    this.sealed = true
    this.abort()
    this.items = []
  }
}
