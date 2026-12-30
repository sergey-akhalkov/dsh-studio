import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { readDeliveryFact } from './delivery-record.js';
import { readCanonicalAdmission, resolveEffectiveReviewState, SessionOverlayTable, selectCallableReviewer, } from './review-admission.js';
import { REVIEWER_LABELS, REVIEWER_PROVIDERS, REVIEWER_TOOLS, reviewerCandidates, } from './reviewers.js';
export const GATE_NOTICES = {
    incomplete: 'Полный план не собран. Завершите proposal, design, delta specs и tasks; до полного плана ревью не запускается.',
    pending: 'Независимое ревью не пройдено. Запустите настроенного независимого ревьюера для текущего плана.',
    stale: 'План изменился после ревью. Запустите новое независимое ревью текущего плана.',
    findings: 'Ревьюер вернул FINDINGS. Исправьте замечания и повторите ревью с тем же ревьюером.',
    reviewing: 'Идёт независимое ревью. План и Apply закрыты до PASS.',
    unavailable: 'Ревью не завершено: независимый ревьюер недоступен. Можно обсудить черновик или повторить проверку.',
    draft: 'Ревью не завершено · обсуждение черновика. Это не согласованный план и не допуск к Apply или реализации.\n\n',
    cancelled: 'Ревью отменено. План остаётся черновиком до явного повторного запуска ревью.',
};
function isPersistentOverlay(overlay) {
    return overlay === 'unavailable' || overlay === 'draft' || overlay === 'cancelled';
}
/** Read and write one plugin-private JSON file of persisted session overlays. */
export function createFileOverlayStorage(file) {
    return {
        load() {
            try {
                const parsed = JSON.parse(readFileSync(file, 'utf8'));
                if (!Array.isArray(parsed.overlays))
                    return [];
                return parsed.overlays.flatMap((entry) => {
                    if (typeof entry !== 'object' || entry === null)
                        return [];
                    const record = entry;
                    if (typeof record.sessionId !== 'string' ||
                        typeof record.change !== 'string' ||
                        !isPersistentOverlay(record.overlay)) {
                        return [];
                    }
                    return [
                        {
                            sessionId: record.sessionId,
                            change: record.change,
                            overlay: record.overlay,
                        },
                    ];
                });
            }
            catch {
                return [];
            }
        },
        save(entries) {
            try {
                mkdirSync(dirname(file), { recursive: true });
                writeFileSync(file, `${JSON.stringify({ schema: 1, overlays: entries }, null, 2)}\n`, 'utf8');
            }
            catch {
                // Persistence is best-effort; the in-memory admission remains authoritative.
            }
        },
    };
}
const MANAGED_MUTATIONS = new Set(['write', 'edit', 'apply_patch']);
const REVIEWER_TOOLS_SET = new Set(Object.values(REVIEWER_TOOLS));
const EXPLORE_COMMAND_RE = /^\s*\/openspec-explore(?:\s|$)/imu;
const PROPOSE_COMMAND_RE = /^\s*\/openspec-propose(?:\s|$)/imu;
const NAMED_COMMAND_RE = /^\s*\/openspec-(?:update-change|apply-change|archive-change)\s+([a-z0-9][a-z0-9-]*)/imu;
const NEW_CHANGE_RE = /\bopenspec\s+new\s+change(?:\s+([a-z0-9][a-z0-9-]*))?/iu;
const CHANGE_PATH_RE = /openspec[\\/]+changes[\\/]+([a-z0-9][a-z0-9-]*)(?:[\\/]|$)/iu;
const WORKTREE_RE = /[\\/]\.agents[\\/]+worktrees[\\/]+([^\\/]+)/iu;
const REVIEW_LABEL_RE = /^\s*(?:(?:independent|fresh|read-only)\s+)?(?:spec|lane|integration)\s+review\s*$/iu;
const REVIEW_ROLE_RE = /(?:^|\n)\s*(?:you are|ты\s*[—-])\s+[^\n.]{0,80}(?:reviewer|ревьюер)/iu;
const REVIEW_ASSIGN_RE = /\b(?:run|perform|conduct|do|start)\s+(?:a\s+)?(?:(?:fresh|read-only|independent)\s+)*(?:(?:spec|lane|integration)[-\s]+)?review\b|(?:запусти|проведи|выполни)\s+(?:независимое\s+)?ревью/iu;
const REVIEW_VERDICT_RE = /\b(?:return|give|provide|write|record)\s+(?:a\s+)?(?:verdict|PASS\b|FINDINGS\b)|\bPASS\s*(?:\/|or)\s*FINDINGS\b|(?:верни|возвращаешь|return)[^.\n]{0,30}(?:verdict|вердикт|PASS|FINDINGS)/iu;
const REVIEW_ROLE_START_RE = /^\s*(?:(?:fresh|read-only|independent)\s+)*(?:(?:spec|lane|integration)[-\s]+)?review(?:er)?\b/iu;
const SHELL_TOOL_RE = /^(?:bash|shell|exec|run_command|powershell|pwsh)$/iu;
const WORKFLOW_SKILLS = new Set([
    'openspec-explore',
    'openspec-propose',
    'openspec-update-change',
    'openspec-apply-change',
    'openspec-archive-change',
]);
function contentText(content) {
    if (typeof content === 'string')
        return content;
    if (Array.isArray(content)) {
        return content
            .map((block) => {
            if (typeof block === 'object' &&
                block !== null &&
                typeof block.text === 'string') {
                return block.text;
            }
            return '';
        })
            .join('\n');
    }
    return '';
}
function messageText(messages) {
    if (!Array.isArray(messages))
        return '';
    return messages
        .map((message) => contentText(message?.content))
        .join('\n');
}
function asRecord(args) {
    let value = args;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed.startsWith('{'))
            return undefined;
        try {
            value = JSON.parse(trimmed);
        }
        catch {
            return undefined;
        }
    }
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
function patchPaths(text) {
    const out = [];
    for (const match of text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gmu)) {
        if (match[1] !== undefined)
            out.push(match[1].trim());
    }
    for (const match of text.matchAll(/^\*\*\* Move to: (.+)$/gmu)) {
        if (match[1] !== undefined)
            out.push(match[1].trim());
    }
    return out;
}
function toolPaths(name, args) {
    const paths = new Set();
    const collectText = (text) => {
        for (const path of patchPaths(text))
            if (path !== '')
                paths.add(path);
    };
    if (typeof args === 'string') {
        collectText(args);
        if (paths.size === 0) {
            const record = asRecord(args);
            if (record !== undefined)
                return toolPaths(name, record);
        }
    }
    else {
        const record = asRecord(args);
        if (record !== undefined) {
            for (const key of ['file_path', 'filePath', 'path', 'target_file']) {
                const value = record[key];
                if (typeof value === 'string' && value.trim() !== '')
                    paths.add(value);
            }
            if (name === 'apply_patch' || paths.size === 0) {
                for (const value of Object.values(record)) {
                    if (typeof value === 'string')
                        collectText(value);
                }
            }
        }
    }
    return [...paths];
}
function skillNameFromArgs(args) {
    const record = asRecord(args);
    if (record !== undefined) {
        for (const key of ['name', 'skill', 'skill_name', 'skillName']) {
            const value = record[key];
            if (typeof value === 'string' && WORKFLOW_SKILLS.has(value.trim()))
                return value.trim();
        }
    }
    if (typeof args === 'string' && WORKFLOW_SKILLS.has(args.trim()))
        return args.trim();
    return undefined;
}
function argumentText(args) {
    const record = asRecord(args);
    if (record === undefined)
        return typeof args === 'string' ? args : toolArgumentText(args);
    const fields = [];
    for (const key of ['description', 'label', 'name', 'prompt', 'task', 'message', 'command']) {
        const value = record[key];
        if (typeof value === 'string')
            fields.push(value);
    }
    return fields.length > 0 ? fields.join('\n') : toolArgumentText(args);
}
function reviewAttemptInfo(tool, args) {
    if (!REVIEWER_TOOLS_SET.has(tool))
        return null;
    const record = asRecord(args);
    const labelValue = record?.description ?? record?.label;
    const nameValue = record?.name;
    const label = typeof labelValue === 'string' ? labelValue.trim() : undefined;
    const name = typeof nameValue === 'string' ? nameValue.trim() : undefined;
    const text = argumentText(args);
    const promptFields = [];
    if (record !== undefined) {
        for (const key of ['prompt', 'task', 'message', 'instruction']) {
            const value = record[key];
            if (typeof value === 'string')
                promptFields.push(value);
        }
    }
    else if (typeof args === 'string') {
        promptFields.push(args);
    }
    const intent = (label !== undefined && REVIEW_LABEL_RE.test(label)) ||
        REVIEW_ROLE_RE.test(text) ||
        REVIEW_ASSIGN_RE.test(text) ||
        REVIEW_VERDICT_RE.test(text) ||
        promptFields.some((field) => REVIEW_ROLE_START_RE.test(field));
    if (!intent)
        return null;
    return {
        ...(label === undefined || label === '' ? {} : { label }),
        ...(name === undefined || name === '' ? {} : { name }),
    };
}
function childDescriptor(agent) {
    for (const raw of agent.session?.snapshotEvents?.() ?? []) {
        const event = raw;
        if (event.type !== 'subagent/descriptor')
            continue;
        const data = event.data ?? {};
        return {
            ...(typeof data.provider === 'string' ? { provider: data.provider } : {}),
            ...(typeof data.label === 'string' ? { label: data.label } : {}),
        };
    }
    return {};
}
function toolArgumentText(args) {
    if (typeof args === 'string')
        return args;
    try {
        return JSON.stringify(args);
    }
    catch {
        return '';
    }
}
function isSubagentSession(agent) {
    return agent.session?.header?.origin === 'subagent';
}
function providerMatchesTool(tool, provider) {
    const reviewer = Object.keys(REVIEWER_TOOLS).find((id) => REVIEWER_TOOLS[id] === tool);
    return reviewer !== undefined && REVIEWER_PROVIDERS[reviewer] === provider;
}
export class ReviewGate {
    overlays;
    #bindings = new Map();
    #specFlow = new Set();
    #modes = new Map();
    #pendingReviewer = new Map();
    #activeReviewer = new Map();
    #reviewerParent = new Map();
    #reviewerTool = new Map();
    #reviewDone = new Set();
    #failedTools = new Map();
    #settling = new Map();
    #seenChanges = new Set();
    #archivedBySession = new Map();
    #workspaceOf;
    #changesOf;
    #evaluateCanonical;
    #isReviewerCallable;
    #reviewerPreference;
    #overlayStorage;
    #deliveryOf;
    #persistedOverlays = new Map();
    #replaying = 0;
    #disposed = false;
    constructor(options = {}) {
        this.overlays = new SessionOverlayTable((change) => this.#onOverlayChange(change));
        this.#overlayStorage = options.overlayStorage;
        this.#workspaceOf = options.workspaceOf;
        this.#changesOf = options.changesOf ?? ((workspace) => listActiveChanges(workspace));
        this.#evaluateCanonical = options.evaluateCanonical ?? readCanonicalAdmission;
        this.#isReviewerCallable = options.isReviewerCallable;
        this.#reviewerPreference = options.reviewerPreference ?? (() => 'codex');
        this.#deliveryOf = options.deliveryOf ?? readDeliveryFact;
        if (this.#overlayStorage !== undefined) {
            for (const entry of this.#overlayStorage.load()) {
                if (isPersistentOverlay(entry.overlay)) {
                    this.#persistedOverlays.set(this.#overlayKey(entry.sessionId, entry.change), entry.overlay);
                }
            }
        }
    }
    #overlayKey(sessionId, change) {
        return `${sessionId}\0${change}`;
    }
    #onOverlayChange(change) {
        if (this.#overlayStorage === undefined)
            return;
        if (change.kind === 'transition') {
            const key = this.#overlayKey(change.sessionId, change.change);
            if (isPersistentOverlay(change.overlay)) {
                this.#persistedOverlays.set(key, change.overlay);
            }
            else if (this.#replaying === 0) {
                this.#persistedOverlays.delete(key);
            }
        }
        else if (this.#replaying === 0) {
            if (change.kind === 'clear') {
                this.#persistedOverlays.delete(this.#overlayKey(change.sessionId, change.change));
            }
            else {
                const suffix = `\0${change.change}`;
                for (const key of [...this.#persistedOverlays.keys()]) {
                    if (key.endsWith(suffix))
                        this.#persistedOverlays.delete(key);
                }
            }
        }
        this.#overlayStorage.save([...this.#persistedOverlays.entries()].map(([key, overlay]) => {
            const separator = key.indexOf('\0');
            return {
                sessionId: key.slice(0, separator),
                change: key.slice(separator + 1),
                overlay,
            };
        }));
    }
    #restorePersistedOverlay(sessionId, change) {
        const overlay = this.#persistedOverlays.get(this.#overlayKey(sessionId, change));
        if (overlay === undefined)
            return;
        const current = this.overlays.get(sessionId, change);
        if (current === overlay)
            return;
        if (current !== undefined && current !== 'reviewing')
            return;
        this.overlays.restore(sessionId, change, overlay);
    }
    get disposed() {
        return this.#disposed;
    }
    specFlow(sessionId) {
        return this.#specFlow.has(sessionId);
    }
    mode(sessionId) {
        return this.#modes.get(sessionId);
    }
    sessionState(sessionId) {
        const binding = this.#bindings.get(sessionId);
        const mode = this.#modes.get(sessionId);
        const archivedChange = this.#archivedBySession.get(sessionId);
        return {
            specFlow: this.#specFlow.has(sessionId),
            ...(mode === undefined ? {} : { mode }),
            ...(binding === undefined ? {} : { binding }),
            ...(archivedChange === undefined ? {} : { archivedChange }),
        };
    }
    reconcileSession(sessionId, workspace) {
        const binding = this.#bindings.get(sessionId);
        if (binding?.change === undefined || binding.workspace !== workspace)
            return;
        if (this.changeExists(workspace, binding.change)) {
            this.markSeen(sessionId, binding.change);
        }
        else if (this.hasSeen(sessionId, binding.change)) {
            this.clearSession(sessionId, archivedNameFor(workspace, binding.change));
        }
    }
    binding(sessionId) {
        return this.#bindings.get(sessionId);
    }
    ensureWorkspace(sessionId, workspace) {
        if (workspace !== undefined)
            return workspace;
        return this.#workspaceOf?.(sessionId);
    }
    bind(sessionId, workspace, patch) {
        const existing = this.#bindings.get(sessionId);
        if (existing?.change !== undefined &&
            patch.change !== undefined &&
            patch.change !== existing.change) {
            this.resetChangeState(sessionId, existing.change);
        }
        const next = {
            workspace,
            ...(existing?.change === undefined ? {} : { change: existing.change }),
            pendingNewChange: existing?.pendingNewChange ?? true,
            role: existing?.role ?? 'author',
            interactive: existing?.interactive ?? true,
            ...patch,
        };
        this.#bindings.set(sessionId, next);
        return next;
    }
    resetChangeState(sessionId, change) {
        this.overlays.clear(sessionId, change);
        this.#pendingReviewer.delete(sessionId);
        this.#reviewDone.delete(sessionId);
        this.#failedTools.delete(sessionId);
        this.#seenChanges.delete(`${sessionId}\0${change}`);
        const childId = this.#activeReviewer.get(sessionId);
        if (childId !== undefined)
            this.#reviewerParent.delete(childId);
        this.#activeReviewer.delete(sessionId);
    }
    startPendingNewChange(sessionId, workspace) {
        const existing = this.#bindings.get(sessionId);
        if (existing?.change !== undefined)
            this.clearSession(sessionId);
        this.#archivedBySession.delete(sessionId);
        this.bind(sessionId, workspace, { pendingNewChange: true, ...this.authorPatch(sessionId) });
    }
    markSeen(sessionId, change) {
        this.#seenChanges.add(`${sessionId}\0${change}`);
    }
    hasSeen(sessionId, change) {
        return this.#seenChanges.has(`${sessionId}\0${change}`);
    }
    changeExists(workspace, change) {
        return existsSync(join(workspace, 'openspec', 'changes', change));
    }
    clearSession(sessionId, change) {
        const binding = this.#bindings.get(sessionId);
        if (change !== undefined)
            this.#archivedBySession.set(sessionId, change);
        this.#bindings.delete(sessionId);
        this.#pendingReviewer.delete(sessionId);
        this.#reviewDone.delete(sessionId);
        this.#failedTools.delete(sessionId);
        if (binding?.change !== undefined) {
            this.overlays.clear(sessionId, binding.change);
            this.#seenChanges.delete(`${sessionId}\0${binding.change}`);
        }
        const childId = this.#activeReviewer.get(sessionId);
        if (childId !== undefined)
            this.#reviewerParent.delete(childId);
        this.#activeReviewer.delete(sessionId);
    }
    archivedChange(sessionId) {
        return this.#archivedBySession.get(sessionId);
    }
    authorPatch(sessionId) {
        const existing = this.#bindings.get(sessionId);
        return {
            role: existing?.role ?? 'author',
            interactive: existing?.interactive ?? true,
        };
    }
    bindFromWorkspaceOrChanges(sessionId, workspace, text) {
        if (this.#modes.get(sessionId) === 'explore')
            return undefined;
        const existing = this.#bindings.get(sessionId);
        if (existing?.pendingNewChange === true && existing.change === undefined)
            return undefined;
        const worktree = WORKTREE_RE.exec(workspace)?.[1];
        const active = this.#changesOf(workspace);
        if (text.trim() === '')
            return undefined;
        for (const change of active) {
            if (new RegExp(`(?:^|[^a-z0-9-])${change.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:[^a-z0-9-]|$)`, 'iu').test(text)) {
                const bound = this.bind(sessionId, workspace, {
                    change,
                    pendingNewChange: false,
                    ...this.authorPatch(sessionId),
                });
                this.markSeen(sessionId, change);
                return bound;
            }
        }
        if (existing?.change === undefined && worktree !== undefined && active.includes(worktree)) {
            const bound = this.bind(sessionId, workspace, {
                change: worktree,
                pendingNewChange: false,
                ...this.authorPatch(sessionId),
            });
            this.markSeen(sessionId, worktree);
            return bound;
        }
        return undefined;
    }
    bindNamedChange(sessionId, workspace, named) {
        const active = this.#changesOf(workspace);
        if (!active.includes(named))
            return false;
        this.#modes.set(sessionId, 'plan');
        this.#specFlow.add(sessionId);
        this.bind(sessionId, workspace, {
            change: named,
            pendingNewChange: false,
            ...this.authorPatch(sessionId),
        });
        this.markSeen(sessionId, named);
        this.#archivedBySession.delete(sessionId);
        return true;
    }
    observeText(sessionId, text, workspace) {
        const resolved = this.ensureWorkspace(sessionId, workspace);
        if (resolved === undefined)
            return;
        const existing = this.#bindings.get(sessionId);
        if (existing !== undefined && !existing.interactive)
            return;
        const explore = EXPLORE_COMMAND_RE.test(text);
        const propose = PROPOSE_COMMAND_RE.test(text);
        const named = NAMED_COMMAND_RE.exec(text)?.[1];
        if (explore && !propose && named === undefined) {
            this.#specFlow.add(sessionId);
            this.#modes.set(sessionId, 'explore');
            return;
        }
        if (propose) {
            this.#specFlow.add(sessionId);
            this.#modes.set(sessionId, 'plan');
            this.startPendingNewChange(sessionId, resolved);
            return;
        }
        if (named !== undefined) {
            this.bindNamedChange(sessionId, resolved, named);
            return;
        }
        if (this.#modes.get(sessionId) === 'explore')
            return;
        const bound = this.bindFromWorkspaceOrChanges(sessionId, resolved, text);
        if (bound !== undefined) {
            this.#modes.set(sessionId, 'plan');
            this.#specFlow.add(sessionId);
        }
    }
    observePreStep(payload) {
        if (this.#disposed || payload.agent?.id === undefined)
            return;
        this.observeText(payload.agent.id, messageText(payload.messages));
    }
    observeToolIntent(sessionId, name, args, workspace) {
        const resolved = this.ensureWorkspace(sessionId, workspace);
        if (resolved === undefined)
            return;
        const existing = this.#bindings.get(sessionId);
        if (existing !== undefined && !existing.interactive)
            return;
        if (name === 'skill' || name === 'load_skill') {
            const skill = skillNameFromArgs(args);
            if (skill === 'openspec-explore') {
                this.#specFlow.add(sessionId);
                this.#modes.set(sessionId, 'explore');
                return;
            }
            if (skill === 'openspec-propose') {
                this.#specFlow.add(sessionId);
                this.#modes.set(sessionId, 'plan');
                this.startPendingNewChange(sessionId, resolved);
                return;
            }
            if (skill === 'openspec-update-change' ||
                skill === 'openspec-apply-change' ||
                skill === 'openspec-archive-change') {
                this.#specFlow.add(sessionId);
                this.#modes.set(sessionId, 'plan');
            }
        }
        if (SHELL_TOOL_RE.test(name)) {
            const record = asRecord(args);
            const command = typeof record?.command === 'string'
                ? record.command
                : typeof args === 'string'
                    ? args
                    : argumentText(args);
            const newChange = NEW_CHANGE_RE.exec(command);
            if (newChange !== null)
                this.bindNewChange(sessionId, resolved, newChange[1]);
        }
        const paths = toolPaths(name, args);
        const planningWrite = MANAGED_MUTATIONS.has(name);
        const currentBinding = this.#bindings.get(sessionId);
        const awaitingNewChange = currentBinding?.pendingNewChange === true &&
            currentBinding.change === undefined &&
            !planningWrite;
        if (paths.length > 0 &&
            !awaitingNewChange &&
            (this.#modes.get(sessionId) !== 'explore' || planningWrite)) {
            for (const path of paths) {
                const change = CHANGE_PATH_RE.exec(path.replaceAll('\\', '/'))?.[1];
                if (change === undefined)
                    continue;
                this.#specFlow.add(sessionId);
                this.#modes.set(sessionId, 'plan');
                this.bind(sessionId, resolved, {
                    change,
                    pendingNewChange: false,
                    ...this.authorPatch(sessionId),
                });
                break;
            }
        }
    }
    bindNewChange(sessionId, workspace, change) {
        this.#specFlow.add(sessionId);
        this.#modes.set(sessionId, 'plan');
        this.#archivedBySession.delete(sessionId);
        if (change === undefined) {
            this.startPendingNewChange(sessionId, workspace);
            return;
        }
        const seen = this.changeExists(workspace, change);
        this.bind(sessionId, workspace, {
            change,
            pendingNewChange: false,
            ...this.authorPatch(sessionId),
        });
        if (seen)
            this.markSeen(sessionId, change);
    }
    async observeToolResult(exec, result) {
        if (this.#disposed || typeof exec.agent?.id !== 'string' || exec.name === undefined)
            return;
        const sessionId = exec.agent.id;
        if (REVIEWER_TOOLS_SET.has(exec.name) &&
            reviewAttemptInfo(exec.name, exec.arguments) !== null) {
            const binding = this.#bindings.get(sessionId);
            if (binding?.change === undefined || binding.role === 'reviewer')
                return;
            if (result.isError === true) {
                this.recordFailedTool(sessionId, exec.name);
                this.failReviewAttempt(sessionId);
            }
            else {
                this.#pendingReviewer.delete(sessionId);
                const settling = this.settleReviewAttempt(sessionId);
                this.trackSettling(sessionId, settling);
                await settling;
            }
            return;
        }
        if (result.isError === true)
            return;
        if (!MANAGED_MUTATIONS.has(exec.name))
            return;
        const paths = toolPaths(exec.name, exec.arguments);
        let change;
        for (const path of paths) {
            change = CHANGE_PATH_RE.exec(path.replaceAll('\\', '/'))?.[1];
            if (change !== undefined)
                break;
        }
        if (change === undefined)
            return;
        const workspace = this.#bindings.get(sessionId)?.workspace ?? this.ensureWorkspace(sessionId);
        if (workspace === undefined)
            return;
        const existing = this.#bindings.get(sessionId);
        this.bind(sessionId, workspace, {
            change,
            pendingNewChange: false,
            role: existing?.role ?? 'author',
            interactive: existing?.interactive ?? true,
        });
        this.#modes.set(sessionId, 'plan');
        this.#specFlow.add(sessionId);
        if (this.changeExists(workspace, change))
            this.markSeen(sessionId, change);
    }
    observeSubagentStart(info) {
        if (this.#disposed)
            return;
        const parent = this.#bindings.get(info.parentSessionId);
        if (parent === undefined)
            return;
        const pending = this.#pendingReviewer.get(info.parentSessionId);
        const labelMatches = pending?.label === undefined || info.label === undefined || pending.label === info.label;
        const nameMatches = pending?.name === undefined || info.name === undefined || pending.name === info.name;
        const reviewer = pending !== undefined &&
            parent.change !== undefined &&
            providerMatchesTool(pending.tool, info.provider) &&
            labelMatches &&
            nameMatches;
        if (reviewer)
            this.#pendingReviewer.delete(info.parentSessionId);
        const role = reviewer ? 'reviewer' : 'implementer';
        this.#bindings.set(info.id, {
            workspace: parent.workspace,
            ...(parent.change === undefined ? {} : { change: parent.change }),
            pendingNewChange: parent.pendingNewChange,
            role,
            interactive: false,
        });
        if (reviewer && pending !== undefined) {
            this.#activeReviewer.set(info.parentSessionId, info.id);
            this.#reviewerParent.set(info.id, info.parentSessionId);
            this.#reviewerTool.set(info.id, pending.tool);
            this.#specFlow.add(info.id);
            this.#modes.set(info.id, 'plan');
        }
    }
    async observeSubagentEnd(info) {
        if (this.#disposed)
            return;
        const parentId = this.#reviewerParent.get(info.id);
        if (parentId === undefined)
            return;
        const tool = this.#reviewerTool.get(info.id) ?? '';
        this.#reviewerParent.delete(info.id);
        this.#reviewerTool.delete(info.id);
        if (this.#activeReviewer.get(parentId) === info.id)
            this.#activeReviewer.delete(parentId);
        const failed = info.stopReason !== undefined && info.stopReason !== 'completed';
        if (failed) {
            if (tool !== '')
                this.recordFailedTool(parentId, tool);
            this.failReviewAttempt(parentId);
        }
        else {
            const settling = this.settleReviewAttempt(parentId);
            this.trackSettling(parentId, settling);
            await settling;
        }
    }
    trackSettling(sessionId, promise) {
        const set = this.#settling.get(sessionId) ?? new Set();
        set.add(promise);
        this.#settling.set(sessionId, set);
        const cleanup = () => {
            set.delete(promise);
            if (set.size === 0)
                this.#settling.delete(sessionId);
        };
        void promise.then(cleanup, cleanup);
    }
    replaySession(agent) {
        const open = new Map();
        for (const raw of agent.session?.snapshotEvents?.() ?? []) {
            const event = raw;
            if (event.type === 'user/message') {
                const data = event.data ?? {};
                this.observeText(agent.id, contentText(data.content ?? data.message));
            }
            else if (event.type === 'tool/call') {
                const data = event.data ?? {};
                if (typeof data.name === 'string') {
                    this.observeToolIntent(agent.id, data.name, data.arguments);
                    if (typeof data.callId === 'string') {
                        open.set(data.callId, { name: data.name, args: data.arguments });
                    }
                }
            }
            else if (event.type === 'tool/result') {
                const data = event.data ?? {};
                const message = data.message;
                if (typeof message?.toolCallId === 'string')
                    open.delete(message.toolCallId);
            }
            else if (event.type === 'subagent/catalog') {
                const data = event.data ?? {};
                if (typeof data.childId !== 'string')
                    continue;
                const label = typeof data.label === 'string' ? data.label : undefined;
                const name = typeof data.name === 'string' ? data.name : undefined;
                for (const call of [...open.values()].reverse()) {
                    if (call.childId !== undefined)
                        continue;
                    const info = reviewAttemptInfo(call.name, call.args);
                    if (info === null)
                        continue;
                    if (info.label !== undefined && label !== undefined && info.label !== label)
                        continue;
                    if (info.name !== undefined && name !== undefined && info.name !== name)
                        continue;
                    call.childId = data.childId;
                    break;
                }
            }
        }
        const binding = this.#bindings.get(agent.id);
        if (binding?.change === undefined)
            return;
        for (const call of open.values()) {
            const info = reviewAttemptInfo(call.name, call.args);
            if (info === null)
                continue;
            this.#pendingReviewer.set(agent.id, {
                change: binding.change,
                tool: call.name,
                ...info,
                ...(call.childId === undefined ? {} : { childId: call.childId }),
            });
            this.overlays.transition(agent.id, binding.change, 'start-review');
            break;
        }
    }
    rebuildFromSession(agent) {
        if (this.#disposed || agent.session?.snapshotEvents === undefined)
            return;
        if (isSubagentSession(agent)) {
            const parentId = agent.session?.header?.parentSession;
            if (parentId === undefined)
                return;
            const parent = this.#bindings.get(parentId);
            if (parent === undefined)
                return;
            const pending = this.#pendingReviewer.get(parentId);
            const descriptor = childDescriptor(agent);
            const labelMatches = pending?.label === undefined ||
                descriptor.label === undefined ||
                pending.label === descriptor.label;
            const reviewer = pending !== undefined &&
                parent.change !== undefined &&
                (pending.childId === undefined
                    ? providerMatchesTool(pending.tool, descriptor.provider ?? '') && labelMatches
                    : pending.childId === agent.id);
            if (reviewer)
                this.#pendingReviewer.delete(parentId);
            this.#bindings.set(agent.id, {
                workspace: parent.workspace,
                ...(parent.change === undefined ? {} : { change: parent.change }),
                pendingNewChange: parent.pendingNewChange,
                role: reviewer ? 'reviewer' : 'implementer',
                interactive: false,
            });
            if (reviewer && pending !== undefined) {
                this.#activeReviewer.set(parentId, agent.id);
                this.#reviewerParent.set(agent.id, parentId);
                this.#reviewerTool.set(agent.id, pending.tool);
            }
            return;
        }
        this.#replaying += 1;
        try {
            this.replaySession(agent);
        }
        finally {
            this.#replaying -= 1;
        }
        const binding = this.#bindings.get(agent.id);
        if (binding?.change !== undefined)
            this.#restorePersistedOverlay(agent.id, binding.change);
    }
    rebuildFromAgents(agents) {
        if (this.#disposed)
            return;
        const topLevel = agents.filter((agent) => !isSubagentSession(agent));
        this.#replaying += 1;
        try {
            for (const agent of topLevel)
                this.replaySession(agent);
        }
        finally {
            this.#replaying -= 1;
        }
        for (const agent of topLevel) {
            const binding = this.#bindings.get(agent.id);
            if (binding?.change !== undefined)
                this.#restorePersistedOverlay(agent.id, binding.change);
        }
        const children = agents
            .filter((agent) => isSubagentSession(agent))
            .sort((left, right) => (left.session?.header?.createdAt ?? 0) - (right.session?.header?.createdAt ?? 0));
        for (const child of children) {
            const parentId = child.session?.header?.parentSession;
            const parent = parentId === undefined ? undefined : this.#bindings.get(parentId);
            if (parent === undefined)
                continue;
            this.#bindings.set(child.id, {
                workspace: parent.workspace,
                ...(parent.change === undefined ? {} : { change: parent.change }),
                pendingNewChange: parent.pendingNewChange,
                role: 'implementer',
                interactive: false,
            });
        }
        for (const parent of topLevel) {
            const pending = this.#pendingReviewer.get(parent.id);
            const parentBinding = this.#bindings.get(parent.id);
            if (pending === undefined || parentBinding?.change === undefined)
                continue;
            const childId = pending.childId;
            if (childId === undefined)
                continue;
            this.#pendingReviewer.delete(parent.id);
            const child = this.#bindings.get(childId);
            if (child !== undefined) {
                this.#bindings.set(childId, { ...child, role: 'reviewer' });
                this.#specFlow.add(childId);
                this.#modes.set(childId, 'plan');
            }
            this.#activeReviewer.set(parent.id, childId);
            this.#reviewerParent.set(childId, parent.id);
            this.#reviewerTool.set(childId, pending.tool);
        }
    }
    forgetAgent(agentId) {
        this.#bindings.delete(agentId);
        this.#specFlow.delete(agentId);
        this.#modes.delete(agentId);
        this.#pendingReviewer.delete(agentId);
        this.#activeReviewer.delete(agentId);
        this.#reviewDone.delete(agentId);
        this.#failedTools.delete(agentId);
        const parentId = this.#reviewerParent.get(agentId);
        if (parentId !== undefined && this.#activeReviewer.get(parentId) === agentId)
            this.#activeReviewer.delete(parentId);
        this.#reviewerParent.delete(agentId);
        this.#reviewerTool.delete(agentId);
    }
    reviewerCallable(sessionId, tool) {
        if (this.#isReviewerCallable !== undefined)
            return this.#isReviewerCallable(sessionId, tool);
        const preferred = this.#reviewerPreference();
        return reviewerCandidates(preferred).some((reviewer) => REVIEWER_TOOLS[reviewer] === tool);
    }
    callableReviewer(sessionId) {
        const failed = this.#failedTools.get(sessionId);
        return selectCallableReviewer(this.#reviewerPreference(), (tool) => failed?.has(tool) !== true && this.reviewerCallable(sessionId, tool));
    }
    admission(workspace, change) {
        return this.#evaluateCanonical(workspace, change);
    }
    overlayFor(sessionId, binding, canonical) {
        const key = binding.change ?? `pending:${sessionId}`;
        if (binding.change !== undefined)
            this.#restorePersistedOverlay(sessionId, binding.change);
        const stored = this.overlays.get(sessionId, key);
        if (stored !== undefined)
            return stored;
        if (binding.change !== undefined &&
            canonical.state !== 'pass' &&
            canonical.state !== 'incomplete' &&
            this.callableReviewer(sessionId) === null) {
            return this.overlays.transition(sessionId, key, 'review-unavailable');
        }
        return undefined;
    }
    async stateFor(sessionId) {
        const binding = this.#bindings.get(sessionId);
        if (binding === undefined)
            return {};
        if (binding.change !== undefined) {
            if (this.changeExists(binding.workspace, binding.change)) {
                this.markSeen(sessionId, binding.change);
            }
            else if (this.hasSeen(sessionId, binding.change)) {
                this.clearSession(sessionId, archivedNameFor(binding.workspace, binding.change));
                return {};
            }
        }
        const canonical = binding.change === undefined
            ? { state: 'incomplete', reason: 'change has not been created yet' }
            : await this.#evaluateCanonical(binding.workspace, binding.change);
        if (canonical.state === 'pass' || canonical.state === 'findings') {
            this.#failedTools.delete(sessionId);
        }
        const key = binding.change ?? `pending:${sessionId}`;
        if (canonical.state === 'pass') {
            this.overlays.clear(sessionId, key);
            this.#reviewDone.delete(sessionId);
        }
        else if (this.overlays.get(sessionId, key) === 'reviewing' &&
            !this.#activeReviewer.has(sessionId) &&
            this.#reviewDone.has(sessionId) &&
            (canonical.state === 'findings' || canonical.state === 'stale')) {
            this.overlays.clear(sessionId, key);
            this.#reviewDone.delete(sessionId);
        }
        const overlay = this.overlayFor(sessionId, binding, canonical);
        return {
            binding,
            canonical,
            ...(overlay === undefined ? {} : { overlay }),
            ...(overlay === undefined
                ? {}
                : { effective: resolveEffectiveReviewState(canonical.state, overlay) }),
        };
    }
    transition(sessionId, action, change) {
        const binding = this.#bindings.get(sessionId);
        const target = change ?? binding?.change;
        if (binding === undefined && target === undefined)
            return undefined;
        const key = target ?? `pending:${sessionId}`;
        if (target !== undefined)
            this.#restorePersistedOverlay(sessionId, target);
        let current = this.overlays.get(sessionId, key);
        if (action === 'discuss-draft' &&
            current === undefined &&
            this.callableReviewer(sessionId) === null) {
            current = this.overlays.transition(sessionId, key, 'review-unavailable');
        }
        const next = this.overlays.transition(sessionId, key, action);
        if (next === 'reviewing') {
            this.#reviewDone.delete(sessionId);
            this.#failedTools.delete(sessionId);
            this.#modes.set(sessionId, 'plan');
            this.#specFlow.add(sessionId);
        }
        if (next === 'unavailable')
            this.#failedTools.delete(sessionId);
        return next;
    }
    reviewOverlay(sessionId, change, canonical) {
        this.#restorePersistedOverlay(sessionId, change);
        const stored = this.overlays.get(sessionId, change);
        if (stored !== undefined)
            return stored;
        if (canonical.state === 'pass' || canonical.state === 'incomplete')
            return undefined;
        if (this.callableReviewer(sessionId) !== null)
            return undefined;
        return this.overlays.transition(sessionId, change, 'review-unavailable');
    }
    activeReviewer(sessionId) {
        return this.#activeReviewer.get(sessionId);
    }
    recordFailedTool(sessionId, tool) {
        const set = this.#failedTools.get(sessionId) ?? new Set();
        set.add(tool);
        this.#failedTools.set(sessionId, set);
    }
    failReviewAttempt(sessionId) {
        this.#pendingReviewer.delete(sessionId);
        const binding = this.#bindings.get(sessionId);
        if (binding?.change === undefined)
            return;
        const key = binding.change;
        if (this.overlays.get(sessionId, key) !== 'reviewing')
            return;
        this.#reviewDone.delete(sessionId);
        if (this.callableReviewer(sessionId) === null) {
            this.overlays.transition(sessionId, key, 'review-unavailable');
        }
        else {
            this.overlays.clear(sessionId, key);
        }
    }
    async settleReviewAttempt(sessionId) {
        const binding = this.#bindings.get(sessionId);
        if (binding?.change === undefined)
            return;
        const key = binding.change;
        if (this.overlays.get(sessionId, key) !== 'reviewing')
            return;
        const canonical = await this.#evaluateCanonical(binding.workspace, binding.change);
        if (this.#disposed || this.#bindings.get(sessionId)?.change !== binding.change)
            return;
        if (canonical.state === 'pass' ||
            canonical.state === 'findings' ||
            canonical.state === 'stale') {
            this.overlays.clear(sessionId, key);
            this.#reviewDone.delete(sessionId);
            return;
        }
        this.#reviewDone.add(sessionId);
    }
    async preTool(exec, next) {
        const sessionId = exec.agent?.id;
        if (this.#disposed || typeof sessionId !== 'string' || exec.name === undefined)
            return next();
        this.observeToolIntent(sessionId, exec.name, exec.arguments);
        const binding = this.#bindings.get(sessionId);
        if (binding === undefined)
            return next();
        if (REVIEWER_TOOLS_SET.has(exec.name)) {
            if (binding.role === 'reviewer')
                return next();
            const attempt = reviewAttemptInfo(exec.name, exec.arguments);
            if (attempt === null)
                return next();
            if (binding.change === undefined) {
                return {
                    kind: 'deny',
                    reason: `Spec review gate: ${GATE_NOTICES.incomplete}`,
                };
            }
            const state = await this.stateFor(sessionId);
            if (state.binding === undefined)
                return next();
            if (state.canonical?.state === 'pass')
                return next();
            if (state.canonical?.state === 'incomplete') {
                return { kind: 'deny', reason: `Spec review gate: ${GATE_NOTICES.incomplete}` };
            }
            if (state.overlay === 'draft' ||
                state.overlay === 'cancelled' ||
                state.overlay === 'unavailable') {
                return {
                    kind: 'deny',
                    reason: `Spec review gate: review is not active (${state.overlay}); explicit retry is required before starting a reviewer.`,
                };
            }
            if (this.#activeReviewer.has(sessionId) || this.#pendingReviewer.has(sessionId)) {
                return {
                    kind: 'deny',
                    reason: 'Spec review gate: independent review is already in progress.',
                };
            }
            const key = binding.change;
            this.#pendingReviewer.set(sessionId, {
                change: binding.change,
                tool: exec.name,
                ...attempt,
            });
            this.overlays.transition(sessionId, key, 'start-review');
            this.#reviewDone.delete(sessionId);
            return next();
        }
        if (!MANAGED_MUTATIONS.has(exec.name))
            return next();
        if (binding.role === 'reviewer') {
            return { kind: 'deny', reason: 'Spec-review gate: reviewer sessions are read-only.' };
        }
        const state = await this.stateFor(sessionId);
        if (state.binding === undefined)
            return next();
        const paths = toolPaths(exec.name, exec.arguments);
        const changeDir = binding.change === undefined
            ? undefined
            : resolve(binding.workspace, 'openspec', 'changes', binding.change);
        const reviewsDir = resolve(binding.workspace, 'reviews');
        const allowed = (path) => {
            const normalized = resolve(binding.workspace, path);
            return ((changeDir !== undefined &&
                (normalized === changeDir || normalized.startsWith(`${changeDir}${sep}`))) ||
                normalized === reviewsDir ||
                normalized.startsWith(`${reviewsDir}${sep}`));
        };
        if (paths.length > 0 && paths.every(allowed))
            return next();
        if (state.canonical?.state !== 'pass') {
            return {
                kind: 'deny',
                reason: `Spec-review gate: spec review has not passed for ${binding.change ?? 'the pending change'}.`,
            };
        }
        if (binding.change === undefined)
            return next();
        const delivery = await this.#deliveryOf(binding.workspace, binding.change);
        if (delivery.mode === 'legacy')
            return next();
        if (delivery.mode === 'invalid') {
            return {
                kind: 'deny',
                reason: `Spec-review gate: delivery record is invalid (${delivery.error}).`,
            };
        }
        if (delivery.record.planPr?.state !== 'merged') {
            const planState = delivery.record.planPr?.state ?? 'not recorded';
            return {
                kind: 'deny',
                reason: `Spec-review gate: Apply requires a merged plan PR; plan PR is ${planState}.`,
            };
        }
        if (delivery.planMerge === 'mismatch') {
            return {
                kind: 'deny',
                reason: 'Spec-review gate: Apply requires a merged plan PR matching the current plan; the plan changed after merge. Merge an updated or new plan PR and record it in reviews/delivery.json.',
            };
        }
        if (delivery.planMerge !== 'current') {
            return {
                kind: 'deny',
                reason: 'Spec-review gate: Apply requires a verified plan PR merge commit; the recorded plan merge commit is missing or unreadable.',
            };
        }
        return next();
    }
    noticeFor(sessionId, state) {
        const canonical = state.canonical;
        if (state.overlay === 'draft')
            return GATE_NOTICES.draft;
        if (state.overlay === 'unavailable')
            return GATE_NOTICES.unavailable;
        if (state.overlay === 'cancelled')
            return GATE_NOTICES.cancelled;
        if (state.overlay === 'reviewing')
            return GATE_NOTICES.reviewing;
        if (canonical?.state === 'incomplete')
            return GATE_NOTICES.incomplete;
        if (canonical?.state === 'findings') {
            const reviewer = canonical.reviewer ?? this.callableReviewer(sessionId)?.reviewer;
            const label = reviewer === undefined
                ? ''
                : ` Ревьюер: ${REVIEWER_LABELS[reviewer] ?? reviewer}.`;
            return `${GATE_NOTICES.findings}${label}`;
        }
        const callable = this.callableReviewer(sessionId);
        const hint = callable === null ? '' : ` Ревьюер: ${REVIEWER_LABELS[callable.reviewer]} (${callable.tool}).`;
        if (canonical?.state === 'stale')
            return `${GATE_NOTICES.stale}${hint}`;
        if (canonical?.state === 'pending')
            return `${GATE_NOTICES.pending}${hint}`;
        return GATE_NOTICES.incomplete;
    }
    async *stream(options, next) {
        const sessionId = typeof options.sessionId === 'string' ? options.sessionId : undefined;
        const binding = sessionId === undefined ? undefined : this.#bindings.get(sessionId);
        if (this.#disposed ||
            sessionId === undefined ||
            options.purpose !== undefined ||
            binding === undefined ||
            !binding.interactive) {
            yield* next();
            return;
        }
        if (options.signal?.aborted)
            return;
        const cancelled = () => this.#disposed || options.signal?.aborted === true;
        const chunks = [];
        for await (const chunk of next()) {
            if (this.#disposed || options.signal?.aborted)
                return;
            chunks.push(chunk);
        }
        if (this.#disposed || options.signal?.aborted)
            return;
        const finish = finishKind(chunks);
        if (finish === 'aborted' || finish === 'error') {
            if (options.signal?.aborted)
                return;
            yield* releaseChunks(chunks.filter((chunk) => chunk.type === 'usage' || chunk.type === 'finish'), cancelled);
            return;
        }
        const state = await this.stateFor(sessionId);
        if (cancelled())
            return;
        if (state.binding === undefined) {
            yield* releaseChunks(chunks, cancelled);
            return;
        }
        if (state.canonical?.state === 'pass') {
            yield* releaseChunks(chunks, cancelled);
            return;
        }
        if (chunks.some(hasToolCall)) {
            yield* releaseChunks(filterToolChunks(chunks), cancelled);
            return;
        }
        if (state.overlay === 'draft') {
            const text = chunksText(chunks);
            yield* releaseChunks(syntheticTextChunks(GATE_NOTICES.draft + text), cancelled);
            return;
        }
        yield* releaseChunks(syntheticTextChunks(this.noticeFor(sessionId, state)), cancelled);
    }
    async onTurnStopping(agent) {
        if (this.#disposed || agent.id === undefined)
            return;
        for (let round = 0; round < 2; round += 1) {
            const pending = this.#settling.get(agent.id);
            if (pending === undefined || pending.size === 0)
                break;
            await Promise.all([...pending].map((promise) => promise.catch(() => { })));
        }
        if (this.#disposed)
            return;
        let state = await this.stateFor(agent.id);
        if (this.#disposed)
            return;
        if (state.binding === undefined || state.binding.interactive === false)
            return;
        if (state.canonical?.state === 'pass')
            return;
        if (state.overlay === 'reviewing') {
            if (!this.#activeReviewer.has(agent.id) && this.#reviewDone.has(agent.id)) {
                this.overlays.clear(agent.id, state.binding.change ?? `pending:${agent.id}`);
                this.#reviewDone.delete(agent.id);
                state = await this.stateFor(agent.id);
                if (state.overlay !== undefined)
                    return;
            }
            else {
                return;
            }
        }
        else if (state.overlay !== undefined) {
            return;
        }
        const notice = this.noticeFor(agent.id, state);
        const message = {
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: notice }],
            source: {
                kind: 'openspec-review-gate',
                form: 'notice',
                summary: 'Spec-review gate next action',
            },
        };
        try {
            agent.steer?.(message);
        }
        catch {
            // The turn-stopping listener never throws into the loop.
        }
    }
    dispose() {
        this.#disposed = true;
        this.#bindings.clear();
        this.#specFlow.clear();
        this.#modes.clear();
        this.#pendingReviewer.clear();
        this.#activeReviewer.clear();
        this.#reviewerParent.clear();
        this.#reviewerTool.clear();
        this.#reviewDone.clear();
        this.#failedTools.clear();
        this.#settling.clear();
        this.#seenChanges.clear();
        this.#archivedBySession.clear();
    }
    archiveChange(change, archivedName, workspace) {
        const affected = [];
        for (const [sessionId, binding] of [...this.#bindings.entries()]) {
            if (binding.change !== change)
                continue;
            if (workspace !== undefined && binding.workspace !== workspace)
                continue;
            affected.push(sessionId);
            this.clearSession(sessionId, archivedName ?? archivedNameFor(binding.workspace, change));
        }
        if (workspace === undefined) {
            this.overlays.clearChange(change);
        }
        else {
            for (const entry of this.overlays.entries()) {
                if (entry.change === change && affected.includes(entry.sessionId)) {
                    this.overlays.clear(entry.sessionId, change);
                }
            }
        }
    }
}
function listActiveChanges(workspace) {
    try {
        const dir = join(workspace, 'openspec', 'changes');
        return readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, '.openspec.yaml')))
            .map((entry) => entry.name);
    }
    catch {
        return [];
    }
}
function archivedNameFor(workspace, change) {
    try {
        const dir = join(workspace, 'openspec', 'changes', 'archive');
        return readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name.endsWith(`-${change}`))
            .map((entry) => entry.name)[0];
    }
    catch {
        return undefined;
    }
}
function hasToolCall(chunk) {
    return ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
        chunk.type === 'tool-call-delta' ||
        (chunk.type === 'block-end' && chunk.block?.type === 'tool-call'));
}
function chunksText(chunks) {
    const deltas = chunks
        .filter((chunk) => chunk.type === 'text-delta' && typeof chunk.text === 'string')
        .map((chunk) => chunk.text)
        .join('');
    if (deltas !== '')
        return deltas;
    return chunks
        .filter((chunk) => chunk.type === 'block-end' &&
        chunk.block?.type === 'text' &&
        typeof chunk.block.text === 'string')
        .map((chunk) => chunk.block?.text ?? '')
        .join('');
}
function finishKind(chunks) {
    for (const chunk of chunks) {
        if (chunk.type !== 'finish')
            continue;
        const reason = chunk.reason;
        if (typeof reason?.kind === 'string')
            return reason.kind;
    }
    return undefined;
}
function syntheticTextChunks(text) {
    return [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text },
        { type: 'block-end', index: 0, block: { type: 'text', text } },
        { type: 'finish', reason: { kind: 'stop' } },
    ];
}
function filterToolChunks(chunks) {
    const indices = new Set();
    for (const chunk of chunks) {
        if (hasToolCall(chunk) && typeof chunk.index === 'number')
            indices.add(chunk.index);
        if (chunk.type === 'tool-call-delta' && typeof chunk.index === 'number')
            indices.add(chunk.index);
    }
    const ordered = [...indices].sort((left, right) => left - right);
    const remap = new Map(ordered.map((value, index) => [value, index]));
    const out = [];
    for (const chunk of chunks) {
        if (chunk.type === 'usage' || chunk.type === 'finish') {
            out.push(chunk);
            continue;
        }
        if (typeof chunk.index !== 'number' || !remap.has(chunk.index))
            continue;
        out.push({ ...chunk, index: remap.get(chunk.index) });
    }
    return out;
}
async function* releaseChunks(chunks, cancelled) {
    for (const chunk of chunks) {
        if (cancelled())
            return;
        yield chunk;
    }
}
