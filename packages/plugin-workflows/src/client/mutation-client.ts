import { parseMutationReceipt, type WorkflowsMutationReceiptView } from '../host/mutation-status.ts'

/** The host's read-only, session-scoped mutation receipt lookup. */
export const MUTATION_RECEIPTS_PATH = '/api/workflows/mutation-receipts'

export function mutationReceiptUrl(session: string, requestId: string): string {
  const query = new URLSearchParams({ session, requestId })
  return `${MUTATION_RECEIPTS_PATH}?${query.toString()}`
}

export function mutationReceiptsUrl(session: string): string {
  const query = new URLSearchParams({ session })
  return `${MUTATION_RECEIPTS_PATH}?${query.toString()}`
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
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
  return record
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
  const record = await readJson(response)
  const receipt = parseMutationReceipt(record.receipt)
  if (receipt === undefined) throw new Error('the host returned an invalid mutation receipt')
  return receipt
}

/**
 * Fetch the session's bounded mutation receipt list. Empty is a truthful empty
 * list; a malformed or failed response is an error, never an assumed list.
 */
export async function fetchMutationReceipts(
  session: string,
): Promise<readonly WorkflowsMutationReceiptView[]> {
  const response = await fetch(mutationReceiptsUrl(session), {
    headers: { accept: 'application/json' },
  })
  const record = await readJson(response)
  if (!Array.isArray(record.receipts)) {
    throw new Error('the host returned an invalid mutation receipt list')
  }
  const receipts: WorkflowsMutationReceiptView[] = []
  for (const value of record.receipts) {
    const receipt = parseMutationReceipt(value)
    if (receipt === undefined) throw new Error('the host returned an invalid mutation receipt')
    receipts.push(receipt)
  }
  return receipts
}
