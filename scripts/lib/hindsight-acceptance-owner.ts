/** Real interactive WebAuthn owner enrollment for the two-voter acceptance cluster. */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface AcceptanceOwnerRegistration {
  readonly credentialId: string
  readonly publicKey: string
  readonly rpId: string
  readonly origin: string
  readonly userVerified: boolean
  readonly label?: string
}

export interface AcceptanceOwnerRequestView {
  readonly state: 'pending' | 'completed' | 'failed'
  readonly registration?: AcceptanceOwnerRegistration
  readonly error?: { readonly code?: string; readonly message?: string }
}

export interface AcceptanceOwnerVerificationService {
  readonly origin: string
  readonly rpId: string
  start(): Promise<{ readonly state: string; readonly error?: { readonly message?: string } }>
  stop(): Promise<void>
  beginRegistration(input?: { readonly label?: string }): {
    readonly requestId: string
    readonly url: string
    readonly expiresAt: number
  }
  getRequest(requestId: string): AcceptanceOwnerRequestView | undefined
  verify(
    proof: unknown,
    message: string,
    device: Record<string, unknown>,
    config: { readonly clusterId: string; readonly rpId: string; readonly origin: string },
  ): boolean
  verifyRegistration?(
    registration: AcceptanceOwnerRegistration,
    config: { readonly clusterId: string; readonly rpId: string; readonly origin: string },
  ): boolean
}

export class OwnerCeremonyBlockedError extends Error {
  readonly blocked = true
}

export async function createAcceptanceOwnerVerification(options: {
  readonly repoRoot: string
  readonly origin: string
  readonly rpId: string
  readonly requestTtlMs?: number
}): Promise<AcceptanceOwnerVerificationService> {
  const module = (await import(
    pathToFileURL(
      join(options.repoRoot, 'packages', 'plugin-remote-agents', 'lib', 'owner-verification.js'),
    ).href
  )) as {
    OwnerVerificationService: new (config: {
      readonly origin: string
      readonly rpId: string
      readonly requestTtlMs?: number
    }) => AcceptanceOwnerVerificationService
  }
  return new module.OwnerVerificationService({
    origin: options.origin,
    rpId: options.rpId,
    ...(options.requestTtlMs === undefined ? {} : { requestTtlMs: options.requestTtlMs }),
  })
}

export async function registerAcceptanceOwnerDevice(options: {
  readonly verification: AcceptanceOwnerVerificationService
  readonly label: string
  readonly openPage: (url: string, prompt: string) => void
  readonly sleep?: (ms: number) => Promise<void>
}): Promise<AcceptanceOwnerRegistration> {
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolvePromise) => setTimeout(resolvePromise, ms)))
  const handle = options.verification.beginRegistration({ label: options.label })
  options.openPage(handle.url, 'enroll this PC as the acceptance owner authenticator')
  for (;;) {
    const view = options.verification.getRequest(handle.requestId)
    if (view?.state === 'failed') {
      throw new OwnerCeremonyBlockedError(
        `owner WebAuthn registration failed: ${view.error?.message ?? view.error?.code ?? 'unknown error'}`,
      )
    }
    if (view?.state === 'completed') {
      const registration = view.registration
      if (
        registration === undefined ||
        registration.userVerified !== true ||
        registration.rpId !== options.verification.rpId ||
        registration.origin !== options.verification.origin
      ) {
        throw new Error(
          'owner WebAuthn registration returned incomplete or unverified device evidence',
        )
      }
      return registration
    }
    if (Date.now() >= handle.expiresAt) {
      throw new OwnerCeremonyBlockedError(
        'owner WebAuthn registration ceremony was not completed before expiry',
      )
    }
    await sleep(500)
  }
}
