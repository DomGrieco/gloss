import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'
import fs, { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { autoProject, type Root } from '../src/desktop/auto-project'

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'gloss-auto-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const projects: Root = { id: 'first', kind: 'projects', path: join(base, 'repos') }
  const wiki: Root = { id: 'second', kind: 'wiki', path: join(base, 'wiki') }
  const put = async (root: Root, relative: string, body = 'A drawing tool.') => {
    const path = join(root.path, relative)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  return { projects, wiki, put }
}

test('exact spoken names prefer the longest occurrence, with no guesses between separate names', async (t) => {
  const { projects, put } = await fixture(t)
  for (const name of [
    'Aster',
    'aster-map',
    'map',
    'Map-Tiles',
    'Café',
    'app',
    'web',
    'xy',
    '123',
    'workspace',
  ])
    await put(projects, name + '/README.md')
  const resolve = (text: string) => autoProject([projects], text, false)
  for (const text of ['ASTER MAP', 'Aster_map.', 'Aster–map', 'Aster map and aster-map']) {
    const match = await resolve(text)
    assert.equal(match?.name, 'aster-map')
    assert.deepEqual(match?.pages, [])
  }
  for (const text of [
    'asteroids',
    'faster',
    'Aster and Aster map',
    'Aster Map and Map',
    'Aster map tiles',
    '123 xy app web workspace',
    'Aster and Café',
  ])
    assert.equal(await resolve(text), undefined)
  assert.equal((await resolve('Change Cafe\u0301!'))?.name, 'Café')
  assert.equal((await resolve('Aster'))?.name, 'Aster')
})

test('one folder and matching wiki share a stable scoped ID, bounded pages and live content', async (t) => {
  const { projects, wiki, put } = await fixture(t)
  await put(projects, 'aster-map/README.md')
  await put(projects, 'aster-map/docs/layers.md', 'Layers are selectable.')
  await put(projects, 'aster-map/docs/layers-extra.md', 'Layers are visible.')
  await put(wiki, 'projects/Aster Map.md', 'A layered drawing tool.')
  const query = 'Aster map layers'
  const hidden = await autoProject([wiki, projects], query, false)
  const result = await autoProject([projects, wiki], query, true)
  assert.ok(result && hidden)
  assert.equal(result.id, hidden.id)
  assert.match(result.id, /^auto-[a-f0-9]{56}$/)
  assert.deepEqual(hidden.pages, [])
  assert.equal(result.name, 'aster-map')
  assert.equal(result.pages.length, 3)
  assert.equal(result.pages[1].path, 'projects/Aster Map.md')
  assert.notEqual((await autoProject([projects], query, false))?.id, result.id)
  assert.notEqual((await autoProject([{ ...projects, id: 'changed' }, wiki], query, false))?.id, result.id)
  await put(wiki, 'projects/Aster Map.md', 'New layer details.')
  assert.equal((await autoProject([projects, wiki], query, true))?.pages[1].excerpt, 'New layer details.')
})

test('duplicate names, duplicate roots and oversized root sets fail closed', async (t) => {
  const { projects, put, wiki } = await fixture(t)
  await put(projects, 'aster-map/README.md')
  await put(wiki, 'projects/aster-map.md')
  const query = 'Aster map'
  assert.equal(await autoProject([projects, { ...projects, id: 'duplicate' }], query, true), undefined)
  await put(projects, 'aster_map/README.md')
  assert.equal(await autoProject([projects, wiki], query, true), undefined)
  assert.equal(
    await autoProject(
      [wiki, ...Array(8).fill({ ...projects, path: join(projects.path, 'absent') })],
      query,
      false
    ),
    undefined
  )
})

test('metadata-only matching never opens document content', async (t) => {
  const { projects, wiki, put } = await fixture(t)
  await put(projects, 'Aster/README.md')
  await put(wiki, 'projects/Aster/index.md')
  const opened = t.mock.method(fs, 'open')
  syncBuiltinESMExports()
  try {
    const hidden = await autoProject([projects, wiki], 'Aster', false)
    assert.ok(hidden)
    assert.equal(opened.mock.callCount(), 0)
    await autoProject([projects, wiki], 'Aster', true)
    assert.equal(opened.mock.callCount(), 2)
  } finally {
    opened.mock.restore()
    syncBuiltinESMExports()
  }
})

test('an incomplete project list cannot resolve one side of a comparison', async (t) => {
  const { projects, put, wiki } = await fixture(t)
  await put(wiki, 'projects/Aster.md')
  for (let i = 0; i < 129; i++) await put(projects, 'Folder' + i + '/README.md')
  await put(projects, 'Zephyr/README.md')
  assert.equal(await autoProject([projects, wiki], 'Compare Aster and Zephyr', true), undefined)
})
