import { termForms } from './match'
import { forInsertion, issueFor, issueLabel, type RecorderResult } from './recording'
import type { Delivery, Profile, Rewrite } from './schema'

export const defaultPillSeconds = 10
export const fadeMs = 170

const status: Record<Delivery, string> = {
  inserted: 'Inserted',
  copied: 'Copied to clipboard',
  access: 'Copied · Check Accessibility for Gloss',
  noField: 'Copied · Focus a text field and press ⌘V',
  unconfirmed: 'Check the field · Copy if needed',
  copyFailed: 'Clipboard unavailable · Try Copy',
}

export function resultForPill(id: string, profile: Profile, output: Rewrite): RecorderResult {
  const text = forInsertion(output, profile)
  const issue = issueFor(output)
  const warning =
    !!issue ||
    !!output.retained ||
    !!output.reviewSelection ||
    !!output.reviewProject ||
    (!!output.delivery && !['inserted', 'copied'].includes(output.delivery))
  const message = issue
    ? issueLabel(issue, output.guardDetail) + ' · Original kept'
    : output.delivery
      ? status[output.delivery]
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
