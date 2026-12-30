/** Concrete Hindsight REST + supervisor adapter used by Host activation/bootstrap. */
import { TransferClient } from './export-client.js';
import { unpackArchive } from './export-zip.js';
import { HindsightSupervisor } from './supervisor.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
async function responseJson(response) {
    try {
        const parsed = (await response.json());
        return isRecord(parsed) ? parsed : {};
    }
    catch {
        return {};
    }
}
/** Runs the plugin-owned loopback Hindsight and its restore/verification calls. */
export class HostHindsightActivationRuntime {
    options;
    supervisor;
    gatewayOpened = false;
    exportPushEnabled = false;
    runtimeVersion;
    importMetadataByBank = new Map();
    constructor(options) {
        this.options = options;
    }
    get apiUrl() {
        return this.options.apiUrl ?? `http://127.0.0.1:${this.options.port}`;
    }
    get supervisorInstance() {
        return this.supervisor;
    }
    get isGatewayOpen() {
        return this.gatewayOpened;
    }
    get isExportPushEnabled() {
        return this.exportPushEnabled;
    }
    get version() {
        return this.runtimeVersion;
    }
    async startClosed(input) {
        this.options.onGatewayClosed?.();
        await this.supervisor?.stop();
        this.gatewayOpened = false;
        this.exportPushEnabled = false;
        const supervisor = new HindsightSupervisor({
            rootDir: this.options.rootDir,
            mode: 'cluster',
            port: this.options.port,
            ...(this.options.runtimeDirectory === undefined
                ? {}
                : { runtimeDirectory: this.options.runtimeDirectory }),
            ...(this.options.processCommand === undefined
                ? {}
                : { processCommand: this.options.processCommand }),
            ...(this.options.processArgs === undefined ? {} : { processArgs: this.options.processArgs }),
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
            ...(this.options.env === undefined ? {} : { env: { ...process.env, ...this.options.env } }),
            ...(this.options.supervisorOptions ?? {}),
        });
        this.supervisor = supervisor;
        const status = await supervisor.start();
        this.runtimeVersion = status.version;
        if (status.state !== 'ready') {
            throw new Error(`Hindsight closed maintenance instance could not start: ${status.reason ?? status.state}`);
        }
        void input;
    }
    async createInitialBankExport() {
        const bankId = 'coding-agent';
        const created = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bankId)}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ name: 'Coding agent memory', mission: 'Durable cluster memory' }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!created.ok && created.status !== 409) {
            const detail = await responseJson(created);
            throw new Error(`initial Hindsight bank could not be created (HTTP ${created.status}${typeof detail.detail === 'string' ? `: ${detail.detail}` : ''})`);
        }
        const transfer = new TransferClient({ apiUrl: this.apiUrl }).exportFullBank(bankId);
        const result = await transfer;
        return { bankId, entries: unpackArchive(result.zip) };
    }
    async waitForImport(bankId, initial) {
        const operationId = typeof initial.operation_id === 'string'
            ? initial.operation_id
            : typeof initial.id === 'string'
                ? initial.id
                : undefined;
        if (operationId === undefined)
            return initial;
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
            const response = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bankId)}/operations/${encodeURIComponent(operationId)}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
            if (!response.ok)
                throw new Error(`Hindsight import operation answered HTTP ${response.status}`);
            const document = await responseJson(response);
            if (document.status === 'completed') {
                return isRecord(document.result_metadata) ? document.result_metadata : document;
            }
            if (document.status === 'failed' || document.status === 'cancelled') {
                throw new Error(`Hindsight import was ${String(document.status)}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        throw new Error('Hindsight import timed out');
    }
    async importBank(input) {
        // Hindsight import creates the target bank but operation rows require an existing bank row.
        const listed = await fetch(`${this.apiUrl}/v1/default/banks?limit=1&offset=0`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
        });
        let empty = false;
        if (listed.ok) {
            const parsed = await responseJson(listed);
            empty = !Array.isArray(parsed.banks) || parsed.banks.length === 0;
        }
        const anchor = '__dsh_hindsight_restore_anchor__';
        if (empty) {
            const created = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(anchor)}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ name: 'Restore anchor' }),
                signal: AbortSignal.timeout(15_000),
            });
            if (!created.ok && created.status !== 409) {
                throw new Error(`Hindsight restore anchor could not be created (HTTP ${created.status})`);
            }
        }
        const form = new FormData();
        form.append('file', new Blob([input.archive], { type: 'application/zip' }), `${input.bankId}-restore.zip`);
        const query = new URLSearchParams({
            mode: 'restore',
            target_bank_id: input.bankId,
            include_data: 'true',
            include_bank_config: 'true',
            include_history: 'true',
        });
        const response = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(anchor)}/transfer/import?${query.toString()}`, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) {
            throw new Error(`Hindsight restore import answered HTTP ${response.status}`);
        }
        this.importMetadataByBank.set(input.bankId, await this.waitForImport(anchor, await responseJson(response)));
        if (empty) {
            await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(anchor)}`, {
                method: 'DELETE',
                signal: AbortSignal.timeout(15_000),
            }).catch(() => undefined);
        }
    }
    async verifyComposition(expected) {
        const errors = [];
        try {
            const listed = await fetch(`${this.apiUrl}/v1/default/banks?limit=100&offset=0`, {
                headers: { accept: 'application/json' },
                signal: AbortSignal.timeout(15_000),
            });
            if (!listed.ok) {
                return { ok: false, errors: [`bank list answered HTTP ${listed.status}`] };
            }
            const document = await responseJson(listed);
            const ids = new Set((Array.isArray(document.banks) ? document.banks : [])
                .map((entry) => isRecord(entry) && typeof entry.bank_id === 'string' ? entry.bank_id : undefined)
                .filter((id) => id !== undefined));
            for (const bank of expected.banks) {
                if (!ids.has(bank.bankId)) {
                    errors.push(`restored bank ${bank.bankId} is missing`);
                    continue;
                }
                const config = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bank.bankId)}/config`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
                if (!config.ok)
                    errors.push(`bank ${bank.bankId} configuration is unavailable`);
                if (bank.documents > 0) {
                    const documents = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bank.bankId)}/documents?limit=1`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
                    if (!documents.ok)
                        errors.push(`bank ${bank.bankId} documents could not be verified`);
                }
                const metadata = this.importMetadataByBank.get(bank.bankId);
                if (metadata === undefined) {
                    errors.push(`bank ${bank.bankId} import metadata is unavailable`);
                }
                else {
                    const checks = [
                        ['documents', 'documents_imported', bank.documents],
                        ['facts', 'facts_imported', bank.facts],
                        ['observations', 'observations_imported', bank.observations],
                        ['mental models', 'mental_models_imported', bank.mentalModels],
                        ['pages', 'knowledge_pages_imported', bank.knowledgePages],
                        ['directives', 'directives_imported', bank.directives],
                        ['attachments', 'attachments_imported', bank.attachments],
                        ['finished operations', 'operations_imported', bank.finishedOperations],
                    ];
                    for (const [label, key, expectedCount] of checks) {
                        const actual = metadata[key];
                        if (expectedCount > 0 && typeof actual !== 'number') {
                            errors.push(`bank ${bank.bankId} ${label} import could not be verified`);
                        }
                        else if (typeof actual === 'number' &&
                            Number.isFinite(actual) &&
                            actual !== expectedCount) {
                            errors.push(`bank ${bank.bankId} ${label} count does not match the verified generation`);
                        }
                    }
                    if (typeof metadata.history_rows_imported !== 'number' && bank.includesHistory) {
                        errors.push(`bank ${bank.bankId} history import could not be verified`);
                    }
                }
            }
        }
        catch (error) {
            errors.push(error instanceof Error ? error.message : 'composition verification failed');
        }
        return { ok: errors.length === 0, ...(errors.length === 0 ? {} : { errors }) };
    }
    async openGateway() {
        if (this.supervisor === undefined)
            throw new Error('Hindsight memory is not running');
        this.gatewayOpened = true;
        this.options.onGatewayOpened?.();
    }
    async enableExportPush() {
        this.exportPushEnabled = true;
    }
    async close() {
        this.options.onGatewayClosed?.();
        this.gatewayOpened = false;
        this.exportPushEnabled = false;
        await this.supervisor?.stop();
        this.supervisor = undefined;
    }
}
