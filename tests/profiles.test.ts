import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, validateSettings } from '../src/core/schema'
import { confirmExternalFallback, profileForShortcut, validateProfileBindings } from '../src/core/profiles'

test('explicit shortcut wins over bundle ID, then exact app name, then active profile', () => {
  const s = defaults([])
  const [active, name, bundle, explicit] = s.profiles
  name.apps = ['Notes']
  bundle.apps = ['com.apple.Notes']
  explicit.accelerator = 'Control+Alt+1'
  const app = { name: 'NOTES', bundleId: 'com.apple.notes' }
  assert.equal(profileForShortcut(s, app, explicit.id), explicit)
  assert.equal(profileForShortcut(s, app), bundle)
  assert.equal(profileForShortcut(s, { ...app, bundleId: 'org.notes' }), name)
  assert.equal(profileForShortcut(s, { name: 'Notes Pro', bundleId: 'com.apple.notes.pro' }), active)
  assert.equal(profileForShortcut(s), active)
  assert.throws(() => profileForShortcut(s, app, 'removed'), /no longer available/)
})

test('app bindings are unique across and within profiles, including Unicode equivalents', () => {
  const s = defaults([])
  const [a, b] = s.profiles
  a.apps = ['Café']
  b.apps = [' CAFE\u0301 ']
  assert.throws(() => validateProfileBindings(s.profiles), /just one profile/)
  b.apps = ['Gloss', 'gloss']
  assert.throws(() => validateProfileBindings(s.profiles), /just one profile/)
  for (const apps of [[''], ['one,two'], ['x'.repeat(97)], Array.from({ length: 17 }, (_, i) => 'app' + i)]) {
    b.apps = apps
    assert.throws(() => validateProfileBindings(s.profiles))
  }
})

test('settings reject reserved, arbitrary and conflicting shortcut bindings', () => {
  const s = defaults([])
  const [a, b] = s.profiles
  a.accelerator = 'Control+Alt+G'
  b.accelerator = 'Control+Alt+0'
  assert.doesNotThrow(() => validateSettings(s, []))
  for (const bad of [
    'Control+Alt+Space',
    'Control+Alt+G',
    'Control+Alt+g',
    'Command+Q',
    '',
    'Control+Alt+F1',
  ]) {
    b.accelerator = bad
    assert.throws(() => validateSettings(s, []))
  }
})

test('legacy settings retain their defaults and supported profile options round-trip', () => {
  const s = defaults([])
  assert.deepEqual(validateSettings(s, []), s)
  Object.assign(s.profiles[0], {
    apps: ['Notes', 'com.apple.mail'],
    accelerator: 'Control+Alt+M',
    language: 'fr',
    live: false,
    autoInsert: true,
    capitalize: true,
  })
  assert.deepEqual(validateSettings(s, []), s)
  s.profiles[1].apps = ['notes']
  assert.throws(() => validateSettings(s, []), /just one profile/)
})

test('settings enforce model-specific language choices', () => {
  const s = defaults([])
  const p = s.profiles[0]
  p.speech = 'cohere_transcribe_2'
  p.language = 'ja'
  assert.doesNotThrow(() => validateSettings(s, []))
  p.speech = 'parakeet_v3'
  assert.throws(() => validateSettings(s, []), /language/)
  p.language = 'auto'
  assert.doesNotThrow(() => validateSettings(s, []))
})

test('an unidentified app requires confirmation before falling back to an external model', () => {
  const settings = defaults([])
  const profile = settings.profiles[0]
  settings.profiles[1].apps = ['Notes']
  assert.equal(confirmExternalFallback(settings), false)
  profile.model = { id: 'writer', connection: crypto.randomUUID() }
  assert.equal(confirmExternalFallback(settings), true)
  assert.equal(confirmExternalFallback(settings, { name: 'Notes', bundleId: 'app.notes' }), false)
  assert.equal(confirmExternalFallback(settings, undefined, profile.id), false)
  settings.profiles[1].apps = []
  assert.equal(confirmExternalFallback(settings), false)
})
