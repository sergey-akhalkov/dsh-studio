/** Replicated Hindsight settings, secret-channel credential delivery and readiness gating. */
import { HINDSIGHT_SETTINGS_NAMESPACE, HindsightSettingsStore, } from './settings-schema.js';
export const HINDSIGHT_SECRET_IDS = Object.freeze({
    llmApiKey: 'hindsight-memory/llm-api-key',
    gitAccessToken: 'hindsight-memory/git-access-token',
});
export function hindsightWebhookSecretId(deliveryRef) {
    return `hindsight-memory/webhook-${deliveryRef}`;
}
/** Read delivered secret-channel values from the lane 1 DSH credential records. */
export function createDshSecretValueReader(credentials) {
    return {
        async readSecret(secretId) {
            const service = credentials();
            if (service === undefined)
                return undefined;
            const key = `dsh-studio-remote-agents/secret-${Buffer.from(secretId, 'utf8').toString('base64url')}`;
            const record = await service.readRecord(key);
            if (record === undefined)
                return undefined;
            if (record.kind !== 'api-key' || typeof record.key !== 'string') {
                throw new Error('delivered secret credential record is unusable');
            }
            return record.key;
        },
    };
}
const VALID_WEBHOOK_STATUSES = new Set([
    'ready',
    'missing-reference',
    'mismatched-reference',
    'invalid',
]);
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isStringRecord(value) {
    return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');
}
function validHttpConfig(value) {
    return (isRecord(value) &&
        typeof value.method === 'string' &&
        typeof value.timeout_seconds === 'number' &&
        value.timeout_seconds > 0 &&
        isStringRecord(value.headers) &&
        isStringRecord(value.params));
}
function parseDeliveryValue(value, reference) {
    if (value === undefined)
        return { status: 'missing-reference' };
    let parsed;
    try {
        parsed = JSON.parse(value);
    }
    catch {
        return { status: 'invalid' };
    }
    if (!isRecord(parsed) ||
        parsed.version !== 1 ||
        typeof parsed.deliveryRef !== 'string' ||
        typeof parsed.clusterId !== 'string' ||
        typeof parsed.bankId !== 'string' ||
        typeof parsed.webhookId !== 'string' ||
        typeof parsed.url !== 'string' ||
        parsed.url === '' ||
        (parsed.secret !== null && typeof parsed.secret !== 'string') ||
        !validHttpConfig(parsed.httpConfig)) {
        return { status: 'invalid' };
    }
    if (parsed.deliveryRef !== reference.deliveryRef ||
        parsed.clusterId !== reference.clusterId ||
        parsed.bankId !== reference.bankId ||
        parsed.webhookId !== reference.webhookId ||
        parsed.secretId !== undefined) {
        return { status: 'mismatched-reference' };
    }
    return {
        status: 'ready',
        delivery: {
            deliveryRef: parsed.deliveryRef,
            clusterId: parsed.clusterId,
            bankId: parsed.bankId,
            webhookId: parsed.webhookId,
            url: parsed.url,
            secret: typeof parsed.secret === 'string' ? parsed.secret : null,
            httpConfig: parsed.httpConfig,
        },
    };
}
/**
 * Connects Hindsight to replicated non-secret settings and the separate secret
 * channel. Required settings/LLM/Git/runtime/repository gate core readiness;
 * missing optional webhook sidecar entries only degrade webhooks.
 */
export class HindsightClusterSettings {
    options;
    settingsStore;
    constructor(options) {
        this.options = options;
        this.settingsStore = new HindsightSettingsStore({
            ...(options.statePath === undefined ? {} : { statePath: options.statePath }),
            cluster: options.cluster,
            /* owner proof is checked by the Host workflow before calling the replicated settings API */
            ownerCheck: () => true,
        });
    }
    /** Inherited effective settings without any machine-local path or port fields. */
    getSettings() {
        const view = this.settingsStore.get();
        return {
            policy: view.policy,
            settings: view.settings,
            revision: view.revision,
            initialized: view.initialized,
        };
    }
    async credentialStatus(entries, secretId) {
        const entry = entries.get(secretId);
        let storedValue;
        let unreadable = false;
        try {
            storedValue = await this.options.secretValues?.readSecret(secretId);
        }
        catch {
            storedValue = undefined;
            unreadable = true;
        }
        const descriptor = this.options.secrets.getSecretDescriptor?.(secretId);
        const state = entry?.state === 'non-exportable'
            ? 'non-exportable'
            : unreadable
                ? 'unreadable'
                : storedValue !== undefined
                    ? storedValue !== ''
                        ? 'ready'
                        : 'unreadable'
                    : this.options.secretValues !== undefined && entry?.state === 'ready'
                        ? 'missing'
                        : (entry?.state ?? 'missing');
        return {
            configured: state === 'ready',
            required: true,
            secretId,
            source: state === 'ready' ? 'cluster' : 'missing',
            state,
            ...(entry?.revision === undefined && descriptor === undefined
                ? {}
                : { revision: entry?.revision ?? descriptor?.revision }),
            ...(entry?.digest === undefined && descriptor === undefined
                ? {}
                : { digest: entry?.digest ?? descriptor?.digest }),
        };
    }
    /** Publish an exportable LLM/Git credential through the secret channel only. */
    async publishCredential(kind, value) {
        if (typeof value !== 'string' || value.trim() === '') {
            throw new Error('credential value must be non-empty');
        }
        const secretId = kind === 'llm' ? HINDSIGHT_SECRET_IDS.llmApiKey : HINDSIGHT_SECRET_IDS.gitAccessToken;
        return await this.options.secrets.publishSecret({
            secretId,
            value,
            required: true,
            exportable: true,
        });
    }
    /** Publish one protected webhook sidecar entry through the secret channel only. */
    async publishWebhookDelivery(entry) {
        if (typeof entry.deliveryRef !== 'string' ||
            entry.deliveryRef === '' ||
            typeof entry.clusterId !== 'string' ||
            typeof entry.bankId !== 'string' ||
            typeof entry.webhookId !== 'string' ||
            typeof entry.url !== 'string' ||
            entry.url === '' ||
            (entry.secret !== null && typeof entry.secret !== 'string') ||
            !validHttpConfig(entry.httpConfig)) {
            throw new Error('webhook delivery sidecar entry is invalid');
        }
        const value = JSON.stringify({
            version: 1,
            deliveryRef: entry.deliveryRef,
            clusterId: entry.clusterId,
            bankId: entry.bankId,
            webhookId: entry.webhookId,
            url: entry.url,
            secret: entry.secret,
            httpConfig: entry.httpConfig,
        });
        return await this.options.secrets.publishSecret({
            secretId: hindsightWebhookSecretId(entry.deliveryRef),
            value,
            required: false,
            exportable: true,
        });
    }
    /** Sidecar refs still present in the secret channel, including unreferenced ones. */
    listWebhookRefs() {
        const descriptors = this.options.secrets.listSecrets?.() ?? [];
        const refs = descriptors
            .map((descriptor) => descriptor.secretId)
            .filter((secretId) => secretId.startsWith('hindsight-memory/webhook-'))
            .map((secretId) => secretId.slice('hindsight-memory/webhook-'.length));
        return { retained: refs, unreferenced: [] };
    }
    /**
     * Refresh secrets from trusted peers and evaluate Host readiness. Revoked
     * nodes receive no new revisions and are never reported ready.
     */
    async evaluate(input = {}) {
        const revoked = this.options.isRevoked?.() === true;
        const settingsView = this.getSettings();
        if (!revoked && input.sync !== false) {
            try {
                await this.options.secrets.syncSecrets(input.peers);
            }
            catch {
                // A failed secret sync leaves existing local values; readiness below fails closed.
            }
        }
        const webhookRefs = input.webhookRefs ?? [];
        const requests = [
            { secretId: HINDSIGHT_SECRET_IDS.llmApiKey, required: true },
            { secretId: HINDSIGHT_SECRET_IDS.gitAccessToken, required: true },
            ...webhookRefs.map((reference) => ({
                secretId: hindsightWebhookSecretId(reference.deliveryRef),
                required: false,
            })),
        ];
        let readiness;
        try {
            readiness = await this.options.secrets.secretReadiness(requests);
        }
        catch {
            readiness = {
                requiredReady: false,
                coreReady: false,
                allReady: false,
                degraded: true,
                entries: [],
            };
        }
        const entryMap = new Map(readiness.entries.map((entry) => [entry.secretId, entry]));
        const llm = await this.credentialStatus(entryMap, HINDSIGHT_SECRET_IDS.llmApiKey);
        let llmStatus = llm;
        if (!llm.configured && llm.state !== 'unreadable') {
            const localLlm = await this.options.localLlmAccess?.(settingsView.settings);
            if (localLlm?.configured === true) {
                llmStatus = {
                    configured: true,
                    required: true,
                    secretId: HINDSIGHT_SECRET_IDS.llmApiKey,
                    source: localLlm.source,
                    state: 'ready',
                };
            }
        }
        const git = await this.credentialStatus(entryMap, HINDSIGHT_SECRET_IDS.gitAccessToken);
        let gitStatus = git;
        if (!git.configured && git.state !== 'unreadable') {
            const localGit = await this.options.localGitAccess?.(input.remoteOverride);
            if (localGit?.configured === true) {
                gitStatus = {
                    configured: true,
                    required: true,
                    secretId: HINDSIGHT_SECRET_IDS.gitAccessToken,
                    source: 'local-helper',
                    state: 'ready',
                    ...(git.revision === undefined ? {} : { revision: git.revision }),
                    ...(git.digest === undefined ? {} : { digest: git.digest }),
                };
            }
        }
        const webhookDeliveries = [];
        const webhookDiagnostics = [];
        const referencedRefs = new Set(webhookRefs.map((reference) => reference.deliveryRef));
        for (const reference of webhookRefs) {
            const secretId = hindsightWebhookSecretId(reference.deliveryRef);
            const entry = entryMap.get(secretId);
            if (entry?.state === 'non-exportable') {
                webhookDiagnostics.push({
                    deliveryRef: reference.deliveryRef,
                    bankId: reference.bankId,
                    webhookId: reference.webhookId,
                    secretId,
                    status: 'invalid',
                    ...(entry.revision === undefined ? {} : { revision: entry.revision }),
                    ...(entry.digest === undefined ? {} : { digest: entry.digest }),
                });
                continue;
            }
            let value;
            try {
                value = await this.options.secretValues?.readSecret(secretId);
            }
            catch {
                value = undefined;
            }
            const parsed = parseDeliveryValue(value, reference);
            webhookDiagnostics.push({
                deliveryRef: reference.deliveryRef,
                bankId: reference.bankId,
                webhookId: reference.webhookId,
                secretId,
                status: parsed.status,
                ...(entry?.revision === undefined ? {} : { revision: entry.revision }),
                ...(entry?.digest === undefined ? {} : { digest: entry.digest }),
            });
            if (parsed.delivery !== undefined)
                webhookDeliveries.push(parsed.delivery);
        }
        const allDescriptors = this.options.secrets.listSecrets?.() ?? [];
        const retainedWebhookRefs = allDescriptors
            .map((descriptor) => descriptor.secretId)
            .filter((secretId) => secretId.startsWith('hindsight-memory/webhook-'))
            .map((secretId) => secretId.slice('hindsight-memory/webhook-'.length));
        const unreferencedWebhookRefs = retainedWebhookRefs.filter((ref) => !referencedRefs.has(ref));
        const runtimeReady = (await this.options.runtimeReady?.()) === true;
        const repositoryResult = await this.options.repositoryReady?.();
        const repositoryReady = typeof repositoryResult === 'boolean' ? repositoryResult : repositoryResult?.ok === true;
        const settingsReady = settingsView.policy === 'cluster'
            ? settingsView.initialized &&
                settingsView.settings.remote.url !== null &&
                settingsView.settings.remote.branch !== null
            : true;
        const missing = [];
        if (!settingsReady)
            missing.push('settings');
        if (!llmStatus.configured)
            missing.push('llm');
        if (!gitStatus.configured)
            missing.push('git');
        if (!runtimeReady)
            missing.push('runtime');
        if (!repositoryReady)
            missing.push('repository');
        if (revoked)
            missing.push('node-revoked');
        const coreReady = !revoked &&
            settingsReady &&
            llmStatus.configured &&
            gitStatus.configured &&
            runtimeReady &&
            repositoryReady;
        const reason = missing.length > 0 ? `Hindsight readiness is missing: ${missing.join(', ')}` : undefined;
        return {
            policy: settingsView.policy,
            settings: settingsView.settings,
            settingsRevision: settingsView.revision,
            settingsInitialized: settingsView.initialized,
            credentials: { llm: llmStatus, git: gitStatus },
            webhookDeliveries,
            webhookDiagnostics,
            retainedWebhookRefs,
            unreferencedWebhookRefs,
            required: {
                settings: settingsReady,
                llm: llmStatus.configured,
                git: gitStatus.configured,
                runtime: runtimeReady,
                repository: repositoryReady,
                coreReady,
                missing,
            },
            nodeRevoked: revoked,
            ...(reason === undefined ? {} : { reason }),
        };
    }
}
export function webhookReferenceFromManifest(input) {
    return {
        clusterId: input.clusterId,
        bankId: input.bankId,
        webhookId: input.webhookId,
        deliveryRef: input.deliveryRef,
    };
}
export function clusterSettingsNamespace() {
    return HINDSIGHT_SETTINGS_NAMESPACE;
}
export function isHindsightCredentialStatusReady(status) {
    return status.configured === true && status.required === true;
}
export function hasRetainedWebhookReference(snapshot, ref) {
    return snapshot.retainedWebhookRefs.includes(ref);
}
export function validWebhookDiagnosticStatus(status) {
    return VALID_WEBHOOK_STATUSES.has(status);
}
