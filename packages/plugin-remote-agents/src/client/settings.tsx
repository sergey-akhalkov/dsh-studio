import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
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
import {
  joinPresentation,
  joinProgressVisible,
  joinRetryMode,
  LanJoinClient,
} from './onboarding.js'
import { type NodeRole, roleChangeKinds, roleLabel, roleOfNode } from './roles.js'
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function RemoteSettings(props: SettingsProps): ReactNode {
  const t = props.t
  const state = useSyncExternalStore(props.host.state.subscribe, props.host.state.getSnapshot)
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

  const admin = state.admin as AdminStatus | undefined
  const join = state.join
  const joinView = joinPresentation(join)
  const joinClient = new LanJoinClient((body) => adminAction(body))
  const owners = admin?.owners ?? []
  const signingCredential =
    owners.find((owner) => owner.credentialId === preferred)?.credentialId ??
    owners[0]?.credentialId
  const configured = admin?.configured === true || state.configured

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

  const run = async (action: () => Promise<void>): Promise<void> => {
    const restoreFocus = captureFocusRestorer()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      await props.host.refresh()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
      restoreFocus()
    }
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
      setNotice(
        t('Cluster configured with owner device {id}.', {
          id: registration.credentialId.slice(0, 8),
        }),
      )
      setOwnerLabel('')
      return
    }
    const proof = await assertWithOwner({ action: 'owner.add', registration })
    await adminAction({ action: 'owner.add', registration, proof })
    setNotice(t('Owner device {id} added.', { id: registration.credentialId.slice(0, 8) }))
    setOwnerLabel('')
  }

  const startLanScan = async (): Promise<void> => {
    await joinClient.scan()
    setNotice(
      t(
        'Looking for clusters on this LAN. Only discovered join targets are listed; discovery grants no trust.',
      ),
    )
  }

  const requestToJoin = async (targetNodeId: string): Promise<void> => {
    const next = await joinClient.requestToJoin(targetNodeId)
    if (next.code !== undefined) {
      setNotice(t('Join request sent. Compare and confirm the matching code on this PC.'))
    }
  }

  const confirmLanJoin = async (): Promise<void> => {
    const current = props.host.state.getSnapshot().join
    await joinClient.confirmCode(current?.code)
    setNotice(t('Code confirmed. Waiting for approval on the trusted PC.'))
  }

  const retryLanJoin = async (): Promise<void> => {
    await joinClient.cancel()
    await joinClient.scan()
    setNotice(t('Discovery restarted. Choose the trusted PC and request to join again.'))
  }

  const cancelLanJoin = async (): Promise<void> => {
    await joinClient.cancel()
    setNotice(t('Join request canceled.'))
  }

  const retryLanPoll = async (): Promise<void> => {
    await joinClient.poll()
    await props.host.refresh()
    setNotice(t('Retrying join provisioning…'))
  }

  const approveLanJoin = async (pending: {
    readonly invitationId: string
    readonly joinerNodeId: string
    readonly code?: string
  }): Promise<void> => {
    const code = pending.code ?? ''
    if (code === '') throw new Error(t('The matching code is not available yet'))
    const proof = await assertWithOwner({
      action: 'join.approve',
      invitationId: pending.invitationId,
    })
    await joinClient.approve(pending.invitationId, code, proof)
    setNotice(t('PC {node} approved and added as a worker.', { node: pending.joinerNodeId }))
  }

  const removeOwner = async (owner: OwnerDevice): Promise<void> => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        t('Revoke owner device {label}?', {
          label: owner.label ?? owner.credentialId.slice(0, 8),
        }),
      )
    ) {
      return
    }
    const proof = await assertWithOwner({
      action: 'owner.remove',
      targetCredentialId: owner.credentialId,
    })
    await adminAction({ action: 'owner.remove', credentialId: owner.credentialId, proof })
    setNotice(t('Owner device removed.'))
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

  const denyPairing = async (invitationId: string, joinerNodeId: string): Promise<void> => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Deny pairing request from {node}?', { node: joinerNodeId }))
    ) {
      return
    }
    await adminAction({ action: 'pair.deny', invitationId })
    setNotice(t('Pairing request from {node} denied.', { node: joinerNodeId }))
  }

  const revokeNode = async (nodeId: string): Promise<void> => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('Revoke paired PC {node}?', { node: nodeId }))
    )
      return
    const proof = await assertWithOwner({ action: 'revoke', nodeId })
    await adminAction({ action: 'revoke', nodeId, proof })
    setNotice(t('Node {node} revoked.', { node: nodeId }))
  }

  const changeRole = async (nodeId: string, target: NodeRole): Promise<void> => {
    const current = roleOfNode(admin?.voters, admin?.workers, nodeId)
    if (current === target) {
      setNotice(
        t('Role for {node} is already {role}.', { node: nodeId, role: t(roleLabel(target)) }),
      )
      return
    }
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        t(
          'Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.',
          { node: nodeId, current: t(roleLabel(current)), target: t(roleLabel(target)) },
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
    setNotice(t('Role for {node} updated to {role}.', { node: nodeId, role: t(roleLabel(target)) }))
  }

  return (
    <div className="ra-settings">
      <h2>{t('Remote agents')}</h2>
      <p>
        {t(
          "Paired PCs elect a leader and expose their real workspaces and sessions inside Workspaces. Remote actions require an owner device verified by this PC's loopback owner page.",
        )}
      </p>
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
      {configured && join?.stage === 'joined' ? (
        <div className="ra-settings-notice ok" role="status">
          {t('This PC joined the cluster.')}
        </div>
      ) : null}
      {joinProgressVisible(join) ? (
        <div
          className={`ra-settings-notice${joinView.state === 'denied' || joinView.state === 'expired' || joinView.state === 'error' ? ' error' : ''}`}
          role={
            joinView.state === 'denied' ||
            joinView.state === 'expired' ||
            joinView.state === 'error'
              ? 'alert'
              : 'status'
          }
          aria-live="polite"
        >
          {join.target === undefined ? null : (
            <p>{t('Joining PC {pc}', { pc: join.target.label })}</p>
          )}
          {joinView.state === 'confirm-code' && join.code !== undefined ? (
            <>
              <p>
                {t('Matching code on this PC:')} <code>{join.code}</code>
              </p>
              <p>{t('Compare this code with the trusted PC, then confirm it on both PCs.')}</p>
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={busy}
                onClick={() => void run(confirmLanJoin)}
              >
                {t('Confirm this code')}
              </button>
            </>
          ) : null}
          {joinView.state === 'waiting-approval' ? (
            <p>{t('Waiting for approval on the trusted PC…')}</p>
          ) : null}
          {joinView.state === 'syncing' ? (
            <p>{t('Cluster parameters received. Syncing membership and owner trust…')}</p>
          ) : null}
          {joinView.state === 'denied' ? (
            <>
              <p>
                {join.error?.code === 'node-revoked'
                  ? t('This PC was revoked from the cluster.')
                  : t('The trusted PC denied this join request.')}
              </p>
              {joinRetryMode(join) === 'new-request' ? (
                <button
                  type="button"
                  className="ra-btn"
                  disabled={busy}
                  onClick={() => void run(retryLanJoin)}
                >
                  {t('Find clusters and retry')}
                </button>
              ) : null}
            </>
          ) : null}
          {joinView.state === 'expired' && joinRetryMode(join) === 'new-request' ? (
            <>
              <p>{t('The join request expired. Start a new request.')}</p>
              <button
                type="button"
                className="ra-btn"
                disabled={busy}
                onClick={() => void run(retryLanJoin)}
              >
                {t('Find clusters and retry')}
              </button>
            </>
          ) : null}
          {joinView.state === 'error' ? (
            <>
              <p>
                {t('Join failed: {message}', {
                  message: join.error?.message ?? t('unknown error'),
                })}
              </p>
              <button
                type="button"
                className="ra-btn"
                disabled={busy}
                onClick={() =>
                  void run(joinRetryMode(join) === 'new-request' ? retryLanJoin : retryLanPoll)
                }
              >
                {t('Retry join')}
              </button>
            </>
          ) : null}
          {joinView.state === 'confirm-code' || joinView.state === 'waiting-approval' ? (
            <button
              type="button"
              className="ra-btn"
              disabled={busy}
              onClick={() => void run(cancelLanJoin)}
            >
              {t('Cancel')}
            </button>
          ) : null}
        </div>
      ) : null}
      {busy ? (
        <div className="ra-settings-notice" role="status">
          {t('Working…')}
        </div>
      ) : null}

      <h3>{t('This PC')}</h3>
      <div className="ra-settings-row">
        <span>
          {t('Activation:')}{' '}
          <code>{t(state.activation ?? (configured ? 'configured' : 'enabled-unconfigured'))}</code>
        </span>
        <span>
          {t('Node:')} <code>{admin?.nodeId ?? state.localNodeId ?? t('not configured')}</code>
        </span>
        <span>
          {t('Role:')} <code>{admin?.role === undefined ? '—' : t(admin.role)}</code>
        </span>
        <span>
          {t('Leader:')} <code>{admin?.leaderId ?? '—'}</code>
        </span>
      </div>
      <div className="ra-settings-row">
        <span>
          {t('Cluster:')} <code>{admin?.clusterId ?? '—'}</code>
        </span>
        <span>
          {t('Fingerprint:')} <code>{admin?.fingerprint ?? '—'}</code>
        </span>
      </div>
      <div className="ra-settings-row">
        <span>
          {t('Loopback owner page:')}{' '}
          <code>{state.owner?.origin ?? admin?.origin ?? 'http://localhost:47823'}</code> (
          {t(state.owner?.state ?? 'stopped')})
        </span>
      </div>
      {state.owner?.error === undefined ? null : (
        <div className="ra-settings-notice error">
          {t('Owner verification unavailable: {code} — {message}', {
            code: state.owner.error.code,
            message: state.owner.error.message,
          })}
        </div>
      )}
      {!configured ? (
        <>
          <h3>{t('Create a cluster on this PC')}</h3>
          <p>
            {t(
              'Create the first cluster with this PC’s owner device. Other PCs on this LAN can then find this PC and request to join from their own Settings page.',
            )}
          </p>
          <div className="ra-settings-row">
            <input
              type="text"
              placeholder={t('Owner device label (optional)')}
              aria-label={t('Owner device label')}
              value={ownerLabel}
              onChange={(event) => setOwnerLabel(event.target.value)}
            />
            <select
              aria-label={t('This PC role')}
              value={role}
              onChange={(event) => setRole(event.target.value)}
            >
              <option value="voter">{t('Voter')}</option>
              <option value="worker">{t('Worker')}</option>
              <option value="both">{t('Voter and worker')}</option>
            </select>
            <button
              type="button"
              className="ra-btn ra-primary"
              disabled={busy || state.owner?.state !== 'running'}
              onClick={() => void run(enrollOwner)}
            >
              {t('Create cluster with this owner device')}
            </button>
          </div>

          <h3>{t('Join a cluster on this LAN')}</h3>
          <p>
            {t(
              'Find a trusted PC on this LAN. Discovery only lists join targets and never enrolls this PC or grants trust.',
            )}
          </p>
          <div className="ra-settings-row">
            <button
              type="button"
              className="ra-btn ra-primary"
              disabled={busy}
              onClick={() => void run(startLanScan)}
            >
              {join?.scanning ? t('Searching…') : t('Find clusters on this LAN')}
            </button>
            {join?.scanning ? (
              <button
                type="button"
                className="ra-btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await joinClient.stopScan()
                  })
                }
              >
                {t('Stop searching')}
              </button>
            ) : null}
          </div>
          {join?.scanning ? (
            <div className="ra-settings-notice" role="status">
              {t('Looking for clusters on this LAN…')}
            </div>
          ) : null}
          {(state.joinTargets ?? []).length === 0 ? (
            join?.scanning ? null : (
              <div className="ra-settings-notice">
                {t('No joinable cluster found on this LAN yet.')}
              </div>
            )
          ) : (
            (state.joinTargets ?? []).map((target) => (
              <div key={target.nodeId} className="ra-pairing-item">
                <span>
                  <code>{target.label}</code> <span className="ra-muted">{target.nodeId}</span>
                </span>
                <button
                  type="button"
                  className="ra-btn ra-primary"
                  disabled={busy}
                  aria-label={t('Request to join {pc}', { pc: target.label })}
                  onClick={() => void run(() => requestToJoin(target.nodeId))}
                >
                  {t('Request to join')}
                </button>
              </div>
            ))
          )}
        </>
      ) : null}
      {admin?.configured === true ? (
        <div className="ra-settings-row">
          <button
            type="button"
            className="ra-btn"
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
          <button
            type="button"
            className="ra-btn ra-danger"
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
      ) : null}

      <h3>{t('Workspaces integration')}</h3>
      <p>
        {t(
          'Shows paired PCs above local workspaces with status lamps, their workspaces and remote sessions. The native Local Workspaces tree stays unchanged.',
        )}
      </p>
      <label className="ra-settings-row">
        <input
          type="checkbox"
          checked={flag}
          disabled={!configured}
          onChange={(event) => workspacesFlag.set(event.target.checked)}
        />
        <span>{t('Enable Workspaces integration (experimental)')}</span>
      </label>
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
          {t('Native Workspaces adapter failed to register; local Workspaces remain available.')}
        </div>
      ) : null}

      <h3>{t('Owner devices')}</h3>
      <p>
        {t(
          'The private key stays in the platform authenticator or hardware security key. Only the public key and credential metadata are stored.',
        )}
      </p>
      {owners.length === 0 ? (
        <div className="ra-settings-notice">
          {t('No owner device is enrolled on this cluster.')}
        </div>
      ) : (
        owners.map((owner) => (
          <div key={owner.credentialId} className="ra-pairing-item">
            <span>
              <code>{owner.label ?? owner.credentialId.slice(0, 12)}</code>{' '}
              <span className="ra-muted">
                {owner.credentialId === preferred ? t('preferred signer · ') : ''}
                {t('added {time}', { time: new Date(owner.addedAt).toLocaleString() })}
              </span>
            </span>
            <span className="ra-settings-row" style={{ margin: 0 }}>
              <button
                type="button"
                className="ra-btn"
                disabled={busy}
                onClick={() => setPreferredOwnerCredential(owner.credentialId)}
              >
                {t('Use for signing')}
              </button>
              <button
                type="button"
                className="ra-btn ra-danger"
                disabled={busy || !configured || owners.length <= 1}
                title={
                  owners.length <= 1
                    ? t('The last owner device cannot be removed through this surface')
                    : undefined
                }
                onClick={() => void run(() => removeOwner(owner))}
              >
                {t('Revoke')}
              </button>
            </span>
          </div>
        ))
      )}
      {configured ? (
        <div className="ra-settings-row">
          <input
            type="text"
            placeholder={t('Owner device label (optional)')}
            aria-label={t('Owner device label')}
            value={ownerLabel}
            onChange={(event) => setOwnerLabel(event.target.value)}
          />
          <button
            type="button"
            className="ra-btn ra-primary"
            disabled={busy || state.owner?.state !== 'running'}
            onClick={() => void run(enrollOwner)}
          >
            {t('Enroll owner device')}
          </button>
        </div>
      ) : (
        <div className="ra-settings-notice">
          {t('Creating the cluster above enrolls this PC as the first owner device.')}
        </div>
      )}
      {configured && signingCredential === undefined ? (
        <div className="ra-settings-notice error">
          {t('Owner trust is configured but no trusted owner device is available on this PC.')}
        </div>
      ) : null}

      {configured ? (
        <>
          <h3>{t('Join requests')}</h3>
          <p>
            {t(
              'Other PCs on this LAN can find this PC under Settings → Remote agents → Join a cluster. Approve a pending request after checking the matching code shown on both PCs.',
            )}
          </p>
          {(admin?.pendingPairings ?? []).length === 0 ? (
            <div className="ra-settings-notice">
              {t('No PCs are waiting to join this cluster.')}
            </div>
          ) : (
            (admin?.pendingPairings ?? []).map((pending) => (
              <div key={pending.invitationId} className="ra-pairing-item">
                <span>
                  {t('Joining PC {node}', { node: pending.joinerNodeId })}
                  {pending.code === undefined ? null : (
                    <>
                      {' '}
                      · {t('Matching code')}: <code>{pending.code}</code>
                    </>
                  )}
                  <span className="ra-muted">
                    {' '}
                    ·{' '}
                    {pending.joinerConfirmed === true
                      ? t('Code confirmed on the joining PC')
                      : t('Waiting for the joining PC to confirm the code')}
                  </span>
                </span>
                <span className="ra-settings-row" style={{ margin: 0 }}>
                  <button
                    type="button"
                    className="ra-btn ra-primary"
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
                    className="ra-btn ra-danger"
                    disabled={busy}
                    onClick={() =>
                      void run(() => denyPairing(pending.invitationId, pending.joinerNodeId))
                    }
                  >
                    {t('Deny')}
                  </button>
                </span>
              </div>
            ))
          )}
          {(state.joinAdmissions ?? [])
            .filter((record) => record.state !== 'approved')
            .map((record) => (
              <div key={record.invitationId} className="ra-settings-notice error" role="status">
                {t('PC {node} admission is awaiting cluster quorum confirmation.', {
                  node: record.joinerLabel || record.joinerNodeId,
                })}
              </div>
            ))}
        </>
      ) : null}

      {configured ? (
        <details className="ra-advanced">
          <summary>{t('Advanced: manual pairing invitation')}</summary>
          <h4>{t('Pairing')}</h4>
          <div className="ra-settings-row">
            <button
              type="button"
              className="ra-btn"
              disabled={busy}
              onClick={() => void run(createInvitation)}
            >
              {t('Create pairing invitation')}
            </button>
            <span className="ra-muted">{t('Share the invitation JSON with the joining PC.')}</span>
          </div>
          {invitationText === '' ? null : (
            <textarea
              readOnly
              aria-label={t('Pairing invitation JSON')}
              value={invitationText}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
          {(admin?.pendingPairings ?? []).map((pending) => (
            <div key={pending.invitationId} className="ra-pairing-item">
              <span>
                {t('Joining PC {node} · invitation {id}', {
                  node: pending.joinerNodeId,
                  id: pending.invitationId.slice(0, 8),
                })}
                {pending.code === undefined ? null : (
                  <> · {t('code {code}', { code: pending.code })}</>
                )}
              </span>
              <span className="ra-settings-row" style={{ margin: 0 }}>
                <input
                  type="text"
                  aria-label={t('Confirmation code for {node}', {
                    node: pending.joinerNodeId,
                  })}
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
                  className="ra-btn"
                  disabled={busy}
                  onClick={() => void run(() => confirmPairing(pending.invitationId))}
                >
                  {t('Confirm matching code')}
                </button>
                <button
                  type="button"
                  className="ra-btn ra-danger"
                  disabled={busy}
                  onClick={() =>
                    void run(() => denyPairing(pending.invitationId, pending.joinerNodeId))
                  }
                >
                  {t('Deny')}
                </button>
              </span>
            </div>
          ))}
          <h4>{t('Discovered PCs')}</h4>
          {(admin?.candidates ?? []).length === 0 ? (
            <div className="ra-settings-notice">
              {t(
                'No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them.',
              )}
            </div>
          ) : (
            (admin?.candidates ?? []).map((candidate) => (
              <div key={candidate.nodeId} className="ra-pairing-item">
                <span>
                  <code>{candidate.label ?? candidate.nodeId}</code>{' '}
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
        </details>
      ) : null}

      <h3>{t('Trusted PCs')}</h3>
      {(admin?.trustedNodes ?? []).length === 0 ? (
        <div className="ra-settings-notice">{t('No paired PCs yet.')}</div>
      ) : (
        (admin?.trustedNodes ?? []).map((node) => (
          <div key={node.nodeId} className="ra-pairing-item">
            <span>
              <code>{node.nodeId}</code>{' '}
              <span className="ra-muted">
                {t(roleLabel(roleOfNode(admin?.voters, admin?.workers, node.nodeId)))}{' '}
                {node.fingerprint === undefined ? '' : `· ${node.fingerprint}`}
              </span>
            </span>
            <span className="ra-settings-row" style={{ margin: 0 }}>
              <select
                aria-label={t('Role for {node}', { node: node.nodeId })}
                value={
                  roleTargets[node.nodeId] ??
                  (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === 'none'
                    ? 'worker'
                    : roleOfNode(admin?.voters, admin?.workers, node.nodeId))
                }
                disabled={busy || admin?.configured !== true}
                onChange={(event) =>
                  setRoleTargets((previous) => ({
                    ...previous,
                    [node.nodeId]: event.target.value as NodeRole,
                  }))
                }
              >
                <option value="voter">{t('Voter')}</option>
                <option value="worker">{t('Worker')}</option>
                <option value="both">{t('Voter and worker')}</option>
              </select>
              <button
                type="button"
                className="ra-btn"
                disabled={
                  busy ||
                  admin?.configured !== true ||
                  signingCredential === undefined ||
                  (roleTargets[node.nodeId] ??
                    (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === 'none'
                      ? 'worker'
                      : roleOfNode(admin?.voters, admin?.workers, node.nodeId))) ===
                    roleOfNode(admin?.voters, admin?.workers, node.nodeId)
                }
                onClick={() => {
                  const target =
                    roleTargets[node.nodeId] ??
                    (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === 'none'
                      ? 'worker'
                      : roleOfNode(admin?.voters, admin?.workers, node.nodeId))
                  if (target !== 'none') {
                    void run(() => changeRole(node.nodeId, target))
                  }
                }}
              >
                {t('Change role')}
              </button>
              <button
                type="button"
                className="ra-btn ra-danger"
                disabled={busy || admin?.configured !== true}
                onClick={() => void run(() => revokeNode(node.nodeId))}
              >
                {t('Revoke')}
              </button>
            </span>
          </div>
        ))
      )}
      <h3>{t('Local first-owner reset limit')}</h3>
      <p>
        {t(
          'Losing every trusted owner device has no remote recovery. Reset each voter locally and bootstrap again, or restore a verified pre-loss backup.',
        )}
      </p>
    </div>
  )
}
