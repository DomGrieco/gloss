import { termForms } from './match'
import { forInsertion, type RecorderResult } from './recording'
import type { Profile, Rewrite } from './schema'

export const defaultPillSeconds = 10
export const fadeMs = 170

export function resultForPill(
  id: string,
  profile: Profile,
  output: Rewrite,
  copied: boolean
): RecorderResult {
  const text = forInsertion(output, profile)
  const warning = !!output.problem || !!output.retained || ['guarded', 'unavailable'].includes(output.reason)
  const message = output.inserted
    ? 'Inserted'
    : copied
      ? 'Copied to clipboard'
      : output.problem || output.reason === 'unavailable'
        ? 'Model unavailable · Original kept'
        : warning
          ? 'Review before pasting'
          : 'Ready to copy'
  const terms: RecorderResult['terms'] = []
  for (const entry of output.used) {
    const m = termForms(entry).exec(text)
    if (!m) continue
    terms.push({ start: m.index, end: m.index + m[0].length, term: entry.term, definition: entry.definition })
    if (terms.length >= 64) break
  }
  terms.sort((a, b) => a.start - b.start || b.end - a.end)
  return { id, text, profile: profile.name, terms, warning, message }
}

export function nearPill(
  point: { x: number; y: number },
  bounds: { x: number; y: number; width: number; height: number }
) {
  const margin = 32
  return (
    point.x >= bounds.x - margin &&
    point.x <= bounds.x + bounds.width + margin &&
    point.y >= bounds.y - margin &&
    point.y <= bounds.y + bounds.height + margin
  )
}

// The deadline only runs away from the panel. Re-entering during the fade
// restores it and gives the reader a full interval when they move away.
export class PillLifetime {
  private last: number
  constructor(
    private seconds: number,
    now: number
  ) {
    this.last = now
  }
  phase(now: number, nearby: boolean) {
    if (nearby || !this.seconds) this.last = now
    const elapsed = now - this.last - this.seconds * 1000
    return !this.seconds || elapsed < 0 ? 'visible' : elapsed < fadeMs ? 'fading' : 'hidden'
  }
}
