/** Versioned Hindsight settings local/cluster storage. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_HINDSIGHT_SETTINGS, HINDSIGHT_SETTINGS_NAMESPACE, validateHindsightSettings, } from './settings-rules.js';
export * from './settings-rules.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export class SettingsConflictError extends Error {
    code = 'conflict';
    latest;
    constructor(latest) {
        super('Hindsight settings revision is stale');
        this.name = 'SettingsConflictError';
        this.latest = latest;
    }
}
export class HindsightSettingsError extends Error {
    code;
    field;
    constructor(code, message, field) {
        super(message);
        this.name = 'HindsightSettingsError';
        this.code = code;
        this.field = field;
    }
}
/** Local file plus replicated cluster adapter; cluster policy never falls back to standalone. */
export class HindsightSettingsStore {
    statePath;
    cluster;
    ownerCheck;
    constructor(options = {}) {
        this.statePath = options.statePath;
        this.cluster = options.cluster;
        this.ownerCheck = options.ownerCheck;
    }
    clusterConfigured() {
        return this.cluster?.status().configured === true;
    }
    readLocal() {
        if (this.statePath === undefined || !existsSync(this.statePath))
            return undefined;
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
        }
        catch {
            throw new HindsightSettingsError('invalid-settings', 'local standalone settings file is unreadable');
        }
        if (!isRecord(parsed) ||
            parsed.schemaVersion !== 1 ||
            !Number.isInteger(parsed.revision) ||
            parsed.revision < 0 ||
            !isRecord(parsed.settings)) {
            throw new HindsightSettingsError('invalid-settings', 'local standalone settings file is invalid');
        }
        const validated = validateHindsightSettings(parsed.settings);
        if (!validated.ok) {
            throw new HindsightSettingsError('invalid-settings', validated.reason, validated.field);
        }
        return {
            schemaVersion: 1,
            revision: parsed.revision,
            settings: validated.settings,
        };
    }
    writeLocal(record) {
        if (this.statePath === undefined) {
            throw new HindsightSettingsError('invalid-state', 'standalone settings path is not configured');
        }
        mkdirSync(dirname(this.statePath), { recursive: true });
        const temporary = `${this.statePath}.${randomUUID()}.tmp`;
        writeFileSync(temporary, JSON.stringify(record, null, 2), 'utf8');
        renameSync(temporary, this.statePath);
    }
    readClusterEntry() {
        const entry = this.cluster?.getPluginSettings(HINDSIGHT_SETTINGS_NAMESPACE);
        if (entry === undefined) {
            return {
                policy: 'cluster',
                settings: DEFAULT_HINDSIGHT_SETTINGS,
                revision: 0,
                initialized: false,
                source: 'cluster',
            };
        }
        if (entry.namespace !== HINDSIGHT_SETTINGS_NAMESPACE || entry.schemaVersion !== 1) {
            throw new HindsightSettingsError('invalid-settings', 'replicated Hindsight settings entry is invalid');
        }
        const validated = validateHindsightSettings(entry.value);
        if (!validated.ok) {
            throw new HindsightSettingsError('invalid-settings', validated.reason, validated.field);
        }
        return {
            policy: 'cluster',
            settings: validated.settings,
            revision: entry.revision,
            initialized: true,
            source: 'cluster',
        };
    }
    /** Effective settings for the current policy; cluster mode ignores the local standalone copy. */
    get() {
        if (this.clusterConfigured())
            return this.readClusterEntry();
        const local = this.readLocal();
        if (local === undefined) {
            return {
                policy: 'standalone',
                settings: DEFAULT_HINDSIGHT_SETTINGS,
                revision: 0,
                initialized: false,
                source: 'default',
            };
        }
        return {
            policy: 'standalone',
            settings: local.settings,
            revision: local.revision,
            initialized: true,
            source: 'standalone',
        };
    }
    /** Standalone local write without cluster owner ceremony; refused once a cluster is configured. */
    saveStandalone(input) {
        if (this.clusterConfigured()) {
            throw new HindsightSettingsError('cluster-policy-active', 'cluster policy is active; standalone settings are never used as fallback');
        }
        const validated = validateHindsightSettings(input);
        if (!validated.ok) {
            throw new HindsightSettingsError('invalid-request', validated.reason, validated.field);
        }
        const current = this.readLocal();
        const record = {
            schemaVersion: 1,
            revision: (current?.revision ?? 0) + 1,
            settings: validated.settings,
        };
        this.writeLocal(record);
        return {
            policy: 'standalone',
            settings: record.settings,
            revision: record.revision,
            initialized: true,
            source: 'standalone',
        };
    }
    /** Owner-authorized cluster write with expected-revision conflict handling. */
    async saveCluster(input) {
        if (!this.clusterConfigured() || this.cluster === undefined) {
            throw new HindsightSettingsError('not-configured', 'cluster settings are not configured');
        }
        const validated = validateHindsightSettings(input.settings);
        if (!validated.ok) {
            throw new HindsightSettingsError('invalid-request', validated.reason, validated.field);
        }
        const latest = this.get();
        if (input.expectedRevision !== latest.revision) {
            throw new SettingsConflictError(latest);
        }
        const status = this.cluster.status();
        if (this.ownerCheck === undefined ||
            !(await this.ownerCheck({
                proof: input.proof,
                proposed: validated.settings,
                expectedRevision: input.expectedRevision,
                clusterId: status.clusterId ?? '',
                nodeId: status.nodeId ?? '',
            }))) {
            throw new HindsightSettingsError('owner-proof-required', 'owner authorization is required');
        }
        if (this.cluster.setPluginSettings === undefined) {
            throw new HindsightSettingsError('invalid-state', 'replicated settings API is unavailable');
        }
        const entry = await this.cluster.setPluginSettings({
            namespace: HINDSIGHT_SETTINGS_NAMESPACE,
            schemaVersion: 1,
            value: validated.settings,
            expectedRevision: input.expectedRevision,
            proof: input.proof,
        });
        if (entry.revision !== input.expectedRevision + 1) {
            throw new HindsightSettingsError('invalid-state', 'replicated settings revision did not advance');
        }
        return this.readClusterEntry();
    }
}
