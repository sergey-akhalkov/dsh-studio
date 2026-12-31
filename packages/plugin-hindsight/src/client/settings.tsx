/** Approved status-first Hindsight memory settings page and confirmation dialogs. */
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  captureFocusRestorer,
  type FocusRestorer,
  type ModalKeyboardEventLike,
  trapModalKeyDown,
} from './browser.js'
import type { Translate } from './locale.js'
import {
  type CredentialStatuses,
  credentialLabel,
  credentialsComplete,
  type HindsightHostStatusView,
  type OwnerDialogState,
} from './settings-model.js'
import type { HindsightSettingsStore, HindsightUiState } from './store.js'

export const CSS = `
.hs-settings { display: flex; flex-direction: column; gap: 16px; max-width: 860px; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-sans, system-ui, sans-serif); font-size: 13px; line-height: 1.5; }
.hs-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
.hs-card { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.hs-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.hs-card h2, .hs-card h3 { margin: 0; font-size: 15px; font-weight: 650; }
.hs-muted { color: var(--dsw-alias-label-secondary, #667085); font-size: 12.5px; }
.hs-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.hs-meta { display: flex; flex-wrap: wrap; gap: 8px 16px; font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); }
.hs-meta b { color: var(--dsw-alias-label-primary, #101828); font-weight: 600; }
.hs-pill { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: 999px; padding: 2px 9px; font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #101828); }
.hs-pill .hs-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-label-tertiary, #98a2b3); }
.hs-pill.ok { color: var(--dsw-alias-state-success-primary, #067647); border-color: currentColor; }
.hs-pill.warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: currentColor; }
.hs-pill.err { color: var(--dsw-alias-state-error-primary, #b42318); border-color: currentColor; }
.hs-btn { min-height: 32px; padding: 6px 12px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2, #fff); color: var(--dsw-alias-label-primary, #101828); font: inherit; cursor: pointer; }
.hs-btn.primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill, #101828); color: var(--dsw-alias-label-primary-foreground, #fff); }
.hs-btn.ghost { background: transparent; }
.hs-btn.link { border: 0; background: transparent; padding: 4px 2px; text-decoration: underline; }
.hs-btn:disabled { opacity: .5; cursor: not-allowed; }
.hs-btn:focus-visible, .hs-input:focus-visible, .hs-select:focus-visible, .hs-link:focus-visible { outline: 2px solid var(--dsw-alias-border-focus, #4d7cff); outline-offset: 2px; }
.hs-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.hs-field label, .hs-label { font-weight: 600; font-size: 12.5px; }
.hs-input, .hs-select { box-sizing: border-box; width: 100%; min-width: 0; min-height: 34px; padding: 6px 10px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #101828); font: inherit; }
.hs-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #b42318); }
.hs-error { margin: 0; color: var(--dsw-alias-state-error-primary, #b42318); font-size: 12px; }
.hs-ok { margin: 0; color: var(--dsw-alias-state-success-primary, #067647); font-size: 12px; }
.hs-wizard { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.hs-steps { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; margin: 0; list-style: none; }
.hs-step { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: 999px; font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); }
.hs-step[aria-current="step"] { color: var(--dsw-alias-label-primary, #101828); border-color: currentColor; font-weight: 650; }
.hs-summary { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1, #fff); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.hs-kv { display: grid; grid-template-columns: minmax(120px, 180px) 1fr; gap: 4px 10px; margin: 0; font-size: 12.5px; }
.hs-kv dt { color: var(--dsw-alias-label-secondary, #667085); }
.hs-kv dd { margin: 0; overflow-wrap: anywhere; }
.hs-li { margin: 0; padding-left: 18px; font-size: 12.5px; }
.hs-dialog-layer { position: fixed; inset: 0; z-index: 60; background: var(--dsw-alias-bg-mask-1, rgba(16,24,40,.35)); display: flex; align-items: center; justify-content: center; padding: 16px; }
.hs-dialog { box-sizing: border-box; width: min(560px, 100%); max-height: calc(100vh - 32px); overflow: auto; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,.2)); padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.hs-dialog:focus { outline: none; }
.hs-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.hs-dialog-head h2 { margin: 0; font-size: 15px; }
.hs-cred-row { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.hs-cred-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
.hs-cred-edit { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.hs-cred-edit .hs-field { flex: 1 1 180px; }
.hs-spinner { width: 14px; height: 14px; border: 2px solid var(--dsw-alias-border-l2, #d0d5dd); border-top-color: var(--dsw-alias-label-primary, #101828); border-radius: 999px; animation: hs-spin .8s linear infinite; display: inline-block; }
@keyframes hs-spin { to { transform: rotate(360deg); } }
.hs-notice { padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); font-size: 12.5px; }
.hs-notice.error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: currentColor; }
.hs-notice.ok { color: var(--dsw-alias-state-success-primary, #067647); border-color: currentColor; }
.hs-link { color: var(--dsw-alias-state-business-primary, #155eef); }
@media (max-width: 720px) {
  .hs-settings { max-width: 100%; }
  .hs-card, .hs-wizard { padding: 12px; }
  .hs-row, .hs-cred-edit { flex-direction: column; align-items: stretch; }
  .hs-row .hs-btn, .hs-cred-edit .hs-btn { width: 100%; }
  .hs-kv { grid-template-columns: 1fr; }
  .hs-steps { flex-wrap: wrap; }
  .hs-dialog-layer { padding: 8px; }
  .hs-dialog { max-height: calc(100vh - 16px); }
}
@media (prefers-reduced-motion: reduce) {
  .hs-spinner { animation: none; }
  .hs-settings *, .hs-dialog * { transition: none !important; animation-duration: 0s !important; }
}
`

export interface HindsightSettingsActions {
  readonly retry: () => void
  readonly openWizard: (mode: 'setup' | 'edit') => void
  readonly editDraft: (
    field: 'repository' | 'branch' | 'scheduleMinutes',
    value: string | number,
  ) => void
  readonly nextStep: () => void
  readonly backStep: () => void
  readonly cancelWizard: () => void
  readonly saveOrBegin: () => void
  readonly retryOwner: () => void
  readonly cancelOwner: () => void
  readonly cancelOwnerApproval: () => void
  readonly openCredentials: () => void
  readonly closeCredentials: () => void
  readonly beginCredentialEdit: (kind: 'llm' | 'git') => void
  readonly cancelCredentialEdit: () => void
  readonly setCredentialValue: (value: string) => void
  readonly submitCredential: () => void
  readonly runRecovery: (action: 'backup-local' | 'check-remote' | 'retry-restore') => void
}

export interface HindsightSettingsViewProps {
  readonly state: HindsightUiState
  readonly t?: Translate
  readonly actions?: Partial<HindsightSettingsActions>
}

const identity: Translate = (key) => key

function noop(): void {
  // Missing actions are inert in pure view tests.
}

function defaultActions(actions?: Partial<HindsightSettingsActions>): HindsightSettingsActions {
  return {
    retry: actions?.retry ?? noop,
    openWizard: actions?.openWizard ?? noop,
    editDraft: actions?.editDraft ?? noop,
    nextStep: actions?.nextStep ?? noop,
    backStep: actions?.backStep ?? noop,
    cancelWizard: actions?.cancelWizard ?? noop,
    saveOrBegin: actions?.saveOrBegin ?? noop,
    retryOwner: actions?.retryOwner ?? noop,
    cancelOwner: actions?.cancelOwner ?? noop,
    cancelOwnerApproval: actions?.cancelOwnerApproval ?? noop,
    openCredentials: actions?.openCredentials ?? noop,
    closeCredentials: actions?.closeCredentials ?? noop,
    beginCredentialEdit: actions?.beginCredentialEdit ?? noop,
    cancelCredentialEdit: actions?.cancelCredentialEdit ?? noop,
    setCredentialValue: actions?.setCredentialValue ?? noop,
    submitCredential: actions?.submitCredential ?? noop,
    runRecovery: actions?.runRecovery ?? noop,
  }
}

function StatusPill(props: {
  readonly kind: 'ok' | 'warn' | 'err' | 'neutral'
  readonly text: string
}): ReactNode {
  return (
    <span className={`hs-pill ${props.kind === 'neutral' ? '' : props.kind}`}>
      <span className="hs-dot" aria-hidden="true" />
      {props.text}
    </span>
  )
}

function CredentialRow(props: {
  readonly kind: 'llm' | 'git'
  readonly status?: CredentialStatuses['llm']
  readonly editing: boolean
  readonly mode?: 'set' | 'replace'
  readonly value: string
  readonly error?: { readonly message: string }
  readonly busy: boolean
  readonly readOnly: boolean
  readonly t: Translate
  readonly actions: HindsightSettingsActions
}): ReactNode {
  const { kind, status, t, actions } = props
  const configured = status?.configured === true
  const label = t(credentialLabel(kind))
  const errorId = `hs-credential-error-${kind}`
  return (
    <div className="hs-cred-row" data-credential={kind}>
      <div className="hs-cred-top">
        <div className="hs-row">
          <strong>{label}</strong>
          <StatusPill
            kind={configured ? 'ok' : 'neutral'}
            text={configured ? t('Configured') : t('Not configured')}
          />
          {status?.cause !== undefined && !configured ? (
            <span className="hs-muted">{status.cause}</span>
          ) : null}
        </div>
        {!props.editing ? (
          <button
            type="button"
            className="hs-btn ghost"
            disabled={props.busy || props.readOnly || status?.writable === false}
            onClick={() => actions.beginCredentialEdit(kind)}
          >
            {configured ? t('Replace') : t('Save')}
          </button>
        ) : null}
      </div>
      {props.editing ? (
        <div className="hs-cred-edit">
          <div className="hs-field">
            <label htmlFor={`hs-credential-${kind}`}>{t('Enter a credential')}</label>
            <input
              id={`hs-credential-${kind}`}
              className="hs-input"
              type="password"
              autoComplete="new-password"
              value={props.value}
              aria-label={`${label} ${t('Write-only credential')}`}
              aria-invalid={props.error !== undefined}
              aria-describedby={props.error === undefined ? undefined : errorId}
              disabled={props.busy || props.readOnly}
              onChange={(event: { target: { value: string } }) =>
                actions.setCredentialValue(event.target.value)
              }
              onKeyDown={(event: { key: string; preventDefault?: () => void }) => {
                if (event.key === 'Enter') {
                  event.preventDefault?.()
                  actions.submitCredential()
                }
              }}
            />
          </div>
          <button
            type="button"
            className="hs-btn primary"
            disabled={props.busy || props.readOnly}
            onClick={() => actions.submitCredential()}
          >
            {props.mode === 'replace' ? t('Replace') : t('Save')}
          </button>
          <button
            type="button"
            className="hs-btn ghost"
            disabled={props.busy}
            onClick={() => actions.cancelCredentialEdit()}
          >
            {t('Cancel')}
          </button>
          {props.error !== undefined ? (
            <p id={errorId} className="hs-error" role="alert">
              {props.error.message}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const openDialogs: HTMLElement[] = []

function ModalSurface(props: {
  readonly labelledBy: string
  readonly describedBy?: string
  readonly zIndex?: number
  readonly inactive?: boolean
  readonly onEscape?: () => void
  readonly children: ReactNode
}): ReactNode {
  const dialog = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const element = dialog.current
    if (element === null || typeof document === 'undefined') return
    const active = document.activeElement as (HTMLElement & { focus?: () => void }) | null
    const opener =
      active !== null && active !== document.body && active !== document.documentElement
        ? active
        : (openDialogs.at(-1) ?? null)
    openDialogs.push(element)
    element.focus?.({ preventScroll: true })
    return () => {
      const index = openDialogs.lastIndexOf(element)
      if (index >= 0) openDialogs.splice(index, 1)
      const top = openDialogs.at(-1)
      if (top !== undefined) {
        top.focus?.({ preventScroll: true })
      } else if (opener !== null && opener.isConnected !== false) {
        try {
          opener.focus?.({ preventScroll: true })
        } catch {
          // Focus restoration is best effort when the invoking control was removed.
        }
      }
    }
  }, [])
  return (
    <div
      className="hs-dialog-layer"
      style={props.zIndex === undefined ? undefined : { zIndex: props.zIndex }}
      {...(props.inactive === true ? { inert: true, 'aria-hidden': true } : {})}
    >
      <section
        ref={dialog}
        className="hs-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={props.labelledBy}
        {...(props.describedBy === undefined ? {} : { 'aria-describedby': props.describedBy })}
        tabIndex={-1}
        onKeyDown={(event: ModalKeyboardEventLike) => {
          if (event.key === 'Escape') {
            if (props.onEscape !== undefined) {
              event.preventDefault?.()
              props.onEscape()
            }
            return
          }
          const element = dialog.current
          if (element === null) return
          const active =
            typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)
          trapModalKeyDown(event, element, element, active)
        }}
      >
        {props.children}
      </section>
    </div>
  )
}

function CredentialDialog(props: {
  readonly state: HindsightUiState
  readonly credentials?: CredentialStatuses
  readonly t: Translate
  readonly actions: HindsightSettingsActions
  readonly inactive?: boolean
}): ReactNode {
  const { state, credentials, t, actions } = props
  const readOnly = state.status?.readOnly === true
  const busy =
    state.credentialBusy ||
    (state.owner !== undefined &&
      state.owner.operation === 'credential.write' &&
      state.owner.state !== 'failed' &&
      state.owner.state !== 'denied' &&
      state.owner.state !== 'cancelled' &&
      state.owner.state !== 'expired')
  return (
    <ModalSurface
      labelledBy="hs-credentials-title"
      inactive={props.inactive}
      onEscape={busy ? undefined : () => actions.closeCredentials()}
    >
      <div className="hs-dialog-head">
        <h2 id="hs-credentials-title">{t('Open credentials')}</h2>
        <button
          type="button"
          className="hs-btn ghost"
          disabled={busy}
          onClick={() => actions.closeCredentials()}
        >
          {t('Close')}
        </button>
      </div>
      <p className="hs-muted">
        {t('Write-only credential')} — {t('Masked input is never shown after saving.')}
      </p>
      {state.credentialsError !== undefined ? (
        <p className="hs-error" role="alert">
          {state.credentialsError.message}
        </p>
      ) : null}
      <CredentialRow
        kind="llm"
        status={credentials?.llm}
        editing={state.credentialEditKind === 'llm'}
        mode={state.credentialEditMode}
        value={state.credentialValue}
        error={state.credentialEditKind === 'llm' ? state.credentialError : undefined}
        busy={busy}
        readOnly={readOnly}
        t={t}
        actions={actions}
      />
      <CredentialRow
        kind="git"
        status={credentials?.git}
        editing={state.credentialEditKind === 'git'}
        mode={state.credentialEditMode}
        value={state.credentialValue}
        error={state.credentialEditKind === 'git' ? state.credentialError : undefined}
        busy={busy}
        readOnly={readOnly}
        t={t}
        actions={actions}
      />
      {state.status?.readOnly === true ? (
        <p className="hs-muted">
          {t('Read-only')}:{' '}
          {state.status.readOnlyReason ?? t('Only the owner can change cluster memory settings.')}
        </p>
      ) : state.status?.policy === 'standalone' ? (
        <p className="hs-muted">{t('Standalone local settings do not require owner approval.')}</p>
      ) : (
        <p className="hs-muted">
          {t('Saving or replacing a cluster credential requires owner approval.')}
        </p>
      )}
    </ModalSurface>
  )
}

function OwnerDialog(props: {
  readonly owner: OwnerDialogState
  readonly t: Translate
  readonly actions: HindsightSettingsActions
}): ReactNode {
  const { owner, t, actions } = props
  const applying = owner.state === 'applying'
  const waiting =
    owner.state === 'waiting' || owner.state === 'approved' || owner.state === 'applying'
  const summary = owner.summary
  const isCredential = owner.operation === 'credential.write'
  const terminal = !waiting
  const errorMessage =
    owner.error?.message ??
    (owner.state === 'denied'
      ? t('Owner denied this request. Nothing was changed.')
      : owner.state === 'cancelled'
        ? t('Owner confirmation was cancelled. Nothing was changed.')
        : owner.state === 'expired'
          ? t('Owner confirmation expired. Start a new confirmation to try again.')
          : undefined)
  return (
    <ModalSurface
      labelledBy="hs-owner-title"
      describedBy="hs-owner-summary"
      zIndex={70}
      onEscape={waiting && !applying ? () => actions.cancelOwnerApproval() : undefined}
    >
      <div className="hs-dialog-head">
        <h2 id="hs-owner-title">{t('Owner confirmation')}</h2>
        <StatusPill
          kind={
            applying
              ? 'ok'
              : owner.state === 'failed' || owner.state === 'denied'
                ? 'err'
                : waiting
                  ? 'warn'
                  : 'neutral'
          }
          text={
            applying
              ? t('Approved')
              : owner.state === 'denied'
                ? t('Deny')
                : owner.state === 'expired'
                  ? t('Expired')
                  : waiting
                    ? t('Waiting')
                    : t('Unavailable')
          }
        />
      </div>
      <div id="hs-owner-summary" className="hs-summary">
        <dl className="hs-kv">
          <dt>{t('Target PC')}</dt>
          <dd>{owner.targetNode}</dd>
          <dt>{t('Settings revision')}</dt>
          <dd>{summary?.revision ?? ''}</dd>
          {isCredential ? (
            <>
              <dt>{t('Credential kind')}</dt>
              <dd>{summary?.credentialKind === 'git' ? t('Git access') : t('DeepSeek API key')}</dd>
              <dt>{t('Credential mode')}</dt>
              <dd>{summary?.credentialMode === 'replace' ? t('Replace') : t('Save')}</dd>
            </>
          ) : (
            <>
              <dt>{t('Repository')}</dt>
              <dd>{summary?.repository ?? t('Not configured')}</dd>
              <dt>{t('Repository branch')}</dt>
              <dd>{summary?.branch ?? ''}</dd>
              <dt>{t('Backup schedule')}</dt>
              <dd>
                {summary?.scheduleMinutes === 60
                  ? t('Every 60 minutes')
                  : summary?.scheduleMinutes === 15
                    ? t('Every 15 minutes')
                    : t('Every 5 minutes')}
              </dd>
            </>
          )}
        </dl>
        {summary?.note !== undefined ? <p className="hs-muted">{summary.note}</p> : null}
      </div>
      {waiting ? (
        <div className="hs-row" role="status" aria-live="polite">
          <span className="hs-spinner" aria-hidden="true" />
          <span>
            {applying ? t('Owner confirmed. Starting memory…') : t('Waiting for owner approval…')}
          </span>
        </div>
      ) : null}
      {waiting && !applying ? (
        <p className="hs-muted">{t('This request expires after two minutes.')}</p>
      ) : null}
      {applying ? (
        <p className="hs-muted">
          {t(
            'First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.',
          )}
        </p>
      ) : null}
      {!terminal && !applying ? (
        <a className="hs-link" href={owner.url} target="_blank" rel="noreferrer">
          {t('Open verification page')}
        </a>
      ) : null}
      {errorMessage !== undefined ? (
        <p className="hs-error" role="alert">
          {errorMessage}
        </p>
      ) : null}
      <div className="hs-row">
        {waiting ? (
          <button
            type="button"
            className="hs-btn"
            disabled={applying}
            onClick={() => actions.cancelOwnerApproval()}
          >
            {t('Cancel approval')}
          </button>
        ) : null}
        {terminal ? (
          <>
            <button type="button" className="hs-btn primary" onClick={() => actions.retryOwner()}>
              {t('Try again')}
            </button>
            <button type="button" className="hs-btn ghost" onClick={() => actions.cancelOwner()}>
              {t('Close')}
            </button>
          </>
        ) : null}
      </div>
    </ModalSurface>
  )
}

function StatusCardView(props: {
  readonly status: HindsightHostStatusView
  readonly state: HindsightUiState
  readonly t: Translate
  readonly actions: HindsightSettingsActions
}): ReactNode {
  const { status, state, t, actions } = props
  const readOnly = status.readOnly === true
  const recoveryBusy = state.recoveryBusy !== undefined
  if (status.state === 'first-run') {
    return (
      <section className="hs-card" data-state="first-run">
        <div className="hs-card-head">
          <StatusPill kind="neutral" text={t('Not set up')} />
        </div>
        <h3>{t('Set up cluster memory')}</h3>
        <p className="hs-muted">
          {t('Repository')} → {t('Credentials')} → {t('Initialize')}.{' '}
          {t('Existing memory on other PCs is not merged automatically.')}
        </p>
        <div className="hs-row">
          <button
            type="button"
            className="hs-btn primary"
            disabled={readOnly}
            onClick={() => actions.openWizard('setup')}
          >
            {t('Set up cluster memory')}
          </button>
          <button type="button" className="hs-btn ghost" onClick={() => actions.openCredentials()}>
            {t('Open credentials')}
          </button>
        </div>
        {readOnly ? (
          <p className="hs-muted">
            {t('Read-only')}:{' '}
            {status.readOnlyReason ?? t('Only the owner can change cluster memory settings.')}
          </p>
        ) : null}
      </section>
    )
  }
  if (status.state === 'ready') {
    return (
      <section className="hs-card" data-state="ready">
        <div className="hs-card-head">
          <StatusPill kind="ok" text={t('Ready')} />
          <h3>{t('Cluster memory is ready')}</h3>
        </div>
        <div className="hs-meta">
          <span>
            {t('Writer')} <b>{status.writer?.nodeId ?? '—'}</b>
          </span>
          <span>
            {t('Last complete backup')}{' '}
            <b>
              {status.lastCompleteRemoteGeneration?.ageMs === undefined
                ? '—'
                : `${Math.round(status.lastCompleteRemoteGeneration.ageMs / 60_000)} min`}
            </b>
          </span>
          <span>
            {t('Mirror')}{' '}
            <b>{status.mirror?.inSync === true ? t('Up to date') : t('Waiting for publication')}</b>
          </span>
        </div>
        <div className="hs-row">
          <button
            type="button"
            className="hs-btn"
            disabled={readOnly || recoveryBusy}
            onClick={() => actions.runRecovery('backup-local')}
          >
            {recoveryBusy ? t('Local backup is queued…') : t('Back up now')}
          </button>
          <button
            type="button"
            className="hs-btn ghost"
            disabled={readOnly}
            onClick={() => actions.openWizard('edit')}
          >
            {t('Reconfigure')}
          </button>
          <button type="button" className="hs-btn ghost" onClick={() => actions.openCredentials()}>
            {t('Open credentials')}
          </button>
        </div>
        <div>
          <h3>{t('Full backup contents')}</h3>
          <ul className="hs-li">
            {(status.fullBackupContents ?? []).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <p className="hs-muted">
          {t('Two-voter failover note')}: {status.failoverNote ?? ''}
        </p>
        {readOnly ? (
          <p className="hs-muted">
            {t('Read-only')}:{' '}
            {status.readOnlyReason ?? t('Only the owner can change cluster memory settings.')}
          </p>
        ) : null}
      </section>
    )
  }
  if (status.state === 'outage') {
    return (
      <section className="hs-card" data-state="outage">
        <div className="hs-card-head">
          <StatusPill kind="warn" text={t('Backup delayed')} />
          <h3>{t('PC-1 keeps serving memory')}</h3>
        </div>
        <div className="hs-meta">
          <span>
            {t('Last complete backup')}{' '}
            <b>
              {status.lastCompleteRemoteGeneration?.ageMs === undefined
                ? '—'
                : `${Math.round(status.lastCompleteRemoteGeneration.ageMs / 60_000)} min`}
            </b>
          </span>
          <span>
            {t('Local changes waiting')} <b>{status.unpushedCount ?? 0}</b>
          </span>
        </div>
        <div className="hs-row">
          <button
            type="button"
            className="hs-btn primary"
            disabled={readOnly || recoveryBusy}
            onClick={() => actions.runRecovery('check-remote')}
          >
            {state.recoveryBusy === 'check-remote'
              ? t('Remote check is running…')
              : t('Check remote now')}
          </button>
          <button
            type="button"
            className="hs-btn"
            disabled={readOnly || recoveryBusy}
            onClick={() => actions.runRecovery('backup-local')}
          >
            {state.recoveryBusy === 'backup-local'
              ? t('Local backup is queued…')
              : t('Back up locally now')}
          </button>
          <button type="button" className="hs-btn ghost" onClick={() => actions.openCredentials()}>
            {t('Open credentials')}
          </button>
        </div>
        {readOnly ? (
          <p className="hs-muted">
            {t('Read-only')}:{' '}
            {status.readOnlyReason ?? t('Only the owner can change cluster memory settings.')}
          </p>
        ) : null}
      </section>
    )
  }
  if (status.state === 'restore-blocked') {
    return (
      <section className="hs-card" data-state="restore-blocked">
        <div className="hs-card-head">
          <StatusPill kind="err" text={t('Restore blocked')} />
          <h3>{t('Memory is not available')}</h3>
        </div>
        <p className="hs-muted">{t('No empty database was opened.')}</p>
        <div className="hs-meta">
          <span>
            {t('Writer')} <b>{status.writer?.nodeId ?? '—'}</b>
          </span>
          <span>
            {t('Repository')} <b>{status.settings.remote.url ?? '—'}</b>
          </span>
        </div>
        <div className="hs-row">
          <button
            type="button"
            className="hs-btn primary"
            disabled={readOnly || recoveryBusy}
            onClick={() => actions.runRecovery('retry-restore')}
          >
            {state.recoveryBusy === 'retry-restore'
              ? t('Restore retry is running…')
              : t('Retry restore')}
          </button>
          <button
            type="button"
            className="hs-btn"
            disabled={readOnly}
            onClick={() => actions.openWizard('edit')}
          >
            {t('Review settings')}
          </button>
          <button type="button" className="hs-btn ghost" onClick={() => actions.openCredentials()}>
            {t('Open credentials')}
          </button>
        </div>
        {status.stateReason !== undefined ? <p className="hs-muted">{status.stateReason}</p> : null}
        {readOnly ? (
          <p className="hs-muted">
            {t('Read-only')}:{' '}
            {status.readOnlyReason ?? t('Only the owner can change cluster memory settings.')}
          </p>
        ) : null}
      </section>
    )
  }
  if (status.state === 'standalone') {
    return (
      <section className="hs-card" data-state="standalone">
        <div className="hs-card-head">
          <StatusPill kind={status.ready ? 'ok' : 'err'} text={t('Local memory')} />
          <h3>{status.ready ? t('Local memory is ready') : t('Memory is not available')}</h3>
        </div>
        <p className="hs-muted">
          {t('Standalone memory runs on this PC without a backup remote.')}
        </p>
        <div className="hs-row">
          <button
            type="button"
            className="hs-btn primary"
            onClick={() => actions.openCredentials()}
          >
            {t('Open credentials')}
          </button>
        </div>
      </section>
    )
  }
  return (
    <section className="hs-card" data-state="unavailable">
      <div className="hs-card-head">
        <StatusPill kind="err" text={t('Unavailable')} />
        <h3>{t('Memory is not available')}</h3>
      </div>
      <p className="hs-muted">{status.stateReason ?? t('No empty database was opened.')}</p>
      <div className="hs-row">
        <button type="button" className="hs-btn" onClick={() => actions.retry()}>
          {t('Retry')}
        </button>
        <button type="button" className="hs-btn ghost" onClick={() => actions.openCredentials()}>
          {t('Open credentials')}
        </button>
      </div>
    </section>
  )
}

function WizardView(props: {
  readonly state: HindsightUiState
  readonly status: HindsightHostStatusView
  readonly credentials?: CredentialStatuses
  readonly t: Translate
  readonly actions: HindsightSettingsActions
}): ReactNode {
  const { state, status, credentials, t, actions } = props
  const readOnly = status.readOnly === true
  const ownerBusy =
    state.owner !== undefined &&
    state.owner.state !== 'denied' &&
    state.owner.state !== 'cancelled' &&
    state.owner.state !== 'expired' &&
    state.owner.state !== 'failed'
  const busy = state.wizardBusy || ownerBusy
  const draft = state.draft
  const step = state.step
  const continueDisabled = step === 'credentials' && !credentialsComplete(credentials)
  const primaryLabel = state.wizardMode === 'setup' ? t('Initialize memory') : t('Save changes')
  return (
    <section className="hs-wizard" aria-label={t('Cluster memory setup')}>
      <ol className="hs-steps" aria-label={t('Steps')}>
        <li className="hs-step" aria-current={step === 'repository' ? 'step' : undefined}>
          1 · {t('Repository')}
        </li>
        <li className="hs-step" aria-current={step === 'credentials' ? 'step' : undefined}>
          2 · {t('Credentials')}
        </li>
        <li className="hs-step" aria-current={step === 'summary' ? 'step' : undefined}>
          3 · {state.wizardMode === 'setup' ? t('Initialize') : t('Save changes')}
        </li>
      </ol>
      {state.wizardError !== undefined ? (
        <p className="hs-error" role="alert">
          {state.wizardError.message}
        </p>
      ) : null}
      {step === 'repository' ? (
        <div className="hs-field">
          <h3>{t('Repository')}</h3>
          <div className="hs-field">
            <label htmlFor="hs-repository">{t('Repository URL')}</label>
            <input
              id="hs-repository"
              className="hs-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={draft.repository}
              disabled={busy || readOnly}
              aria-invalid={state.draftErrors.repository !== undefined}
              aria-describedby={
                state.draftErrors.repository === undefined ? undefined : 'hs-repository-error'
              }
              onChange={(event: { target: { value: string } }) =>
                actions.editDraft('repository', event.target.value)
              }
            />
            {state.draftErrors.repository !== undefined ? (
              <p id="hs-repository-error" className="hs-error" role="alert">
                {t(state.draftErrors.repository)}
              </p>
            ) : null}
          </div>
          <div className="hs-field">
            <label htmlFor="hs-branch">{t('Repository branch')}</label>
            <input
              id="hs-branch"
              className="hs-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={draft.branch}
              disabled={busy || readOnly}
              aria-invalid={state.draftErrors.branch !== undefined}
              aria-describedby={
                state.draftErrors.branch === undefined ? undefined : 'hs-branch-error'
              }
              onChange={(event: { target: { value: string } }) =>
                actions.editDraft('branch', event.target.value)
              }
            />
            {state.draftErrors.branch !== undefined ? (
              <p id="hs-branch-error" className="hs-error" role="alert">
                {t(state.draftErrors.branch)}
              </p>
            ) : null}
          </div>
          <div className="hs-field">
            <label htmlFor="hs-schedule">{t('Backup schedule')}</label>
            <select
              id="hs-schedule"
              className="hs-select"
              value={String(draft.scheduleMinutes)}
              disabled={busy || readOnly}
              onChange={(event: { target: { value: string } }) =>
                actions.editDraft('scheduleMinutes', Number(event.target.value))
              }
            >
              <option value="5">{t('Every 5 minutes')}</option>
              <option value="15">{t('Every 15 minutes')}</option>
              <option value="60">{t('Every 60 minutes')}</option>
            </select>
            {state.draftErrors.schedule !== undefined ? (
              <p className="hs-error" role="alert">
                {t(state.draftErrors.schedule)}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {step === 'credentials' ? (
        <div className="hs-field">
          <h3>{t('Credentials')}</h3>
          <div className="hs-row">
            <StatusPill
              kind={credentials?.llm.configured ? 'ok' : 'err'}
              text={`${t('DeepSeek API key')}: ${credentials?.llm.configured ? t('Configured') : t('Not configured')}`}
            />
            <StatusPill
              kind={credentials?.git.configured ? 'ok' : 'err'}
              text={`${t('Git access')}: ${credentials?.git.configured ? t('Configured') : t('Not configured')}`}
            />
          </div>
          {!credentialsComplete(credentials) ? (
            <p className="hs-muted">
              {t('Continue is disabled until both credentials are configured.')}
            </p>
          ) : null}
          <div className="hs-row">
            <button
              type="button"
              className="hs-btn"
              disabled={busy || readOnly}
              onClick={() => actions.openCredentials()}
            >
              {t('Open credentials')}
            </button>
          </div>
        </div>
      ) : null}
      {step === 'summary' ? (
        <div className="hs-field">
          <h3>{state.wizardMode === 'setup' ? t('Initialize memory') : t('Save changes')}</h3>
          <div className="hs-summary">
            <dl className="hs-kv">
              <dt>{t('Repository')}</dt>
              <dd>{draft.repository}</dd>
              <dt>{t('Repository branch')}</dt>
              <dd>{draft.branch}</dd>
              <dt>{t('Backup schedule')}</dt>
              <dd>
                {draft.scheduleMinutes === 60
                  ? t('Every 60 minutes')
                  : draft.scheduleMinutes === 15
                    ? t('Every 15 minutes')
                    : t('Every 5 minutes')}
              </dd>
              <dt>{t('Credentials')}</dt>
              <dd>
                {t('Configured')}:{' '}
                {credentialsComplete(credentials) ? 'LLM, Git' : t('Not configured')}
              </dd>
            </dl>
            <div>
              <strong>{t('Full backup contents')}</strong>
              <ul className="hs-li">
                {(status.fullBackupContents ?? []).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <p className="hs-muted">
              {state.wizardMode === 'setup'
                ? t('Existing memory on other PCs is not merged automatically.')
                : t('Memory stays available while new settings are verified.')}
            </p>
          </div>
        </div>
      ) : null}
      <div className="hs-row">
        {step !== 'repository' ? (
          <button
            type="button"
            className="hs-btn"
            disabled={busy}
            onClick={() => actions.backStep()}
          >
            {t('Back')}
          </button>
        ) : null}
        {step !== 'summary' ? (
          <button
            type="button"
            className="hs-btn primary"
            disabled={busy || readOnly || continueDisabled}
            onClick={() => actions.nextStep()}
          >
            {t('Continue')}
          </button>
        ) : (
          <button
            type="button"
            className="hs-btn primary"
            disabled={busy || readOnly}
            onClick={() => actions.saveOrBegin()}
          >
            {primaryLabel}
          </button>
        )}
        <button
          type="button"
          className="hs-btn ghost"
          disabled={busy && state.owner === undefined}
          onClick={() => actions.cancelWizard()}
        >
          {t('Cancel')}
        </button>
      </div>
    </section>
  )
}

/** Pure presentational view, rendered from real store snapshots or journey tests. */
export function HindsightSettingsView(props: HindsightSettingsViewProps): ReactNode {
  const { state, t = identity } = props
  const actions = defaultActions(props.actions)
  const credentials = state.credentials ?? state.status?.credentials
  const busy = state.wizardBusy || state.recoveryBusy !== undefined
  const modalOpen = state.credentialDialogOpen || state.owner !== undefined
  const notice =
    state.wizardOpen &&
    state.notice?.kind === 'error' &&
    state.wizardError?.message === state.notice.text
      ? undefined
      : state.notice
  return (
    <div className="hs-settings">
      <style>{CSS}</style>
      <div
        className="hs-settings-main"
        {...(modalOpen ? { inert: true, 'aria-hidden': true } : {})}
      >
        <div className="hs-sr" role="status" aria-live="polite">
          {notice?.text ?? ''}
        </div>
        <h2>{t('Hindsight memory settings')}</h2>
        {notice !== undefined ? (
          <div
            className={`hs-notice ${notice.kind === 'ok' ? 'ok' : notice.kind === 'error' ? 'error' : ''}`}
            role={notice.kind === 'error' ? 'alert' : undefined}
          >
            {notice.text}
          </div>
        ) : null}
        {state.status === undefined ? (
          state.statusLoading || state.statusError === undefined ? (
            <section className="hs-card" role="status" aria-live="polite">
              <span className="hs-spinner" aria-hidden="true" />
              <p>{t('Checking memory status…')}</p>
            </section>
          ) : (
            <section className="hs-card" data-state="unavailable">
              <StatusPill kind="err" text={t('Unavailable')} />
              <h3>{t('Memory status is unavailable')}</h3>
              <p className="hs-error" role="alert">
                {state.statusError.message}
              </p>
              <div className="hs-row">
                <button type="button" className="hs-btn" onClick={() => actions.retry()}>
                  {t('Retry')}
                </button>
              </div>
            </section>
          )
        ) : state.wizardOpen ? (
          <WizardView
            state={state}
            status={state.status}
            credentials={credentials}
            t={t}
            actions={actions}
          />
        ) : (
          <>
            <StatusCardView status={state.status} state={state} t={t} actions={actions} />
            <p className="hs-muted">
              {t('Runtime')}: {state.status.runtimeVersion ?? '—'} · {t('Health')}:{' '}
              {state.status.health ?? '—'}
            </p>
          </>
        )}
        {busy && !state.owner ? (
          <p className="hs-muted" role="status">
            {t('Working…')}
          </p>
        ) : null}
      </div>
      {state.credentialDialogOpen ? (
        <CredentialDialog
          state={state}
          credentials={credentials}
          t={t}
          actions={actions}
          inactive={state.owner !== undefined}
        />
      ) : null}
      {state.owner !== undefined ? (
        <OwnerDialog owner={state.owner} t={t} actions={actions} />
      ) : null}
    </div>
  )
}

export interface HindsightSettingsPageProps {
  readonly store: HindsightSettingsStore
  readonly t?: Translate
}

export function HindsightSettingsPage(props: HindsightSettingsPageProps): ReactNode {
  const { store, t = identity } = props
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const restorer = useRef<FocusRestorer | undefined>(undefined)
  useEffect(() => {
    store.start()
    return () => store.stop()
  }, [store])
  const rememberFocus = (): void => {
    restorer.current = captureFocusRestorer()
  }
  const restoreFocus = (): void => {
    restorer.current?.restore()
    restorer.current = undefined
  }
  const actions: HindsightSettingsActions = {
    retry: () => void store.refresh(),
    openWizard: (mode) => {
      rememberFocus()
      store.openWizard(mode)
    },
    editDraft: (field, value) => store.editDraft(field, value),
    nextStep: () => void store.nextWizardStep(),
    backStep: () => store.backWizardStep(),
    cancelWizard: () => {
      store.closeWizard()
      restoreFocus()
    },
    saveOrBegin: () => void store.saveLocalOrBegin(),
    retryOwner: () => void store.retryOwner(),
    cancelOwner: () => {
      store.setOwnerDismissed()
    },
    cancelOwnerApproval: () => void store.cancelOwnerApproval(),
    openCredentials: () => {
      store.openCredentialDialog()
    },
    closeCredentials: () => {
      void store.closeCredentialDialog()
    },
    beginCredentialEdit: (kind) => store.beginCredentialEdit(kind),
    cancelCredentialEdit: () => store.cancelCredentialEdit(),
    setCredentialValue: (value) => store.setCredentialValue(value),
    submitCredential: () => void store.submitCredential(),
    runRecovery: (action) => void store.runRecovery(action),
  }
  return <HindsightSettingsView state={state} t={t} actions={actions} />
}
