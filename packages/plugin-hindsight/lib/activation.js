/** Activation reconciliation, durable inert history and protected webhook rehydration. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OPERATION_HISTORY_ARTIFACT_FILE, parseOperationHistoryArtifact, } from './backup-sanitizer.js';
import { reconcileConflictMerge, } from './conflict-merge.js';
import { GENERATION_MANIFEST_FILE, GenerationError, validateGenerationForPublication, } from './export-generations.js';
import { packArchive } from './export-zip.js';
import { compareSnapshotFreshness, retainLosingSnapshot, } from './snapshot-version.js';
import { deliverySensitiveValues, normalizeHttpConfig, } from './webhook-delivery-sidecar.js';
export const OPERATION_HISTORY_STORE_FILE = 'operation-history-store.json';
/** Durable plugin-owned inert operation history. Never exposed to Hindsight's queue. */
export class OperationHistoryStore {
    path;
    constructor(stateDirOrPath) {
        this.path = stateDirOrPath.endsWith('.json')
            ? stateDirOrPath
            : join(stateDirOrPath, OPERATION_HISTORY_STORE_FILE);
    }
    load() {
        if (!existsSync(this.path))
            return { schemaVersion: 1, entries: [] };
        let bytes;
        try {
            bytes = new Uint8Array(readFileSync(this.path));
        }
        catch (error) {
            throw new Error(`durable operation history is unreadable: ${error instanceof Error ? error.message : 'read error'}`);
        }
        return parseOperationHistoryArtifact(bytes);
    }
    list() {
        return this.load().entries;
    }
    /**
     * Atomically replace the durable store from a verified generation artifact.
     * A failure leaves the previous complete store untouched.
     */
    replaceFromArtifact(artifact, expectedChecksum) {
        const bytes = new TextEncoder().encode(JSON.stringify(artifact, null, 2));
        if (expectedChecksum !== undefined) {
            const actual = createHash('sha256').update(bytes).digest('hex');
            const compact = new TextEncoder().encode(JSON.stringify(artifact));
            const actualCompact = createHash('sha256').update(compact).digest('hex');
            if (expectedChecksum !== actual && expectedChecksum !== actualCompact) {
                throw new Error('operation-history artifact checksum does not match');
            }
        }
        try {
            parseOperationHistoryArtifact(bytes);
        }
        catch (error) {
            throw new Error(`operation-history artifact is invalid: ${error instanceof Error ? error.message : 'invalid data'}`);
        }
        mkdirSync(dirname(this.path), { recursive: true });
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        try {
            writeFileSync(temporary, bytes);
            renameSync(temporary, this.path);
        }
        catch (error) {
            try {
                rmSync(temporary, { force: true });
            }
            catch {
                // Best-effort cleanup leaves the previous complete store authoritative.
            }
            throw new Error(`durable operation history could not be written atomically: ${error instanceof Error ? error.message : 'write error'}`);
        }
        finally {
            try {
                rmSync(temporary, { force: true });
            }
            catch {
                // Best-effort temporary cleanup after a successful rename.
            }
        }
        return this.load();
    }
}
/** HTTP adapter for the pinned Hindsight webhook API (secrets stay out of URLs/logs). */
export function createHttpHindsightWebhookApi(apiUrl, fetchImpl = fetch) {
    const base = apiUrl.replace(/\/+$/u, '');
    const body = (input) => JSON.stringify({
        url: input.url,
        secret: input.secret,
        event_types: [...input.eventTypes],
        enabled: input.enabled,
        http_config: input.httpConfig,
    });
    const request = async (path, init) => {
        const response = await fetchImpl(`${base}${path}`, {
            ...init,
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
            throw new Error(`Hindsight webhook API answered HTTP ${response.status}`);
        }
        const parsed = (await response.json());
        if (typeof parsed.id !== 'string' || parsed.id === '') {
            throw new Error('Hindsight webhook API returned no webhook id');
        }
        return { id: parsed.id };
    };
    return {
        createWebhook(bankId, input) {
            return request(`/v1/default/banks/${encodeURIComponent(bankId)}/webhooks`, {
                method: 'POST',
                body: body(input),
            });
        },
        updateWebhook(bankId, webhookId, input) {
            return request(`/v1/default/banks/${encodeURIComponent(bankId)}/webhooks/${encodeURIComponent(webhookId)}`, { method: 'PATCH', body: body(input) });
        },
    };
}
export class WebhookBindingStore {
    path;
    constructor(stateDir) {
        this.path = join(stateDir, 'webhook-bindings.json');
    }
    load() {
        if (!existsSync(this.path))
            return {};
        try {
            const parsed = JSON.parse(readFileSync(this.path, 'utf8'));
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
                return {};
            const result = {};
            for (const [key, value] of Object.entries(parsed)) {
                if (typeof value === 'object' &&
                    value !== null &&
                    typeof value.apiWebhookId === 'string' &&
                    typeof value.deliveryRef === 'string') {
                    result[key] = value;
                }
            }
            return result;
        }
        catch {
            return {};
        }
    }
    save(bindings) {
        mkdirSync(dirname(this.path), { recursive: true });
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        writeFileSync(temporary, JSON.stringify(bindings, null, 2), 'utf8');
        renameSync(temporary, this.path);
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function numberField(record, key) {
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
function expectedComposition(files, manifest, inertOperations) {
    const banks = [];
    for (const bank of manifest.banks) {
        const manifestBytes = files.get(`banks/${bank.folder}/manifest.json`);
        if (manifestBytes === undefined) {
            throw new Error(`generation is missing the bank manifest for ${bank.bankId}`);
        }
        const parsed = JSON.parse(new TextDecoder().decode(manifestBytes));
        if (!isRecord(parsed))
            throw new Error(`bank manifest for ${bank.bankId} is not an object`);
        const opsBytes = files.get(`banks/${bank.folder}/data/async_operations.json`);
        let finishedOperations = 0;
        if (opsBytes !== undefined) {
            const ops = JSON.parse(new TextDecoder().decode(opsBytes));
            if (Array.isArray(ops))
                finishedOperations = ops.length;
        }
        const historyRows = (path) => {
            const bytes = files.get(`banks/${bank.folder}/${path}`);
            if (bytes === undefined)
                return [];
            const parsedHistory = JSON.parse(new TextDecoder().decode(bytes));
            if (Array.isArray(parsedHistory))
                return parsedHistory;
            if (isRecord(parsedHistory)) {
                for (const key of ['items', 'entries', 'rows', 'audit_log', 'llm_requests']) {
                    const value = parsedHistory[key];
                    if (Array.isArray(value))
                        return value;
                }
            }
            return [];
        };
        const historyIds = (rows) => rows
            .map((row) => (isRecord(row) && typeof row.id === 'string' ? row.id : undefined))
            .filter((id) => id !== undefined);
        const auditRows = historyRows('history/audit_log.json');
        const llmRows = historyRows('history/llm_requests.json');
        const banksBytes = files.get(`banks/${bank.folder}/banks.json`);
        const configuration = {};
        const profile = {};
        if (banksBytes !== undefined) {
            const parsedBanks = JSON.parse(new TextDecoder().decode(banksBytes));
            const bankRows = Array.isArray(parsedBanks)
                ? parsedBanks
                : isRecord(parsedBanks) && Array.isArray(parsedBanks.banks)
                    ? parsedBanks.banks
                    : [];
            const matching = bankRows.find((row) => isRecord(row) && row.bank_id === bank.bankId) ??
                bankRows.find((row) => isRecord(row));
            if (isRecord(matching)) {
                if (isRecord(matching.config)) {
                    Object.assign(configuration, matching.config);
                }
                else if (typeof matching.config === 'string') {
                    try {
                        const parsedConfig = JSON.parse(matching.config);
                        if (isRecord(parsedConfig))
                            Object.assign(configuration, parsedConfig);
                    }
                    catch {
                        // A malformed config column is not verifiable as a configuration override.
                    }
                }
                if (typeof matching.name === 'string')
                    profile.name = matching.name;
                if (isRecord(matching.disposition)) {
                    profile.disposition = matching.disposition;
                }
                else if (typeof matching.disposition === 'string') {
                    try {
                        const parsedDisposition = JSON.parse(matching.disposition);
                        if (isRecord(parsedDisposition))
                            profile.disposition = parsedDisposition;
                    }
                    catch {
                        // A malformed disposition column is not verifiable as profile fields.
                    }
                }
                if (typeof configuration.reflect_mission === 'string') {
                    profile.mission = configuration.reflect_mission;
                }
                else if (typeof matching.mission === 'string' && matching.mission !== '') {
                    profile.mission = matching.mission;
                }
            }
        }
        banks.push({
            bankId: bank.bankId,
            documents: numberField(parsed, 'document_count'),
            facts: numberField(parsed, 'fact_count'),
            observations: numberField(parsed, 'observation_count'),
            mentalModels: numberField(parsed, 'mental_model_count'),
            knowledgePages: numberField(parsed, 'knowledge_page_count'),
            directives: numberField(parsed, 'directive_count'),
            attachments: numberField(parsed, 'attachment_count'),
            finishedOperations,
            includesHistory: parsed.includes_history === true || typeof parsed.scope === 'object',
            configuration,
            ...(Object.keys(profile).length === 0 ? {} : { profile }),
            history: {
                auditLogCount: auditRows.length,
                llmRequestCount: llmRows.length,
                auditLogIds: historyIds(auditRows),
                llmRequestIds: historyIds(llmRows),
            },
        });
    }
    return { banks, inertOperations };
}
/**
 * Reconciles remote/local generations before restoring into a fresh closed
 * instance, loads inert history atomically, verifies composition, rehydrates
 * webhooks only from matching protected references, then opens the gateway.
 */
export class HindsightActivationService {
    options;
    historyStore;
    bindings;
    quarantineDir;
    now;
    activeManifest;
    constructor(options) {
        this.options = options;
        this.historyStore = options.historyStore ?? new OperationHistoryStore(options.stateDir);
        this.bindings = new WebhookBindingStore(options.stateDir);
        this.quarantineDir = options.quarantineDir ?? join(options.stateDir, 'activation-quarantine');
        this.now = options.now ?? (() => new Date());
    }
    checkOwnership() {
        try {
            this.options.ownership?.();
            return true;
        }
        catch {
            return false;
        }
    }
    blocked(code, reason, partial = {}) {
        return {
            status: 'blocked',
            code,
            reason,
            quarantinedLocalGenerations: partial.quarantinedLocalGenerations ?? [],
            historyEntries: partial.historyEntries ?? 0,
            webhooks: partial.webhooks ?? [],
            ...partial,
        };
    }
    async activate() {
        if (!this.checkOwnership()) {
            return this.blocked('ownership-lost', 'this node is not the active memory writer');
        }
        let sidecarPayload;
        try {
            sidecarPayload = await this.options.sidecar.readPayload();
        }
        catch (error) {
            return this.blocked('sidecar-unavailable', error instanceof Error ? error.message : 'protected webhook sidecar is unavailable');
        }
        const sentinels = sidecarPayload.redactionRegistry;
        let fetched;
        try {
            // Ownership can change while fetching; the caller's sync failure never opens memory.
            fetched = await this.options.mirror.sync();
        }
        catch (error) {
            if (error instanceof GenerationError) {
                const code = error.code === 'missing-history-artifact' ||
                    error.code === 'history-checksum-mismatch' ||
                    error.code === 'invalid-history-artifact'
                    ? 'history-artifact-failed'
                    : 'snapshot-invalid';
                return this.blocked(code, error.message);
            }
            return this.blocked('remote-unavailable', error instanceof Error ? error.message : 'memory remote is unavailable');
        }
        let remote;
        try {
            remote = fetched.commit === null ? undefined : await this.options.mirror.readCurrent();
        }
        catch (error) {
            if (error instanceof GenerationError) {
                const code = error.code === 'missing-history-artifact' ||
                    error.code === 'history-checksum-mismatch' ||
                    error.code === 'invalid-history-artifact'
                    ? 'history-artifact-failed'
                    : 'snapshot-invalid';
                return this.blocked(code, error.message);
            }
            return this.blocked('remote-unavailable', error instanceof Error ? error.message : 'remote generation could not be read');
        }
        if (remote === undefined) {
            return this.blocked('snapshot-missing', 'no published memory generation exists; explicit owner-authorized initialization is required');
        }
        try {
            validateGenerationForPublication(remote.files, { sentinels });
        }
        catch (error) {
            return this.blocked('snapshot-invalid', error instanceof Error ? error.message : 'remote generation failed validation');
        }
        let localCandidates = [];
        try {
            localCandidates = this.options.localCandidates
                ? [...(await this.options.localCandidates())]
                : this.options.publisher
                    ? await this.options.publisher.listPendingGenerations()
                    : [];
            for (const candidate of localCandidates) {
                validateGenerationForPublication(candidate.files, { sentinels });
            }
        }
        catch (error) {
            return this.blocked('snapshot-invalid', error instanceof Error ? error.message : 'local unpublished generation failed validation');
        }
        const quarantined = [];
        const losers = [];
        let active = { files: remote.files, manifest: remote.manifest, source: 'remote' };
        for (const candidate of localCandidates) {
            const comparison = compareSnapshotFreshness(candidate.manifest.snapshot, active.manifest.snapshot);
            if (comparison.winner === 'right' || comparison.winner === 'equal') {
                const retained = retainLosingSnapshot(this.quarantineDir, {
                    winner: active.manifest.snapshot,
                    loser: candidate.manifest.snapshot,
                    comparison,
                }, packArchive(candidate.files), { retainedAt: this.now().toISOString(), archiveFileName: 'generation.zip' });
                quarantined.push(retained.directory);
                losers.push({ files: candidate.files, manifest: candidate.manifest });
            }
            else {
                losers.push({ files: active.files, manifest: active.manifest });
                if (active.source === 'local' && active.queuePath !== undefined) {
                    const previousComparison = compareSnapshotFreshness(active.manifest.snapshot, candidate.manifest.snapshot);
                    if (previousComparison.winner === 'right') {
                        const retained = retainLosingSnapshot(this.quarantineDir, {
                            winner: candidate.manifest.snapshot,
                            loser: active.manifest.snapshot,
                            comparison: previousComparison,
                        }, packArchive(active.files), { retainedAt: this.now().toISOString(), archiveFileName: 'generation.zip' });
                        quarantined.push(retained.directory);
                    }
                }
                active = {
                    files: candidate.files,
                    manifest: candidate.manifest,
                    source: 'local',
                    queuePath: candidate.queuePath,
                };
            }
        }
        const divergence = active.source === 'local'
            ? compareSnapshotFreshness(active.manifest.snapshot, remote.manifest.snapshot)
            : undefined;
        const cleanup = async () => {
            try {
                await this.options.runtime.close?.();
            }
            catch {
                // Closing a failed instance is best effort; it never opens memory.
            }
        };
        const instanceId = randomUUID();
        // Every activation opens a fresh Hindsight database; persisted API webhook
        // ids from a previous database cannot be updated or reused.
        this.bindings.save({});
        try {
            await this.options.runtime.startClosed({ instanceId });
        }
        catch (error) {
            await cleanup();
            return this.blocked('runtime-unavailable', error instanceof Error ? error.message : 'Hindsight closed instance could not start', { quarantinedLocalGenerations: quarantined, source: active.source });
        }
        let artifact;
        try {
            const historyBytes = active.files.get(OPERATION_HISTORY_ARTIFACT_FILE);
            if (historyBytes === undefined)
                throw new Error('operation-history.json is missing');
            artifact = parseOperationHistoryArtifact(historyBytes);
            const expectedChecksum = active.manifest.operationHistory.checksum;
            this.historyStore.replaceFromArtifact(artifact, expectedChecksum);
        }
        catch (error) {
            await cleanup();
            return this.blocked('history-artifact-failed', error instanceof Error ? error.message : 'inert operation history could not be loaded', { quarantinedLocalGenerations: quarantined, source: active.source, instanceId });
        }
        try {
            for (const bank of active.manifest.banks) {
                const prefix = `banks/${bank.folder}/`;
                const entries = new Map();
                for (const [path, bytes] of active.files) {
                    if (path.startsWith(prefix))
                        entries.set(path.slice(prefix.length), bytes);
                }
                if (entries.size === 0) {
                    throw new Error(`generation has no archive files for bank ${bank.bankId}`);
                }
                await this.options.runtime.importBank({
                    bankId: bank.bankId,
                    archive: packArchive(entries),
                });
            }
            await this.options.runtime.finishRestore?.();
        }
        catch (error) {
            await cleanup();
            return this.blocked('restore-failed', error instanceof Error ? error.message : 'sanitized Hindsight archive restore failed', { quarantinedLocalGenerations: quarantined, source: active.source, instanceId });
        }
        const expected = expectedComposition(active.files, active.manifest, artifact.entries.length);
        let verification;
        try {
            verification = await this.options.runtime.verifyComposition(expected);
        }
        catch (error) {
            verification = {
                ok: false,
                errors: [error instanceof Error ? error.message : 'composition verification failed'],
            };
        }
        if (!verification.ok) {
            await cleanup();
            return this.blocked('verification-failed', verification.errors?.join('; ') ?? 'restored composition did not match the generation', { quarantinedLocalGenerations: quarantined, source: active.source, instanceId });
        }
        const readiness = this.options.requiredReadiness
            ? await this.options.requiredReadiness()
            : { llm: true, git: true, repository: true, runtime: true };
        if (!readiness.llm || !readiness.git || !readiness.repository || !readiness.runtime) {
            await cleanup();
            const missing = [
                !readiness.llm ? 'LLM credential' : undefined,
                !readiness.git ? 'Git credential' : undefined,
                !readiness.repository ? 'verified repository' : undefined,
                !readiness.runtime ? 'runtime' : undefined,
            ].filter((entry) => entry !== undefined);
            return this.blocked('required-unmet', `required readiness is missing: ${missing.join(', ')}${readiness.detail === undefined ? '' : ` (${readiness.detail})`}`, { quarantinedLocalGenerations: quarantined, source: active.source, instanceId });
        }
        this.activeManifest = active.manifest;
        const webhooks = await this.rehydrateWithPayload(active.manifest, sidecarPayload);
        if (!this.checkOwnership()) {
            await cleanup();
            return this.blocked('ownership-lost', 'memory writer ownership changed before the gateway opened', {
                quarantinedLocalGenerations: quarantined,
                source: active.source,
                instanceId,
                historyEntries: artifact.entries.length,
                webhooks,
            });
        }
        try {
            await this.options.runtime.openGateway();
        }
        catch (error) {
            await cleanup();
            return this.blocked('gateway-failed', error instanceof Error ? error.message : 'loopback gateway could not open', {
                quarantinedLocalGenerations: quarantined,
                source: active.source,
                instanceId,
                historyEntries: artifact.entries.length,
                webhooks,
            });
        }
        try {
            await this.options.runtime.enableExportPush();
        }
        catch (error) {
            await cleanup();
            return this.blocked('publish-enable-failed', error instanceof Error ? error.message : 'export and push could not be enabled', {
                quarantinedLocalGenerations: quarantined,
                source: active.source,
                instanceId,
                historyEntries: artifact.entries.length,
                webhooks,
            });
        }
        let postPublish;
        if (active.source === 'local' &&
            this.options.publisher !== undefined &&
            active.queuePath !== undefined) {
            try {
                postPublish = await this.options.publisher.publishStaged({ files: active.files, manifest: active.manifest }, active.queuePath, sentinels);
            }
            catch (error) {
                postPublish = {
                    status: 'deferred',
                    reason: error instanceof Error ? error.message : 'divergent publication failed',
                    attempts: 0,
                };
            }
        }
        const mergeOutcomes = this.options.mergeApi === undefined ? [] : await this.mergeLosingDocuments(active, losers);
        this.options.log?.(`activated ${active.source} generation ${active.manifest.snapshot.generationId} with ${artifact.entries.length} inert operation(s)`);
        return {
            status: 'ready',
            instanceId,
            source: active.source,
            generationId: active.manifest.snapshot.generationId,
            manifest: active.manifest,
            ...(active.source === 'local' && divergence !== undefined ? { comparison: divergence } : {}),
            quarantinedLocalGenerations: quarantined,
            historyEntries: artifact.entries.length,
            webhooks,
            ...(postPublish === undefined ? {} : { postPublish }),
            ...(mergeOutcomes.length === 0 ? {} : { mergeOutcomes }),
        };
    }
    async mergeLosingDocuments(active, losers) {
        const mergeApi = this.options.mergeApi;
        if (mergeApi === undefined)
            return [];
        const results = [];
        const bankEntries = (files, folder) => {
            const prefix = `banks/${folder}/`;
            const entries = new Map();
            for (const [path, bytes] of files) {
                if (path.startsWith(prefix))
                    entries.set(path.slice(prefix.length), bytes);
            }
            return entries;
        };
        for (const winnerBank of active.manifest.banks) {
            const winnerEntries = bankEntries(active.files, winnerBank.folder);
            for (const loser of losers) {
                const loserBank = loser.manifest.banks.find((bank) => bank.bankId === winnerBank.bankId);
                if (loserBank === undefined)
                    continue;
                try {
                    let ancestor;
                    if (this.options.resolveCommonAncestor !== undefined) {
                        ancestor = await this.options.resolveCommonAncestor(loser, active);
                    }
                    else {
                        const mirror = this.options.mirror;
                        if (typeof mirror.readCommonAncestorGeneration === 'function') {
                            const winnerAncestors = new Set(active.manifest.snapshot.ancestorIds);
                            const common = loser.manifest.snapshot.ancestorIds.filter((id) => winnerAncestors.has(id));
                            if (loser.manifest.snapshot.ancestorIds.includes(active.manifest.snapshot.generationId)) {
                                common.unshift(active.manifest.snapshot.generationId);
                            }
                            ancestor = await mirror.readCommonAncestorGeneration(common);
                        }
                    }
                    if (ancestor === undefined)
                        continue;
                    const ancestorBank = ancestor.manifest.banks.find((bank) => bank.bankId === winnerBank.bankId);
                    if (ancestorBank === undefined)
                        continue;
                    const outcome = await reconcileConflictMerge({
                        bankId: winnerBank.bankId,
                        loser: bankEntries(loser.files, loserBank.folder),
                        winner: winnerEntries,
                        commonAncestor: bankEntries(ancestor.files, ancestorBank.folder),
                        api: mergeApi,
                        ...(this.options.log === undefined ? {} : { log: this.options.log }),
                    });
                    results.push(outcome);
                }
                catch (error) {
                    this.options.log?.(`automatic conflict merge failed for bank ${winnerBank.bankId}: ${error instanceof Error ? error.message : 'unknown error'}`);
                }
            }
        }
        return results;
    }
    /** Re-run webhook attachment after a sidecar delivery arrives or an owner re-enters config. */
    async rehydrateWebhooks() {
        if (this.activeManifest === undefined)
            return [];
        const payload = await this.options.sidecar.readPayload();
        return await this.rehydrateWithPayload(this.activeManifest, payload);
    }
    async rehydrateWithPayload(manifest, payload) {
        const bindings = this.bindings.load();
        const diagnostics = [];
        let changed = false;
        for (const bank of manifest.banks) {
            for (const webhook of bank.webhooks) {
                const entry = payload.deliveries[webhook.deliveryRef];
                if (entry === undefined) {
                    diagnostics.push({
                        bankId: bank.bankId,
                        webhookId: webhook.id,
                        deliveryRef: webhook.deliveryRef,
                        status: 'missing-reference',
                        reason: 'protected delivery configuration is not available for this reference',
                    });
                    continue;
                }
                if (entry.clusterId !== this.options.clusterId ||
                    entry.bankId !== bank.bankId ||
                    entry.webhookId !== webhook.id) {
                    diagnostics.push({
                        bankId: bank.bankId,
                        webhookId: webhook.id,
                        deliveryRef: webhook.deliveryRef,
                        status: 'mismatched-reference',
                        reason: 'protected delivery reference does not match this cluster, bank and webhook',
                    });
                    continue;
                }
                if (this.options.webhookApi === undefined) {
                    diagnostics.push({
                        bankId: bank.bankId,
                        webhookId: webhook.id,
                        deliveryRef: webhook.deliveryRef,
                        status: 'failed',
                        reason: 'Hindsight webhook API is unavailable',
                    });
                    continue;
                }
                const input = {
                    url: entry.url,
                    secret: entry.secret,
                    eventTypes: [...webhook.eventTypes],
                    enabled: webhook.enabled,
                    httpConfig: entry.httpConfig,
                };
                const key = `${bank.bankId}::${webhook.id}`;
                const existing = bindings[key];
                try {
                    if (existing !== undefined) {
                        const updated = await this.options.webhookApi.updateWebhook(bank.bankId, existing.apiWebhookId, input);
                        if (existing.deliveryRef !== webhook.deliveryRef ||
                            existing.apiWebhookId !== updated.id) {
                            bindings[key] = {
                                apiWebhookId: updated.id,
                                deliveryRef: webhook.deliveryRef,
                                updatedAt: this.now().toISOString(),
                            };
                            changed = true;
                        }
                        diagnostics.push({
                            bankId: bank.bankId,
                            webhookId: webhook.id,
                            deliveryRef: webhook.deliveryRef,
                            status: 'updated',
                            apiWebhookId: updated.id,
                        });
                    }
                    else {
                        const created = await this.options.webhookApi.createWebhook(bank.bankId, input);
                        bindings[key] = {
                            apiWebhookId: created.id,
                            deliveryRef: webhook.deliveryRef,
                            updatedAt: this.now().toISOString(),
                        };
                        changed = true;
                        diagnostics.push({
                            bankId: bank.bankId,
                            webhookId: webhook.id,
                            deliveryRef: webhook.deliveryRef,
                            status: 'attached',
                            apiWebhookId: created.id,
                        });
                    }
                }
                catch (error) {
                    diagnostics.push({
                        bankId: bank.bankId,
                        webhookId: webhook.id,
                        deliveryRef: webhook.deliveryRef,
                        status: 'failed',
                        reason: error instanceof Error ? error.message : 'webhook attachment failed',
                    });
                }
            }
        }
        if (changed)
            this.bindings.save(bindings);
        return diagnostics;
    }
    /**
     * Owner re-entry updates only the protected delivery sidecar for the saved
     * manifest reference, then attaches the webhook without rewriting memory.
     */
    async ownerReenterWebhook(input) {
        const manifest = this.activeManifest;
        if (manifest === undefined) {
            throw new Error('no active memory generation is available for webhook re-entry');
        }
        const bank = manifest.banks.find((entry) => entry.bankId === input.bankId);
        const webhook = bank?.webhooks.find((entry) => entry.id === input.webhookId);
        if (webhook === undefined) {
            throw new Error('saved manifest webhook was not found');
        }
        if (typeof input.url !== 'string' || input.url.trim() === '') {
            throw new Error('webhook URL is required');
        }
        const httpConfig = normalizeHttpConfig(input.httpConfig);
        const secret = typeof input.secret === 'string' ? input.secret : null;
        const values = deliverySensitiveValues(input.url, secret, httpConfig);
        await this.options.sidecar.update((current) => {
            const entry = {
                deliveryRef: webhook.deliveryRef,
                clusterId: this.options.clusterId,
                bankId: input.bankId,
                webhookId: input.webhookId,
                url: input.url,
                secret,
                httpConfig,
            };
            return {
                version: 1,
                deliveries: { ...current.deliveries, [webhook.deliveryRef]: entry },
                redactionRegistry: [...new Set([...current.redactionRegistry, ...values])].sort(),
            };
        });
        return await this.rehydrateWebhooks();
    }
}
/** Minimal runtime-only checks used by tests and Host wrappers to verify expected counts. */
export function describeExpectedComposition(files, manifest, inertOperations) {
    return expectedComposition(files, manifest, inertOperations);
}
export function isReadyActivation(result) {
    return result.status === 'ready';
}
export function requireGenerationManifestFromFiles(files) {
    const bytes = files.get(GENERATION_MANIFEST_FILE);
    if (bytes === undefined)
        throw new Error('generation.json is missing');
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(parsed) ||
        parsed.schemaVersion !== 1 ||
        !isRecord(parsed.snapshot) ||
        typeof parsed.snapshot.generationId !== 'string' ||
        !Array.isArray(parsed.banks) ||
        !isRecord(parsed.operationHistory)) {
        throw new Error('generation.json is invalid');
    }
    return parsed;
}
