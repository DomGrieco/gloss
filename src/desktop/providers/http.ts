import { normalizeBase, ProviderError, type Kind } from '../../core/providers'

export type Access = { kind: Kind; base: string; key: string }
export type Transport = typeof fetch
export const catalogURL = 'https://models.dev/api.json'

function auth({ kind, key }: Access): Record<string, string> {
  if (!key) return {}
  if (kind === 'gemini') return { 'x-goog-api-key': key }
  if (kind === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
  if (kind === 'deepgram') return { Authorization: 'Token ' + key }
  return { Authorization: 'Bearer ' + key }
}

function statusError(code: number) {
  if (code === 401 || code === 403)
    return new ProviderError(
      'Access denied. Check the API key and the models available to this account.',
      'auth'
    )
  if (code === 402)
    return new ProviderError(
      'This provider requires more credit. Check your account or choose another model.',
      'credit'
    )
  if (code === 429)
    return new ProviderError(
      'The provider reached a quota or rate limit. Wait or choose another model.',
      'quota'
    )
  if (code === 404)
    return new ProviderError(
      'Endpoint or model unavailable. Check the base URL and refresh the model list.',
      'request'
    )
  if (code === 408 || code === 504)
    return new ProviderError('The provider took too long to respond.', 'timeout')
  if (code === 400 || code === 422)
    return new ProviderError(
      'This model rejected the request. Check its supported features or choose another model.',
      'request'
    )
  if (code === 413)
    return new ProviderError('The input was too large for this model. Try a shorter excerpt.', 'request')
  if (code >= 300 && code < 400)
    return new ProviderError('The provider redirected the request. Enter its final API base URL.', 'request')
  return new ProviderError('Provider unavailable (HTTP ' + code + '). Please try again later.')
}

// Reject reflected keys after decoding JSON. Also check the final text
// after joining multipart answers and decoding model-generated JSON.
export function withoutEcho<T>(value: T, key: string): T {
  if (!key) return value
  const serialized = JSON.stringify(value)
  if (serialized?.includes(JSON.stringify(key).slice(1, -1)))
    throw new ProviderError('The provider returned unsafe data. Check the API address.')
  return value
}

// Only validated API paths and query parameters are supplied by adapters.
// No credential-bearing URL, signed jump, cookie or server error body is reused.
export async function requestJson(
  fetcher: Transport,
  access: Access | null,
  path: string,
  signal: AbortSignal,
  options: { body?: BodyInit; mime?: string; maxBytes?: number } = {}
): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json' }
  let url = catalogURL
  if (access) {
    const base = normalizeBase(access.base, access.kind)
    if (base !== access.base || !path.startsWith('/') || path.startsWith('//'))
      throw new ProviderError('Invalid provider address.')
    url = base + path
    Object.assign(headers, auth(access))
  }
  if (options.mime) headers['Content-Type'] = options.mime
  const limit = options.maxBytes ?? (options.body ? 3 : 12) * 1024 * 1024
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.body ? 120000 : 20000)])
  try {
    const res = await fetcher(url, {
      method: options.body ? 'POST' : 'GET',
      headers,
      signal: deadline,
      body: options.body,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw statusError(res.status)
    }
    if (!res.body) throw new ProviderError('The provider returned an empty response.', 'incomplete')
    const reader = res.body.getReader()
    const parts: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw new ProviderError('The provider response was too large.')
      }
      parts.push(value)
    }
    let value: unknown
    try {
      value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    } catch {
      throw new ProviderError('This endpoint did not return JSON. Check the API address.', 'incomplete')
    }
    return withoutEcho(value, access?.key ?? '')
  } catch (e) {
    if (e instanceof ProviderError) throw e
    if (signal.aborted) throw signal.reason
    if (deadline.aborted) throw new ProviderError('The provider took too long to respond.', 'timeout')
    throw new ProviderError('Couldn’t reach the provider. Check the address and connection.', 'network')
  }
}
