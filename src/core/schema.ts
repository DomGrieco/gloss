import { z } from 'zod'
import { languagesFor } from './languages'
import type { ScreenCue } from './screen-cues'
import type { AdaptationAction, AdaptationView } from './adaptation'
import type { HistoryAction, Recent } from './history'
import type { RecorderAction, RecorderState, ShortcutGrant, ShortcutEnd, TrayPage } from './recording'
import { validateProfileBindings } from './profiles'
import {
  remoteModel,
  type CatalogResult,
  type CloudResult,
  type ConnectionInput,
  type Purpose,
  type RewriteIssue,
} from './providers'

export const PACK_SCHEMA = 'gloss.domain-pack/1'
export const MAX_FILE = 256 * 1024
export const MAX_CHARS = 180000
export const MAX_OUTPUT = 400000
export const MAX_SECONDS = 90 * 60
export const SAMPLE_RATE = 16000
export const SPEECH = {
  cohere_transcribe_2: 'Cohere Transcribe 2',
  parakeet_v3: 'Parakeet v3',
} as const
export type SpeechEngine = keyof typeof SPEECH
export const BUNDLED = 'bundled'
export const BUNDLED_NAME = 'Qwen3 4B'
export const RAW = 'raw-dictation'

export const styles = ['auto', 'prompt', 'message', 'social', 'polish', 'verbatim'] as const
export const styleNames = {
  auto: 'Automatic',
  prompt: 'Agent prompt',
  message: 'Message',
  social: 'Social post',
  polish: 'Clean & polish',
  verbatim: 'Raw dictation',
} as const

const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}<>]/u
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (s) => !!s.trim() && !unsafe.test(s),
      'Use plain, single-line text without tags or hidden characters.'
    )
    .transform((s) => s.trim().normalize('NFC'))
const id = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((s) => s !== 'constructor' && s !== 'prototype')
export const keyOf = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
const unique = (names: string[]) => new Set(names.map(keyOf)).size === names.length

export const termSchema = z.strictObject({
  term: text(72).refine((t) => /\p{L}/u.test(t) && !/[{}[\]`\\]/.test(t), 'Enter a word or phrase.'),
  definition: text(280),
  example: text(360),
  forms: z.array(text(72)).max(6).optional(),
})
export type Term = z.infer<typeof termSchema>

export const packSchema = z.strictObject({
  schema: z.literal(PACK_SCHEMA),
  id,
  name: text(48),
  version: z
    .string()
    .max(36)
    .regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
  description: text(180),
  vocabulary: z
    .array(termSchema)
    .min(1)
    .max(150)
    .refine((ts) => unique(ts.map((t) => t.term)), 'A pack can only contain each term once.'),
})
export type Pack = z.infer<typeof packSchema>
export const profileSchema = z.strictObject({
  id,
  name: text(48),
  style: z.enum(styles),
  vocabulary: z.boolean(),
  packIds: z.array(id).max(48).refine(unique),
  speech: z.union([z.enum(['cohere_transcribe_2', 'parakeet_v3']), remoteModel]),
  shareProject: z.boolean().optional(),
  apps: z.array(text(96)).max(16).optional(),
  accelerator: z.string().max(24).optional(),
  language: z
    .string()
    .regex(/^(?:[a-z]{2}|auto)$/)
    .optional(),
  live: z.boolean().optional(),
  capitalize: z.boolean().optional(),
  autoInsert: z.boolean().optional(),
  model: z.union([
    z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9/._:-]*$/),
    remoteModel,
  ]),
})
export type Profile = z.infer<typeof profileSchema>
export const memorySchema = z.strictObject({
  id,
  created: z.number().int().positive(),
  title: text(120),
  excerpt: z.string().min(1).max(1800),
})
export const projectSchema = z.strictObject({
  id: id.refine((s) => s !== 'auto' && s !== 'none'),
  name: text(64),
  aliases: z.array(text(64)).max(10),
  brief: z.string().max(6000),
  remember: z.boolean(),
  wiki: z.boolean(),
  history: z.array(memorySchema).max(32),
})
export type Project = z.infer<typeof projectSchema>
export type Memory = z.infer<typeof memorySchema>
export type Destination = {
  name: string
  bundleId: string
  withoutProject?: true
  canInsert?: boolean
  accessDenied?: boolean
  token?: string
}
export type Route = {
  style: Exclude<Profile['style'], 'auto'>
  app?: string
  projectId?: string
  projectName?: string
  evidence?: string[]
}
export type Context = {
  hints?: import('./research').Hint[]
  route: Route
  withheld?: boolean
  brief?: string
  memories?: Memory[]
  screen?: ScreenCue[]
}
export const settingsSchema = z.strictObject({
  schema: z.literal('gloss.settings/1'),
  active: id,
  profiles: z.array(profileSchema).min(1).max(32),
  installed: z.array(packSchema).max(32),
  projects: z.array(projectSchema).max(24),
  project: id,
  shortcut: z.boolean(),
  pillSeconds: z.number().int().min(0).max(120).optional(),
  startInTray: z.boolean().optional(),
  microphone: z.string().min(1).max(256).optional(),
})
export type Settings = z.infer<typeof settingsSchema>

export function decodePack(data: string): Pack {
  if (new TextEncoder().encode(data).byteLength > MAX_FILE) throw new Error('Packs must be under 256 KB.')
  let raw: unknown
  try {
    raw = JSON.parse(data.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Choose a valid JSON file exported from Gloss.')
  }
  const parsed = packSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue.path.join('.') || 'pack'
    throw new Error(`Check ${field}. ${issue.message.slice(0, 175)}`)
  }
  return parsed.data
}

export function validateSettings(raw: unknown, starter: Pack[]): Settings {
  const data = settingsSchema.parse(raw)
  const all = [...starter, ...data.installed]
  if (!unique(all.map((p) => p.id)) || !unique(all.map((p) => p.name)))
    throw new Error('A pack with this ID or name is already installed.')
  if (all.reduce((n, p) => n + p.vocabulary.length, 0) > 2000)
    throw new Error('The library is limited to 2,000 terms.')
  if (!unique(data.profiles.map((p) => p.id)) || !unique(data.profiles.map((p) => p.name)))
    throw new Error('Each profile needs a different name.')
  if (!data.profiles.some((p) => p.id === data.active)) throw new Error('Choose an available profile.')
  if (!unique(data.projects.map((p) => p.id)) || !unique(data.projects.map((p) => p.name)))
    throw new Error('Choose a different project name.')
  if (!['auto', 'none'].includes(data.project) && !data.projects.some((p) => p.id === data.project))
    throw new Error('Choose a project.')
  validateProfileBindings(data.profiles)
  for (const p of data.profiles) {
    if (!Object.hasOwn(languagesFor(p.speech), p.language ?? 'en'))
      throw new Error('Choose a language supported by this speech model.')
    if (p.packIds.some((id) => !all.some((pack) => pack.id === id)))
      throw new Error('This profile refers to a missing pack.')
    if (
      (p.id === RAW) !== (p.style === 'verbatim') ||
      (p.style === 'verbatim' && (p.vocabulary || p.capitalize))
    )
      throw new Error('Raw dictation cannot run a rewrite.')
  }
  for (const pack of data.installed) {
    if (new TextEncoder().encode(JSON.stringify(pack, null, 2)).byteLength > MAX_FILE)
      throw new Error('Pack is too large to export.')
  }
  return data
}

export function defaults(starter: Pack[]): Settings {
  const base = { speech: 'cohere_transcribe_2', model: BUNDLED, packIds: starter.map((p) => p.id) } as const
  return {
    schema: 'gloss.settings/1',
    active: 'automatic',
    installed: [],
    projects: [],
    project: 'auto',
    shortcut: true,
    profiles: [
      { ...base, id: 'automatic', name: 'Automatic', style: 'auto', vocabulary: true },
      { ...base, id: 'message', name: 'Message', style: 'message', vocabulary: false },
      { ...base, id: 'social', name: 'Social post', style: 'social', vocabulary: false },
      { ...base, id: 'agent-prompt', name: 'Agent prompt', style: 'prompt', vocabulary: true },
      { ...base, id: 'clean-polish', name: 'Clean & polish', style: 'polish', vocabulary: false },
      { ...base, id: RAW, name: 'Raw dictation', style: 'verbatim', vocabulary: false, packIds: [] },
    ],
  }
}

export function selectedTerms(profile: Profile, packs: Pack[]) {
  if (!profile.vocabulary || profile.style === 'verbatim') return []
  const selected = new Map<string, Entry>()
  for (const pack of packs)
    if (profile.packIds.includes(pack.id)) {
      for (const term of pack.vocabulary) {
        const key = keyOf(term.term)
        if (!selected.has(key)) selected.set(key, { ...term, packId: pack.id })
      }
    }
  return [...selected.values()]
}
export type Entry = Term & { packId: string }
export type Match = Entry & { evidence: string }
export type Delivery = 'inserted' | 'copied' | 'access' | 'noField' | 'unconfirmed' | 'copyFailed'
export const guardDetail = z.enum([
  'format',
  'length',
  'identifier',
  'number',
  'name',
  'uncertainty',
  'restriction',
  'action',
  'question',
  'coverage',
  'vocabulary',
  'selection',
])
export type GuardDetail = z.infer<typeof guardDetail>
export type Rewrite = {
  guardDetail?: GuardDetail
  revision?: string
  delivery?: Delivery
  text: string
  used: Match[]
  engine: string
  route?: Route
  retained?: number
  reviewSelection?: boolean
  reviewProject?: boolean
  sections?: number
  problem?: string
  issue?: RewriteIssue
  reason: 'refined' | 'unchanged' | 'raw' | 'unavailable' | 'guarded' | 'literal'
}
export type Bridge = {
  adapt: (action: AdaptationAction, revision: string, version?: string) => Promise<AdaptationView>
  history: (action: HistoryAction) => Promise<Recent>
  load: () => Promise<{ settings: Settings; readable: boolean; revision: string }>
  save: (settings: Settings, revision: string, wikiToken?: string) => Promise<boolean>
  models: () => Promise<string[]>
  catalog: (due?: boolean) => Promise<CatalogResult>
  connect: (input: ConnectionInput) => Promise<CatalogResult>
  refresh: (id: string) => Promise<CatalogResult>
  addModel: (id: string, model: string, purpose?: Purpose) => Promise<CatalogResult>
  disconnect: (id: string) => Promise<CatalogResult>
  transcribe: (
    samples: Float32Array,
    profileId: string,
    revision: string,
    grant?: string
  ) => Promise<CloudResult>
  preview: (samples: Float32Array, profileId: string, revision: string, grant?: string) => Promise<string>
  recorder: (state: RecorderState | null) => void
  onRecorder: (callback: (id: string, action: RecorderAction) => void) => () => void
  onNavigate: (callback: (page: TrayPage) => void) => () => void
  endShortcut: (id: string, status: ShortcutEnd) => void
  refine: (
    text: string,
    profileId: string,
    revision: string,
    destination?: Destination,
    grant?: string,
    take?: { id: string; seconds: number; prefix: number }
  ) => Promise<Rewrite>
  returnDraft: (token: string, text: string, insert: boolean) => Promise<Delivery>
  releaseTarget: (token: string) => void
  protectDraft: (active: boolean) => void
  shortcutReady: () => Promise<boolean>
  unavailableShortcuts: () => Promise<string[]>
  onShortcut: (callback: (app?: Destination, grant?: ShortcutGrant) => void) => () => void
  chooseWiki: () => Promise<{ token: string; path: string } | null>
  wikiPath: () => Promise<string | null>
  fileNote: (projectId: string, draft: string, revision: string) => Promise<boolean>
  cancel: () => void
  copy: (text: string) => Promise<void>
  exportPack: (packId: string) => Promise<boolean>
  onProgress: (callback: (message: string) => void) => () => void
  platform: string
}
declare global {
  interface Window {
    gloss: Bridge
  }
}
