import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { installAutomationPolicy } from './automation-policy.js';
import { SessionSpawnAuthority } from './grant-authority.js';
import { registerOwnerAccessRoutes, } from './owner-access.js';
import { OwnerConsentService } from './owner-consent.js';
import { registerRootSessionTools, SessionToolsHost, } from './session-tools.js';
export const name = '@dsh-studio/plugin-session-tools';
export const inject = [];
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}
function resolveConfig(raw) {
    if (!isRecord(raw))
        return {};
    return {
        ...(nonEmptyString(raw.stateDir) ? { stateDir: raw.stateDir.trim() } : {}),
        ...(typeof raw.receiptTimeoutMs === 'number' &&
            Number.isSafeInteger(raw.receiptTimeoutMs) &&
            raw.receiptTimeoutMs > 0
            ? { receiptTimeoutMs: raw.receiptTimeoutMs }
            : {}),
        ...(nonEmptyString(raw.profileId) ? { profileId: raw.profileId.trim() } : {}),
        ...(nonEmptyString(raw.instanceId) ? { instanceId: raw.instanceId.trim() } : {}),
    };
}
function defaultStateDir() {
    const home = process.env.DSH_HOME?.trim();
    return join(home === undefined || home === '' ? join(homedir(), '.dsh') : home, 'session-tools');
}
/** Wire the Host authority, local session tools, and owner-approved Schedule policy binding. */
export function apply(rawCtx, rawConfig) {
    const ctx = rawCtx;
    const config = resolveConfig(rawConfig);
    const logger = ctx.logger?.('dsh-studio-session-tools') ?? {};
    const stateDir = resolve(config.stateDir ?? defaultStateDir());
    const profileId = config.profileId ??
        (nonEmptyString(process.env.DSH_PROFILE) ? process.env.DSH_PROFILE.trim() : 'default');
    const instanceId = config.instanceId ??
        (nonEmptyString(process.env.DSH_INSTANCE_ID) ? process.env.DSH_INSTANCE_ID.trim() : 'default');
    const authority = new SessionSpawnAuthority({
        statePath: join(stateDir, 'policies.json'),
        managedChildrenPath: join(stateDir, 'managed-children.json'),
        profileId,
        instanceId,
    });
    const host = new SessionToolsHost({
        authority,
        controller: () => ctx.get('sessionController'),
        workspaceRegistry: () => ctx.get('workspaceRegistry'),
        sessions: () => ctx.get('sessions'),
        sessionQuery: () => ctx.get('sessionQuery'),
        remoteTransport: () => ctx.get('remoteRootSessionTransport'),
    });
    const ownerConsent = new OwnerConsentService({
        authority,
        host,
        userQuestions: () => ctx.get('userQuestions'),
    });
    ctx.provide?.('sessionSpawnAuthority', authority);
    ctx.provide?.('sessionToolsHost', host);
    let automation;
    let disposed = false;
    const setupAutomation = (owner) => {
        if (disposed || automation !== undefined)
            return;
        automation = installAutomationPolicy(owner, {
            authority,
            host,
            getSchedule: () => owner.get('schedule'),
            ...(config.receiptTimeoutMs === undefined
                ? {}
                : { receiptTimeoutMs: config.receiptTimeoutMs }),
            warn: (message) => logger.warn?.(message),
        });
        owner.effect?.(() => () => {
            automation?.dispose();
            automation = undefined;
        }, 'session tools automation policy');
    };
    if (typeof ctx.inject === 'function')
        ctx.inject(['schedule'], setupAutomation);
    else
        setupAutomation(ctx);
    const registerTools = (owner) => {
        const tools = owner.get('tools');
        if (tools === undefined || typeof tools.register !== 'function')
            return;
        owner.effect?.(() => registerRootSessionTools(tools, host, { ownerConsent }), 'root session tools');
    };
    if (typeof ctx.inject === 'function')
        ctx.inject(['tools'], registerTools);
    else
        registerTools(ctx);
    const setupOwnerAccessRoutes = (owner) => {
        if (disposed)
            return;
        const connection = owner.get('connection');
        if (connection?.fetch === undefined || typeof connection.fetch.register !== 'function')
            return;
        owner.effect?.(() => registerOwnerAccessRoutes(connection, ownerConsent), 'session tools owner access routes');
    };
    if (typeof ctx.inject === 'function')
        ctx.inject(['connection'], setupOwnerAccessRoutes);
    else
        setupOwnerAccessRoutes(ctx);
    ctx.effect?.(() => () => {
        disposed = true;
        automation?.dispose();
        automation = undefined;
        ownerConsent.dispose();
        authority.dispose();
    }, 'session tools lifecycle');
}
