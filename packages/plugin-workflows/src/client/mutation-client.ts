import {
  parseMutationReceipt,
  type WorkflowsMutationReceiptView,
} from '../shared/mutation-status.ts'

/** The host's read-only, session-scoped mutation receipt lookup. */
export const MUTATION_RECEIPTS_PATH = '/api/workflows/mutation-receipts'

export function mutationReceiptUrl(session: string, requestId: string): string {
  const query = new URLSearchParams({ session, requestId })
  return `${MUTATION_RECEIPTS_PATH}?${query.toString()}`
}

/**
 * Fetch one mutation receipt. An unknown or evicted request identity is an
 * explicit `undefined`; a malformed or failed response is an error, never a
 * guessed phase.
 */
export async function fetchMutationReceipt(
  session: string,
  requestId: string,
): Promise<WorkflowsMutationReceiptView | undefined> {
  const response = await fetch(mutationReceiptUrl(session, requestId), {
    headers: { accept: 'application/json' },
  })
  if (response.status === 404) return undefined
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(`the request failed (${String(response.status)})`)
  }
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  if (!response.ok) {
    const error = record.error
    throw new Error(
      typeof error === 'string' && error !== ''
        ? error
        : `the request failed (${String(response.status)})`,
    )
  }
  const receipt = parseMutationReceipt(record.receipt)
  if (receipt === undefined) throw new Error('the host returned an invalid mutation receipt')
  return receipt
}
