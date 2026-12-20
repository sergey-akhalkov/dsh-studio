/**
 * Bounded, synchronous inspection of a DSH tool result. This module is pure:
 * it imports nothing, so it stays inside the host-handler import boundary.
 */

export interface ToolResultLike {
  readonly isError?: unknown
  readonly error?: { readonly message?: unknown }
  readonly content?: unknown
  readonly value?: unknown
}

export interface ToolResultTextWindow {
  /** The first `limit` characters of the canonical result text. */
  readonly text: string
  /** The full canonical result text length, without joining or copying it. */
  readonly totalChars: number
  /** Whether `text` is the whole canonical result text. */
  readonly complete: boolean
}

function errorMessageOf(result: ToolResultLike): string {
  const message = result.error?.message
  return typeof message === 'string' ? message : ''
}

/** The canonical result text, bounded to `limit` characters without copying the whole payload. */
export function boundedToolResultText(result: ToolResultLike, limit: number): ToolResultTextWindow {
  if (result.isError === true) {
    const message = errorMessageOf(result)
    return {
      text: message.slice(0, limit),
      totalChars: message.length,
      complete: message.length <= limit,
    }
  }
  const content = Array.isArray(result.content) ? result.content : []
  let totalChars = 0
  let blocks = 0
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const text = (block as { readonly text?: unknown }).text
    if ((block as { readonly type?: unknown }).type !== 'text' || typeof text !== 'string') continue
    totalChars += (blocks === 0 ? 0 : 1) + text.length
    blocks += 1
  }
  let remaining = Math.max(0, limit)
  const parts: string[] = []
  for (const block of content) {
    if (remaining <= 0) break
    if (typeof block !== 'object' || block === null) continue
    const text = (block as { readonly text?: unknown }).text
    if ((block as { readonly type?: unknown }).type !== 'text' || typeof text !== 'string') continue
    if (parts.length > 0) {
      parts.push('\n')
      remaining -= 1
      if (remaining <= 0) break
    }
    const slice = text.slice(0, remaining)
    parts.push(slice)
    remaining -= slice.length
  }
  const text = parts.join('')
  return { text, totalChars, complete: totalChars <= limit }
}

/** Exact UTF-8 byte length of the canonical result text without joining its blocks. */
export function toolResultByteLength(result: ToolResultLike): number {
  if (result.isError === true) return Buffer.byteLength(errorMessageOf(result), 'utf8')
  const content = Array.isArray(result.content) ? result.content : []
  let bytes = 0
  let blocks = 0
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const text = (block as { readonly text?: unknown }).text
    if ((block as { readonly type?: unknown }).type !== 'text' || typeof text !== 'string') continue
    bytes += (blocks === 0 ? 0 : 1) + Buffer.byteLength(text, 'utf8')
    blocks += 1
  }
  return bytes
}

export interface BoundedToolResultMetadata {
  /** Bounded result text window handed to synchronous metadata consumers. */
  readonly detail: string
  /** Exact byte length when it was cheap to compute; otherwise undefined and deferred. */
  readonly bytes?: number
  readonly totalChars: number
  readonly truncated: boolean
  /** Whether `bytes` still needs the background exact computation. */
  readonly needsExactBytes: boolean
}

/**
 * Extract only bounded metadata from a tool result on the handler path. Exact
 * byte length for an oversized payload is deferred to a background task.
 */
export function boundedToolResultMetadata(
  result: ToolResultLike,
  options: {
    readonly detailChars?: number
    readonly exactBytesLimit?: number
    readonly maxRecordBytes?: number
  } = {},
): BoundedToolResultMetadata {
  const detailChars = options.detailChars ?? 500
  const exactBytesLimit = options.exactBytesLimit ?? 16_384
  const maxRecordBytes = options.maxRecordBytes ?? 4096
  const window = boundedToolResultText(result, detailChars)
  if (window.totalChars <= exactBytesLimit) {
    const bytes = toolResultByteLength(result)
    return {
      detail: window.text,
      bytes,
      totalChars: window.totalChars,
      truncated: bytes > maxRecordBytes,
      needsExactBytes: false,
    }
  }
  return {
    detail: window.text,
    totalChars: window.totalChars,
    truncated: true,
    needsExactBytes: true,
  }
}

/** A bounded JSON rendering that never serializes more than `limit` characters. */
export function boundedJsonText(value: unknown, limit = 4096): string {
  if (limit <= 0) return ''
  const seen = new Set<object>()
  const out: string[] = []
  let remaining = limit
  const emit = (text: string): boolean => {
    if (remaining <= 0) return false
    const piece = text.slice(0, Math.max(0, remaining))
    if (piece.length === 0) return false
    out.push(piece)
    remaining -= piece.length
    return remaining > 0
  }
  const render = (entry: unknown, depth: number): void => {
    if (remaining <= 0) return
    if (entry === null) {
      emit('null')
      return
    }
    if (typeof entry === 'string') {
      emit(JSON.stringify(entry.slice(0, remaining)))
      return
    }
    if (typeof entry === 'number' || typeof entry === 'boolean') {
      emit(String(entry))
      return
    }
    if (typeof entry !== 'object') {
      emit('""')
      return
    }
    if (depth > 6 || seen.has(entry)) {
      emit('"…"')
      return
    }
    seen.add(entry)
    if (Array.isArray(entry)) {
      emit('[')
      let first = true
      for (const item of entry) {
        if (remaining <= 0) break
        if (!first) emit(',')
        first = false
        render(item, depth + 1)
      }
      emit(']')
      seen.delete(entry)
      return
    }
    emit('{')
    let first = true
    for (const key in entry as Record<string, unknown>) {
      if (remaining <= 0) break
      if (!Object.hasOwn(entry, key)) continue
      if (!first) emit(',')
      first = false
      if (!emit(`${JSON.stringify(key)}:`)) break
      render((entry as Record<string, unknown>)[key], depth + 1)
    }
    emit('}')
    seen.delete(entry)
  }
  render(value, 0)
  return out.join('')
}

/** Bounded worker-receipt text: content text plus a bounded rendering of the value. */
export function boundedWorkerReceiptText(result: ToolResultLike, limit = 20_000): string {
  const window = boundedToolResultText(result, limit)
  const remaining = limit - window.text.length - 1
  if (remaining <= 0) return window.text.slice(0, limit)
  const suffix = boundedJsonText(result.value ?? '', remaining)
  return `${window.text}\n${suffix}`.slice(0, limit)
}
