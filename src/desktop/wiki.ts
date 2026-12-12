import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { memoryFor } from '../core/context'
import type { Preferences } from './storage'
import type { Project } from '../core/schema'

export class WikiInbox {
  private pending?: { root: string; token: string }
  constructor(private prefs: Preferences) {}
  async choose(root: string) {
    const canonical = await realpath(root)
    if (!(await lstat(canonical)).isDirectory()) return null
    const token = randomUUID()
    this.pending = { root: canonical, token }
    return { token, path: this.destination(canonical)! }
  }
  rootFor(token: unknown) {
    if (token === undefined) return this.prefs.wikiRoot
    if (!this.pending || this.pending.token !== token) throw new Error('Choose the folder again.')
    return this.pending.root
  }
  destination(root = this.prefs.wikiRoot) {
    return root ? join(root, 'projects', 'gloss', 'inbox') : null
  }

  async write(project: Project, text: string) {
    const root = this.prefs.wikiRoot
    const entry = memoryFor(text)
    if (!entry || !project.wiki || !root || (await realpath(root)) !== root) return false
    const slug =
      project.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 44) || 'project'
    let folder = root
    for (const name of ['projects', 'gloss', 'inbox', slug + '-' + project.id.slice(0, 8)]) {
      folder = join(folder, name)
      try {
        await mkdir(folder, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      const stat = await lstat(folder)
      if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(folder)) !== folder) return false
    }
    const now = new Date()
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-')
    const name =
      date +
      '-' +
      (entry.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 42)
        .replace(/^-|-$/g, '') || 'prompt') +
      '-' +
      randomUUID().slice(0, 8) +
      '.md'
    // Working material, ready for curation. Keep active Markdown, HTML and
    // embedded links inert in a code fence longer than any in the content.
    const fence = '`'.repeat((text.match(/`+/g) ?? []).reduce((n, x) => Math.max(n, x.length + 1), 3))
    const note = [
      '---',
      'title: ' + JSON.stringify(entry.title),
      'created: ' + date,
      'updated: ' + date,
      'type: summary',
      'project: ' + JSON.stringify(project.name),
      'tags: [gloss, inbox]',
      'sources: []',
      '---',
      '',
      '# ' + entry.title,
      '',
      fence + 'text',
      text.trim(),
      fence,
      '',
    ].join('\n')
    await writeFile(join(folder, name), note, { flag: 'wx', mode: 0o600 })
    return true
  }
}
