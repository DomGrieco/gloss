import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { roundSchema, type AdaptationView } from '../core/adaptation'
import { destinationFor, memoryFor, sensitive } from '../core/context'
import { literal } from '../core/editor'
import { termPattern } from '../core/match'
import { recipe, reportSchema, shippedHints, type Trial } from '../core/research'
import {
  BUNDLED,
  type Context,
  type Destination,
  type Profile,
  type Settings,
  type Rewrite,
} from '../core/schema'
import { type Dictation, type HistoryAction } from '../core/history'
import { issueFor } from '../core/recording'
import { autoProject } from './auto-project'
import { ExperimentFailure } from './research-host'
import type { Vault } from './providers/connections'

const root = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['projects', 'wiki']),
  path: z.string().max(4096).refine(isAbsolute),
})
const schema = z.strictObject({
  schema: z.literal('gloss.learning/1'),
  roots: z.array(root).max(4),
  share: z.string().length(64).optional(),
  epoch: z.uuid().optional(),
  current: recipe,
  previous: recipe.optional(),
  rounds: z.array(roundSchema).max(12),
  attempt: z.number().int().nonnegative(),
})
type Data = z.infer<typeof schema>
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function recipient(profile: Profile, account?: string) {
  const model = profile.model
  if (!['auto', 'prompt'].includes(profile.style)) return
  if (typeof model === 'string') return model === BUNDLED ? undefined : digest(profile.id, model)
  if (profile.shareProject && account) return digest(profile.id, model.connection, model.id, account)
}
const clean = (text: string) =>
  !literal(text) && !sensitive(text) && !text.includes('[Audio could not be transcribed]')
export function projectReview(text: string, draft: string) {
  // Punctuation and spacing can change. Reordering, adding, or removing
  // words after including untrusted notes requires deliberate confirmation.
  const ordered = (s: string) => s.trim().replace(/\s+/gu, ' ').replace(/[.!]$/u, '')
  return ordered(text) !== ordered(draft)
}
const sha = (text: string) => digest(text.trim())
type Observation = {
  id: string
  hash: string
  experiment?: string
  sourceKey?: string
  guardDetail?: Rewrite['guardDetail']
  issue?: Dictation['issue']
}
type Experiment = (trial: Trial, signal: AbortSignal) => Promise<unknown>
// Sample a bounded passage from long takes. Filter the entire take for
// sensitive content before cutting, and never persist the selected passage.
export function passage(entry: Dictation, turn: number) {
  const { transcript: s, guardDetail: detail } = entry
  const limit = 1200
  if (s.length <= limit) return s
  const cue =
    detail === 'number'
      ? /\d/
      : detail === 'question'
        ? /\?/
        : detail === 'restriction'
          ? /\b(?:only|not|never|don't)\b/i
          : detail === 'uncertainty'
            ? /\b(?:maybe|might|later|perhaps)\b/i
            : undefined
  const found = cue ? s.search(cue) : -1
  const focus = found >= 0 ? found : Math.floor((s.length * ((turn % 3) + 0.5)) / 3)
  const start = Math.max(0, Math.min(focus - limit / 2, s.length - limit))
  const part = s.slice(start, start + limit)
  const head = start ? part.slice(0, 280).search(/[.!?]\s/) : -1
  const end = start + limit < s.length ? part.slice(-280).search(/[.!?]\s/) : -1
  return part.slice(head < 0 ? 0 : head + 1, end < 0 ? undefined : limit - 280 + end + 1).trim()
}
const cooldown = 6 * 3600_000

// Probe directory metadata only after the user requests the native picker.
export async function suggestFolder(
  kind: 'projects' | 'wiki',
  home: string,
  documents: string,
  previous?: string
) {
  const paths = [...(kind === 'wiki' && previous ? [previous] : []), join(home, kind), join(documents, kind)]
  for (const path of paths) {
    try {
      const dir = kind === 'wiki' ? join(path, 'projects') : path
      if ((await stat(dir)).isDirectory()) return path
    } catch {
      /* unavailable candidate */
    }
  }
  return join(home, kind)
}

// Source text and study examples never enter this store. References to
// individual takes live only on the corresponding Dictations rows.
export class Adaptation {
  private data: Data = {
    schema: 'gloss.learning/1',
    roots: [],
    current: shippedHints,
    rounds: [],
    attempt: 0,
  }
  private file: string
  private locked = false
  private warning?: string
  private observation?: Observation
  private lastMatch?: AdaptationView['lastMatch']
  private running?: AbortController
  private timer?: NodeJS.Timeout
  private writing = Promise.resolve()
  private version: string = randomUUID()
  private matches(items: Dictation[]) {
    return this.data.epoch
      ? items.filter(
          (e) =>
            e.experiment === this.data.epoch && (!e.issue || e.issue === 'guarded') && clean(e.transcript)
        )
      : []
  }
  constructor(
    dir: string,
    private vault: Vault,
    private recent: () => Promise<Dictation[]>,
    private experiment: Experiment,
    private occupied: () => boolean
  ) {
    this.file = join(dir, 'learning.bin')
  }
  async open() {
    try {
      if ((await stat(this.file)).size > 128 * 1024) throw new Error()
      this.data = schema.parse(JSON.parse(await this.vault.decrypt(await readFile(this.file, 'utf8'))))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.locked = true
        this.warning = 'Couldn’t unlock learning settings. Your saved settings are unchanged.'
      }
    }
  }
  private change(update: (d: Data) => Data, expected = this.version, live: () => boolean = () => true) {
    const op = this.writing.then(async () => {
      if (this.locked || expected !== this.version || !live()) throw new Error('Settings changed')
      const next = schema.parse(update(this.data))
      const tmp = join(dirname(this.file), randomUUID() + '.tmp')
      await mkdir(dirname(tmp), { recursive: true })
      try {
        await writeFile(tmp, await this.vault.encrypt(JSON.stringify(next)), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        })
        if (!live()) throw new Error('Cancelled')
        await rename(tmp, this.file)
        this.data = next
        this.version = randomUUID()
        this.warning = undefined
      } finally {
        await unlink(tmp).catch(() => {})
      }
    })
    this.writing = op.catch(() => {})
    return op
  }
  async view(target?: string): Promise<AdaptationView> {
    const eligible = this.matches(await this.recent())
    const guarded: AdaptationView['guarded'] = {}
    for (const e of eligible) if (e.guardDetail) guarded[e.guardDetail] = (guarded[e.guardDetail] ?? 0) + 1
    return {
      version: this.version,
      roots: this.data.roots,
      learning: !!this.data.epoch,
      shared: !!target && target === this.data.share,
      active: this.data.current,
      undo: !!this.data.previous,
      samples: eligible.length,
      guarded,
      rounds: this.data.rounds,
      busy: !!this.running,
      warning: this.warning,
      lastMatch: this.lastMatch,
    }
  }
  validate(version: unknown) {
    if (this.locked || version !== this.version || this.occupied()) throw new Error('Busy')
  }
  async choose(kind: 'wiki' | 'projects', selected: string, version: string) {
    const path = await realpath(selected)
    if (path === dirname(path) || path === homedir() || !(await stat(path)).isDirectory())
      throw new Error('Choose a narrower folder')
    this.validate(version)
    if (this.data.roots.some((r) => r.path === path && r.kind === kind)) return
    await this.change(
      (d) => ({ ...d, roots: [...d.roots, { id: randomUUID(), path, kind }], share: undefined }),
      version
    )
    this.lastMatch = undefined
  }
  async remove(id: string, version: string) {
    await this.change((d) => ({ ...d, roots: d.roots.filter((r) => r.id !== id), share: undefined }), version)
    this.lastMatch = undefined
  }
  share(target: string | undefined, version: string) {
    return this.change((d) => ({ ...d, share: target }), version)
  }
  async learn(enabled: boolean, version: string) {
    this.interrupt()
    await this.change((d) => ({ ...d, epoch: enabled ? randomUUID() : undefined }), version)
  }
  async undo(version: string) {
    this.interrupt()
    await this.change(
      (d) => ({ ...d, current: d.previous ?? d.current, previous: undefined, epoch: undefined }),
      version
    )
  }
  async prepare(
    text: string,
    profile: Profile,
    settings: Settings,
    context: Context,
    app: Destination | undefined,
    target?: string
  ) {
    const d = this.data
    if (
      context.route.style !== 'prompt' ||
      app?.withoutProject ||
      context.screen?.length ||
      !clean(text) ||
      destinationFor(text, app) !== 'prompt' ||
      destinationFor(text) !== 'prompt'
    )
      return
    // The bundled organizer has a different prompt. Apply only to the
    // single-pass API editor exercised by the offline experiment.
    const api = typeof profile.model !== 'string'
    if (api) context.hints = d.epoch ? d.current : shippedHints
    const info: { experiment?: string; sourceKey?: string } = { experiment: api ? d.epoch : undefined }
    if (
      !d.roots.length ||
      settings.project !== 'auto' ||
      context.route.projectId ||
      settings.projects.some((p) =>
        [p.name, ...p.aliases].some((a) => a.length >= 3 && termPattern(a).test(text))
      )
    )
      return info
    const permitted = profile.model === BUNDLED || (!!target && target === d.share)
    const found = await autoProject(d.roots, text, permitted).catch(() => undefined)
    if (!found || d !== this.data) return info
    this.lastMatch = { name: found.name, paths: found.pages.map((p) => p.path), withheld: !permitted }
    if (!permitted) return info
    // Keep memories within the authorized recipient and exact root set.
    const sourceKey = 'auto-' + digest(found.id, target ?? BUNDLED).slice(0, 56)
    const memories = (await this.recent()).flatMap((e) => {
      if (e.sourceKey !== sourceKey || e.issue || !clean(e.transcript)) return []
      const memory = memoryFor(e.transcript)
      return memory ? [{ ...memory, created: e.created, id: e.id }] : []
    })
    if (d !== this.data) return info
    if (found.pages.length || memories.length) {
      context.route = {
        ...context.route,
        projectName: found.name,
        projectId: sourceKey,
        evidence: found.pages.map((p) => p.path),
      }
      context.brief = found.pages.map((p) => p.excerpt).join('\n')
      context.memories = memories
    }
    return { ...info, sourceKey }
  }
  observe(id: string, text: string, output: Rewrite, tags?: { experiment?: string; sourceKey?: string }) {
    this.observation = undefined
    if (
      !tags ||
      (!tags.experiment && !tags.sourceKey) ||
      output.retained ||
      output.reviewSelection ||
      !clean(text)
    )
      return
    const issue = issueFor(output)
    if (issue && issue !== 'guarded') return
    this.observation = {
      id,
      hash: sha(text),
      issue,
      guardDetail: output.guardDetail,
      experiment: tags.experiment,
      sourceKey: issue || output.reviewProject ? undefined : tags.sourceKey,
    }
  }
  bind(action: HistoryAction) {
    if (action.type !== 'add') return
    const e = action.entry,
      tag = this.observation
    this.observation = undefined
    delete e.experiment
    delete e.sourceKey
    // Older history rows may have a reason but no study or source tag.
    if (!tag || tag.id !== e.id || tag.hash !== sha(e.transcript) || tag.issue !== e.issue) return
    e.guardDetail = tag.guardDetail
    e.experiment = tag.experiment
    e.sourceKey = tag.sourceKey
  }
  interrupt() {
    clearTimeout(this.timer)
    this.running?.abort()
    this.running = undefined
  }
  schedule() {
    if (!this.data.epoch || this.running) return
    clearTimeout(this.timer)
    const last = this.data.rounds[0]?.at ?? 0
    const wait = Math.max(45000, last + cooldown - Date.now())
    this.timer = setTimeout(() => {
      void this.run(false)
    }, wait)
    this.timer.unref()
  }
  async run(manual: boolean) {
    if (!this.data.epoch || this.running) return
    if (this.occupied()) {
      if (!manual) this.schedule()
      return
    }
    clearTimeout(this.timer)
    const ctrl = (this.running = new AbortController())
    const d = this.data,
      version = this.version
    const live = () => this.running === ctrl && !ctrl.signal.aborted && !this.occupied()
    try {
      const eligible = this.matches(await this.recent())
      const fresh = eligible.filter((e) => e.created > (d.rounds[0]?.at ?? 0))
      if (!live() || (!manual && fresh.length < 3 && !fresh.some((e) => e.issue === 'guarded'))) return
      const prioritize = (rows: Dictation[]) =>
        rows.sort((a, b) => Number(!!b.guardDetail) - Number(!!a.guardDetail))
      const samples = [...prioritize(fresh), ...prioritize(eligible.filter((e) => !fresh.includes(e)))]
        .slice(0, 3)
        .map((e) => ({ text: passage(e, d.attempt), detail: e.guardDetail }))
      const result = reportSchema.parse(
        await this.experiment({ samples, current: d.current, turn: d.attempt }, ctrl.signal)
      )
      if (!live()) return
      await this.change(
        (old) => ({
          ...old,
          current: result.promoted ? result.candidate : old.current,
          previous: result.promoted ? old.current : old.previous,
          attempt: result.promoted ? 0 : old.attempt + 1,
          rounds: [{ ...result, at: Date.now() }, ...old.rounds].slice(0, 12),
        }),
        version,
        live
      )
    } catch (error) {
      if (live()) {
        const reason = error instanceof ExperimentFailure ? error.notice : 'Local experiment couldn’t finish.'
        this.warning = reason + ' Current prompts are unchanged.'
      }
    } finally {
      if (this.running === ctrl) this.running = undefined
    }
  }
  waitForWrites() {
    return this.writing
  }
}
