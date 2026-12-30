/** Concrete Hindsight REST + supervisor adapter used by Host activation/bootstrap. */
import { TransferClient } from './export-client.js';
import { unpackArchive } from './export-zip.js';
import { HindsightSupervisor } from './supervisor.js';
const RESTORE_ANCHOR_BANK_ID = 'dsh-hindsight-restore-anchor';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function containsExpected(expected, actual) {
    if (isRecord(expected)) {
        if (!isRecord(actual))
            return false;
        return Object.entries(expected).every(([key, value]) => containsExpected(value, actual[key]));
    }
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual) || expected.length !== actual.length)
            return false;
        return expected.every((value, index) => containsExpected(value, actual[index]));
    }
    return expected === actual;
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
        // Keep one restore anchor for the whole closed session so every bank import
        // has a valid source bank even after the first import creates target banks.
        const anchor = RESTORE_ANCHOR_BANK_ID;
        const anchorResponse = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(anchor)}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ name: 'Restore anchor' }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!anchorResponse.ok && anchorResponse.status !== 409) {
            throw new Error(`Hindsight restore anchor could not be ensured (HTTP ${anchorResponse.status})`);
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
    }
    async verifyComposition(expected) {
        const errors = [];
        try {
            const ids = new Set();
            const listedBanks = new Map();
            for (let offset = 0, pages = 0;; pages += 1) {
                if (pages >= 10_000) {
                    return { ok: false, errors: ['bank list pagination made no progress'] };
                }
                const listed = await fetch(`${this.apiUrl}/v1/default/banks?limit=100&offset=${offset}`, {
                    headers: { accept: 'application/json' },
                    signal: AbortSignal.timeout(15_000),
                });
                if (!listed.ok) {
                    return { ok: false, errors: [`bank list answered HTTP ${listed.status}`] };
                }
                const document = await responseJson(listed);
                const page = [];
                for (const entry of Array.isArray(document.banks) ? document.banks : []) {
                    if (isRecord(entry) && typeof entry.bank_id === 'string') {
                        page.push({ id: entry.bank_id, entry });
                    }
                }
                if (page.length === 0)
                    break;
                const before = ids.size;
                for (const { id, entry } of page) {
                    ids.add(id);
                    listedBanks.set(id, entry);
                }
                offset += page.length;
                const total = typeof document.total === 'number' ? document.total : undefined;
                if (total !== undefined ? ids.size >= total : ids.size === before)
                    break;
            }
            if (ids.has(RESTORE_ANCHOR_BANK_ID)) {
                errors.push('restore anchor bank is still present in memory');
            }
            for (const bank of expected.banks) {
                if (!ids.has(bank.bankId)) {
                    errors.push(`restored bank ${bank.bankId} is missing`);
                    continue;
                }
                const config = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bank.bankId)}/config`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
                if (!config.ok) {
                    errors.push(`bank ${bank.bankId} configuration is unavailable`);
                }
                else {
                    const configBody = await responseJson(config);
                    const resolvedConfig = isRecord(configBody.config) ? configBody.config : undefined;
                    const overrides = isRecord(configBody.overrides) ? configBody.overrides : undefined;
                    if (resolvedConfig === undefined && overrides === undefined) {
                        errors.push(`bank ${bank.bankId} configuration response is empty or unclassified`);
                    }
                    else {
                        for (const [key, value] of Object.entries(bank.configuration)) {
                            const actual = overrides !== undefined && key in overrides
                                ? overrides[key]
                                : resolvedConfig !== undefined && key in resolvedConfig
                                    ? resolvedConfig[key]
                                    : undefined;
                            if (!containsExpected(value, actual)) {
                                errors.push(`bank ${bank.bankId} configuration field ${key} does not match`);
                            }
                        }
                    }
                }
                const listed = listedBanks.get(bank.bankId);
                for (const [key, value] of Object.entries(bank.profile ?? {})) {
                    if (!containsExpected(value, listed?.[key])) {
                        errors.push(`bank ${bank.bankId} profile field ${key} does not match`);
                    }
                }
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
                for (const historyCheck of [
                    {
                        label: 'audit log',
                        suffix: 'audit-logs',
                        count: bank.history.auditLogCount,
                        ids: bank.history.auditLogIds,
                    },
                    {
                        label: 'LLM request history',
                        suffix: 'llm-requests',
                        count: bank.history.llmRequestCount,
                        ids: bank.history.llmRequestIds,
                    },
                ]) {
                    if (!bank.includesHistory && historyCheck.count === 0)
                        continue;
                    try {
                        const items = [];
                        const seenItems = new Set();
                        let total;
                        for (let offset = 0, pages = 0;; pages += 1) {
                            if (pages >= 10_000) {
                                throw new Error('history pagination made no progress');
                            }
                            const historyResponse = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(bank.bankId)}/${historyCheck.suffix}?limit=100&offset=${offset}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
                            if (!historyResponse.ok) {
                                throw new Error(`HTTP ${historyResponse.status}`);
                            }
                            const historyBody = await responseJson(historyResponse);
                            if (!Array.isArray(historyBody.items)) {
                                throw new Error('response has no item array');
                            }
                            if (typeof historyBody.total === 'number')
                                total = historyBody.total;
                            if (historyBody.items.length === 0)
                                break;
                            let added = 0;
                            for (const item of historyBody.items) {
                                const key = JSON.stringify(item);
                                if (seenItems.has(key))
                                    continue;
                                seenItems.add(key);
                                items.push(item);
                                added += 1;
                            }
                            if (added === 0)
                                throw new Error('history pagination made no progress');
                            offset += historyBody.items.length;
                            if (total !== undefined && items.length >= total)
                                break;
                        }
                        if (total === undefined)
                            total = items.length;
                        if (total !== historyCheck.count || items.length !== historyCheck.count) {
                            errors.push(`bank ${bank.bankId} ${historyCheck.label} count does not match the verified generation`);
                        }
                        else if (historyCheck.ids.length > 0) {
                            const actualIds = items
                                .map((item) => isRecord(item) && typeof item.id === 'string' ? item.id : undefined)
                                .filter((id) => id !== undefined)
                                .sort();
                            const expectedIds = [...historyCheck.ids].sort();
                            if (actualIds.length !== expectedIds.length ||
                                actualIds.some((id, index) => id !== expectedIds[index])) {
                                errors.push(`bank ${bank.bankId} ${historyCheck.label} entries do not match the verified generation`);
                            }
                        }
                    }
                    catch (error) {
                        errors.push(`bank ${bank.bankId} ${historyCheck.label} could not be verified: ${error instanceof Error ? error.message : 'unavailable'}`);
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
    async finishRestore() {
        const anchor = RESTORE_ANCHOR_BANK_ID;
        const response = await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(anchor)}`, {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok && response.status !== 404) {
            throw new Error(`Hindsight restore anchor could not be removed (HTTP ${response.status})`);
        }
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
        this.importMetadataByBank.clear();
        await fetch(`${this.apiUrl}/v1/default/banks/${encodeURIComponent(RESTORE_ANCHOR_BANK_ID)}`, {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        }).catch(() => undefined);
    }
}
