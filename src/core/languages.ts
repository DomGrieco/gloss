import type { Profile, SpeechEngine } from './schema'

// The languages reported by the pinned Hex service. A remote provider may
// support a narrower set. Its final request receives the selected hint.
const common = ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'el']
const cohere = [...common, 'ar', 'ja', 'zh', 'vi', 'ko']
const parakeet = [
  ...common,
  'bg',
  'hr',
  'cs',
  'da',
  'et',
  'fi',
  'hu',
  'lv',
  'lt',
  'mt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sv',
  'uk',
]
const names = new Intl.DisplayNames(['en'], { type: 'language' })
const options = (codes: string[]): Record<string, string> =>
  Object.fromEntries([
    ['auto', 'Detect automatically'],
    ...codes.map((code) => [code, names.of(code) ?? code]).sort((a, b) => a[1].localeCompare(b[1], 'en')),
  ])
const choices = {
  cohere_transcribe_2: options(cohere),
  parakeet_v3: options(parakeet),
  external: options([...new Set([...cohere, ...parakeet])]),
}

export function languagesFor(speech: Profile['speech']) {
  return choices[typeof speech === 'string' ? speech : 'external']
}

export function previewEngine(profile: Profile): SpeechEngine {
  if (typeof profile.speech === 'string') return profile.speech
  return Object.hasOwn(choices.cohere_transcribe_2, profile.language ?? 'en')
    ? 'cohere_transcribe_2'
    : 'parakeet_v3'
}
