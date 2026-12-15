import { existsSync } from 'node:fs';
import { readBacklogConfig } from './config.js';
import { appTokenEnv, isAppLogin } from './github.js';
import { listClaimRecords, listIssueBindings, readApproval, readIdentity, readMonitorRecord, } from './state.js';
const PROPOSAL_PREFIX = 'automation/change/';
const IMPLEMENTATION_PREFIX = 'automation/impl/';
const DEPENDENCY_PREFIX = 'automation/dependencies/';
const STATE_RANK = {
    OPEN: 2,
    MERGED: 1,
    CLOSED: 0,
};
/**
 * The current pull request of one type: an open one wins, then a merged one,
 * then the highest closed number. A stale closed record never hides the live
 * pull request of the same change.
 */
function current(pullRequests) {
    return [...pullRequests].sort((left, right) => STATE_RANK[right.state] - STATE_RANK[left.state] || right.number - left.number)[0];
}
function changeOf(headRefName) {
    if (headRefName.startsWith(PROPOSAL_PREFIX)) {
        const change = headRefName.slice(PROPOSAL_PREFIX.length);
        return change === '' ? undefined : { kind: 'proposal', change };
    }
    if (headRefName.startsWith(IMPLEMENTATION_PREFIX)) {
        const change = headRefName.slice(IMPLEMENTATION_PREFIX.length);
        return change === '' ? undefined : { kind: 'implementation', change };
    }
    return undefined;
}
function label(pullRequest) {
    return `#${String(pullRequest.number)} ${pullRequest.state.toLowerCase()}`;
}
function approvedAt(records, pullRequest) {
    const approval = records.approvals?.[pullRequest.number];
    return approval !== undefined && approval.commitSha === pullRequest.headRefOid;
}
/** Build the dependency rows: every open dependency pull request, outside change rows. */
export function buildDependencyBoard(pullRequests, records = {}) {
    const rows = [];
    for (const pullRequest of pullRequests) {
        if (pullRequest.state !== 'OPEN' ||
            !pullRequest.headRefName.startsWith(DEPENDENCY_PREFIX) ||
            pullRequest.headRefName.length === DEPENDENCY_PREFIX.length) {
            continue;
        }
        const monitor = records.monitors?.[pullRequest.number];
        let state = 'awaiting owner review';
        let nextAction = `Approve the presented head of dependency pull request #${String(pullRequest.number)} with the standard GitHub review`;
        if (approvedAt(records, pullRequest)) {
            state = 'approved; merge pending';
            nextAction = `Wait for the monitor to merge dependency pull request #${String(pullRequest.number)}`;
        }
        else if ((monitor?.failures ?? 0) >= 2 || monitor?.escalatedAt !== undefined) {
            state = 'checks failed; monitor waiting';
            nextAction =
                monitor?.escalatedAt === undefined
                    ? `Wait for the monitor to escalate or retry the failed checks on dependency pull request #${String(pullRequest.number)}`
                    : `Review the failed checks and escalation on dependency pull request #${String(pullRequest.number)}`;
        }
        rows.push({
            number: pullRequest.number,
            branch: pullRequest.headRefName,
            state,
            nextAction,
        });
    }
    return rows.sort((left, right) => left.number - right.number);
}
/** Build the board rows; only automation branches appear, newest state wins. */
export function buildBoard(pullRequests, records = {}, now = Date.now()) {
    const groups = new Map();
    const groupOf = (change) => {
        const existing = groups.get(change);
        if (existing !== undefined)
            return existing;
        const created = { proposals: [], implementations: [], claimed: false };
        groups.set(change, created);
        return created;
    };
    for (const pullRequest of pullRequests) {
        const split = changeOf(pullRequest.headRefName);
        if (split === undefined)
            continue;
        const group = groupOf(split.change);
        if (split.kind === 'proposal')
            group.proposals.push(pullRequest);
        else
            group.implementations.push(pullRequest);
    }
    for (const claim of records.claims ?? []) {
        const group = groupOf(claim.change);
        if (claim.expiresAt > now)
            group.claimed = true;
    }
    const rows = [];
    for (const [change, group] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
        const proposal = current(group.proposals);
        const implementation = current(group.implementations);
        const stateParts = [];
        if (proposal !== undefined)
            stateParts.push(`proposal ${label(proposal)}`);
        if (implementation !== undefined)
            stateParts.push(`implementation ${label(implementation)}`);
        if (proposal === undefined && implementation === undefined) {
            stateParts.push(group.claimed ? 'claimed' : 'no pull request');
        }
        let nextAction = 'None';
        if (implementation?.state === 'OPEN') {
            if (approvedAt(records, implementation)) {
                stateParts.push('implementation head approved; archive and merge pending');
                nextAction = `Wait for the monitor to archive and merge implementation pull request #${String(implementation.number)}`;
            }
            else {
                stateParts.push('implementation awaits the owner approval review');
                nextAction = `Approve the presented head of implementation pull request #${String(implementation.number)} with the standard GitHub review`;
            }
        }
        else if (proposal?.state === 'OPEN') {
            if (approvedAt(records, proposal)) {
                stateParts.push('proposal approved; merge pending');
                nextAction = `Wait for the monitor to merge proposal pull request #${String(proposal.number)}`;
            }
            else {
                stateParts.push('proposal awaits the owner review');
                nextAction = `Approve proposal pull request #${String(proposal.number)} with the standard GitHub review`;
            }
        }
        else if (implementation?.state === 'MERGED') {
            // A completed implementation is final even while a claim record has not
            // expired yet; the owner never waits for an already-merged pull request.
            stateParts.push('implementation merged; change complete');
            nextAction = 'None';
        }
        else if (implementation?.state === 'CLOSED' && (implementation.mergedAt ?? null) === null) {
            stateParts.push('implementation closed without a merge');
            nextAction = 'Wait for the implementation job to retry';
        }
        else if (proposal?.state === 'CLOSED' && (proposal.mergedAt ?? null) === null) {
            stateParts.push('proposal closed without a merge');
            nextAction = 'Re-propose the change';
        }
        else if (group.claimed && proposal?.state === 'MERGED' && implementation === undefined) {
            // The plan merged and a run holds the change; nothing waits on the owner.
            stateParts.push('implementation claimed');
            nextAction = `Wait for the implementation pull request for change "${change}"`;
        }
        else if (proposal?.state === 'MERGED' && implementation === undefined) {
            stateParts.push('proposal merged');
            nextAction = 'Wait for the implementation job to select the change';
        }
        else if (implementation === undefined && group.claimed) {
            nextAction = 'Wait for the proposal pull request';
        }
        rows.push({
            change,
            ...(proposal === undefined ? {} : { proposal: label(proposal) }),
            ...(implementation === undefined ? {} : { implementation: label(implementation) }),
            state: stateParts.join('; '),
            nextAction,
        });
    }
    for (const binding of [...(records.issues ?? [])].sort((left, right) => left.issue - right.issue)) {
        const change = binding.change ?? '';
        const changeRow = rows.find((row) => row.change === change);
        const stage = binding.stage ?? binding.stageHistory.at(-1)?.stage ?? binding.participation ?? 'waiting';
        const archive = changeRow?.implementation === undefined
            ? undefined
            : Object.values(records.archives ?? {}).find((record) => `#${String(record.pullRequest)} open` === changeRow.implementation);
        let nextAction = changeRow?.nextAction ??
            (binding.participation === 'label-driven'
                ? `Wait for the owner's next stage request on issue #${String(binding.issue)}`
                : `Apply an OpenSpec stage label to issue #${String(binding.issue)}`);
        if (binding.status === 'suspended') {
            nextAction = `Recover the bound session of issue #${String(binding.issue)}: ${binding.blockedReason ?? 'the bound session is unavailable'}`;
        }
        else if (stage === 'propose' &&
            binding.stageHistory.some((entry) => entry.stage === 'propose' && entry.status === 'completed')) {
            nextAction = `Wait for the owner review of the proposal pull request; apply openspec-apply to issue #${String(binding.issue)} when ready`;
        }
        else if (stage === 'explore' &&
            binding.stageHistory.some((entry) => entry.stage === 'explore' && entry.status === 'completed')) {
            nextAction = `Wait for the owner's next stage label on issue #${String(binding.issue)} (openspec-explore does not request a proposal)`;
        }
        else if (archive !== undefined && changeRow?.implementation !== undefined) {
            nextAction = `Wait for the verified archive checks on pull request #${String(archive.pullRequest)}; H1 approval remains the only approval`;
        }
        else if (binding.status === 'completed') {
            nextAction = 'None (reopening the issue reuses the original session)';
        }
        rows.push({
            change: change === '' ? `issue #${String(binding.issue)}` : change,
            issue: binding.issue,
            stage,
            linkedChange: change === '' ? undefined : change,
            ...(changeRow?.proposal === undefined ? {} : { proposal: changeRow.proposal }),
            ...(changeRow?.implementation === undefined
                ? {}
                : { implementation: changeRow.implementation }),
            state: [
                `issue #${String(binding.issue)} stage ${stage}`,
                `session ${binding.sessionId ?? 'unbound'}`,
                ...(archive === undefined
                    ? []
                    : [
                        `H1 ${archive.h1.slice(0, 12)} approved; archive ` +
                            `${archive.h2.slice(0, 12)} pending checks`,
                    ]),
                ...(binding.status === 'suspended'
                    ? [`blocked: ${binding.blockedReason ?? 'session recovery required'}`]
                    : []),
            ].join('; '),
            nextAction,
        });
    }
    return rows;
}
/** Render the board as a short text table. */
export function formatBoard(rows) {
    if (rows.length === 0)
        return 'No automation pull requests.';
    return rows
        .map((row) => [
        `${row.change}: ${row.state}`,
        `  proposal: ${row.proposal ?? '-'}`,
        `  implementation: ${row.implementation ?? '-'}`,
        `  next: ${row.nextAction}`,
    ].join('\n'))
        .join('\n\n');
}
const OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            rows: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        change: { type: 'string' },
                        proposal: { type: 'string' },
                        implementation: { type: 'string' },
                        state: { type: 'string' },
                        nextAction: { type: 'string' },
                    },
                    required: ['change', 'state', 'nextAction'],
                    additionalProperties: false,
                },
            },
            dependencies: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        number: { type: 'integer' },
                        branch: { type: 'string' },
                        state: { type: 'string' },
                        nextAction: { type: 'string' },
                    },
                    required: ['number', 'branch', 'state', 'nextAction'],
                    additionalProperties: false,
                },
            },
        },
        required: ['rows', 'dependencies'],
        additionalProperties: false,
    },
    render: (_args, value) => {
        const rows = typeof value === 'object' &&
            value !== null &&
            Array.isArray(value.rows)
            ? (value.rows ?? [])
            : [];
        const dependencies = typeof value === 'object' &&
            value !== null &&
            Array.isArray(value.dependencies)
            ? (value.dependencies ?? [])
            : [];
        const dependencyText = dependencies.length === 0
            ? ''
            : `\n\nDependency updates:\n${dependencies
                .map((row) => `${row.branch}: ${row.state}\n  next: ${row.nextAction}`)
                .join('\n')}`;
        const boardText = rows.length === 0 && dependencies.length > 0 ? '' : formatBoard(rows);
        return [{ type: 'text', text: `${boardText}${dependencyText}` }];
    },
};
/** The read-only board tool; it lists pull requests and reads local records only. */
export function buildBoardTool(deps) {
    const readConfig = deps.readConfig ?? readBacklogConfig;
    return {
        name: 'backlog_board',
        description: 'Read-only owner board for the backlog automation. For each change it lists the proposal pull request, the implementation pull request, the current state, and the next expected owner action. It reads GitHub and the local backlog state only.',
        parameters: {
            change: {
                type: 'string',
                description: 'Show only this change name; omit for every automation change.',
            },
        },
        output: OUTPUT,
        async execute(args, exec) {
            const change = typeof args === 'object' &&
                args !== null &&
                typeof args.change === 'string'
                ? args.change
                : undefined;
            const root = deps.resolveRoot(exec);
            // The approval and claim records belong to the dedicated checkout, even
            // when this call arrives from the main checkout without an agent session.
            const configured = readConfig(root).checkoutPath;
            const stateRoot = existsSync(configured) ? configured : root;
            const token = await deps.token(root, exec.signal);
            const listed = await deps.gh.run('gh', [
                'pr',
                'list',
                '--state',
                'all',
                '--limit',
                '100',
                '--json',
                'number,headRefName,state,headRefOid,mergedAt,url,author',
            ], { cwd: stateRoot, env: appTokenEnv(token), signal: exec.signal });
            if (listed.exitCode !== 0) {
                throw new Error(`backlog: the owner board could not list pull requests (gh exit ${String(listed.exitCode)}): ${listed.stderr.trim().slice(0, 300)}`);
            }
            let parsed;
            try {
                parsed = JSON.parse(listed.stdout);
            }
            catch {
                throw new Error('backlog: the owner board received an unreadable pull-request list');
            }
            const pullRequests = [];
            const identity = await readIdentity(stateRoot);
            if (Array.isArray(parsed)) {
                for (const entry of parsed) {
                    if (typeof entry !== 'object' || entry === null)
                        continue;
                    const record = entry;
                    const state = record.state;
                    if (typeof record.number !== 'number' ||
                        typeof record.headRefName !== 'string' ||
                        (state !== 'OPEN' && state !== 'CLOSED' && state !== 'MERGED')) {
                        continue;
                    }
                    const author = typeof record.author === 'object' &&
                        record.author !== null &&
                        typeof record.author.login === 'string'
                        ? record.author.login
                        : undefined;
                    if (author !== undefined &&
                        identity !== undefined &&
                        !isAppLogin(author, identity.appLogin)) {
                        continue;
                    }
                    pullRequests.push({
                        number: record.number,
                        headRefName: record.headRefName,
                        state,
                        ...(typeof record.headRefOid === 'string' ? { headRefOid: record.headRefOid } : {}),
                        ...(typeof record.mergedAt === 'string' || record.mergedAt === null
                            ? { mergedAt: record.mergedAt }
                            : {}),
                        ...(typeof record.url === 'string' ? { url: record.url } : {}),
                        ...(author === undefined ? {} : { author }),
                    });
                }
            }
            const approvals = {};
            for (const pullRequest of pullRequests) {
                const approval = await readApproval(stateRoot, pullRequest.number);
                if (approval !== undefined)
                    approvals[pullRequest.number] = approval;
            }
            const claims = await listClaimRecords(stateRoot);
            const issues = await listIssueBindings(stateRoot);
            const archives = {};
            const monitors = {};
            for (const pullRequest of pullRequests) {
                const record = await readMonitorRecord(stateRoot, pullRequest.number);
                if (record?.archive !== undefined)
                    archives[pullRequest.number] = record.archive;
                if (record !== undefined)
                    monitors[pullRequest.number] = record;
            }
            const rows = buildBoard(pullRequests, { approvals, claims, issues, archives }).filter((row) => change === undefined ||
                row.change === change ||
                row.linkedChange === change ||
                (change !== undefined &&
                    row.issue !== undefined &&
                    row.change === `issue #${String(row.issue)}`));
            const dependencies = buildDependencyBoard(pullRequests, { approvals, monitors });
            return { rows, dependencies };
        },
    };
}
