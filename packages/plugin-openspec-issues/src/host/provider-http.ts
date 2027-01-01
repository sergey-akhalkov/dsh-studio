export interface HttpRequest {
  readonly method: string
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly responseType?: 'json' | 'text' | 'bytes'
}

export interface HttpResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly body: unknown
}

export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>

export interface FetchTransportOptions {
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 30_000

function headerRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value
  })
  return result
}

/** Production transport. Tests inject their own transport and never reach this. */
export function fetchTransport(options: FetchTransportOptions = {}): HttpTransport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const doFetch =
    options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  return async (request) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('request timed out')), timeoutMs)
    const external = request.signal
    const abort = () => controller.abort(external?.reason)
    if (external !== undefined) {
      if (external.aborted) abort()
      else external.addEventListener('abort', abort, { once: true })
    }
    try {
      const binary = request.body instanceof Uint8Array || request.body instanceof ArrayBuffer
      const requestBody =
        request.body === undefined
          ? undefined
          : binary || typeof request.body === 'string'
            ? (request.body as BodyInit)
            : JSON.stringify(request.body)
      const response = await doFetch(request.url, {
        method: request.method,
        headers: request.headers,
        ...(requestBody === undefined ? {} : { body: requestBody }),
        signal: controller.signal,
      })
      if (request.responseType === 'bytes') {
        const bytes = new Uint8Array(await response.arrayBuffer())
        return { status: response.status, headers: headerRecord(response.headers), body: bytes }
      }
      const text = await response.text()
      let body: unknown
      if (text !== '') {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }
      return { status: response.status, headers: headerRecord(response.headers), body }
    } finally {
      clearTimeout(timer)
      external?.removeEventListener('abort', abort)
    }
  }
}
