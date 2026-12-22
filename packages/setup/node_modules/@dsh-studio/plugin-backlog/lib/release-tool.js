import { samePath } from './checkout.js';
import { releaseCommandRunner } from './command.js';
import { readBacklogConfig } from './config.js';
import { appTokenEnv } from './github.js';
import { planReleaseWindow } from './release.js';
import { prepareRelease, releaseJobEnabled } from './release-gate.js';
import { publishPreparedRelease } from './release-publish.js';
import { initialReleaseState, occurrenceOf, redactReleaseSecrets, releaseRunIdProblem, updateReleaseState, } from './release-state.js';
import { statusRelease } from './release-status.js';
import { parseBacklogTaskMarker, registryIdOf } from './schedule.js';
import { readTaskBinding } from './state.js';
const OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(redactDiagnostics(value), null, 2) },
    ],
};
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const SECRET_KEY = /token|authorization|private.?key|secret|password|credential/iu;
function redactDiagnostics(value) {
    if (typeof value === 'string')
        return redactReleaseSecrets(value);
    if (Array.isArray(value))
        return value.map(redactDiagnostics);
    if (!isRecord(value))
        return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
        key,
        SECRET_KEY.test(key) ? '[REDACTED]' : redactDiagnostics(entry),
    ]));
}
function fail(message) {
    throw new Error(`backlog release: ${message}`);
}
function scheduledCallerOf(exec) {
    const agent = exec.agent;
    try {
        const events = agent?.session?.snapshotEvents?.() ?? [];
        for (const event of events) {
            if (!isRecord(event) || event.type !== 'user/message')
                continue;
            const data = event.data;
            if (!isRecord(data) || !Array.isArray(data.content))
                continue;
            const source = isRecord(data.source) ? data.source : undefined;
            if (source !== undefined &&
                (source.kind === 'runtime-context' ||
                    source.kind === 'notification' ||
                    source.kind === 'subagent-settlement')) {
                continue;
            }
            const text = data.content
                .flatMap((part) => (isRecord(part) && typeof part.text === 'string' ? [part.text] : []))
                .join('\n');
            const scheduled = source !== undefined && source.kind === 'schedule';
            const marker = parseBacklogTaskMarker(text);
            return { scheduled, ...(marker === undefined ? {} : { marker }) };
        }
    }
    catch {
        return { scheduled: false };
    }
    return { scheduled: false };
}
/** Mutating actions run only in the automation checkout bootstrap recorded. */
async function requireTaskBinding(root) {
    const binding = await readTaskBinding(root);
    if (binding === undefined || !samePath(binding.checkout, root)) {
        fail('run the release job in the automation checkout recorded by "backlog_admin" with action "bootstrap"; this working root is not that checkout');
    }
    return binding;
}
/** The original registry root saved with the task binding. */
function savedMainRoot(binding, root) {
    const mainRoot = binding.mainRoot?.trim();
    return mainRoot === undefined || mainRoot === '' ? root : mainRoot;
}
/**
 * The authoritative registry saved at binding.mainRoot, not the stale copy in
 * the current checkout. When the binding belongs to the main checkout itself,
 * both registries are the same document already read by the caller.
 */
function authoritativeConfigOf(binding, root, localConfig, readConfig) {
    const mainRoot = savedMainRoot(binding, root);
    return samePath(mainRoot, root) ? localConfig : readConfig(mainRoot);
}
function enabledReleaseJobIn(config, jobId) {
    const job = config.jobs.find((entry) => entry.id === jobId);
    return job?.kind === 'release' && job.enabled ? job : undefined;
}
function enabledReleaseJob(config, savedConfig, binding, exec, root) {
    const authorized = (jobId) => {
        if (binding.jobs[jobId] === undefined)
            return undefined;
        const local = enabledReleaseJobIn(config, jobId);
        return local !== undefined && enabledReleaseJobIn(savedConfig, jobId) !== undefined
            ? local
            : undefined;
    };
    const caller = scheduledCallerOf(exec);
    if (caller.scheduled) {
        const marker = caller.marker;
        if (marker === undefined || !samePath(marker.checkout, root))
            return undefined;
        if (marker.registry !== registryIdOf(savedMainRoot(binding, root)))
            return undefined;
        return authorized(marker.job);
    }
    for (const entry of config.jobs) {
        if (entry.kind !== 'release' || !entry.enabled)
            continue;
        const job = authorized(entry.id);
        if (job !== undefined)
            return job;
    }
    return undefined;
}
async function resolveRepository(input) {
    if (input.config.repository !== undefined)
        return input.config.repository;
    const viewed = await input.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
        cwd: input.root,
        env: appTokenEnv(input.token),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (viewed.exitCode !== 0)
        return undefined;
    try {
        const parsed = JSON.parse(viewed.stdout);
        if (isRecord(parsed) && typeof parsed.nameWithOwner === 'string') {
            return parsed.nameWithOwner;
        }
    }
    catch {
        return undefined;
    }
    return undefined;
}
export function buildReleaseTool(deps) {
    const readConfig = deps.readConfig ?? readBacklogConfig;
    const runner = deps.runner ?? releaseCommandRunner;
    const now = deps.now ?? Date.now;
    return {
        name: 'backlog_release',
        description: 'Run the daily release steps. "plan" is read-only and available before activation: it inspects the published release tag and pinned origin/main, classifies the window, and returns the proposed version, blockers, and eligible issues without any write. "prepare" requires the enabled release job in the automation checkout, validates the proposed notes against the planned evidence, prepares one shared version with its tracked notes, runs the complete local release gate and issue-close preview, and creates one guarded release commit. "publish" revalidates the enabled flag, prepared commit, tree, expected parent, remote main, and absent target tag, then pushes only that commit to main through the GitHub App; it never pushes tags or force-updates. "status" reconciles durable state with remote history, tags, GitHub Releases, workflow runs, and issues, and records at most one escalation; it remains available while the job is disabled.',
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: ['plan', 'prepare', 'publish', 'status'],
                description: 'Which release step to run.',
            },
            runId: {
                type: 'string',
                description: 'The run that holds the checkout lock (prepare, publish, status); at most 128 characters.',
            },
            summary: {
                type: 'string',
                description: 'The release skill draft of the plain-text human-readable English summary (prepare); the Host renders and validates the tracked notes.',
            },
            notes: {
                type: 'string',
                description: 'A complete proposed release notes file (prepare); the Host accepts it only when the entire document matches the canonical rendering for the planned evidence, with only the generated issue and comparison links.',
            },
        },
        output: OUTPUT,
        async execute(args, exec) {
            if (!isRecord(args))
                fail('arguments must be an object');
            const action = typeof args.action === 'string' ? args.action : '';
            if (!['plan', 'prepare', 'publish', 'status'].includes(action)) {
                fail('action must be plan, prepare, publish, or status');
            }
            const root = deps.resolveRoot(exec);
            const config = readConfig(root);
            const signal = exec.signal;
            const bindingAtRoot = await readTaskBinding(root).catch(() => undefined);
            const validBinding = bindingAtRoot !== undefined && samePath(bindingAtRoot.checkout, root)
                ? bindingAtRoot
                : undefined;
            const savedConfig = validBinding === undefined
                ? config
                : authoritativeConfigOf(validBinding, root, config, readConfig);
            const enabled = releaseJobEnabled(config) && releaseJobEnabled(savedConfig);
            if (action === 'plan') {
                const token = await deps.token(root, signal);
                const plan = await planReleaseWindow({
                    root,
                    git: deps.git,
                    gh: deps.gh,
                    token,
                    runner,
                    ...(signal === undefined ? {} : { signal }),
                });
                const caller = scheduledCallerOf(exec);
                if (plan.decision === 'blocked' && caller.scheduled) {
                    const binding = await readTaskBinding(root).catch(() => undefined);
                    if (binding !== undefined &&
                        samePath(binding.checkout, root) &&
                        enabledReleaseJob(config, authoritativeConfigOf(binding, root, config, readConfig), binding, exec, root) !== undefined) {
                        const nowMs = now();
                        const repository = await resolveRepository({
                            root,
                            gh: deps.gh,
                            config,
                            token,
                            ...(signal === undefined ? {} : { signal }),
                        });
                        const blocked = initialReleaseState({
                            repository: repository ?? config.repository ?? '',
                            occurrence: occurrenceOf(nowMs),
                            runId: `plan-${occurrenceOf(nowMs)}`,
                            ...(plan.baseline === undefined ? {} : { baseline: plan.baseline }),
                            head: plan.head,
                            version: plan.version ?? '',
                            expectedIssues: [...plan.issues, ...plan.excludedIssues],
                            phase: 'blocked',
                            now: nowMs,
                            lastErrorStage: 'plan',
                            lastError: plan.reason,
                        });
                        // Reconcile remote evidence before persisting a plan block so an
                        // accepted release is recovered instead of hidden by the block.
                        await statusRelease({
                            root,
                            git: deps.git,
                            gh: deps.gh,
                            token,
                            ...(repository === undefined ? {} : { repository }),
                            now: nowMs,
                            ...(signal === undefined ? {} : { signal }),
                        });
                        const persisted = await updateReleaseState(root, (current) => {
                            if (current !== undefined &&
                                [
                                    'planned',
                                    'prepared',
                                    'push_pending',
                                    'ci_pending',
                                    'published',
                                    'closing_issues',
                                    'failed',
                                    'blocked',
                                ].includes(current.phase)) {
                                return current;
                            }
                            return blocked;
                        });
                        if (persisted !== undefined &&
                            persisted.phase === 'blocked' &&
                            persisted.lastErrorStage === 'plan' &&
                            persisted.runId === blocked.runId) {
                            await statusRelease({
                                root,
                                git: deps.git,
                                gh: deps.gh,
                                token,
                                ...(repository === undefined ? {} : { repository }),
                                now: nowMs,
                                ...(signal === undefined ? {} : { signal }),
                            });
                        }
                        return { plan, enabled, ...(persisted === undefined ? {} : { state: persisted }) };
                    }
                }
                return { plan, enabled };
            }
            if (action === 'prepare') {
                const binding = await requireTaskBinding(root);
                const saved = authoritativeConfigOf(binding, root, config, readConfig);
                if (enabledReleaseJob(config, saved, binding, exec, root) === undefined) {
                    return {
                        ok: false,
                        reason: 'the release job is disabled in .dsh/backlog.json; no release was initiated (planning stays read-only and available)',
                    };
                }
                const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
                if (runId === '')
                    fail('prepare needs the runId that holds the checkout lock');
                const runIdProblem = releaseRunIdProblem(runId, 'prepare');
                if (runIdProblem !== undefined)
                    fail(runIdProblem);
                const token = await deps.token(root, signal);
                const repository = await resolveRepository({
                    root,
                    gh: deps.gh,
                    config: saved,
                    token,
                    ...(signal === undefined ? {} : { signal }),
                });
                return prepareRelease({
                    root,
                    git: deps.git,
                    gh: deps.gh,
                    runner,
                    token,
                    config: saved,
                    reviews: deps.reviews?.(),
                    runId,
                    ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
                    ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
                    ...(repository === undefined ? {} : { repository }),
                    now: now(),
                    ...(signal === undefined ? {} : { signal }),
                });
            }
            if (action === 'publish') {
                const binding = await requireTaskBinding(root);
                const saved = authoritativeConfigOf(binding, root, config, readConfig);
                const authorized = enabledReleaseJob(config, saved, binding, exec, root);
                if (authorized === undefined) {
                    return {
                        ok: false,
                        reason: 'the release job is disabled in .dsh/backlog.json; no release commit was published',
                    };
                }
                const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
                if (runId === '')
                    fail('publish needs the runId that holds the checkout lock');
                const runIdProblem = releaseRunIdProblem(runId, 'publish');
                if (runIdProblem !== undefined)
                    fail(runIdProblem);
                const token = await deps.token(root, signal);
                return publishPreparedRelease({
                    root,
                    git: deps.git,
                    gh: deps.gh,
                    token,
                    config: saved,
                    readConfig,
                    jobId: authorized.id,
                    runId,
                    now: now(),
                    ...(signal === undefined ? {} : { signal }),
                });
            }
            const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
            if (runId !== '') {
                const runIdProblem = releaseRunIdProblem(runId, 'status');
                if (runIdProblem !== undefined)
                    fail(runIdProblem);
            }
            const token = await deps.token(root, signal);
            const repository = await resolveRepository({
                root,
                gh: deps.gh,
                config,
                token,
                ...(signal === undefined ? {} : { signal }),
            });
            return statusRelease({
                root,
                git: deps.git,
                gh: deps.gh,
                token,
                ...(repository === undefined ? {} : { repository }),
                ...(runId === '' ? {} : { runId }),
                now: now(),
                ...(signal === undefined ? {} : { signal }),
            });
        },
    };
}
