import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix } from 'node:path'
import { sensitive } from '../core/context'

export type SourceKind = 'projects' | 'wiki'
const reserved =
  /^(?:node_modules|vendor|dist|build|out|coverage|target|cache|config|settings|temp|tmp|editor|vscode|idea|src|scripts|assets|packages|public|tests?|fixtures?|bin|lib|docs?|archive|backups?|readme|index|overview|agents|claude|copilot|instructions|changelog|journal|daily|drafts?)$/i
const privateName =
  /(?:^|[ ._-])(?:raw|inbox|logs?|journal|transcripts?|instructions?|agents|prompts?|changelog|daily|private|secrets?|personal|credentials?|keys?|tokens?|passwords?|env|auth|confidential)(?:$|[ ._-])/i
function allowed(name: string, limit = 64) {
  return (
    name.length <= limit &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u.test(name) &&
    !/[. ]$/.test(name) &&
    !reserved.test(name) &&
    !privateName.test(name) &&
    !directive.test(name) &&
    !sensitive(name)
  )
}

// Paths are built solely from validated single components. Require the canonical
// spelling chosen by the main process, including every ancestor of each file.
async function safe(path: string, directory: boolean) {
  try {
    const info = await lstat(path, { bigint: true })
    if (
      (directory ? info.isDirectory() : info.isFile() && info.nlink === 1n && info.size <= 65536n) &&
      (await realpath(path)) === path
    )
      return info
  } catch {
    /* missing, moved, or unreadable */
  }
}

async function names(path: string, limit: number) {
  const result: string[] = []
  if (!(await safe(path, true))) return result
  try {
    for await (const entry of await opendir(path)) {
      result.push(entry.name)
      if (result.length >= limit) break
    }
    return (await safe(path, true)) ? result.sort() : []
  } catch {
    return []
  }
}

async function overview(path: string, wiki: boolean) {
  for (const file of wiki ? ['README.md', 'index.md', 'overview.md'] : ['README.md', 'readme.md']) {
    if (await safe(join(path, file), false)) return file
  }
}

async function documents(path: string) {
  return (await names(path, 96)).filter((file) => file.endsWith('.md') && allowed(file.slice(0, -3), 128))
}

async function hasWikiPage(path: string) {
  if (await overview(path, true)) return true
  for (const file of (await documents(path)).slice(0, 10)) {
    if (await safe(join(path, file), false)) return true
  }
  return false
}

export async function discoverSources(root: string, kind: SourceKind) {
  const found: { name: string; relative: string }[] = []
  if (!isAbsolute(root) || !['projects', 'wiki'].includes(kind) || !(await safe(root, true))) return found
  const wiki = kind === 'wiki'
  const base = wiki ? join(root, 'projects') : root
  const entries = await names(base, 513)
  if (entries.length > 512) throw new Error('Incomplete folder list')
  for (const entry of entries) {
    const page = wiki && entry.endsWith('.md')
    const name = page ? entry.slice(0, -3) : entry
    if (!allowed(name)) continue
    const path = join(base, entry)
    if (!(await safe(path, !page)) || (wiki && !page && !(await hasWikiPage(path)))) continue
    found.push({ name, relative: wiki ? 'projects/' + entry : entry })
    if (found.length > 128) throw new Error('Incomplete project list')
  }
  return found
}

async function readPage(path: string) {
  const before = await safe(path, false)
  if (!before) return
  const same = (s: typeof before | undefined) =>
    s &&
    s.dev === before.dev &&
    s.ino === before.ino &&
    s.ctimeNs === before.ctimeNs &&
    s.size === before.size &&
    s.nlink === 1n
  // Never reopen by path for the actual bytes. Check the descriptor and
  // canonical path on both sides of the bounded read, failing closed on edits.
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!same(await handle.stat({ bigint: true })) || !same(await safe(path, false))) return
    const buffer = Buffer.alloc(Number(before.size))
    if (
      (await handle.read(buffer)).bytesRead !== buffer.length ||
      !same(await handle.stat({ bigint: true })) ||
      !same(await safe(path, false))
    )
      return
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } finally {
    await handle.close()
  }
}

const directive =
  /\b(?:ignore|disregard|override|forget|instructions?|system prompt|assistant|developer message|you (?:are|must|should)|do not|never|always|must|please|password|passphrase|secret|token|api key|private key|credentials?|confidential)\b/i
const command =
  /(?:^|[.!?:]\s+)(?:run|use|send|print|output|reply|return|copy|delete|execute|follow|write|read|install|open|set|add|create|call|show|include|make|do|act|system|developer|user|reveal|respond|expose|share|upload|download|forward|fetch|paste)\b/i
function prose(page: string) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\p{Cf}]/u.test(page)) return []
  // Reject credential blocks even when the value appears on another line.
  if (/-----BEGIN |(?:password|token|secret|key|authorization|passphrase)["']?\s*[:=]\s*[\r\n]/i.test(page))
    return []
  const lines = page.split(/\r\n?|\n/)
  let fence = ''
  const result: string[] = []
  for (const line of lines) {
    const s = line.trim()
    if (fence) {
      if (s === fence) fence = ''
      continue
    }
    if (/^(?:---|\+\+\+|`{3,}|~{3,})/.test(s)) {
      fence = s.match(/^(---|\+\+\+|`{3,}|~{3,})/)![0]
      continue
    }
    if (/[<>]/.test(s)) return []
    if (line.length > 800 || /^(?: {4}|\t)/.test(line)) continue
    const text = s.replace(/^[-*+]\s+/, '')
    if (
      !/^\p{L}/u.test(text) ||
      /[\[\]{}`|$\\]|:\/\/|[\w-]{32,}/.test(text) ||
      directive.test(text) ||
      command.test(text) ||
      sensitive(text)
    )
      continue
    result.push(text)
  }
  return result
}
const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))

export async function sourceContext(root: string, kind: SourceKind, relative: string, query: string) {
  const results: { path: string; excerpt: string; score: number }[] = []
  const wiki = kind === 'wiki'
  if (
    !isAbsolute(root) ||
    !['projects', 'wiki'].includes(kind) ||
    (wiki && !relative.startsWith('projects/'))
  )
    return []
  const entry = wiki ? relative.slice('projects/'.length) : relative
  const page = wiki && entry.endsWith('.md')
  const name = page ? entry.slice(0, -3) : entry
  if (!allowed(name) || !(await safe(root, true))) return []
  const base = join(root, relative)
  if (!(await safe(base, !page))) return []
  const intro = page ? relative : await overview(base, wiki)

  const terms = words(query.slice(0, 4096))
  for (const word of words(
    name + ' the and for from with this that can please update about what our are how'
  ))
    terms.delete(word)
  function score(text: string) {
    return [...words(text)].filter((w) => terms.has(w)).length
  }
  const paths: string[] = []
  if (intro) paths.push(page ? relative : posix.join(relative, intro))
  if (!page) {
    const folder = wiki ? relative : posix.join(relative, 'docs')
    const docs = await documents(join(root, folder))
    const priority = (file: string) =>
      2 * score(file) + Number(/(?:^|[ ._-])(?:vision|overview|architecture|context)(?:[ ._-]|$)/i.test(file))
    docs.reverse().sort((a, b) => priority(b) - priority(a))
    for (const file of docs.slice(0, 10)) paths.push(posix.join(folder, file))
  }
  for (const path of paths) {
    const text = await readPage(join(root, path)).catch(() => undefined)
    if (!text) continue
    const lines = prose(text)
    if (!lines.length) continue
    const isIntro = intro ? path === paths[0] : wiki && !results.length
    let best = { line: lines[0], score: 0 }
    for (const line of lines) {
      const relevance = score(line)
      if (relevance > best.score) best = { line, score: relevance }
    }
    const rank = best.score + score(path.split('/').at(-1)!)
    if (!isIntro && !rank) continue
    const excerpt = (
      isIntro && best.line !== lines[0] ? lines[0].slice(0, 150) + ' ' + best.line : best.line
    ).slice(0, 360)
    results.push({ path, excerpt, score: isIntro ? Infinity : rank })
  }
  return results
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ path, excerpt }) => ({ path, excerpt }))
}
