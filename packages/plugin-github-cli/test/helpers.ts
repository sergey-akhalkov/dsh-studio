import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function makeGhZip(
  content: string,
  name = 'bin/gh.exe',
  extra: Record<string, Uint8Array> = {},
): Uint8Array {
  return zipSync({ ...extra, [name]: strToU8(content) })
}

export interface TarEntry {
  name: string
  content?: string
  type?: '0' | '1' | '2' | '5'
}

export function makeTarGz(entries: readonly TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  for (const entry of entries) {
    const data = strToU8(entry.content ?? '')
    const padded = Math.ceil(data.length / 512) * 512
    const header = new Uint8Array(512)
    header.set(strToU8(entry.name), 0)
    header.set(strToU8('0000644\0'), 100)
    header.set(strToU8(`${data.length.toString(8).padStart(11, '0')}\0`), 124)
    header[156] = (entry.type ?? '0').charCodeAt(0)
    header.set(strToU8('ustar\0'), 257)
    header.set(strToU8('00'), 263)
    header.set(strToU8('        '), 148)
    let sum = 0
    for (const byte of header) sum += byte
    header.set(strToU8(`${sum.toString(8).padStart(6, '0')}\0 `), 148)
    chunks.push(header)
    if (padded > 0) {
      const body = new Uint8Array(padded)
      body.set(data)
      chunks.push(body)
    }
  }
  chunks.push(new Uint8Array(1024))
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const tar = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    tar.set(chunk, offset)
    offset += chunk.length
  }
  return gzipSync(tar)
}

export interface ReleaseState {
  version: string
  archiveName: string
  archive: Uint8Array
  checksum?: string
}

export function releaseFetch(state: ReleaseState): {
  fetchImpl: typeof fetch
  calls: string[]
} {
  const calls: string[] = []
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url === 'https://github.com/cli/cli/releases/latest')
      return new Response(null, {
        status: 302,
        headers: { location: `https://github.com/cli/cli/releases/tag/v${state.version}` },
      })
    if (url === 'https://api.github.com/repos/cli/cli/releases/latest')
      return new Response(JSON.stringify({ tag_name: `v${state.version}` }), { status: 200 })
    if (url.endsWith(`gh_${state.version}_checksums.txt`))
      return new Response(`${state.checksum ?? sha256(state.archive)}  ${state.archiveName}\n`)
    if (url.endsWith(`/${state.archiveName}`)) return new Response(new Uint8Array(state.archive))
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
