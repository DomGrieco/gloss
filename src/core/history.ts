import { z } from 'zod'
import { MAX_CHARS, MAX_OUTPUT, MAX_SECONDS } from './schema'

export const RECENT_LIMIT = 25
export const dictationSchema = z.strictObject({
  id: z.uuid(),
  created: z.number().int().positive().max(8640000000000000),
  profile: z.string().min(1).max(48),
  app: z.string().min(1).max(120).optional(),
  seconds: z
    .number()
    .positive()
    .max(MAX_SECONDS + 1),
  transcript: z.string().min(1).max(MAX_CHARS),
  draft: z.string().min(1).max(MAX_OUTPUT),
})
export type Dictation = z.infer<typeof dictationSchema>
export type Recent = { items: Dictation[]; persistent: boolean; warning?: string }
export const historyAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('add'), entry: dictationSchema }),
  z.strictObject({ type: z.literal('persist'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('forget'), id: z.uuid() }),
  z.strictObject({ type: z.literal('clear') }),
])
export type HistoryAction = z.infer<typeof historyAction>

export function dictationStats(items: Dictation[]) {
  let seconds = 0,
    words = 0
  for (const item of items) {
    seconds += item.seconds
    words += item.transcript.trim().split(/\s+/u).filter(Boolean).length
  }
  return { words, wpm: seconds ? Math.round((60 * words) / seconds) : 0 }
}
