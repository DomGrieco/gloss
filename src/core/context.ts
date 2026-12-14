import {
  keyOf,
  type Context,
  type Destination,
  type Memory,
  type Profile,
  type Project,
  type Route,
} from './schema'
import { termPattern, type Embed } from './match'

const messages =
  /\b(messages|imessage|ichat|whatsapp|signal|telegram|discord|slack|slackmacgap|mail|outlook|teams|messenger|spark|imessenger|gmail|zoom)\b/i
const social = /\b(twitter|twittermac|bluesky|threads|mastodon|linkedin|instagram|facebook|reddit)\b/i
const agents =
  /\b(claude|codex|chatgpt|antigravity|hermes|cursor|opencode|xcode|vscode|windsurf|terminal|iterm2|zed|aistudio)\b/i
const socialRequest =
  /^(?:please )?(?:(?:can you |could you )?(?:write|draft|make|compose|turn this into) (?:me )?(?:an? )?)?(?:tweet\b|(?:post|thread) (?:on|for|to) (?:x|twitter|linkedin|social media)\b|(?:x|linkedin|social media) post\b)/i
const networkPost =
  /\b(?:draft|compose|write|create|publish|make|post|send|share)\b(?:\s+\S+){0,5}\s+(?:tweet|(?:instagram|social(?: media)?|facebook|x|twitter|linkedin|bluesky|threads|mastodon|reddit)\s+(?:post|thread|reply|comment|caption))\b/i
const networkMessage =
  /\b(?:draft|compose|write|send|reply|make|create)\b(?:\s+\S+){0,5}\s+(?:slack|discord|teams|whatsapp|signal|telegram|direct|private|linkedin|instagram|text|personal)\s+(?:message|dm|reply|note|response|text|email)\b/i
const personalRequest =
  /^(?:please[ ,]+)?(?:(?:could|can|would|will) you )?(?:please )?(?:(?:send|write|draft|compose) (?:me )?(?:an? )?(?:(?:quick|brief|short|little|personal|friendly|casual|polite|follow[- ]up) ){0,3}(?:text|message|reply|e-?mail|dm|note to)\b|(?:text|message|e-?mail|dm) (?!me (?:how|why|what)\b|input\b|fields?\b|validation\b|selection\b|editor\b|component\b|area\b|boxes?\b|layout\b|size\b|button\b|labels?\b|messages?\b)(?:@?\p{L})|tell (?!me\b|us\b)(?:@?\p{L})|reply to\b)/iu
const toPerson =
  /^(?:[Pp]lease )?(?:(?:[Cc]an|[Cc]ould) you )?(?:(?:[Tt]ext|[Mm]essage|[Ee]mail|[Tt]ell)|(?:[Ss]end|[Ww]rite|[Dd]raft) (?:an? )?(?:text|reply|message|email) to|[Rr]eply to) (?!Me\b|Us\b)[\p{Lu}][\p{L}'’-]*(?: [\p{Lu}][\p{L}'’-]*){0,2}(?: and [\p{Lu}][\p{L}'’-]*)?(?: (?:that|saying|to say|and say)\b[:, ]*|[:,] +)/u
const posting =
  /^(?:please )?(?:(?:can you |could you )?(?:write|draft|make|compose) (?:me )?(?:a |an )?(?:short |quick )?)?(?:tweet|(?:post|thread) (?:on|for|to) (?:x|twitter|linkedin|social media)|(?:x|linkedin|social media) post)(?:[:,] +| (?:saying|about(?: how)?|that)\b[:, ]*)/i

// Separate explicit dictation directions from the actual message before
// applying the detail checks. Ordinary conversation is never prefix-stripped.
export function messageBody(source: string, style: Route['style']) {
  if (style !== 'message' && style !== 'social') return source
  const pattern = style === 'message' ? toPerson : posting
  const text = source.trim()
  if (!pattern.test(text)) return source
  let body = text.replace(pattern, '').trim()
  if (style === 'social')
    body = body.replace(/(?<=[.!?]) +(?:please )?keep (?:it|this) (?:short|brief|concise)\.?$/i, '')
  if (!body) return source
  return body.replace(/^[a-z]/, (c) => c.toUpperCase())
}

export function destinationFor(text: string, app?: Destination): Route['style'] {
  const name = app?.name ?? ''
  const target = name + ' ' + (app?.bundleId ?? '')
  const start = text.trim().replace(/^(?:(?:okay|ok|so|well|i mean|you know|um+|uh+)[, ]+)+/i, '')
  const intent = start.replace(
    /^(?:i|we)(?:(?:['’]d| would) (?:like|love)| (?:want|need|have)|(?:['’]m| am|['’]re| are) (?:going|trying|planning)) (?:you )?to (?:just )?/i,
    ''
  )
  if (messages.test(target)) return 'message'
  if (social.test(target) || name === 'X') return 'social'
  if (networkMessage.test(intent)) return 'message'
  if (
    networkPost.test(intent) ||
    /\b(?:post|thread|tweet|caption)\b.{0,120}\b(?:for|to|on)\s+(?:x|instagram|linkedin|twitter|bluesky|facebook|reddit|threads|mastodon)\b/i.test(
      intent
    )
  )
    return 'social'
  if (socialRequest.test(intent) || posting.test(intent)) return 'social'
  if (toPerson.test(intent) || personalRequest.test(intent)) return 'message'
  if (agents.test(target)) return 'prompt'
  if (
    /^(could|would|can|will) you (?:please )?(?:pick up|bring|meet|come|grab|call|text|let me know|give me a ride)\b/i.test(
      start
    )
  )
    return 'message'
  if (
    /^(?:hey\b|hi\b|hello\b|thanks\b|thank you\b|i['’]ll be\b|good (?:morning|afternoon|evening)\b)/i.test(
      start
    ) &&
    !/\b(implement|refactor|codebase|repository|engineer|component|deploy|architecture|developer)\b/i.test(
      start
    )
  )
    return 'message'
  return 'prompt'
}

export function resolveContext(
  text: string,
  profile: Profile,
  projects: Project[],
  choice: string,
  app?: Destination
): Context {
  const style = profile.style === 'auto' ? destinationFor(text, app) : profile.style
  const route: Route = { style, app: app?.name || undefined }
  // Never blend work history into direct messages, posts or unedited text.
  if (style !== 'prompt' || choice === 'none' || app?.withoutProject) return { route }
  const matches =
    choice === 'auto'
      ? projects.filter((p) => [p.name, ...p.aliases].some((s) => s.length >= 3 && termPattern(s).test(text)))
      : projects.filter((p) => p.id === choice)
  if (matches.length !== 1) return { route }
  const project = matches[0]
  const resolved = { ...route, projectId: project.id, projectName: project.name }
  if (typeof profile.model !== 'string' && !profile.shareProject) return { route: resolved, withheld: true }
  return { route: resolved, brief: project.brief, memories: project.remember ? project.history : [] }
}

const topical = (s: string) =>
  new Set(
    keyOf(s)
      .match(/[\p{N}\p{L}]{4,}/gu)
      ?.filter(
        (w) =>
          ![
            'this',
            'that',
            'just',
            'with',
            'from',
            'like',
            'your',
            'they',
            'want',
            'what',
            'should',
            'going',
            'make',
            'have',
            'will',
            'could',
            'would',
            'about',
            'really',
            'need',
            'sure',
            'please',
            'project',
            'when',
            'then',
            'there',
            'after',
            'keep',
            'into',
            'some',
            'something',
            'think',
            'actually',
            'more',
            'than',
            'very',
            'been',
            'their',
            'only',
            'them',
            'also',
            'basically',
          ].includes(w)
      )
  )
function similarity(a: readonly number[], b: readonly number[]) {
  let dot = 0,
    aa = 0,
    bb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    aa += a[i] ** 2
    bb += b[i] ** 2
  }
  return dot / (Math.sqrt(aa * bb) || 1)
}
export async function recall(
  context: Context,
  text: string,
  embed: Embed,
  now = Date.now()
): Promise<Context> {
  if (context.withheld) return { route: context.route, withheld: true }
  if (!context.memories?.length || !context.route.projectId || context.route.style !== 'prompt')
    return { route: context.route, brief: context.brief }
  const query = topical(text)
  for (const w of topical(context.route.projectName ?? '')) query.delete(w)
  if (!query.size) return { route: context.route, brief: context.brief }
  const q = await embed([...query].slice(0, 45).join(' ').slice(0, 360), false)
  const scored = []
  for (const memory of context.memories) {
    const tokens = topical(memory.excerpt)
    const common = [...tokens].filter((w) => query.has(w))
    if (common.length === 0 || keyOf(memory.excerpt) === keyOf(text)) continue
    const vector = await embed([...tokens].slice(0, 45).join(' ').slice(0, 360), false)
    const sem = similarity(q, vector)
    if (sem < 0.62 || (common.length === 1 && sem < 0.74)) continue
    const freshness = Math.pow(0.5, Math.max(0, now - memory.created) / (86400_000 * 45))
    scored.push({ memory, score: sem + 0.04 * Math.min(4, common.length) + 0.08 * freshness })
  }
  const memories = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((v) => v.memory)
  return {
    route: {
      ...context.route,
      evidence: [...(context.route.evidence ?? []), ...memories.map((m) => m.title)],
    },
    brief: context.brief,
    memories,
  }
}

// A project can be set to remember accepted work. Never save the audio, raw
// input, clipboard contents or drafts the user did not choose to keep.
const credentials =
  /-----BEGIN [^-]*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,}|AIza[\w-]{28,}|Bearer\s+\S{9,}|https?:\/\/[^\s]+[?&](?:key|token|sig|code)=|[\w.+-]+@[\w.-]+\.\w+/i
const labeledSecret =
  /(?:token|password|passphrase|passcode|secret|api[_ -]?key|access[_ -]?key|authorization|private[_ -]?key|pin|verification code|one[- ]time (?:code|password))["'”’]?\s*(?:[:=]|(?:is|was|equals|would be)\b)\s*\S+/i
const assignment =
  /\b(?:password|passphrase|passcode|pin|secret|token|api key|access key|verification code|one[- ]time (?:password|code))\b\s+(?:(?:to|as|equals?|will be|should be|for (?:this|the) \w+ is)\s+\S+|\d(?:[ -]?\d){2,})/i
export const sensitive = (s: string) => credentials.test(s) || labeledSecret.test(s) || assignment.test(s)
export function memoryFor(text: string): Memory | undefined {
  if (!text.trim() || sensitive(text)) return
  const clean = text
    .trim()
    .replace(/(?:^|\n)#{1,4} [^\n]+\n/g, '\n')
    .trim()
  const title = clean
    .split(/[.!?\n]/u)[0]
    .replace(/[^\p{L}\p{N} ,.'’_-]/gu, '')
    .trim()
    .slice(0, 92)
  if (!title) return
  const excerpt = clean.length > 1760 ? clean.slice(0, 1150) + '\n…\n' + clean.slice(-580) : clean
  return { id: crypto.randomUUID(), title, excerpt, created: Date.now() }
}
