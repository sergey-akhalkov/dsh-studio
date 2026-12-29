import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  adminAction,
  beginAdminAssertion,
  beginOwnerRegistration,
  failOwnerRequest,
  waitForOwnerRequest,
} from './api.js'
import { openOwnerPage } from './browser.js'
import { captureFocusRestorer } from './focus.js'
import type { Translate } from './locale.js'
import { nativeWorkspacesStatus } from './native-workspaces/controller.js'
import { joinPresentation, joinRetryMode, LanJoinClient } from './onboarding.js'
import { type NodeRole, roleChangeKinds, roleLabel, roleOfNode } from './roles.js'
import {
  codeGroups,
  joinWizardStep,
  localNodeRole,
  networkPcCount,
  networkSetupStage,
  ownerDisplayName,
  pcDisplayName,
  roleTargetFor,
  SETTINGS_TABS,
  type SettingsTab,
  trustedPcOnline,
  wizardPendingPairing,
} from './settings-model.js'
import {
  type HostRuntime,
  preferredOwnerCredential,
  setPreferredOwnerCredential,
  workspacesFlag,
} from './state.js'
import type { AdminStatus, OwnerDevice } from './types.js'

export interface SettingsProps {
  readonly host: HostRuntime
  readonly t: Translate
}

type PendingPairing = NonNullable<AdminStatus['pendingPairings']>[number]

const TAB_LABELS: Record<SettingsTab, string> = {
  overview: 'Overview',
  computers: 'Computers',
  keys: 'Keys and access',
  advanced: 'Advanced',
}

const ROLE_DESCRIPTIONS: Record<NodeRole, string> = {
  voter: 'Keeps network trust and takes part in leader election.',
  worker: 'Runs sessions and shares its Workspaces.',
  both: 'Keeps network trust and runs sessions.',
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function MonitorGlyph(): ReactNode {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="1.8" y="2.8" width="12.4" height="8.2" rx="1.4" />
      <path d="M5.4 13.2h5.2M8 11v2.2" />
    </svg>
  )
}

function KeyGlyph(): ReactNode {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="5.4" cy="8" r="2.7" />
      <path d="M8.1 8h5.9M11.4 8v2.2M13.4 8v1.6" />
    </svg>
  )
}

function ShieldGlyph(): ReactNode {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.8 13 3.8v3.6c0 3-2 5.5-5 6.8-3-1.3-5-3.8-5-6.8V3.8L8 1.8Z" />
      <path d="m5.6 8 1.7 1.7 3.1-3.3" />
    </svg>
  )
}

function LargeCheckGlyph(): ReactNode {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12.5 4.4 4.4L19 7.5" />
    </svg>
  )
}

function SmallCheckGlyph(): ReactNode {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m2.5 6.3 2.2 2.2 4.8-5" />
    </svg>
  )
}

function InfoGlyph(): ReactNode {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v3.4M8 4.9v.2" />
    </svg>
  )
}

function SetupIllustration(): ReactNode {
  return (
    <svg viewBox="0 0 168 124" fill="none" role="presentation">
      <rect
        x="8"
        y="22"
        width="76"
        height="50"
        rx="7"
        className="ra-ill-fill ra-ill-accent"
        strokeWidth="1.5"
      />
      <path
        d="M32 84h28M46 72v12"
        className="ra-ill-line"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="46" cy="47" r="9" className="ra-ill-fill ra-ill-accent" strokeWidth="1.5" />
      <path
        d="M42 47l3 3 5-6"
        className="ra-ill-accent"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="96"
        y="44"
        width="64"
        height="42"
        rx="6"
        className="ra-ill-fill"
        stroke="var(--dsw-alias-border-l2,#30333c)"
        strokeWidth="1.5"
      />
      <path
        d="M114 96h28M128 86v10"
        className="ra-ill-line"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <rect x="108" y="56" width="40" height="4" rx="2" className="ra-ill-soft" />
      <rect x="108" y="65" width="26" height="4" rx="2" className="ra-ill-soft" />
      <path
        d="M88 47c6 0 4 2 8-2M88 56c6 0 4-2 8 2"
        className="ra-ill-accent"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="3 3"
      />
    </svg>
  )
}

export function RemoteSettings(props: SettingsProps): ReactNode {
  const t = props.t
  const state = useSyncExternalStore(props.host.state.subscribe, props.host.state.getSnapshot)
  const catalog = useSyncExternalStore(props.host.catalog.subscribe, props.host.catalog.getSnapshot)
  const flag = useSyncExternalStore(workspacesFlag.subscribe, workspacesFlag.getSnapshot)
  const nativeAdapter = useSyncExternalStore(
    nativeWorkspacesStatus.subscribe,
    nativeWorkspacesStatus.getSnapshot,
  )
  const preferred = useSyncExternalStore(
    preferredOwnerCredential.subscribe,
    preferredOwnerCredential.getSnapshot,
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [role, setRole] = useState('voter')
  const [ownerLabel, setOwnerLabel] = useState('')
  const [invitationText, setInvitationText] = useState<string>('')
  const [pairingCode, setPairingCode] = useState<Record<string, string>>({})
  const [roleTargets, setRoleTargets] = useState<Record<string, NodeRole>>({})
  const [tab, setTab] = useState<SettingsTab>('overview')
  const [editingNode, setEditingNode] = useState<string | null>(null)
  const [addingKey, setAddingKey] = useState(false)
  const [wizard, setWizard] = useState(false)
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4>(1)
  const [wizardInvitation, setWizardInvitation] = useState<string | undefined>(undefined)
  const [joinFlow, setJoinFlow] = useState(false)
  const [joinStep, setJoinStep] = useState<1 | 2 | 3 | 4>(1)
  const [joinDismissed, setJoinDismissed] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const admin = state.admin as AdminStatus | undefined
  const join = state.join
  const joinView = joinPresentation(join)
  const joinClient = new LanJoinClient((body) => adminAction(body))
  const owners = admin?.owners ?? []
  const trustedNodes = admin?.trustedNodes ?? []
  const pendingPairings = admin?.pendingPairings ?? []
  const peers = catalog.peers
  const signingCredential =
    owners.find((owner) => owner.credentialId === preferred)?.credentialId ??
    owners[0]?.credentialId
  const configured = admin?.configured === true || state.configured
  const localNodeId = admin?.nodeId ?? state.localNodeId
  const localRole = localNodeRole(admin, localNodeId)
  const localIsLeader = localNodeId !== undefined && admin?.leaderId === localNodeId

  useEffect(() => {
    if (!joinView.polling) return
    let active = true
    const timer = setInterval(() => {
      void (async () => {
        try {
          await joinClient.poll()
          if (active) await props.host.refresh()
        } catch {
          // The next refresh surfaces a transport or admission error state.
        }
      })()
    }, 1200)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [joinView.polling, join?.stage, props.host])

  useEffect(() => {
    if (!wizard && !joinFlow) return
    headingRef.current?.focus({ preventScroll: true })
  }, [wizard, wizardStep, joinFlow, joinStep])

  useEffect(() => {
    if (!joinFlow) return
    const stage = join?.stage
    if (stage === 'joined') setJoinStep(4)
    else if (stage === 'awaiting-approval' || stage === 'confirmed' || stage === 'syncing') {
      setJoinStep((previous) => (previous < 3 ? 3 : previous))
    } else if (stage === 'requested') {
      setJoinStep((previous) => (previous === 1 ? 2 : previous))
    }
  }, [joinFlow, join?.stage])

  useEffect(() => {
    if (configured || wizard || joinFlow || joinDismissed) return
    const step = joinWizardStep(join?.stage)
    if (step === 1) return
    setJoinStep(step)
    setJoinFlow(true)
  }, [configured, wizard, joinFlow, joinDismissed, join?.stage])

  useEffect(() => {
    if (!wizard || wizardStep < 3 || wizardInvitation === undefined) return
    const invitations = admin?.pendingPairings ?? []
    if (invitations.some((item) => item.invitationId === wizardInvitation)) return
    setWizardInvitation(undefined)
    setWizardStep(2)
    setError(t('The join request is no longer active. Check the code on the new PC again.'))
  }, [admin?.pendingPairings, t, wizard, wizardInvitation, wizardStep])

  const run = async (action: () => Promise<void>): Promise<boolean> => {
    const restoreFocus = captureFocusRestorer()
    setBusy(true)
    setError(null)
    setNotice(null)
    let ok = false
    try {
      await action()
      await props.host.refresh()
      ok = true
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
      restoreFocus()
    }
    return ok
  }

  const assertWithOwner = async (input: {
    readonly action: string
    readonly registration?: unknown
    readonly targetCredentialId?: string
    readonly nodeId?: string
    readonly invitationId?: string
  }): Promise<unknown> => {
    if (signingCredential === undefined) {
      throw new Error(t('No trusted owner device is available to prove this action'))
    }
    const handle = await beginAdminAssertion({
      ...input,
      credentialId: signingCredential,
    })
    try {
      openOwnerPage(handle.url, t)
    } catch (browserError) {
      await failOwnerRequest(handle.requestId, 'missing-browser', messageOf(browserError)).catch(
        () => undefined,
      )
      throw browserError
    }
    const view = await waitForOwnerRequest(handle.requestId)
    if (view.proof === undefined) throw new Error(t('owner verification returned no proof'))
    return view.proof
  }

  const enrollOwner = async (): Promise<void> => {
    const handle = await beginOwnerRegistration(ownerLabel.trim() || undefined)
    try {
      openOwnerPage(handle.url, t)
    } catch (browserError) {
      await failOwnerRequest(handle.requestId, 'missing-browser', messageOf(browserError)).catch(
        () => undefined,
      )
      throw browserError
    }
    const view = await waitForOwnerRequest(handle.requestId)
    if (view.registration === undefined) {
      throw new Error(t('registration returned no credential'))
    }
    const registration = view.registration
    if (!configured) {
      await adminAction({
        action: 'configure',
        role,
        ...(ownerLabel.trim() === '' ? {} : { label: ownerLabel.trim() }),
        bootstrapOwner: { registration, localConfirmation: true },
      })
      setNotice(t('Network created with a confirmation key.'))
      setOwnerLabel('')
      return
    }
    const proof = await assertWithOwner({ action: 'owner.add', registration })
    await adminAction({ action: 'owner.add', registration, proof })
    setNotice(t('Confirmation key added.'))
    setOwnerLabel('')
  }

  const startLanScan = async (): Promise<void> => {
    await joinClient.scan()
  }

  const requestToJoin = async (targetNodeId: string): Promise<void> => {
    await joinClient.requestToJoin(targetNodeId)
  }

  const confirmLanJoin = async (): Promise<void> => {
    const current = props.host.state.getSnapshot().join
    await joinClient.confirmCode(current?.code)
  }

  const retryLanJoin = async (): Promise<void> => {
    await joinClient.cancel()
    await joinClient.scan()
  }

  const retryLanPoll = async (): Promise<void> => {
    await joinClient.poll()
    await props.host.refresh()
  }

  const approveLanJoin = async (pending: PendingPairing): Promise<void> => {
    const code = pending.code ?? ''
    if (code === '') throw new Error(t('The matching code is not available yet'))
    const proof = await assertWithOwner({
      action: 'join.approve',
      invitationId: pending.invitationId,
    })
    await joinClient.approve(pending.invitationId, code, proof)
    setNotice(t('PC approved and added to the network.'))
  }

  const removeOwner = async (owner: OwnerDevice): Promise<void> => {
    const label = ownerDisplayName(owner, t('Unnamed key'))
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Revoke owner device {label}?', { label }))
    ) {
      return
    }
    const proof = await assertWithOwner({
      action: 'owner.remove',
      targetCredentialId: owner.credentialId,
    })
    await adminAction({ action: 'owner.remove', credentialId: owner.credentialId, proof })
    setNotice(t('Confirmation key removed.'))
  }

  const createInvitation = async (): Promise<void> => {
    const result = await adminAction<{ invitation: unknown }>({ action: 'invite' })
    setInvitationText(JSON.stringify(result.invitation))
    setNotice(t('Pairing invitation created. Share it with the joining PC.'))
  }

  const confirmPairing = async (invitationId: string): Promise<void> => {
    const code = (pairingCode[invitationId] ?? '').trim()
    if (code === '') throw new Error(t('Enter the code shown on the joining PC'))
    await adminAction({ action: 'pair.confirm', invitationId, code })
    setNotice(t('Pairing confirmation recorded.'))
  }

  const denyPairing = async (invitationId: string, name: string): Promise<void> => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Deny pairing request from {node}?', { node: name }))
    ) {
      return
    }
    await adminAction({ action: 'pair.deny', invitationId })
    setNotice(t('Pairing request from {node} denied.', { node: name }))
  }

  const revokeNode = async (nodeId: string, name: string): Promise<void> => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Revoke paired PC {node}?', { node: name }))
    )
      return
    const proof = await assertWithOwner({ action: 'revoke', nodeId })
    await adminAction({ action: 'revoke', nodeId, proof })
    setNotice(t('Node {node} revoked.', { node: name }))
  }

  const changeRole = async (nodeId: string, name: string, target: NodeRole): Promise<void> => {
    const current = roleOfNode(admin?.voters, admin?.workers, nodeId)
    if (current === target) {
      setNotice(t('Role for {node} is already {role}.', { node: name, role: t(roleLabel(target)) }))
      return
    }
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        t(
          'Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.',
          { node: name, current: t(roleLabel(current)), target: t(roleLabel(target)) },
        ),
      )
    ) {
      return
    }
    const proofs: Record<string, unknown> = {}
    for (const kind of roleChangeKinds(current, target)) {
      proofs[kind] = await assertWithOwner({ action: kind, nodeId })
    }
    await adminAction({ action: 'node.role', nodeId, role: target, proofs })
    setNotice(t('Role for {node} updated to {role}.', { node: name, role: t(roleLabel(target)) }))
  }

  const openWizard = (): void => {
    setNotice(null)
    setError(null)
    setWizardInvitation(undefined)
    setWizardStep(1)
    setWizard(true)
  }

  const closeWizard = (goTo?: SettingsTab): void => {
    setWizard(false)
    setWizardStep(1)
    setWizardInvitation(undefined)
    if (goTo !== undefined) setTab(goTo)
  }

  const wizardPending = wizardPendingPairing(pendingPairings, wizardStep, wizardInvitation)

  const approveWizard = async (): Promise<void> => {
    if (wizardPending === undefined) return
    const ok = await run(() => approveLanJoin(wizardPending))
    if (ok) setWizardStep(4)
  }

  const openJoinFlow = (): void => {
    setNotice(null)
    setError(null)
    setJoinDismissed(false)
    const stage = props.host.state.getSnapshot().join?.stage
    const step = joinWizardStep(stage)
    setJoinStep(step)
    setJoinFlow(true)
    if (step === 1 && stage !== 'scanning') void run(startLanScan)
  }

  const leaveJoinFlow = (cancelActive: boolean): void => {
    void (async () => {
      if (cancelActive) {
        const snapshot = props.host.state.getSnapshot().join
        if (
          snapshot?.stage === 'scanning' ||
          snapshot?.stage === 'requested' ||
          snapshot?.stage === 'awaiting-approval' ||
          snapshot?.stage === 'confirmed'
        ) {
          await run(async () => {
            if (snapshot.stage === 'scanning') await joinClient.stopScan()
            else await joinClient.cancel()
          })
        }
      }
      setJoinDismissed(true)
      setJoinFlow(false)
      setJoinStep(1)
      setTab('overview')
    })()
  }

  const requestJoinTarget = async (nodeId: string): Promise<void> => {
    const ok = await run(() => requestToJoin(nodeId))
    if (ok) setJoinStep(2)
  }

  const confirmJoinCode = async (): Promise<void> => {
    const ok = await run(confirmLanJoin)
    if (ok) setJoinStep(3)
  }

  const retryJoinNewRequest = async (): Promise<void> => {
    const ok = await run(retryLanJoin)
    if (ok) setJoinStep(1)
  }

  const finishJoinFlow = (): void => {
    void run(async () => {
      await props.host.refresh()
    })
    setJoinDismissed(false)
    setJoinFlow(false)
    setJoinStep(1)
    setTab('overview')
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const index = SETTINGS_TABS.indexOf(tab)
    const next =
      SETTINGS_TABS[
        (index + (event.key === 'ArrowRight' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length
      ]
    if (next === undefined) return
    setTab(next)
    if (typeof document !== 'undefined') document.getElementById(`ra-tab-${next}`)?.focus()
  }

  const renderNotices = (): ReactNode => (
    <>
      {notice === null ? null : (
        <div className="ra-settings-notice ok" role="status">
          {notice}
        </div>
      )}
      {error === null ? null : (
        <div className="ra-settings-notice error" role="alert">
          {error}
        </div>
      )}
      {state.owner?.error === undefined ? null : (
        <div className="ra-settings-notice error" role="alert">
          {t('Owner verification unavailable: {code} — {message}', {
            code: state.owner.error.code,
            message: state.owner.error.message,
          })}
        </div>
      )}
      {busy ? (
        <div className="ra-settings-notice" role="status">
          {t('Working…')}
        </div>
      ) : null}
    </>
  )

  const renderSteps = (
    current: number,
    items: readonly (readonly [string, string])[],
    label: string,
  ): ReactNode => (
    <ol className="ra-wsteps" aria-label={label}>
      {items.map(([title, sub], index) => {
        const step = index + 1
        const stateClass = step === current ? ' active' : step < current ? ' done' : ''
        return (
          <li
            key={title}
            className={`ra-wstep${stateClass}`}
            aria-current={step === current ? 'step' : undefined}
          >
            <span className="ra-wnum" aria-hidden="true">
              {step < current ? '✓' : String(step)}
            </span>
            <span>
              <b>{title}</b>
              <small>{sub}</small>
            </span>
          </li>
        )
      })}
    </ol>
  )

  const renderJoinError = (): ReactNode => (
    <>
      {joinView.state === 'denied' ? (
        <>
          <h3>{t('Connection declined')}</h3>
          <p>
            {join?.error?.code === 'node-revoked'
              ? t('This PC was revoked from the cluster.')
              : t('The trusted PC denied this join request.')}
          </p>
          <div className="ra-wactions">
            <button
              type="button"
              className="ra-btn ra-btn-ghost left"
              disabled={busy}
              onClick={() => leaveJoinFlow(true)}
            >
              {t('Cancel')}
            </button>
            {joinRetryMode(join) === 'new-request' ? (
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={busy}
                onClick={() => void retryJoinNewRequest()}
              >
                {t('Find clusters and retry')}
              </button>
            ) : null}
          </div>
        </>
      ) : joinView.state === 'expired' ? (
        <>
          <h3>{t('Request expired')}</h3>
          <p>{t('The join request expired. Start a new request.')}</p>
          <div className="ra-wactions">
            <button
              type="button"
              className="ra-btn ra-btn-ghost left"
              disabled={busy}
              onClick={() => leaveJoinFlow(true)}
            >
              {t('Cancel')}
            </button>
            {joinRetryMode(join) === 'new-request' ? (
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={busy}
                onClick={() => void retryJoinNewRequest()}
              >
                {t('Find clusters and retry')}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <h3>{t('Connection failed')}</h3>
          <p>
            {t('Join failed: {message}', { message: join?.error?.message ?? t('unknown error') })}
          </p>
          <div className="ra-wactions">
            <button
              type="button"
              className="ra-btn ra-btn-ghost left"
              disabled={busy}
              onClick={() => leaveJoinFlow(true)}
            >
              {t('Cancel')}
            </button>
            {joinRetryMode(join) === 'new-request' ? (
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={busy}
                onClick={() => void retryJoinNewRequest()}
              >
                {t('Find clusters and retry')}
              </button>
            ) : (
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={busy}
                onClick={() => void run(retryLanPoll)}
              >
                {t('Retry join')}
              </button>
            )}
          </div>
        </>
      )}
    </>
  )

  if (wizard) {
    const pending = wizardPending
    const pendingCode = pending?.code
    const canMatch =
      pending !== undefined && pendingCode !== undefined && pending.joinerConfirmed === true
    const signingOwner = owners.find((owner) => owner.credentialId === signingCredential)
    const ownerName =
      signingOwner === undefined
        ? t('Confirmation key')
        : ownerDisplayName(signingOwner, t('Confirmation key'))
    const wizardItems: readonly (readonly [string, string])[] = [
      [t('New PC'), t('Open settings on it')],
      [t('Check code'), t('It must match')],
      [t('Confirmation'), t('Windows Hello or key')],
      [t('Done'), t('PC is on your network')],
    ]
    return (
      <div className="ra-settings ra-set">
        <section className="ra-wizard" aria-labelledby="ra-wizard-title">
          <div className="ra-wizard-head">
            <div>
              <h2 ref={headingRef} tabIndex={-1} id="ra-wizard-title">
                {t('Connect a new PC')}
              </h2>
              <p>
                {t(
                  'Four short steps. The code and confirmation protect your network from unknown PCs.',
                )}
              </p>
            </div>
            <button
              type="button"
              className="ra-btn ra-btn-ghost ra-btn-small"
              disabled={busy}
              onClick={() => closeWizard()}
            >
              {t('Cancel')}
            </button>
          </div>
          {renderNotices()}
          <div className="ra-wizard-grid">
            {renderSteps(wizardStep, wizardItems, t('Connection steps'))}
            <div className="ra-wpanel">
              {wizardStep === 1 ? (
                <>
                  <div className="ra-pair-art" aria-hidden="true">
                    <div className="ra-pair-pc">
                      <MonitorGlyph />
                      <b>{t('This PC')}</b>
                      <span>{t('Already on the network')}</span>
                    </div>
                    <span className="ra-pair-arrow">→</span>
                    <div className="ra-pair-pc">
                      <MonitorGlyph />
                      <b>{t('New PC')}</b>
                      <span>{t('Will join the network')}</span>
                    </div>
                  </div>
                  <h3>{t('Open settings on the new PC')}</h3>
                  <p>
                    {t(
                      'On the new PC open the same section and click “Connect this PC”. Then choose this computer in the list.',
                    )}
                  </p>
                  <div className="ra-path-hint">
                    <b>{t('Settings')}</b>
                    <span>→</span>
                    <b>{t('Remote agents')}</b>
                    <span>→</span>
                    <b>{t('Connect this PC')}</b>
                  </div>
                  <div className="ra-wactions">
                    <button
                      type="button"
                      className="ra-btn ra-primary"
                      onClick={() => setWizardStep(2)}
                    >
                      {t('I have opened it on the new PC')}
                    </button>
                  </div>
                </>
              ) : null}
              {wizardStep === 2 ? (
                <>
                  <h3>{t('Check the code on both PCs')}</h3>
                  <p>{t('The new PC shows the same code. Confirm only if all digits match.')}</p>
                  {pending === undefined ? (
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('Waiting for a join request from the new PC…')}
                    </div>
                  ) : pendingCode === undefined ? (
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('Waiting for the matching code…')}
                    </div>
                  ) : (
                    <>
                      <div
                        className="ra-code-card"
                        role="img"
                        aria-label={t('Confirmation code: {code}', { code: pendingCode })}
                      >
                        {codeGroups(pendingCode).map((part, index) => (
                          <span key={`${part}-${index}`}>{part}</span>
                        ))}
                      </div>
                      <p className="ra-micro">
                        {pending.joinerConfirmed === true
                          ? t('The code was confirmed on the new PC.')
                          : t('Waiting for the new PC to confirm the code.')}
                      </p>
                    </>
                  )}
                  <p className="ra-micro">
                    {t(
                      'The code is valid for 10 minutes. If the code differs on the new PC, go back.',
                    )}
                  </p>
                  <div className="ra-wactions">
                    <button
                      type="button"
                      className="ra-btn ra-btn-ghost left"
                      disabled={busy}
                      onClick={() => {
                        setWizardInvitation(undefined)
                        setWizardStep(1)
                      }}
                    >
                      {t('Back')}
                    </button>
                    <button
                      type="button"
                      className="ra-btn ra-primary"
                      disabled={!canMatch || pending === undefined || busy}
                      onClick={() => {
                        if (pending === undefined) return
                        setWizardInvitation(pending.invitationId)
                        setWizardStep(3)
                      }}
                    >
                      {t('Code matches')}
                    </button>
                  </div>
                </>
              ) : null}
              {wizardStep === 3 ? (
                <>
                  <h3>{t('Confirm that it is you')}</h3>
                  <p>
                    {t(
                      'A browser page will open. Confirm with Windows Hello or a hardware key so nobody else can connect a PC to your network.',
                    )}
                  </p>
                  <div className="ra-verify-box">
                    <span className="ra-glyph" aria-hidden="true">
                      <ShieldGlyph />
                    </span>
                    <div>
                      <b>{ownerName}</b>
                      <small>{t('Primary confirmation key')}</small>
                    </div>
                  </div>
                  {signingCredential === undefined ? (
                    <div className="ra-settings-notice error" role="alert">
                      {t(
                        'Owner trust is configured but no trusted owner device is available on this PC.',
                      )}
                    </div>
                  ) : null}
                  <div className="ra-wactions">
                    <button
                      type="button"
                      className="ra-btn ra-btn-ghost left"
                      disabled={busy}
                      onClick={() => {
                        setWizardInvitation(undefined)
                        setWizardStep(2)
                      }}
                    >
                      {t('Back')}
                    </button>
                    <button
                      type="button"
                      className="ra-btn ra-primary"
                      disabled={busy || signingCredential === undefined || pending === undefined}
                      onClick={() => void approveWizard()}
                    >
                      {t('Confirm with a key')}
                    </button>
                  </div>
                </>
              ) : null}
              {wizardStep === 4 ? (
                <>
                  <div className="ra-success-mark" aria-hidden="true">
                    <LargeCheckGlyph />
                  </div>
                  <h3>{t('PC connected')}</h3>
                  <p>
                    {t(
                      'The new PC is now on your network. Its workspaces and sessions are already available in Workspaces.',
                    )}
                  </p>
                  <div className="ra-wactions">
                    <button type="button" className="ra-btn ra-btn-ghost left" onClick={openWizard}>
                      {t('Connect another PC')}
                    </button>
                    <button
                      type="button"
                      className="ra-btn ra-primary"
                      onClick={() => closeWizard('computers')}
                    >
                      {t('Go to Computers')}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    )
  }

  if (joinFlow) {
    const failed =
      joinView.state === 'denied' || joinView.state === 'expired' || joinView.state === 'error'
    const joinItems: readonly (readonly [string, string])[] = [
      [t('Trusted PC'), t('Find on this LAN')],
      [t('Check code'), t('It must match')],
      [t('Approval'), t('On the trusted PC')],
      [t('Done'), t('PC is on your network')],
    ]
    return (
      <div className="ra-settings ra-set">
        <section className="ra-wizard" aria-labelledby="ra-join-wizard-title">
          <div className="ra-wizard-head">
            <div>
              <h2 ref={headingRef} tabIndex={-1} id="ra-join-wizard-title">
                {t('Connect this PC')}
              </h2>
              <p>
                {t(
                  'Find a trusted PC on this LAN and ask to join. Discovery only lists PCs and does not grant trust by itself.',
                )}
              </p>
            </div>
            <button
              type="button"
              className="ra-btn ra-btn-ghost ra-btn-small"
              disabled={busy}
              onClick={() => leaveJoinFlow(true)}
            >
              {t('Cancel')}
            </button>
          </div>
          {renderNotices()}
          <div className="ra-wizard-grid">
            {renderSteps(joinStep, joinItems, t('Connection steps'))}
            <div className="ra-wpanel">
              {joinStep === 1 ? (
                <>
                  <h3>{t('Choose a trusted PC')}</h3>
                  <p>{t('It must be on the same local network and already set up.')}</p>
                  {join?.scanning ? (
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('Looking for clusters on this LAN…')}
                    </div>
                  ) : null}
                  {(state.joinTargets ?? []).length > 0 ? (
                    <div className="ra-join-targets">
                      {(state.joinTargets ?? []).map((target) => (
                        <div key={target.nodeId} className="ra-join-target">
                          <span className="ra-glyph" aria-hidden="true">
                            <MonitorGlyph />
                          </span>
                          <div className="ra-pc-main">
                            <div className="ra-pc-name">
                              {target.label.trim() === '' ? t('Unnamed PC') : target.label}
                            </div>
                            <div className="ra-pc-sub">{t('Trusted PC on this LAN')}</div>
                          </div>
                          <button
                            type="button"
                            className="ra-btn ra-primary ra-btn-small"
                            disabled={busy}
                            onClick={() => void requestJoinTarget(target.nodeId)}
                          >
                            {t('Connect')}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {!join?.scanning && (state.joinTargets ?? []).length === 0 ? (
                    <div className="ra-empty-card">
                      <div>
                        <b>{t('No joinable network found yet')}</b>
                        <span>{t('Make sure the trusted PC is on and on the same network.')}</span>
                      </div>
                      <button
                        type="button"
                        className="ra-btn"
                        disabled={busy}
                        onClick={() => void run(startLanScan)}
                      >
                        {t('Search again')}
                      </button>
                    </div>
                  ) : null}
                  {join?.scanning ? (
                    <div className="ra-wactions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost left"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await joinClient.stopScan()
                          })
                        }
                      >
                        {t('Stop searching')}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : null}
              {joinStep === 2 ? (
                failed ? (
                  renderJoinError()
                ) : joinView.state === 'confirm-code' && join?.code !== undefined ? (
                  <>
                    <h3>{t('Check the code on both PCs')}</h3>
                    <p>
                      {t('The trusted PC shows the same code. Confirm only if all digits match.')}
                    </p>
                    <div
                      className="ra-code-card"
                      role="img"
                      aria-label={t('Confirmation code: {code}', { code: join.code })}
                    >
                      {codeGroups(join.code).map((part, index) => (
                        <span key={`${part}-${index}`}>{part}</span>
                      ))}
                    </div>
                    <p className="ra-micro">
                      {t('Compare this code with the trusted PC, then confirm it on both PCs.')}
                    </p>
                    <div className="ra-wactions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost left"
                        disabled={busy}
                        onClick={() => void retryJoinNewRequest()}
                      >
                        {t('Back')}
                      </button>
                      <button
                        type="button"
                        className="ra-btn ra-primary"
                        disabled={busy}
                        onClick={() => void confirmJoinCode()}
                      >
                        {t('Confirm this code')}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('Preparing the matching code…')}
                    </div>
                    <div className="ra-wactions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost left"
                        disabled={busy}
                        onClick={() => leaveJoinFlow(true)}
                      >
                        {t('Cancel')}
                      </button>
                    </div>
                  </>
                )
              ) : null}
              {joinStep === 3 ? (
                failed ? (
                  renderJoinError()
                ) : joinView.state === 'syncing' ? (
                  <>
                    <h3>{t('Connecting to the network')}</h3>
                    <p>{t('Cluster parameters received. Syncing membership and owner trust…')}</p>
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('Working…')}
                    </div>
                    <div className="ra-wactions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost left"
                        disabled={busy}
                        onClick={() => leaveJoinFlow(true)}
                      >
                        {t('Cancel')}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3>{t('Waiting for approval')}</h3>
                    <p>
                      {join?.target === undefined
                        ? t('Waiting for approval on the trusted PC…')
                        : t('Waiting for approval on {pc}…', { pc: join.target.label })}
                    </p>
                    <div className="ra-waiting">
                      <span className="ra-spinner" aria-hidden="true" />
                      {t('The trusted PC will ask you to confirm the code.')}
                    </div>
                    <div className="ra-wactions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost left"
                        disabled={busy}
                        onClick={() => leaveJoinFlow(true)}
                      >
                        {t('Cancel')}
                      </button>
                    </div>
                  </>
                )
              ) : null}
              {joinStep === 4 ? (
                <>
                  <div className="ra-success-mark" aria-hidden="true">
                    <LargeCheckGlyph />
                  </div>
                  <h3>{t('PC connected to the network')}</h3>
                  <p>
                    {t(
                      'This PC is now on the network. Its workspaces and sessions are available in Workspaces.',
                    )}
                  </p>
                  <div className="ra-wactions">
                    <button type="button" className="ra-btn ra-primary" onClick={finishJoinFlow}>
                      {t('Done')}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    )
  }

  const renderOverview = (): ReactNode => {
    const stage = networkSetupStage(owners.length, trustedNodes.length)
    const ready = stage === 'ready'
    const pcCount = networkPcCount(trustedNodes.length)
    return (
      <>
        <section
          className={`ra-setup-card${ready ? ' done' : ''}`}
          aria-labelledby="ra-setup-title"
        >
          <div className="ra-setup-copy">
            <div className="ra-setup-eyebrow">
              {ready ? t('Network ready') : t('Network setup')}
            </div>
            <h3 id="ra-setup-title">
              {ready ? t('Network has {count} PCs', { count: pcCount }) : t('One step left')}
            </h3>
            <p>
              {ready
                ? t('Open sessions and Workspaces of other PCs without switching computers.')
                : t(
                    'Your network is already created on this PC. Connect a second computer to use its sessions and Workspaces here.',
                  )}
            </p>
            <ul className="ra-checklist">
              <li className="ra-checklist-item done">
                <span className="ra-check-mark" aria-hidden="true">
                  <SmallCheckGlyph />
                </span>
                {t('Network created on this PC')}
              </li>
              <li className={`ra-checklist-item${owners.length > 0 ? ' done' : ' todo'}`}>
                <span className="ra-check-mark" aria-hidden="true">
                  {owners.length > 0 ? <SmallCheckGlyph /> : null}
                </span>
                {t('Confirmation key added')}
              </li>
              <li className={`ra-checklist-item${ready ? ' done' : ' todo'}`}>
                <span className="ra-check-mark" aria-hidden="true">
                  {ready ? <SmallCheckGlyph /> : null}
                </span>
                {t('Connect a second PC')}
              </li>
            </ul>
            {stage === 'add-key' ? (
              <button type="button" className="ra-btn ra-primary" onClick={() => setTab('keys')}>
                {t('Add confirmation key')}
              </button>
            ) : (
              <button type="button" className="ra-btn ra-primary" onClick={openWizard}>
                {ready ? t('Connect another PC') : t('Connect PC')}
              </button>
            )}
          </div>
          <div className="ra-setup-art" aria-hidden="true">
            <SetupIllustration />
          </div>
        </section>
        <div className="ra-overview-stack">
          <div className="ra-set-card">
            <div className="ra-setting-row">
              <div>
                <div className="ra-setting-title">{t('Show paired PCs in Workspaces')}</div>
                <div className="ra-setting-desc">
                  {t(
                    'Paired PCs and their workspaces appear in the sidebar above your local workspaces. The local tree stays unchanged.',
                  )}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={flag}
                aria-label={t('Show paired PCs in Workspaces')}
                className="ra-switch"
                disabled={!configured}
                onClick={() => workspacesFlag.set(!flag)}
              >
                <span aria-hidden="true" />
              </button>
            </div>
            {state.configured && nativeAdapter.state === 'incompatible' ? (
              <div className="ra-settings-notice" role="status">
                {t(
                  'Native Workspaces adapter is incompatible with this DSH version; local Workspaces remain available.',
                )}
                {nativeAdapter.reasons.length > 0 ? (
                  <span className="ra-muted"> ({nativeAdapter.reasons.join(', ')})</span>
                ) : null}
              </div>
            ) : null}
            {state.configured && nativeAdapter.state === 'error' ? (
              <div className="ra-settings-notice" role="status">
                {t(
                  'Native Workspaces adapter failed to register; local Workspaces remain available.',
                )}
              </div>
            ) : null}
          </div>
          <div className="ra-set-card">
            <div className="ra-card-line">
              <div>
                <h3>{t('Action confirmation')}</h3>
                <p>
                  {t(
                    'Confirmation keys approve connecting and disconnecting PCs, role changes and other owner actions.',
                  )}
                </p>
              </div>
              <button type="button" className="ra-link-btn" onClick={() => setTab('keys')}>
                {t('Manage keys')}
              </button>
            </div>
          </div>
        </div>
      </>
    )
  }

  const renderOnboarding = (): ReactNode => (
    <div className="ra-onboarding-grid">
      <section className="ra-setup-card ra-option" aria-labelledby="ra-create-title">
        <div className="ra-setup-copy">
          <div className="ra-setup-eyebrow">{t('Network setup')}</div>
          <h3 id="ra-create-title">{t('Create a new network')}</h3>
          <p>
            {t(
              'Create the first network on this PC. Other PCs on this LAN can find it and ask to join from their own Settings page.',
            )}
          </p>
          <label className="ra-field">
            <span>{t('Key name (optional)')}</span>
            <input
              type="text"
              placeholder={t('For example, Windows Hello on this PC')}
              aria-label={t('Key name')}
              value={ownerLabel}
              onChange={(event) => setOwnerLabel(event.target.value)}
            />
          </label>
          <label className="ra-field">
            <span>{t('Role of this PC')}</span>
            <select
              aria-label={t('Role of this PC')}
              value={role}
              onChange={(event) => setRole(event.target.value)}
            >
              <option value="voter">{t(roleLabel('voter'))}</option>
              <option value="worker">{t(roleLabel('worker'))}</option>
              <option value="both">{t(roleLabel('both'))}</option>
            </select>
          </label>
          <button
            type="button"
            className="ra-btn ra-primary"
            disabled={busy || state.owner?.state !== 'running'}
            onClick={() => void run(enrollOwner)}
          >
            {t('Create network with confirmation key')}
          </button>
          <p className="ra-micro">
            {t(
              'A browser page will open to confirm the action with Windows Hello or a hardware key.',
            )}
          </p>
        </div>
      </section>
      <section className="ra-setup-card ra-option" aria-labelledby="ra-join-title">
        <div className="ra-setup-copy">
          <div className="ra-setup-eyebrow">{t('Join a network')}</div>
          <h3 id="ra-join-title">{t('Connect this PC to a network')}</h3>
          <p>
            {t(
              'Find a trusted PC on this LAN and ask to join. Files and sessions stay on this PC.',
            )}
          </p>
          <button type="button" className="ra-btn" onClick={openJoinFlow}>
            {t('Connect this PC')}
          </button>
        </div>
      </section>
    </div>
  )

  const renderConfigured = (): ReactNode => (
    <>
      <div
        className="ra-tabs"
        role="tablist"
        aria-label={t('Remote agents sections')}
        onKeyDown={onTabKeyDown}
      >
        {SETTINGS_TABS.map((item) => (
          <button
            key={item}
            id={`ra-tab-${item}`}
            type="button"
            role="tab"
            aria-selected={tab === item}
            aria-controls={`ra-panel-${item}`}
            tabIndex={tab === item ? 0 : -1}
            className={`ra-tab${tab === item ? ' active' : ''}`}
            onClick={() => setTab(item)}
          >
            {t(TAB_LABELS[item])}
          </button>
        ))}
      </div>
      {SETTINGS_TABS.map((item) => (
        <section
          key={item}
          id={`ra-panel-${item}`}
          className="ra-set-panel"
          role="tabpanel"
          aria-labelledby={`ra-tab-${item}`}
          hidden={tab !== item}
        >
          {item === 'overview'
            ? renderOverview()
            : item === 'computers'
              ? renderComputers()
              : item === 'keys'
                ? renderKeysTab()
                : renderAdvanced()}
        </section>
      ))}
    </>
  )

  const renderComputers = (): ReactNode => {
    const displayLocalRole = localRole === 'none' ? 'voter' : localRole
    return (
      <>
        <div className="ra-tab-head">
          <div>
            <h3>{t('Computers in the network')}</h3>
            <p>{t('These PCs are on your network. Their roles decide what each PC does.')}</p>
          </div>
          <button type="button" className="ra-btn ra-primary" onClick={openWizard}>
            ＋ {trustedNodes.length > 0 ? t('Connect another PC') : t('Connect PC')}
          </button>
        </div>
        {pendingPairings.length > 0 ? (
          <div className="ra-request-list">
            {pendingPairings.map((pending) => {
              const name = pcDisplayName(pending.joinerNodeId, admin, peers, t('New PC'))
              return (
                <div key={pending.invitationId} className="ra-request-card">
                  <div className="ra-request-main">
                    <div className="ra-request-title">
                      {t('Join request')} · {name}
                    </div>
                    <div className="ra-request-sub">
                      {pending.code === undefined ? null : (
                        <>
                          {t('Matching code')}: <code>{pending.code}</code> ·{' '}
                        </>
                      )}
                      {pending.joinerConfirmed === true
                        ? t('Code confirmed on the joining PC')
                        : t('Waiting for the joining PC to confirm the code')}
                    </div>
                  </div>
                  <div className="ra-request-actions">
                    <button
                      type="button"
                      className="ra-btn ra-primary ra-btn-small"
                      disabled={
                        busy ||
                        pending.joinerConfirmed !== true ||
                        pending.code === undefined ||
                        signingCredential === undefined
                      }
                      onClick={() => void run(() => approveLanJoin(pending))}
                    >
                      {t('Approve PC')}
                    </button>
                    <button
                      type="button"
                      className="ra-btn ra-btn-danger-ghost ra-btn-small"
                      disabled={busy}
                      onClick={() => void run(() => denyPairing(pending.invitationId, name))}
                    >
                      {t('Deny')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
        {(state.joinAdmissions ?? [])
          .filter((record) => record.state !== 'approved')
          .map((record) => (
            <div key={record.invitationId} className="ra-settings-notice error" role="status">
              {t('PC {node} admission is awaiting cluster quorum confirmation.', {
                node: record.joinerLabel || record.joinerNodeId,
              })}
            </div>
          ))}
        <div className="ra-pc-list">
          <div className="ra-pc-row">
            <span className="ra-glyph" aria-hidden="true">
              <MonitorGlyph />
            </span>
            <div className="ra-pc-main">
              <div className="ra-pc-name">
                {t('This PC')}
                <span className="ra-chip ra-chip-local">{t('Local PC')}</span>
              </div>
              <div className="ra-pc-sub">
                {localIsLeader ? (
                  <>
                    <span className="ra-role-tag">{t('Leader')}</span>
                    <span aria-hidden="true">·</span>
                  </>
                ) : null}
                <span className="ra-role-tag">{t(roleLabel(displayLocalRole))}</span>
              </div>
            </div>
            <span className="ra-pc-status online">
              <span className="ra-status-dot" aria-hidden="true" />
              {t('Online')}
            </span>
          </div>
          {trustedNodes.map((node) => {
            const name = pcDisplayName(node.nodeId, admin, peers, t('Unnamed PC'))
            const role = roleOfNode(admin?.voters, admin?.workers, node.nodeId)
            const online = trustedPcOnline(node.nodeId, peers)
            const leader = admin?.leaderId === node.nodeId
            const editing = editingNode === node.nodeId
            const target = roleTargetFor(admin, node.nodeId, roleTargets)
            return (
              <div key={node.nodeId} className="ra-pc-block">
                <div className="ra-pc-row">
                  <span className="ra-glyph" aria-hidden="true">
                    <MonitorGlyph />
                  </span>
                  <div className="ra-pc-main">
                    <div className="ra-pc-name">{name}</div>
                    <div className="ra-pc-sub">
                      {leader ? (
                        <>
                          <span className="ra-role-tag">{t('Leader')}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span className="ra-role-tag">
                        {t(roleLabel(role === 'none' ? 'worker' : role))}
                      </span>
                    </div>
                  </div>
                  <span className={`ra-pc-status${online ? ' online' : ''}`}>
                    <span className="ra-status-dot" aria-hidden="true" />
                    {online ? t('Online') : t('Offline')}
                  </span>
                  <span className="ra-pc-actions">
                    <button
                      type="button"
                      className="ra-link-btn"
                      disabled={busy || admin?.configured !== true}
                      onClick={() => {
                        setEditingNode(editing ? null : node.nodeId)
                        setRoleTargets((previous) => ({ ...previous, [node.nodeId]: target }))
                      }}
                    >
                      {t('Change role')}
                    </button>
                    <button
                      type="button"
                      className="ra-link-btn ra-link-danger"
                      disabled={busy || admin?.configured !== true}
                      onClick={() => void run(() => revokeNode(node.nodeId, name))}
                    >
                      {t('Disconnect')}
                    </button>
                  </span>
                </div>
                {editing ? (
                  <div className="ra-role-editor">
                    <p>
                      {t(
                        'What should this PC do on the network? The change is confirmed by a confirmation key.',
                      )}
                    </p>
                    <div
                      className="ra-choice-list"
                      role="radiogroup"
                      aria-label={t('Role for {node}', { node: name })}
                    >
                      {(['voter', 'worker', 'both'] as const).map((option) => (
                        <label key={option} className="ra-choice">
                          <input
                            type="radio"
                            name={`ra-role-${node.nodeId}`}
                            value={option}
                            checked={target === option}
                            onChange={() =>
                              setRoleTargets((previous) => ({ ...previous, [node.nodeId]: option }))
                            }
                          />
                          <span>
                            <b>{t(roleLabel(option))}</b>
                            <small>{t(ROLE_DESCRIPTIONS[option])}</small>
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="ra-role-actions">
                      <button
                        type="button"
                        className="ra-btn ra-btn-ghost ra-btn-small"
                        disabled={busy}
                        onClick={() => setEditingNode(null)}
                      >
                        {t('Cancel')}
                      </button>
                      <button
                        type="button"
                        className="ra-btn ra-primary ra-btn-small"
                        disabled={
                          busy || admin?.configured !== true || signingCredential === undefined
                        }
                        onClick={() =>
                          void run(async () => {
                            await changeRole(node.nodeId, name, target)
                            setEditingNode(null)
                          })
                        }
                      >
                        {t('Save')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {trustedNodes.length === 0 && pendingPairings.length === 0 ? (
          <div className="ra-empty-card">
            <div>
              <b>{t('Only this PC so far')}</b>
              <span>{t('Connect a second computer to work with its sessions and files.')}</span>
            </div>
            <button type="button" className="ra-btn ra-primary" onClick={openWizard}>
              {t('Connect PC')}
            </button>
          </div>
        ) : null}
      </>
    )
  }

  const renderKeysTab = (): ReactNode => (
    <>
      <div className="ra-tab-head">
        <div>
          <h3>{t('Confirmation keys')}</h3>
          <p>
            {t(
              'Use them to confirm connecting and disconnecting PCs, role changes and other owner actions. The private key stays in Windows Hello or a hardware security key.',
            )}
          </p>
        </div>
        <button
          type="button"
          className="ra-btn ra-primary"
          disabled={busy || state.owner?.state !== 'running'}
          onClick={() => setAddingKey(true)}
        >
          ＋ {t('Add key')}
        </button>
      </div>
      {signingCredential === undefined ? (
        <div className="ra-settings-notice error" role="alert">
          {t('Owner trust is configured but no trusted owner device is available on this PC.')}
        </div>
      ) : null}
      {owners.length === 0 ? (
        <div className="ra-empty-card">
          <div>
            <b>{t('No confirmation keys yet')}</b>
            <span>{t('No owner device is enrolled on this cluster.')}</span>
          </div>
        </div>
      ) : (
        <div className="ra-set-card ra-key-list">
          {owners.map((owner) => {
            const name = ownerDisplayName(owner, t('Unnamed key'))
            const primary = owner.credentialId === signingCredential
            return (
              <div key={owner.credentialId} className="ra-key-row">
                <span className="ra-glyph" aria-hidden="true">
                  <KeyGlyph />
                </span>
                <div className="ra-pc-main">
                  <div className="ra-pc-name">
                    {name}
                    {primary ? (
                      <span className="ra-chip ra-chip-primary">{t('Primary')}</span>
                    ) : null}
                  </div>
                  <div className="ra-pc-sub">
                    {t('added {time}', { time: new Date(owner.addedAt).toLocaleString() })}
                  </div>
                </div>
                {!primary ? (
                  <button
                    type="button"
                    className="ra-link-btn"
                    disabled={busy}
                    onClick={() => setPreferredOwnerCredential(owner.credentialId)}
                  >
                    {t('Make primary')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ra-link-btn ra-link-danger"
                  disabled={busy || !configured || owners.length <= 1}
                  title={
                    owners.length <= 1
                      ? t('The last owner device cannot be removed through this surface')
                      : undefined
                  }
                  onClick={() => void run(() => removeOwner(owner))}
                >
                  {t('Remove')}
                </button>
              </div>
            )
          })}
        </div>
      )}
      {addingKey ? (
        <div className="ra-set-card ra-add-key">
          <label className="ra-field">
            <span>{t('Key name (optional)')}</span>
            <input
              type="text"
              placeholder={t('For example, YubiKey 5')}
              aria-label={t('Key name')}
              value={ownerLabel}
              onChange={(event) => setOwnerLabel(event.target.value)}
            />
          </label>
          <div className="ra-role-actions">
            <button
              type="button"
              className="ra-btn ra-btn-ghost ra-btn-small"
              disabled={busy}
              onClick={() => {
                setAddingKey(false)
                setOwnerLabel('')
              }}
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              className="ra-btn ra-primary ra-btn-small"
              disabled={busy || state.owner?.state !== 'running'}
              onClick={() =>
                void (async () => {
                  if (await run(enrollOwner)) setAddingKey(false)
                })()
              }
            >
              {t('Add key')}
            </button>
          </div>
        </div>
      ) : null}
      <div className="ra-info-note" role="note">
        <InfoGlyph />
        <span>
          {t(
            'If you lose every confirmation key, remote recovery is not possible. You will need to reset locally on each PC or restore a verified backup.',
          )}
        </span>
      </div>
    </>
  )

  const renderAdvanced = (): ReactNode => {
    const ownerOrigin = state.owner?.origin ?? admin?.origin ?? 'http://localhost:47823'
    return (
      <>
        <div className="ra-tab-head">
          <div>
            <h3>{t('Advanced')}</h3>
            <p>
              {t(
                'Technical data, manual invitation and reset. You do not need this for everyday use.',
              )}
            </p>
          </div>
        </div>
        <div className="ra-set-card">
          <h3>{t('Technical data')}</h3>
          <dl className="ra-kv">
            <div>
              <dt>{t('This PC ID')}</dt>
              <dd>
                <code>{admin?.nodeId ?? state.localNodeId ?? '—'}</code>
              </dd>
            </div>
            <div>
              <dt>{t('Cluster ID')}</dt>
              <dd>
                <code>{admin?.clusterId ?? '—'}</code>
              </dd>
            </div>
            <div>
              <dt>{t('Fingerprint')}</dt>
              <dd>
                <code>{admin?.fingerprint ?? '—'}</code>
              </dd>
            </div>
            <div>
              <dt>{t('Confirmation page')}</dt>
              <dd>
                <code>{ownerOrigin}</code>{' '}
                <span className="ra-ok-text">{t(state.owner?.state ?? 'stopped')}</span>
              </dd>
            </div>
          </dl>
          <div className="ra-tech-actions">
            <button
              type="button"
              className="ra-btn ra-btn-small"
              disabled={busy}
              onClick={() => void run(createInvitation)}
            >
              {t('Create pairing invitation')}
            </button>
            <span className="ra-micro">{t('Share the invitation JSON with the joining PC.')}</span>
          </div>
          {invitationText === '' ? null : (
            <textarea
              className="ra-code-area"
              readOnly
              aria-label={t('Pairing invitation JSON')}
              value={invitationText}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
          {pendingPairings.map((pending) => {
            const name = pcDisplayName(pending.joinerNodeId, admin, peers, t('New PC'))
            return (
              <div key={pending.invitationId} className="ra-manual-row">
                <span>
                  {t('Joining PC {node} · invitation {id}', {
                    node: name,
                    id: pending.invitationId.slice(0, 8),
                  })}
                  {pending.code === undefined ? null : (
                    <> · {t('code {code}', { code: pending.code })}</>
                  )}
                </span>
                <span className="ra-manual-actions">
                  <input
                    type="text"
                    aria-label={t('Confirmation code for {node}', { node: name })}
                    placeholder={t('Matching code')}
                    value={pairingCode[pending.invitationId] ?? ''}
                    onChange={(event) =>
                      setPairingCode((previous) => ({
                        ...previous,
                        [pending.invitationId]: event.target.value,
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="ra-btn ra-btn-small"
                    disabled={busy}
                    onClick={() => void run(() => confirmPairing(pending.invitationId))}
                  >
                    {t('Confirm matching code')}
                  </button>
                  <button
                    type="button"
                    className="ra-btn ra-btn-danger-ghost ra-btn-small"
                    disabled={busy}
                    onClick={() => void run(() => denyPairing(pending.invitationId, name))}
                  >
                    {t('Deny')}
                  </button>
                </span>
              </div>
            )
          })}
          <h4>{t('Discovered PCs')}</h4>
          {(admin?.candidates ?? []).length === 0 ? (
            <div className="ra-settings-notice">
              {t(
                'No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them.',
              )}
            </div>
          ) : (
            (admin?.candidates ?? []).map((candidate) => (
              <div key={candidate.nodeId} className="ra-manual-row">
                <span>
                  {candidate.label?.trim() ? candidate.label : t('Unnamed PC')}{' '}
                  <span className="ra-muted">
                    {candidate.nodeId}
                    {candidate.host === undefined
                      ? ''
                      : ` · ${candidate.host}${candidate.port === undefined ? '' : `:${String(candidate.port)}`}`}
                    {candidate.seenAt === undefined
                      ? ''
                      : ` · ${t('last seen {time}', { time: new Date(candidate.seenAt).toLocaleString() })}`}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
        <div className="ra-danger-zone">
          <div className="ra-danger-title">{t('Disconnecting and resetting')}</div>
          <div className="ra-danger-row">
            <div>
              <b>{t('Disable cluster setup on this PC')}</b>
              <span>{t('This PC leaves the network. Sessions and files stay in place.')}</span>
            </div>
            <button
              type="button"
              className="ra-btn ra-btn-danger-ghost ra-btn-small"
              disabled={busy}
              onClick={() => {
                if (
                  typeof window !== 'undefined' &&
                  !window.confirm(t('Disable cluster setup on this PC?'))
                )
                  return
                void run(async () => {
                  await adminAction({ action: 'disable' })
                  setNotice(t('Cluster setup disabled.'))
                })
              }}
            >
              {t('Disable cluster setup')}
            </button>
          </div>
          <div className="ra-danger-row">
            <div>
              <b>{t('Reset local trust')}</b>
              <span>{t('You will need to create the network and add keys again.')}</span>
            </div>
            <button
              type="button"
              className="ra-btn ra-btn-danger-ghost ra-btn-small"
              disabled={busy}
              onClick={() => {
                if (
                  typeof window !== 'undefined' &&
                  !window.confirm(
                    t(
                      'Reset local cluster trust? This backs up local cluster files and requires fresh bootstrap.',
                    ),
                  )
                )
                  return
                void run(async () => {
                  await adminAction({ action: 'reset' })
                  setNotice(
                    t('Local cluster state reset. Configure again with a fresh owner device.'),
                  )
                })
              }}
            >
              {t('Reset local trust')}
            </button>
          </div>
        </div>
      </>
    )
  }

  return (
    <div className="ra-settings ra-set">
      <header className="ra-set-hero">
        <div>
          <h2>{t('Remote agents')}</h2>
          <p className="ra-set-lead">
            {t(
              'Your personal network of computers. Connect a second PC to work with its sessions and files without switching computers.',
            )}
          </p>
        </div>
        <span className={`ra-status-pill${configured ? '' : ' is-down'}`} role="status">
          <span className="ra-status-dot" aria-hidden="true" />
          {configured
            ? `${t('Network is running')} · ${networkPcCount(trustedNodes.length)} ${t(networkPcCount(trustedNodes.length) === 1 ? 'PC' : 'PCs')}`
            : t('Network is not set up')}
        </span>
      </header>
      {renderNotices()}
      {!configured ? renderOnboarding() : renderConfigured()}
    </div>
  )
}
