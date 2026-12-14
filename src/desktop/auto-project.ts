import { createHash } from 'node:crypto'
import { discoverSources, sourceContext, type SourceKind } from './sources'

export type Root = { id: string; kind: SourceKind; path: string }
type Candidate = { root: Root; name: string; relative: string }
type Page = { path: string; excerpt: string }

const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._\p{Pd}]+/gu, ' ')
    .trim()
const generic =
  /^(?:apps?|applications?|api|backend|client|code|common|core|data|demo|design|desktop|dev|development|documentation|documents|downloads|examples?|frontend|home|ideas|images|library|local|main|mobile|new|notes?|old|other|personal|playground|production|projects?|repos?|repositories|research|resources|sandbox|scratch|server|shared|sites?|source|staging|studio|templates?|tools?|utils|web|website|wiki|work|workspace|www|sample|default|files|misc|todo|update|the|and|for|with|this|that|you|our)$/u

export async function autoProject(
  roots: Root[],
  text: string,
  allowRead: boolean
): Promise<{ id: string; name: string; pages: Page[] } | undefined> {
  if (!text.trim() || !roots.length || roots.length > 8) return
  const candidates = new Map<string, Candidate[]>()
  const lengths = new Map<string, number>()
  for (const root of roots) {
    const discovered = await discoverSources(root.path, root.kind).catch(() => undefined)
    if (!discovered) return
    for (const item of discovered) {
      const key = normalize(item.name)
      if (generic.test(key) || !/\p{L}/u.test(key) || [...key.replaceAll(' ', '')].length < 3) continue
      const matches = candidates.get(key) ?? []
      matches.push({ ...item, root })
      candidates.set(key, matches)
      const parts = key.split(' ')
      lengths.set(parts[0], Math.max(lengths.get(parts[0]) ?? 0, parts.length))
    }
  }
  if (!candidates.size) return

  // At each word, keep only the longest complete name. Suppress shorter
  // names inside that mention, but count them if spoken separately elsewhere.
  const spoken = normalize(text)
  const words = [...spoken.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
  let selected: Candidate[] | undefined
  let end = 0
  for (let i = 0; i < words.length; i++) {
    const maxWords = lengths.get(words[i][0])
    if (!maxWords) continue
    const start = words[i].index
    for (let j = Math.min(words.length, i + maxWords) - 1; j >= i; j--) {
      const stop = words[j].index + words[j][0].length
      if (stop <= end) break
      const match = candidates.get(spoken.slice(start, stop))
      if (!match) continue
      if (selected && selected !== match) return
      selected = match
      end = stop
      break
    }
  }
  if (!selected || new Set(selected.map((item) => item.root.kind)).size !== selected.length) return
  selected.sort((a, b) => a.root.kind.localeCompare(b.root.kind))
  const scope = selected.map(({ root, relative }) => [root.kind, root.id, relative])
  const id = 'auto-' + createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 56)
  const pages: Page[] = []
  if (allowRead) {
    const groups = await Promise.all(
      selected.map(({ root, relative }) => sourceContext(root.path, root.kind, relative, text))
    )
    // Keep the first excerpt from each source before taking extra detail.
    for (const group of groups) if (group.length) pages.push(group[0])
    for (const group of groups) pages.push(...group.slice(1))
  }
  return { id, name: selected[0].name, pages: pages.slice(0, 3) }
}
