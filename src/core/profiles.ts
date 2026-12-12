import type { Destination, Profile, Settings } from './schema'

const appKey = (s: string) => s.trim().normalize('NFC').toLowerCase()

export function validateProfileBindings(profiles: Profile[]): void {
  const shortcuts = new Set<string>()
  const apps = new Set<string>()
  for (const { accelerator, apps: bindings } of profiles) {
    if (accelerator !== undefined) {
      if (accelerator === 'Control+Alt+Space') throw new Error('Space is reserved for the global shortcut.')
      if (typeof accelerator !== 'string' || !/^Control\+Alt\+[A-Z0-9]$/.test(accelerator))
        throw new Error('Use Control and Alt with one letter or digit.')
      if (shortcuts.has(accelerator)) throw new Error('Another profile already uses this shortcut.')
      shortcuts.add(accelerator)
    }
    if (bindings === undefined) continue
    if (!Array.isArray(bindings) || bindings.length > 16) throw new Error('Choose up to 16 apps.')
    for (const app of bindings) {
      if (typeof app !== 'string' || !app.trim() || app.length > 96 || app.includes(','))
        throw new Error('Use an app name or bundle ID of up to 96 characters.')
      const key = appKey(app)
      if (apps.has(key)) throw new Error('Assign ' + app + ' to just one profile, once.')
      apps.add(key)
    }
  }
}

export function profileForShortcut(settings: Settings, app?: Destination, explicitId?: string): Profile {
  const byId = (id: string) => {
    const profile = settings.profiles.find((p) => p.id === id)
    if (!profile) throw new Error('This voice profile is no longer available.')
    return profile
  }
  // A stale shortcut must never silently switch the user's provider.
  if (explicitId !== undefined) return byId(explicitId)
  if (app) {
    for (const value of [app.bundleId, app.name]) {
      const key = appKey(value)
      const match = settings.profiles.find((p) => p.apps?.some((s) => appKey(s) === key))
      if (match) return match
    }
  }
  return byId(settings.active)
}

export function confirmExternalFallback(settings: Settings, app?: Destination, explicitId?: string) {
  if (app || explicitId || !settings.profiles.some((p) => p.apps?.length)) return false
  const active = profileForShortcut(settings)
  return (
    typeof active.speech !== 'string' || (active.style !== 'verbatim' && typeof active.model !== 'string')
  )
}
