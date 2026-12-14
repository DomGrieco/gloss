import { z } from 'zod'
import type { GuardDetail } from './schema'
import { reportSchema, type Hint } from './research'

export const adaptationAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('view') }),
  z.strictObject({ type: z.literal('choose'), kind: z.enum(['projects', 'wiki']) }),
  z.strictObject({ type: z.literal('remove'), id: z.uuid() }),
  z.strictObject({ type: z.literal('share'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('learn'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('run') }),
  z.strictObject({ type: z.literal('undo') }),
])
export type AdaptationAction = z.infer<typeof adaptationAction>
export const roundSchema = reportSchema.extend({ at: z.number().int().positive() })
export type AdaptationView = {
  version: string
  roots: { id: string; kind: 'projects' | 'wiki'; path: string }[]
  learning: boolean
  shared: boolean
  active: Hint[]
  undo: boolean
  samples: number
  guarded: Partial<Record<GuardDetail, number>>
  rounds: z.infer<typeof roundSchema>[]
  busy: boolean
  warning?: string
  lastMatch?: { name: string; paths: string[]; withheld: boolean }
}
