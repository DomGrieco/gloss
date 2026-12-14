import { modelTitle } from '../core/providers'
import { BUNDLED, BUNDLED_NAME, type Profile, type Pack, type Rewrite } from './schema'
import { recall, resolveContext, messageBody } from './context'
import { editShort, literal, verifiedScreenEdit, type Runner } from './editor'
import { withHints } from './research'
import { compose } from './compose'
import { organize, withoutHesitations } from './structured'

export type { Runner, Completion } from './editor'
export async function refine(
  transcript: string,
  profile: Profile,
  packs: Pack[],
  runner: Runner,
  signal: AbortSignal,
  progress: (message: string) => void = () => {},
  context = resolveContext(transcript, profile, [], 'none')
): Promise<Rewrite> {
  const { route } = context
  if (route.style === 'verbatim') return { text: transcript, used: [], engine: '', reason: 'raw', route }
  if (literal(transcript)) return { text: transcript, used: [], engine: '', reason: 'literal', route }
  const engine = profile.model === BUNDLED ? BUNDLED_NAME : modelTitle(profile.model)
  try {
    const body =
      route.style === 'prompt' ? withoutHesitations(transcript) : messageBody(transcript, route.style)
    if (
      typeof profile.model !== 'string' &&
      route.style === 'prompt' &&
      !context.screen?.length &&
      context.hints?.length
    )
      runner = withHints(runner, context.hints)
    const scoped = await recall(context, body, runner.embed)
    // Selections belong to this utterance, independently of project recall.
    if (context.screen?.length) scoped.screen = context.screen
    const resolved = {
      ...profile,
      style: route.style,
      vocabulary: profile.vocabulary && !(profile.style === 'auto' && route.style !== 'prompt'),
    }
    const structured =
      route.style === 'prompt' && (transcript.split(/\s+/u).length >= 85 || transcript.length > 650)
    const result =
      typeof resolved.model !== 'string'
        ? await compose(body, resolved, packs, runner, signal, scoped, progress)
        : structured || body.length > 3500
          ? await organize(body, resolved, packs, runner, signal, scoped, progress, structured)
          : await editShort(body, resolved, packs, runner, signal, scoped, progress)
    // A screen-assisted edit that failed verification always keeps the
    // original. The ordinary local message fallback uses only spoken words.
    if (
      result.reason === 'guarded' &&
      (scoped.screen?.length || route.style === 'prompt' || typeof resolved.model !== 'string')
    )
      return { ...result, text: transcript, route: scoped.route }
    // A screen can contain its own instructions. Only the exact dictation or
    // a narrowly verified label substitution may go straight to another app.
    // A richer description is still useful as a draft for manual review.
    if (scoped.screen?.length && !verifiedScreenEdit(body, result.text, scoped.screen)) {
      return { ...result, reviewSelection: true, route: scoped.route }
    }
    if (body !== transcript && (result.reason === 'guarded' || result.reason === 'unchanged'))
      return { ...result, text: body, reason: 'refined', route: scoped.route }
    return { ...result, route: scoped.route }
  } catch {
    signal.throwIfAborted()
    return { text: transcript, used: [], engine, reason: 'unavailable', route }
  }
}
