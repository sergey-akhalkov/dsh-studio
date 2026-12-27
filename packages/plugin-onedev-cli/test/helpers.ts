import { createHash } from 'node:crypto'

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function todBinary(version: string): Uint8Array {
  return Buffer.from(`binary-${version}`)
}

export interface ReleaseState {
  version: string
  binary: Uint8Array
  checksum?: string
  tags?: string[]
}

export function releaseFetch(state: ReleaseState): {
  fetchImpl: typeof fetch
  calls: string[]
} {
  const calls: string[] = []
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url === 'https://code.onedev.io/~api/repositories/1076/tags')
      return new Response(
        JSON.stringify(state.tags ?? [`v${state.version}`, 'v0.9.0', 'v9.0.0-rc.1']),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    if (url.endsWith('.sha256')) return new Response(`${state.checksum ?? sha256(state.binary)}\n`)
    if (/\/~sites\/public\/[^/]+\/tod(?:\.exe)?$/u.test(url))
      return new Response(new Uint8Array(state.binary))
    return new Response('not found', { status: 404 })
  }
  return { fetchImpl: fetchImpl as typeof fetch, calls }
}

export function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

export async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('waitFor timed out')
}
