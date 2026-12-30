import { type HindsightSettingsWorkflow, HindsightWorkflowError } from '../lib/index.js'
import type { HindsightHostApi } from '../src/client/api.js'
import { HindsightApiError } from '../src/client/api.js'

function mapError(error: unknown): never {
  if (error instanceof HindsightWorkflowError) {
    throw new HindsightApiError(error.code, error.message, error.status, error.details)
  }
  if (error instanceof Error) {
    throw new HindsightApiError('workflow-error', error.message, 500)
  }
  throw new HindsightApiError('workflow-error', 'workflow failed', 500)
}

/** Direct in-process adapter mirroring the real Host HTTP route contract for journey tests. */
export function createWorkflowClientApi(workflow: HindsightSettingsWorkflow): HindsightHostApi {
  const guard = async <T>(task: () => Promise<T> | T): Promise<T> => {
    try {
      return await task()
    } catch (error) {
      mapError(error)
    }
  }
  return {
    getStatus: () => guard(() => workflow.getStatus()),
    getCredentials: (input) => guard(() => workflow.getCredentialStatus(input)),
    verifyRepository: (input) => guard(() => workflow.verifyRepository(input)),
    saveStandaloneSettings: (input) => guard(() => workflow.saveStandaloneSettings(input)),
    writeStandaloneCredential: (kind, value) =>
      guard(() => workflow.writeStandaloneCredential(kind, value)),
    beginOwner: (input) => guard(() => workflow.beginOwnerApproval(input)),
    getOwnerStatus: (requestId) => guard(() => workflow.getOwnerStatus(requestId)),
    cancelOwner: (requestId) => guard(() => workflow.cancelOwner(requestId)),
    browserUnavailable: (requestId, message) =>
      guard(() => workflow.browserUnavailableOwner(requestId, message)),
    consumeOwner: (requestId, options = {}) =>
      guard(() =>
        workflow.consumeOwnerApproval(requestId, {
          ...(options.value === undefined ? {} : { value: options.value }),
          ...(options.operation === undefined ? {} : { expectedOperation: options.operation }),
          ...(options.kind === undefined ? {} : { expectedCredentialKind: options.kind }),
        }),
      ),
    saveSettingsWithOwner: (requestId) =>
      guard(() => workflow.consumeOwnerApproval(requestId, { expectedOperation: 'settings.save' })),
    initializeWithOwner: (requestId) =>
      guard(() => workflow.consumeOwnerApproval(requestId, { expectedOperation: 'initialize' })),
    writeCredentialWithOwner: (input) =>
      guard(() =>
        workflow.consumeOwnerApproval(input.requestId, {
          value: input.value,
          expectedOperation: 'credential.write',
          expectedCredentialKind: input.kind,
        }),
      ),
    recovery: (action) => guard(() => workflow.runRecovery(action)),
  }
}
