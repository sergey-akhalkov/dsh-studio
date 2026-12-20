import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { AdmissionLockError, acquireFileLock } from './admission-lock.js';
import { adoptChange, verifyAdoptionEvidence } from './adoption.js';
import { registerWorkflowRoutes } from './api.js';
import { installDefinition, loadApprovedDefinitions } from './approval-store.js';
import { authorizeUserArchive, decideArchiveAuthorization, } from './archive-authorization.js';
import { createAutomationReceiptService, } from './automation-receipt.js';
import { createBatchClaims } from './batch-claims.js';
import { CHANGE_NAME, isNonArchiveOpenSpecCommand, parseArchiveCommand, parseMergeCommand, } from './command-parse.js';
import { runWorkflowCommand } from './commands.js';
import { buildConditionContext, conditionNeedsIntegration, conditionNeedsWorktree, evaluateConditions, } from './condition.js';
import { KNOWN_LEGACY_SOURCES, resolveOwnership, retryReviewDefinitionId, reviewIdentityOf, reviewStoreOf, workspaceDefinitionsDirectory, } from './definitions.js';
import { listEditorDefinitions, readEditorDefinitionDocument, registerEditorRoutes, } from './editor-api.js';
import { activeChangeNames, activeChangeNamesResult, archivedChangeNames, codeChangedThisTurn, evaluateOwnedLaneGate, evaluateOwnedProgressGate, goalCompletionRefusal, laneFingerprint, PLAN_LANE_ID, pruneLaneDecisions, reviewRunSteer, reviewUnitSummary, reviewUnits, reviewUnitText, sectionCommandFits, sectionUnitIdentity, startTagsOf, taskTicksOf, } from './engine-gates.js';
import { evaluateEvent } from './evaluate.js';
import { commandMatches, ignoredWrite, lastCodeWriteAt, readWorkspaceFile, sameCheckDirectory, verifyEvidence, workspaceFilePresence, } from './evidence.js';
import { ASSESSMENT_INTERVAL_LIMITS, CONTINUOUS_EXECUTION_DEFAULTS, } from './execution/contracts.js';
import { checkpointIdFor } from './execution/dispatch.js';
import { createContinuousExecutionManager } from './execution/manager.js';
import { ExecutionMetrics } from './execution/metrics.js';
import { resolveContinuousExecutionSettings } from './execution/scope.js';
import { adaptUserQuestions, OwnedCalls, requestMainStep, } from './executors.js';
import { isInside, startFsChangeWatcher, } from './fs-change.js';
import { authorizationWriteDecision, evaluateIntakeGate, evaluateTurnClose, isSoftSettled, recognizeFileWrite, reviewDeliveryFor, runReplaceable, workspaceRelativePath, } from './gates.js';
import { defaultGit, implementationFingerprint, resolveCommit, unmergedPaths } from './git.js';
import { preparedCloseSteers, turnCloseRevision, } from './handlers/close-state.js';
import { canonicalLaneRoot, preExecuteOperationKeyOf, protectedExecFingerprintOf, workerLaneGuardIdentityKey, } from './handlers/guard-keys.js';
import { PreparedDecisionCache } from './handlers/prepared-decisions.js';
import { boundedToolResultMetadata, boundedToolResultText, boundedWorkerReceiptText, toolResultByteLength, } from './handlers/tool-result.js';
import { evidenceContextPayload } from './handlers/worker-payload.js';
import { WorkflowHealth } from './health.js';
import { HostAuth } from './host-auth.js';
import { advanceIntake } from './intake.js';
import { evaluateIntegrationReadiness, integrationLiveFallbackRefusal, settledTaskUnitKey, } from './integration-readiness.js';
import { involvementSnapshot, mergeInvolvement, readInvolvement, readInvolvementResult, } from './involvement.js';
import { Journal, MAX_RECORD_BYTES, workflowsDirectory, } from './journal.js';
import { readLaneHandoff, recordLaneDelivery, recordLaneDispatch } from './lane-handoff.js';
import { LaneRootStoreError, laneRootOfChild, laneRootReservationOfChild, laneRootStoreRoot, linkedWorktreeRoot, markLaneRootLive, releaseLaneRoot, releaseLaneRootByChild, reserveLaneRoot, reserveLaneRootWhenFree, } from './lane-roots.js';
import { authorizeMerge, conflictObligationStatus, mergeStateStatusOf, readMergeState, reconcileConflictObligation, runManagedBaseUpdate, verifyCleanIntegrationCoverage, verifyIntegrationCoverage, } from './merge-authorization.js';
import { WorkflowMutationQueue, } from './mutation-receipts.js';
import { writeProgressNote } from './notes.js';
import { bindingAcceptsProvider, checkpointGateIssue, checkpointRecordDigest, parityLoadIssues, portableTaskReview, readCheckpointRecord, readParityReport, readPortableApproval, resolveVerifySettings, retiredGateIssue, reviewerBinding, shippedFallbackForRefusedOverrides, shippedParityReportPath, taskReviewCompletion, withVerifySettings, } from './parity.js';
import { listenerAfterPhase, listenerBeforePhase, PhaseTrace } from './phases.js';
import { registerActiveRunsContext, renderActiveRunsContext } from './prompt.js';
import { issueCompletionReceipt, listReceipts } from './receipts.js';
import { definitionsRegistry } from './registry.js';
import { cancelRun, INTERRUPTED_REASON, pendingStep, recoverRuns, resumableStep, resumeRun, } from './resume.js';
import { forgetRetiredRoot, rememberRetiredRoot, retiredRootOf, retiredRootOfChild, } from './retired-roots.js';
import { HostReviewPreparation, invalidateHostReviewPreparation, registerHostPreparationInvalidator, } from './review/host-preparation.js';
import { concentratedClassSuffix, concentratedClassText, concentratedFindingClasses, consumeReviewRequest, currentReviewUnitDigests, DEFAULT_REVIEW_QUEUE, DEFAULT_REVIEW_TIMEOUT_MS, InputMutationError, isTerminalReviewError, localReviewRecordPath, ProviderStartError, passContractOf, preparedReviewDigest, provisionalReviewSteps, REVIEW_QUEUE_LIMITS, REVIEW_TIMEOUT_LIMITS, readSettledReviewRound, recordReviewFailure, resolveReviewer, resolveReviewers, resolveReviewQueue, resolveReviewTimeoutSource, reviewDigest, reviewFreshRoundCommand, reviewPhase, reviewUnitDigests, reviewUnitKey, sectionReviewDigest, settleDuplicateReviewAttempt, settleStoredReviewRound, TASK_ID_PATTERN, } from './review.js';
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js';
import { resolveReviewDisplay, startReviewDisplay } from './review-notice.js';
import { publishedReviewRunId, publishedReviewState, readUnitReviewRecord, recordedReviewIdentity, resumeCandidateFor, resumeCandidateMatches, reviewKeyOfContext, supersedeInterruptedReviews, } from './review-restart.js';
import { ReviewScheduler, } from './review-scheduler.js';
import { changedInputPaths, createReviewSnapshot, discardReviewSnapshot, invalidatePreparedReviewInputs, mergeReviewThread, readReviewThreadSequenceStrict, reviewInputTree, SNAPSHOT_DIR, scopedReviewTree, signatureHash, } from './review-snapshot.js';
import { createSettledReviewCache, discardSettledReview, enrichLiveReviewDiagnostics, enrichSettledReviewDiagnostics, integrationReviewEvidence, MAX_RETAINED_REVIEWS, mergeSettledReviews, reconcileDueReviews, retainDueReview, retainSettledReview, reviewStartCommand, assignmentReviewStatus as reviewStatusAssignmentStatus, live as reviewStatusLive, sectionVerdicts as reviewStatusSectionVerdicts, settled as reviewStatusSettled, summaries as reviewStatusSummaries, settledFromRecords, settledReviewCovers, uncoveredDueReviews, } from './review-status.js';
import { addViolation, clearReviewOutcomePhases, completeNotApplicable, createRun, DEFAULT_MAX_RUNS, incrementTurnBlocks, interruptEndedRun, isOpenRun, listAuthenticatedRuns, listAuthenticatedRunsReporting, liveSlotCount, MAX_CONTEXT_BYTES, mergeReviewPhases, pruneRuns, readAuthenticatedRun, readRunStoreProof, resetReviewActivation, resetReviewAttemptPhases, reviewContextWithinBound, runFailure, runStoreRevision, runsDirectoryProbe, sameWorkspace, setRunStatus, settleStep, stampReviewPhase, storedRuns, workspaceStoreKey, writeRun, writeRunSync, } from './runs.js';
import { ObservedOwnerIntakeRetry, OwnershipTrackingOwnerIntakeFileStorage, ownerIntakeReadOnlyDecision, readOwnerIntakeStateReadOnly, readOwnerIntakeStateReadOnlySync, } from './runtime/integration-owner-intake.js';
import { ProtectedActionCoordinator, } from './runtime/integration-protected.js';
import { HostHeavyTasks } from './runtime/integration-worker.js';
import { UNSUPPORTED_OWNER_TEXT_MESSAGE, } from './runtime/owner-intake.js';
import { ownerIntakeStateFile } from './runtime/owner-intake-storage.js';
import { ProjectionStore } from './runtime/projections.js';
import { HandlerLatencyRecorder, measuredCallback } from './runtime/spans.js';
import { RuntimeWorkerError } from './runtime/worker-runtime.js';
import { hostSubagentRunner as buildSubagentRunner, capturedAssignmentIdForChild, isContinuableProvider, } from './subagent-adapter.js';
import { checkedTaskIds, findTaskOf, isTaskChecked, numberedTasks, resolveTaskSection, reviewedUnitCurrent, reviewOwnedPaths, sectionCoverage, sectionRecordId, sectionSelector, taskLanes, taskOf, taskSections, } from './tasks.js';
import { executeWorkflowsTool, } from './tools.js';
import { askResultOutcome, checkpointRequired, classifyIntent, evaluateDefinitions, evaluateDefinitionTrigger, evaluateIntentDefinition, forgetSettledTriggerKey, intentDedupeKey, obligationDedupeKey, triggerCapture, triggerEventMatches, } from './triggers.js';
import { attributedChangeNames, shellWritePaths } from './write-attribution.js';
/** Workflows: a read-only Host recorder and the Workflows conversation view. */
export const name = '@dsh-studio/plugin-workflows';
/**
 * Host services the recorder needs. A host without them stays inert instead of
 * registering half a surface; the Client half independently checks its own.
 */
export const inject = ['agents', 'workingDirectory', 'fs', 'connection', 'systemPrompt'];
/**
 * The tools whose presence means a legacy activation plugin is installed. The
 * row itself is not readable from a plugin, so its registered tools are the
 * mechanical proof the gate is live.
 */
const LEGACY_TOOL_NAMES = {
    'goal-continuity': ['work_checkpoint'],
};
/** Whether a workspace carries any installed local definition file. */
async function hasLocalDefinitionFiles(workspace) {
    try {
        const names = await readdir(workspaceDefinitionsDirectory(workspace));
        return names.some((name) => name.endsWith('.json'));
    }
    catch {
        return false;
    }
}
/** Whether a finished workspace load may publish into the definition cache. */
export function mayPublishDefinitionLoad(loadId, revision, currentLoadId, publishedRevision) {
    if (currentLoadId !== undefined && loadId !== currentLoadId)
        return false;
    return publishedRevision === undefined || revision >= publishedRevision;
}
/** The verdict a review record carries, read for the review trigger filter. */
function reviewVerdict(workspace, path) {
    try {
        const raw = JSON.parse(readFileSync(join(workspace, path), 'utf8'));
        if (typeof raw === 'object' && raw !== null) {
            const verdict = raw.verdict;
            return typeof verdict === 'string' ? verdict : undefined;
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
/** Normalize one observed plugin event into definition trigger events. */
export function definitionEventsOf(input, event, workspace) {
    const base = {
        workspace,
        session: input.session,
        ...(input.turn === undefined ? {} : { turn: input.turn }),
    };
    switch (event.kind) {
        case 'agent.turn-stop':
            return [{ kind: 'turn.stopping', subject: 'stop-attempt', ...base }];
        case 'tool.result':
            return event.tool === undefined
                ? []
                : [
                    {
                        kind: 'tool.result',
                        subject: event.tool,
                        tool: event.tool,
                        ...(input.callId === undefined ? {} : { callId: input.callId }),
                        ...base,
                    },
                ];
        case 'fs.change': {
            const path = event.subject;
            invalidatePreparedReviewInputs(workspace, [path]);
            invalidateHostReviewPreparation(workspace, [path]);
            // The path is carried raw; a trigger's `{name}` path segment captures the
            // change name, so the engine keeps no product path regex here.
            const events = [
                {
                    kind: 'fs.change',
                    subject: path,
                    path,
                    ...(event.hash === undefined ? {} : { hash: event.hash }),
                    ...(event.batch === undefined ? {} : { batch: event.batch }),
                    ...base,
                },
            ];
            if (/(?:^|\/)reviews\/[^/]+\.json$/u.test(path)) {
                const verdict = reviewVerdict(workspace, path);
                events.push({
                    kind: 'review.record',
                    subject: path,
                    path,
                    ...(verdict === undefined ? {} : { verdict }),
                    ...(event.hash === undefined ? {} : { hash: event.hash }),
                    ...base,
                });
            }
            return events;
        }
        case 'subagent.end':
            return [{ kind: 'subagent.end', subject: event.subject, ...base }];
        default:
            return [];
    }
}
/** The bounded text of the latest user message in a step payload. */
function lastUserText(messages) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (typeof message !== 'object' || message === null)
            continue;
        const record = message;
        if (record.role !== 'user')
            continue;
        if (typeof record.content === 'string')
            return record.content.slice(0, 2000);
        if (!Array.isArray(record.content))
            return undefined;
        const text = record.content
            .map((part) => {
            if (typeof part !== 'object' || part === null)
                return '';
            const block = part;
            return block.type === 'text' && typeof block.text === 'string' ? block.text : '';
        })
            .filter((part) => part !== '')
            .join('\n');
        return text === '' ? undefined : text.slice(0, 2000);
    }
    return undefined;
}
/** The bounded text of one message content value. */
function contentText(content) {
    if (typeof content === 'string')
        return content.slice(0, 2000);
    if (!Array.isArray(content))
        return undefined;
    const text = content
        .map((part) => {
        if (typeof part !== 'object' || part === null)
            return '';
        const block = part;
        return block.type === 'text' && typeof block.text === 'string' ? block.text : '';
    })
        .filter((part) => part !== '')
        .join('\n');
    return text === '' ? undefined : text.slice(0, 2000);
}
/** Probe every required service; `undefined` means the plugin stays inert. */
function hostServices(ctx) {
    const agents = ctx.get('agents');
    const workingDirectory = ctx.get('workingDirectory');
    const fs = ctx.get('fs');
    const connection = ctx.get('connection');
    if (agents === undefined ||
        typeof agents.get !== 'function' ||
        typeof agents.list !== 'function' ||
        workingDirectory === undefined ||
        typeof workingDirectory.get !== 'function' ||
        fs === undefined ||
        typeof fs.watch !== 'function' ||
        connection === undefined ||
        typeof connection.fetch?.register !== 'function') {
        return undefined;
    }
    return { agents, workingDirectory, fs, connection };
}
/**
 * The OpenSpec project enclosing a session directory: the nearest ancestor with
 * `openspec/changes`, as the legacy resolver searches. A nested session
 * directory keeps one run, note, and record store at that root.
 */
function openSpecWorkspace(workspace) {
    const start = resolve(workspace);
    const cached = resolvedWorkspaceRoots.get(start);
    if (cached !== undefined)
        return cached;
    let current = start;
    for (;;) {
        try {
            if (statSync(join(current, 'openspec', 'changes')).isDirectory()) {
                resolvedWorkspaceRoots.set(start, current);
                return current;
            }
        }
        catch {
            // A missing or unreadable ancestor keeps walking up.
        }
        const parent = dirname(current);
        if (parent === current)
            return start;
        current = parent;
    }
}
/** Positive OpenSpec root resolutions; an observed session warms them before handlers run. */
const resolvedWorkspaceRoots = new Map();
/** The workspace one session's local files belong to, or undefined if it is gone. */
function workspaceFor(services, session) {
    try {
        return openSpecWorkspace(sessionCwd(services, session));
    }
    catch {
        return undefined;
    }
}
/** The session's effective working directory, not its inherited creation header. */
function sessionCwd(services, session) {
    try {
        return services.workingDirectory.get(session);
    }
    catch {
        return session.header.cwd ?? process.cwd();
    }
}
/** Render an unknown stop reason as one bounded line. */
function describe(value) {
    if (typeof value === 'string')
        return value;
    try {
        return JSON.stringify(value) ?? String(value);
    }
    catch {
        return String(value);
    }
}
const WORKER_TOOL_NAMES = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'workflow']);
/** Characters a tool name may keep in a journal summary. */
const SAFE_NAME = /[^A-Za-z0-9._-]+/gu;
/** Collapse `.` and `segment/../` runs so a dot path cannot hide the archive token. */
function collapseDotSegments(text) {
    let current = text.replace(/[\\/]+/gu, '/');
    for (;;) {
        const next = current.replace(/\/\.(?=\/)/gu, '').replace(/[^/\s]+\/\.\.\//gu, '');
        if (next === current)
            return current;
        current = next;
    }
}
/** A relative `archive` path token, with `.`/`..`/`changes` prefixes. */
const RELATIVE_ARCHIVE = /(?:^|[\s;:=([])(?:\.{1,2}[\\/])*(?:changes[\\/])?archive(?:[\\/]|[<>)}\s;&|]|$)/u;
/**
 * A move whose readable source and destination are both already under
 * `openspec/changes/archive/` cannot archive an active change.
 */
function archiveInternalRename(candidate) {
    try {
        if (/[;&|<>\r\n]/u.test(candidate))
            return false;
        const archivePaths = candidate.match(/openspec[\\/]+changes[\\/]+archive(?:[\\/]|$)/gu);
        if (archivePaths === null || archivePaths.length < 2)
            return false;
        if (/openspec[\\/]+changes[\\/]+(?!archive(?:[\\/]|$))[^\\/\s;&|<>()]+/u.test(candidate)) {
            return false;
        }
        if (/(?:^|[\s;&|<>()])openspec[\\/]+changes(?=$|[\s;&|<>()])/u.test(candidate))
            return false;
        if (RELATIVE_ARCHIVE.test(candidate))
            return false;
        return true;
    }
    catch {
        return false;
    }
}
/** A crude archive mention for a compound command the ordinary parser cannot read. */
function rawArchiveAction(command) {
    // A backtick or backslash line continuation joins two physical lines.
    const lowered = command.toLowerCase().replace(/(?:`|\\)\r?\n/gu, '');
    // Block comments and stream-merge redirections are whitespace, not structure.
    const joined = lowered
        .replace(/<#([\s\S]*?)#>/gu, (_match, body) => body)
        .replace(/([<>])&/gu, '$1');
    // `merged` keeps words joined across quotes (an `ar"chive"` path); `spaced`
    // keeps quoted token boundaries. A numbered stream selector attached to a
    // redirection is stripped only where token boundaries are preserved.
    const merged = joined.replace(/["'`\\]/gu, '');
    const mergedPath = joined.replace(/["'`]/gu, '');
    const spaced = joined.replace(/["'`]/gu, ' ').replace(/\\/gu, '');
    const spacedPath = joined.replace(/["'`]/gu, ' ').replace(/(\d+)([<>])/gu, '$2');
    const candidates = [
        merged,
        mergedPath,
        collapseDotSegments(merged),
        collapseDotSegments(mergedPath),
        collapseDotSegments(spaced),
        collapseDotSegments(spacedPath),
    ].flatMap((value) => [value, value.replace(/[\\/]+/gu, '/')]);
    const moveVerb = /(?<![\w/\\-])(?:git\s+mv|mv|move-item)(?![\w/\\-])/u;
    if (moveVerb.test(merged) || moveVerb.test(spaced)) {
        for (const candidate of candidates) {
            if (archiveInternalRename(candidate))
                continue;
            if (/openspec[\\/]+changes[\\/]+archive(?:[\\/]|[<>)}\s;&|,]|$)/u.test(candidate)) {
                return 'move';
            }
            if (RELATIVE_ARCHIVE.test(candidate))
                return 'move';
            if (/[\\/]archive[\\/]/u.test(candidate))
                return 'move';
        }
    }
    const invocation = /(?<![\w/\\])openspec(?![\w/\\])[\s\S]*?(?<![\w/\\])archive(?![\w/\\])/u;
    if (invocation.test(merged) || invocation.test(spaced))
        return 'invocation';
    return undefined;
}
/** A character that makes the command more than one simple command, outside quotes. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: a control byte, `;`, or `#` is structure
const BARE_STRUCTURE = /[\u0000-\u001f`;&|><#$()\\]/u;
/** PowerShell's alternate single-quote characters, which open or close a string. */
const SMART_SINGLE = /[\u2018-\u201b]/u;
/** PowerShell's alternate double-quote characters, which open or close a string. */
const SMART_DOUBLE = /[\u201c-\u201f]/u;
/** A double-quoted body that Bash or PowerShell evaluates while it reads it. */
const EVALUATED = /[\\`]|\$[({[]/u;
/** Whether one word is the bare token `text`, with no quoted fragment. */
function isBareWord(word, text) {
    return word !== undefined && word.quoted.length === 0 && word.bare.toLowerCase() === text;
}
/** One word's text with its quote characters removed. */
function wordText(word) {
    return word.bare + word.quoted.map((part) => part.body).join('');
}
/**
 * Split one simple command into words, or return undefined when the text
 * carries shell structure outside quotes. A bare control character, escape,
 * substitution, comment, smart quote, or parenthesized subexpression is
 * structure, as is a doubled quote, a here-string opener, or, inside double
 * quotes, a backslash, a backtick, an expansion, or an alternate double quote,
 * because each one moves a quote boundary in one supported shell. The caller
 * then keeps the fail-closed scan; a quoted body is skipped as one region.
 */
function simpleWords(command) {
    const words = [];
    let bare = '';
    let quoted = [];
    let start;
    const flush = (end) => {
        if (start === undefined)
            return;
        words.push({ bare, quoted, start, end });
        bare = '';
        quoted = [];
        start = undefined;
    };
    for (let index = 0; index < command.length; index += 1) {
        const char = command[index] ?? '';
        if (char === '"' || char === "'") {
            // A `@"` or `@'` opener starts a PowerShell here-string, whose end this
            // scanner does not model.
            if (command[index - 1] === '@')
                return undefined;
            const close = command.indexOf(char, index + 1);
            if (close < 0)
                return undefined;
            const body = command.slice(index + 1, close);
            // A quote repeated straight after its close is the other shell's escape,
            // and the body search cannot see it, so the raw next character decides.
            if (command[close + 1] === char)
                return undefined;
            // Inside double quotes a backslash or a backtick escapes, an expansion
            // substitutes, and a PowerShell alternate double quote ends the string, so
            // the region is unreadable. A single-quoted body is literal in both shells
            // except for its own alternate quotes.
            if (char === '"' && (EVALUATED.test(body) || SMART_DOUBLE.test(body)))
                return undefined;
            if (char === "'" && SMART_SINGLE.test(body))
                return undefined;
            start ??= index;
            quoted.push({ quote: char, start: index, end: close + 1, body });
            index = close;
            continue;
        }
        if (char === ' ' || char === '\t') {
            flush(index);
            continue;
        }
        if (BARE_STRUCTURE.test(char) || SMART_SINGLE.test(char) || SMART_DOUBLE.test(char)) {
            return undefined;
        }
        start ??= index;
        bare += char;
    }
    flush(command.length);
    return words;
}
/** Whether a quoted value is literal text in both shells. */
function proseValue(value) {
    // A double-quoted body is evaluated: a backslash moves its boundary, a
    // backtick escapes, and `$(`, `${`, and `$[` expand. A plain variable
    // reference and a literal dollar sign are data. A single-quoted body is
    // literal in both shells.
    return value.quote === "'" || !EVALUATED.test(value.body);
}
/**
 * Mask the value of a verified `git commit -m`/`--message` or `gh pr create
 * --body` option, so the fall-back scan reads a commit message as prose instead
 * of shell structure. Only a quoted value of a verified option is masked: the
 * word after it, or one directly after a long option's `=`, and only before a
 * `--` marker. Another program, prefix, subcommand, option, or quoted fragment,
 * a short option's attached value, an unquoted, unterminated, concatenated, or
 * evaluated value, and any other shell structure leave the whole command
 * unmasked: the fail-closed scan stays as today. The shipped rule, its accepted
 * false positives, and the rationale live in docs/workflows.md, "Pre-execute
 * archive".
 */
function maskMessageArguments(command) {
    const words = simpleWords(command);
    if (words === undefined)
        return command;
    let at = 0;
    if (isBareWord(words[0], 'rtk'))
        at = 1;
    else if (isBareWord(words[0], 'pnpm') && isBareWord(words[1], 'exec'))
        at = 2;
    const head = [at, at + 1, at + 2].map((index) => {
        const word = words[index];
        // A quoted fragment in the executable position is not the verified pair.
        return word !== undefined && word.quoted.length === 0 ? word.bare.toLowerCase() : '';
    });
    const options = head[0] === 'git' && head[1] === 'commit'
        ? new Set(['-m', '--message'])
        : head[0] === 'gh' && head[1] === 'pr' && head[2] === 'create'
            ? new Set(['--body'])
            : undefined;
    if (options === undefined)
        return command;
    const start = head[0] === 'gh' ? 3 : 2;
    const values = [];
    for (let index = at + start; index < words.length; index += 1) {
        const word = words[index];
        if (word === undefined)
            break;
        // `--` ends the options: the values found so far are data, and everything
        // after it stays visible to the scan as positional arguments. Quotes cannot
        // make the marker a different argument, so its stripped text decides.
        if (wordText(word) === '--')
            break;
        const name = word.bare.toLowerCase();
        const equal = name.indexOf('=');
        const base = equal < 0 ? name : name.slice(0, equal);
        if (!options.has(base))
            continue;
        // Only the long forms carry an attached `=` value.
        if (equal >= 0 && !base.startsWith('--'))
            return command;
        const value = word.quoted[0];
        if (equal >= 0) {
            // `--message=value`: one quoted value directly after the `=`, and nothing
            // else in the word. An unquoted or displaced value is uncertain.
            if (word.quoted.length !== 1 || value === undefined)
                return command;
            if (word.start + base.length + 1 !== value.start || value.end !== word.end)
                return command;
            if (!proseValue(value))
                return command;
            values.push(value);
            continue;
        }
        // `-m value`: the option word itself carries no quote, and the next word is
        // exactly one quoted value.
        if (word.quoted.length !== 0)
            return command;
        const next = words[index + 1];
        if (next === undefined || next.bare !== '' || next.quoted.length !== 1)
            return command;
        const part = next.quoted[0];
        if (part === undefined || !proseValue(part))
            return command;
        values.push(part);
        index += 1;
    }
    if (values.length === 0)
        return command;
    return values
        .sort((left, right) => right.start - left.start)
        .reduce((masked, value) => `${masked.slice(0, value.start)}${' '.repeat(value.end - value.start)}${masked.slice(value.end)}`, command);
}
/**
 * The journal stores an index, never the tool's output text. Only fixed,
 * validated identity fields are kept; the raw payload stays in the session log,
 * so a credential in a tool result cannot reach the journal at all.
 */
function toolSummary(name, isError, text) {
    void text;
    const tool = name.replace(SAFE_NAME, '_').slice(0, 80);
    return `${tool} ${isError ? 'failed' : 'ok'}; output omitted`;
}
export const DEFAULT_CHECKPOINT_APPLICABILITY = Object.freeze({
    minToolCalls: 4,
    requireWrite: true,
    bottleneckAge: 2,
    stepInterval: 40,
    enforceParallel: true,
});
/** Validate the row's checkpoint applicability fail-loud, naming the field. */
function resolveCheckpointApplicability(raw) {
    if (raw === undefined)
        return DEFAULT_CHECKPOINT_APPLICABILITY;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error('workflows checkpointApplicability must be an object');
    }
    const record = raw;
    for (const key of Object.keys(record)) {
        if (key !== 'minToolCalls' &&
            key !== 'requireWrite' &&
            key !== 'bottleneckAge' &&
            key !== 'stepInterval' &&
            key !== 'enforceParallel') {
            throw new Error(`workflows checkpointApplicability has an unknown field "${key}"`);
        }
    }
    const minToolCalls = record.minToolCalls;
    if (minToolCalls !== undefined &&
        (typeof minToolCalls !== 'number' ||
            !Number.isSafeInteger(minToolCalls) ||
            minToolCalls < 1 ||
            minToolCalls > 1000)) {
        throw new Error('workflows checkpointApplicability.minToolCalls must be an integer between 1 and 1000');
    }
    const requireWrite = record.requireWrite;
    if (requireWrite !== undefined && typeof requireWrite !== 'boolean') {
        throw new Error('workflows checkpointApplicability.requireWrite must be a boolean');
    }
    const bottleneckAge = record.bottleneckAge;
    if (bottleneckAge !== undefined &&
        (typeof bottleneckAge !== 'number' ||
            !Number.isSafeInteger(bottleneckAge) ||
            bottleneckAge < 1 ||
            bottleneckAge > 1000)) {
        throw new Error('workflows checkpointApplicability.bottleneckAge must be an integer between 1 and 1000');
    }
    const stepInterval = record.stepInterval;
    if (stepInterval !== undefined &&
        (typeof stepInterval !== 'number' ||
            !Number.isSafeInteger(stepInterval) ||
            stepInterval < 1 ||
            stepInterval > 10_000)) {
        throw new Error('workflows checkpointApplicability.stepInterval must be an integer between 1 and 10000');
    }
    const enforceParallel = record.enforceParallel;
    if (enforceParallel !== undefined && typeof enforceParallel !== 'boolean') {
        throw new Error('workflows checkpointApplicability.enforceParallel must be a boolean');
    }
    return {
        minToolCalls: minToolCalls ?? DEFAULT_CHECKPOINT_APPLICABILITY.minToolCalls,
        requireWrite: requireWrite ?? DEFAULT_CHECKPOINT_APPLICABILITY.requireWrite,
        bottleneckAge: bottleneckAge ?? DEFAULT_CHECKPOINT_APPLICABILITY.bottleneckAge,
        stepInterval: stepInterval ?? DEFAULT_CHECKPOINT_APPLICABILITY.stepInterval,
        enforceParallel: enforceParallel ?? DEFAULT_CHECKPOINT_APPLICABILITY.enforceParallel,
    };
}
/** Read a section run's context; a single-task run has no section key. */
function sectionRunOf(context) {
    const key = context.section;
    const recordId = context.taskId;
    const raw = context.taskIds;
    if (typeof key !== 'string' || key === '')
        return undefined;
    if (typeof recordId !== 'string' || !TASK_ID_PATTERN.test(recordId))
        return undefined;
    if (!Array.isArray(raw))
        return undefined;
    const taskIds = raw.filter((entry) => typeof entry === 'string' && TASK_ID_PATTERN.test(entry));
    return taskIds.length === raw.length ? { key, recordId, taskIds } : undefined;
}
/**
 * Build one section coverage record from the parsed section and covered tasks.
 */
function sectionReviewOf(section, covered, recordId) {
    return {
        key: section.key,
        title: section.title,
        headingOrdinal: section.headingOrdinal,
        recordId,
        covered: covered.map((task) => ({ id: task.id, number: task.number, text: task.text })),
        unchecked: section.unchecked.map((task) => ({
            id: task.id,
            number: task.number,
            text: task.text,
        })),
    };
}
/**
 * The task-review runs whose review step has not settled: a pending reviewer the
 * steer may point at. A settled PASS or a provisional ERROR is a finished review,
 * so an ERROR's remedy is a new start, never "continue that run".
 */
function pendingReviewRuns(runs, definitions) {
    const pending = [];
    for (const run of runs) {
        if (run.definition.id !== 'task-review' || !isOpenRun(run))
            continue;
        if (typeof run.context.name !== 'string')
            continue;
        const definition = definitions.find((entry) => entry.id === run.definition.id);
        const reviewStep = definition?.steps.find((step) => step.executor === 'review');
        const state = reviewStep === undefined
            ? undefined
            : run.steps.find((step) => step.id === reviewStep.id)?.state;
        if (state === 'done' || state === 'failed' || state === 'cancelled')
            continue;
        pending.push({
            id: run.id,
            session: run.session,
            state: state === 'blocked' ? 'blocked' : 'open',
            change: String(run.context.name),
            context: run.context,
        });
    }
    return pending;
}
/** The task ids one open review run's recorded identity covers. */
function coveredTaskIds(context) {
    const covered = Array.isArray(context.taskIds)
        ? context.taskIds.filter((entry) => typeof entry === 'string')
        : [];
    // A section run's taskId is its synthetic record id, not a covered task.
    const section = typeof context.section === 'string' && context.section !== '';
    if (!section && typeof context.taskId === 'string' && !covered.includes(context.taskId)) {
        covered.push(context.taskId);
    }
    return covered;
}
/**
 * The due rows one change's evaluated lane units report, in the row shape the
 * close advertises: a section row only when its explicit command fits, otherwise
 * one row per missing task.
 */
function taskDueRowsOf(sessionId, change, title, units) {
    const rows = [];
    const add = (unitKey, label, covered, selector) => {
        rows.push({
            session: sessionId,
            change,
            definition: 'task-review',
            unit: 'tasks',
            unitKey,
            label,
            covered,
            title,
            command: reviewStartCommand(change, 'task-review', selector),
        });
    };
    for (const unit of units) {
        if (unit.settled !== undefined)
            continue;
        const section = unit.section;
        if (section !== undefined && sectionCommandFits(change, unit)) {
            add(`section:${sectionRecordId(section.key)}`, section.title, unit.covered.map((task) => task.id), `section: ${JSON.stringify(sectionSelector(section.key))}`);
        }
        else if (section !== undefined) {
            for (const task of unit.missing) {
                add(`task:${task.id}`, `${task.number} ${task.text}`, [task.id], `task: ${JSON.stringify(task.id)}`);
            }
        }
        else {
            const task = unit.missing[0];
            if (task !== undefined) {
                add(`task:${task.id}`, `${task.number} ${task.text}`, [task.id], `task: ${JSON.stringify(task.id)}`);
            }
        }
    }
    return rows;
}
/**
 * The live task-review runs that cover a unit as it is now. A normal section
 * identity dispatches one run over every checked task, so only a run covering
 * all of them (approved included) covers the lane. The oversized fallback and a
 * per-task unit dispatch per missing task, so the union of their runs over the
 * missing tasks is coverage. Partial coverage is not coverage.
 */
function liveUnitRuns(change, unit, openRuns, fullCoverageOnly) {
    const runs = openRuns.filter((run) => run.change === change);
    const all = new Set(unit.covered.map((task) => task.id));
    for (const run of runs) {
        const ids = new Set(coveredTaskIds(run.context));
        // A section unit is covered only at its exact checked set; a per-task unit
        // stays contained in a live run.
        if (fullCoverageOnly) {
            if (ids.size === all.size && [...all].every((id) => ids.has(id)))
                return [run];
            continue;
        }
        if ([...all].every((id) => ids.has(id)))
            return [run];
    }
    if (fullCoverageOnly)
        return [];
    const required = new Set(unit.missing.map((task) => task.id));
    if (required.size === 0)
        return [];
    const covering = [];
    const seen = new Set();
    for (const run of runs) {
        const ids = coveredTaskIds(run.context);
        const fresh = [...required].filter((id) => ids.includes(id) && !seen.has(id));
        if (fresh.length === 0)
            continue;
        for (const id of fresh)
            seen.add(id);
        covering.push(run);
    }
    return [...required].every((id) => seen.has(id)) ? covering : [];
}
/**
 * The whole-scope review step of a definition, when it has one; a task-scope
 * review is a lane unit, not a whole-scope one.
 */
function wholeScopeReviewStepOf(definition) {
    if (definition.settings.gate !== 'review')
        return undefined;
    const step = definition.steps.find((entry) => entry.executor === 'review');
    return step === undefined || step.review?.scope === 'task' ? undefined : step;
}
/**
 * The first in-flight review admission for the same workspace, change, and
 * scheduler unit identity (resolved rule plus phase), excluding one run id.
 * The rule is resolved, so a definition that shares the canonical whole-spec
 * identity matches the built-in review, and another workspace never matches.
 */
export function startingReviewUnitIdOf(entries, workspace, definition, step, change, definitions, exclude) {
    const rule = reviewIdentityOf(definition, step);
    const phase = reviewPhase(step.review?.scope ?? 'whole', step.review?.phase);
    for (const entry of entries) {
        if (entry.id === exclude ||
            !sameWorkspace(entry.workspaceKey, workspace) ||
            entry.context.name !== change) {
            continue;
        }
        const entryDefinition = definitions.find((candidate) => candidate.id === entry.definition.id);
        const entryStep = entryDefinition?.steps.find((candidate) => candidate.executor === 'review');
        if (entryDefinition === undefined || entryStep === undefined)
            continue;
        if (reviewIdentityOf(entryDefinition, entryStep) === rule &&
            reviewPhase(entryStep.review?.scope ?? 'whole', entryStep.review?.phase) === phase) {
            return entry.id;
        }
    }
    return undefined;
}
/** The refusal of a whole-scope unit settled on a non-PASS verdict: verdict, digest, record, remedies. */
function settledWholeScopeText(definition, change, settled) {
    const freshRound = `start a fresh round with workflows(action: "start", definitionId: "${definition.id}", change: "${change}")`;
    const remedy = settled.verdict === 'FINDINGS'
        ? `${FINDINGS_REPAIR_GUIDANCE}, then re-review the repaired unit, or ${freshRound}`
        : `fix the findings so the reviewed digest moves, or ${freshRound}`;
    if (settled.verdict === 'FINDINGS') {
        return `the ${definition.id} review is settled on FINDINGS (${String(settled.record.findings.length)} P0/P1) at digest ${settled.digest} (record ${settled.recordPath})${concentratedClassSuffix(settled.record.findings)}; ${remedy}`;
    }
    if (settled.verdict === 'ERROR') {
        const failureClass = settled.record.failureClass;
        const detail = settled.record.error === undefined ? '' : `: ${settled.record.error.slice(0, 160)}`;
        return `the ${definition.id} review is settled on ERROR${failureClass === undefined ? '' : ` (${failureClass})`} at digest ${settled.digest} (record ${settled.recordPath})${detail}${concentratedClassSuffix(settled.record.findings)}; ${remedy}`;
    }
    return `the ${definition.id} review is settled on PASS at digest ${settled.digest} (record ${settled.recordPath})`;
}
/** The `run-suppressed` detail of a settled whole-scope review trigger. */
function settledWholeScopeSuppression(definition, change, settled) {
    // `digest: <hash>` keeps the journal's credential-shape scanner from reading
    // the verdict line as an HTTP Digest credential and redacting the whole row;
    // "digest <word>" would match it, so the remedy does not repeat that shape.
    const remedy = settled.verdict === 'FINDINGS'
        ? `${FINDINGS_REPAIR_GUIDANCE}, then re-review the repaired unit`
        : 'fix the findings and re-review';
    return `the ${definition.id} review is settled on ${settled.verdict} (digest: ${settled.digest}, record: ${settled.recordPath}); ${remedy}, or start a fresh round with workflows(action: "start", definitionId: "${definition.id}", change: "${change}")`;
}
/**
 * The stored verdict of one whole-scope unit at its live prepared digest:
 * `currentSpecDigest` plus the reviewed input tree when the record binds the
 * worktree, the artifact digest alone for a spec unit. The record is read
 * before the digest is computed, so an unreviewed unit pays no git work.
 */
const hostHeavyTasksByWorkspace = new Map();
let unownedHeavyTasks;
function heavyTasksForWorkspace(workspace) {
    const registered = hostHeavyTasksByWorkspace.get(workspaceStoreKey(workspace));
    if (registered !== undefined)
        return registered;
    unownedHeavyTasks ??= new HostHeavyTasks();
    return unownedHeavyTasks;
}
/**
 * Pure worktree digest off the main thread. A warm worker entry re-verifies
 * every cached file and directory listing, so no host-side invalidation is needed.
 */
async function workerWorktreeDigestFor(heavy, workspace, signal) {
    return (await heavy.run('review/worktree-digest', { worktree: workspace }, { workspace, ...(signal === undefined ? {} : { signal }) })).digest;
}
/** Reviewed or change-artifact input signature computed in a worker. */
async function workerReviewSignatureFor(heavy, workspace, kind, changeDir, signal) {
    const result = await heavy.run('review/input-signature', { kind, changeDir, ...(kind === 'reviewed' ? { cwd: workspace } : {}) }, { workspace, ...(signal === undefined ? {} : { signal }) });
    return { root: result.root, entries: new Map(result.entries) };
}
/** Change artifact digest with the same containment guard as currentSpecDigest. */
async function workerSpecDigestFor(heavy, workspace, change) {
    if (!CHANGE_NAME.test(change))
        return undefined;
    try {
        const root = await realpath(workspace);
        const changeDir = await realpath(join(root, 'openspec', 'changes', change));
        if (!isInside(root, changeDir))
            return undefined;
        return (await heavy.run('evidence/spec-digest', { changeDir }, { workspace })).digest;
    }
    catch {
        return undefined;
    }
}
/** Evidence verification in a worker; custom Git runners and uncloneable contexts stay local. */
async function workerVerifyEvidenceFor(heavy, evidence, context, item) {
    if (context.runGit !== undefined && context.runGit !== defaultGit) {
        return verifyEvidence(evidence, context, item);
    }
    const serialized = evidenceContextPayload(context);
    if (serialized === undefined)
        return verifyEvidence(evidence, context, item);
    return (await heavy.run('evidence/verify', {
        evidence,
        context: serialized,
        ...(item === undefined ? {} : { item }),
    }, { workspace: context.workspace }));
}
/** Adoption evidence verification on the heavy worker; only an unavailable worker falls back. */
async function workerVerifyAdoptionFor(heavy, workspace, change, allowLegacyFallback = true) {
    try {
        return (await heavy.run('adoption/verify', { workspace, change }, { workspace }));
    }
    catch (error) {
        if (isHeavyFenceError(error))
            throw error;
        if (!allowLegacyFallback)
            throw error;
        return verifyAdoptionEvidence(workspace, change);
    }
}
/** Fence/stop errors must propagate; only an unavailable worker falls back locally. */
function isHeavyFenceError(error) {
    return (error instanceof RuntimeWorkerError &&
        (error.code === 'cancelled' || error.code === 'stale-generation' || error.code === 'disposed'));
}
/**
 * Trigger evaluation on the bounded heavy worker with an exact in-process
 * fallback. Dedupe keys travel as plain data so the worker rebuilds the same
 * predicate; a stale fence never falls back.
 */
async function workerTriggerEvaluationFor(heavy, workspace, definition, event, options = {}) {
    const context = {
        ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
        ...(options.ready === undefined ? {} : { ready: options.ready }),
        ...(options.applicability === undefined ? {} : { applicability: options.applicability }),
        ...(options.conditions === undefined ? {} : { conditions: new Map(options.conditions) }),
        ...(options.conditionError === undefined ? {} : { conditionError: options.conditionError }),
    };
    try {
        return (await heavy.run('trigger/evaluate', {
            definition,
            event,
            context,
            ...(options.dedupeKeys === undefined ? {} : { dedupeKeys: [...options.dedupeKeys] }),
        }, {
            workspace,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
        }));
    }
    catch (error) {
        if (isHeavyFenceError(error) || options.signal?.aborted === true)
            throw error;
        if (options.legacyFallback === false)
            throw error;
        const keys = new Set(options.dedupeKeys ?? []);
        return evaluateDefinitionTrigger(definition, event, {
            ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
            ...(options.ready === undefined ? {} : { ready: options.ready }),
            ...(options.applicability === undefined ? {} : { applicability: options.applicability }),
            ...(options.conditions === undefined ? {} : { conditions: options.conditions }),
            ...(options.conditionError === undefined ? {} : { conditionError: options.conditionError }),
            isDuplicate: (key) => keys.has(key),
        });
    }
}
/** Intent classification on the heavy worker; classifier rules stay pure. */
async function workerIntentClassificationFor(heavy, workspace, text, signal, allowLegacyFallback = true) {
    try {
        return (await heavy.run('trigger/classify-intent', { text }, { workspace, ...(signal === undefined ? {} : { signal }) }));
    }
    catch (error) {
        if (isHeavyFenceError(error) || signal?.aborted === true)
            throw error;
        if (!allowLegacyFallback)
            throw error;
        return classifyIntent(text);
    }
}
/** Intent trigger evaluation on the heavy worker with the same dedupe data. */
async function workerIntentEvaluationFor(heavy, workspace, definition, classification, context, dedupeKeys, signal, allowLegacyFallback = true) {
    const serialized = {
        ...(context.enabled === undefined ? {} : { enabled: context.enabled }),
        ...(context.ready === undefined ? {} : { ready: context.ready }),
        ...(context.allowIntent === undefined ? {} : { allowIntent: context.allowIntent }),
        ...(context.confirmed === undefined ? {} : { confirmed: context.confirmed }),
        ...(context.session === undefined ? {} : { session: context.session }),
        ...(context.workspace === undefined ? {} : { workspace: context.workspace }),
        ...(context.turn === undefined ? {} : { turn: context.turn }),
    };
    try {
        return (await heavy.run('trigger/evaluate-intent', { definition, classification, context: serialized, dedupeKeys: [...dedupeKeys] }, { workspace, ...(signal === undefined ? {} : { signal }) }));
    }
    catch (error) {
        if (isHeavyFenceError(error) || signal?.aborted === true)
            throw error;
        if (!allowLegacyFallback)
            throw error;
        const keys = new Set(dedupeKeys);
        return evaluateIntentDefinition(definition, classification, {
            ...serialized,
            allowIntent: context.allowIntent ?? false,
            confirmed: context.confirmed ?? false,
            isDuplicate: (key) => keys.has(key),
        });
    }
}
/** Worker-backed change digest for module-level helpers outside one plugin closure. */
function workerSpecDigest(workspace, change) {
    return workerSpecDigestFor(heavyTasksForWorkspace(workspace), workspace, change);
}
/** Worker-backed worktree digest for module-level helpers outside one plugin closure. */
function workerWorktreeDigest(workspace, signal) {
    return workerWorktreeDigestFor(heavyTasksForWorkspace(workspace), workspace, signal);
}
async function settledWholeScopeOf(workspace, definition, step, change, timeoutMs) {
    if (!CHANGE_NAME.test(change))
        return undefined;
    const bindsWorktree = step.evidence?.kind === 'record' && step.evidence.digest === 'current-worktree';
    const digests = async () => {
        const specDigest = await workerSpecDigest(workspace, change);
        if (specDigest === undefined)
            return [];
        if (!bindsWorktree)
            return [specDigest];
        const tree = await reviewInputTree(workspace, { dir: join(workspace, 'openspec', 'changes', change) }, defaultGit, AbortSignal.timeout(timeoutMs)).catch(() => undefined);
        return tree === undefined ? [] : [reviewDigest({ scope: 'whole', specDigest, tree })];
    };
    // A scoped worktree record is current at its own `scopeDigest`: an unrelated
    // file moving the full tree must not make the unit due again.
    const scopeDigests = async () => {
        if (!bindsWorktree)
            return [];
        const digest = await currentWholeScopeDigest(workspace, step, change, timeoutMs);
        return digest === undefined ? [] : [digest];
    };
    const conflictAt = step.review?.phase === 'integration'
        ? await currentConflictAt(workspace, change).catch(() => undefined)
        : undefined;
    return readSettledReviewRound({
        workspace,
        definition,
        step,
        change,
        digests,
        scopeDigests,
        ...(conflictAt === undefined ? {} : { conflictAt }),
    });
}
/** The outstanding conflict identity for an integration obligation, if one is recorded. */
async function currentConflictAt(workspace, change) {
    const read = await readMergeState(workspace, change);
    return read.ok && read.state?.state === 'review-required' ? read.state.conflictAt : undefined;
}
/** The conflict identity an integration run recorded in its signed context, if any. */
function reviewConflictOfRun(run) {
    const raw = run.context.resolutionConflict;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return undefined;
    const record = raw;
    return typeof record.baseHead === 'string' && typeof record.branchHead === 'string'
        ? { baseHead: record.baseHead, branchHead: record.branchHead }
        : undefined;
}
/** Bind the current resolution identity into every new integration start. */
async function withResolutionConflict(workspace, definition, context) {
    const reviewStep = definition.steps.find((step) => step.executor === 'review');
    if (reviewStep?.review?.phase !== 'integration')
        return context;
    const name = context.name;
    if (typeof name !== 'string' || !CHANGE_NAME.test(name))
        return context;
    const conflictAt = await currentConflictAt(workspace, name).catch(() => undefined);
    return conflictAt === undefined ? context : { ...context, resolutionConflict: { ...conflictAt } };
}
/**
 * The reviewed-inputs digest a whole-scope unit binds now, with the same rule the
 * settlement gate uses: the change artifacts alone, the artifacts plus the
 * change's owned paths when the plan declares them (the record's `scopeDigest`),
 * or the full reviewed tree when it does not. Due rows, live rows and
 * settlements all compare this one identity.
 */
async function currentWholeScopeDigest(workspace, step, change, timeoutMs) {
    const specDigest = await workerSpecDigest(workspace, change);
    if (specDigest === undefined)
        return undefined;
    const bindsWorktree = step.evidence?.kind === 'record' && step.evidence.digest === 'current-worktree';
    if (!bindsWorktree)
        return specDigest;
    const changeDir = join(workspace, 'openspec', 'changes', change);
    const signal = AbortSignal.timeout(timeoutMs);
    const plan = await readTasksPlan(workspace, change).catch(() => undefined);
    const owned = plan === undefined ? [] : reviewOwnedPaths(plan, {});
    const tree = owned.length === 0
        ? await reviewInputTree(workspace, { dir: changeDir }, defaultGit, signal).catch(() => undefined)
        : await scopedReviewTree(workspace, changeDir, owned, defaultGit, signal).catch(() => undefined);
    return tree === undefined ? undefined : reviewDigest({ scope: 'whole', specDigest, tree });
}
/**
 * The task or section unit settlement resolver. A lane verdict is historical
 * only while the reviewed digest is current: the same live digest a fresh
 * attempt would record proves the unit unchanged, so a settled FINDINGS or
 * terminal ERROR starts no new round. A changed digest makes the unit due again.
 * An absent or unreadable record costs no git work.
 */
function taskUnitSettlementOf(workspace, definition, step) {
    // One plan/spec read per change per close: every unit of a change shares them.
    const inputsByChange = new Map();
    const currentInputsOf = (change) => {
        const cached = inputsByChange.get(change);
        if (cached !== undefined)
            return cached;
        const pending = (async () => {
            const specDigest = await workerSpecDigest(workspace, change).catch(() => undefined);
            if (specDigest === undefined)
                return undefined;
            const plan = await readTasksPlan(workspace, change).catch(() => undefined);
            if (plan === undefined)
                return undefined;
            return { plan, specDigest };
        })();
        inputsByChange.set(change, pending);
        return pending;
    };
    return async (change, unit) => {
        if (!CHANGE_NAME.test(change))
            return undefined;
        // An oversized section dispatches per task and has no shared identity: each
        // task is its own unit and resolves its own record, so the section itself
        // never settles as a whole (one task's verdict must not hide its siblings).
        if (unit.section !== undefined && sectionUnitIdentity(change, unit) === undefined) {
            return undefined;
        }
        const recordId = unit.section === undefined ? unit.missing[0]?.id : sectionRecordId(unit.section.key);
        if (recordId === undefined)
            return undefined;
        const settled = await readSettledReviewRound({
            workspace,
            definition,
            step,
            change,
            recordId,
            ...(unit.section === undefined ? {} : { covered: unit.covered.map((task) => task.id) }),
        });
        if (settled === undefined || settled.verdict === 'PASS')
            return undefined;
        const inputs = await currentInputsOf(change);
        if (inputs === undefined)
            return undefined;
        let section;
        try {
            const sectionKey = unit.section?.key;
            section =
                sectionKey === undefined
                    ? undefined
                    : resolveSectionReview(inputs.plan, {
                        key: sectionKey,
                        taskIds: unit.covered.map((task) => task.id),
                        recordId: sectionRecordId(sectionKey),
                    }, change, false);
        }
        catch {
            return undefined;
        }
        const recordScope = typeof settled.record.scopeDigest === 'string' ? settled.record.scopeDigest : undefined;
        if (recordScope !== undefined) {
            const owned = reviewOwnedPaths(inputs.plan, unit.section === undefined
                ? { taskId: unit.missing[0]?.id }
                : { sectionKey: unit.section.key });
            const scopeTree = await scopedReviewTree(workspace, join(workspace, 'openspec', 'changes', change), owned, defaultGit, AbortSignal.timeout(30_000));
            const scopeDigest = scopeTree === undefined
                ? undefined
                : preparedReviewDigest({
                    specDigest: inputs.specDigest,
                    tree: scopeTree,
                    artifactDigest: inputs.specDigest,
                    ...(section === undefined ? {} : { section }),
                }, step);
            if (scopeDigest !== recordScope)
                return undefined;
        }
        else {
            const signal = AbortSignal.timeout(30_000);
            const tree = await reviewInputTree(workspace, { dir: join(workspace, 'openspec', 'changes', change) }, defaultGit, signal).catch(() => undefined);
            const live = await workerWorktreeDigest(workspace, signal).catch(() => undefined);
            const digests = reviewUnitDigests({
                step,
                ...(section === undefined ? {} : { section }),
                specDigest: inputs.specDigest,
                ...(tree === undefined ? {} : { tree }),
                ...(live === undefined ? {} : { live }),
            });
            if (!digests.includes(settled.digest))
                return undefined;
        }
        const classes = concentratedFindingClasses(settled.record.findings);
        return {
            verdict: settled.verdict,
            digest: settled.digest,
            recordPath: settled.recordPath,
            ...(settled.record.failureClass === undefined
                ? {}
                : { failureClass: settled.record.failureClass }),
            ...(classes.classes.length === 0 ? {} : { classes }),
        };
    };
}
/**
 * The owned review obligation of one review run at the turn close: every due
 * unit with the live review covering it, and a ready start steer for a unit
 * that has none. A whole-scope review is its own unit.
 */
async function reviewCloseStatus(workspace, change, definition, step, run, openRuns, liveReview, liveDigest, liveScopeDigest, expectedDigest, dispatchFailure, siblingLiveRunId, siblingLiveDigest, siblingScopeDigest, timeoutMs = DEFAULT_REVIEW_TIMEOUT_MS) {
    // The review gate applies once the pipeline reached its review step. An
    // earlier open step keeps the ordinary steering path (still uncapped).
    const index = definition.steps.indexOf(step);
    if (index > 0) {
        for (const earlier of definition.steps.slice(0, index)) {
            const state = run.steps.find((entry) => entry.id === earlier.id)?.state;
            if (state !== 'done' && state !== 'cancelled')
                return undefined;
        }
    }
    if (step.review?.scope !== 'task') {
        const stepRun = run.steps.find((entry) => entry.id === step.id);
        const state = stepRun?.state;
        const reason = stepRun?.reason;
        // A live successor of the same whole-scope unit is coverage even when this
        // sibling's own attempt settled on an ERROR or failed: the close waits on
        // the shared retry instead of refusing the scope again.
        const successorLive = () => siblingLiveRunId === undefined
            ? { uncovered: [], live: [] }
            : { uncovered: [], live: [siblingLiveRunId] };
        // An ERROR attempt settles its step (the declared PASS|ERROR contract), but
        // only a PASS record may allow the close: an ERROR that settled here is a
        // failed review of the whole scope, so the next close starts a new round.
        if (state === 'done' && stepRun?.evidence !== undefined) {
            const evidence = stepRun.evidence;
            let verdict;
            if (evidence.kind === 'record' && evidence.path !== undefined) {
                try {
                    const record = JSON.parse(await readFile(join(workspace, evidence.path), 'utf8'));
                    verdict = typeof record.verdict === 'string' ? record.verdict : undefined;
                }
                catch {
                    verdict = undefined;
                }
            }
            if (verdict !== undefined && verdict !== 'PASS') {
                if (siblingLiveRunId !== undefined)
                    return successorLive();
                // A settled round surfaces with its verdict, digest, record, and the two
                // remedies instead of promising a restart the settlement will not start.
                // A current PASS at the unit's path settles it even when this run's
                // recorded evidence named another record.
                const settled = await settledWholeScopeOf(workspace, definition, step, change, timeoutMs);
                if (settled?.verdict === 'PASS')
                    return undefined;
                return {
                    uncovered: [
                        settled === undefined
                            ? `the ${definition.id} review step "${step.id}" last settled on a ${verdict} record; only a PASS ends the review, so the next close starts a new round`
                            : settledWholeScopeText(definition, change, settled),
                    ],
                    live: [],
                    ...(dispatchFailure === undefined ? {} : { failure: dispatchFailure }),
                };
            }
        }
        if (state === 'blocked') {
            // A whole-scope FINDINGS settles the step blocked; its own verdict keeps
            // the close refused with the record and the explicit fresh-round remedy.
            const settled = await settledWholeScopeOf(workspace, definition, step, change, timeoutMs);
            if (settled !== undefined && settled.verdict !== 'PASS') {
                if (siblingLiveRunId !== undefined)
                    return successorLive();
                return {
                    uncovered: [settledWholeScopeText(definition, change, settled)],
                    live: [],
                    ...(dispatchFailure === undefined ? {} : { failure: dispatchFailure }),
                };
            }
        }
        if (state === 'failed') {
            if (siblingLiveRunId !== undefined)
                return successorLive();
            const settled = await settledWholeScopeOf(workspace, definition, step, change, timeoutMs);
            if (settled !== undefined && settled.verdict !== 'PASS') {
                return {
                    uncovered: [settledWholeScopeText(definition, change, settled)],
                    live: [],
                    ...(dispatchFailure === undefined ? {} : { failure: dispatchFailure }),
                };
            }
            return {
                uncovered: [
                    `the ${definition.id} review step "${step.id}" failed${reason === undefined ? '' : `: ${reason.slice(0, 200)}`}; the next close starts the next round`,
                ],
                live: [],
                // A lane start that failed earlier in this close is named here too: the
                // whole-scope refusal must not hide the dispatch diagnostic.
                ...(dispatchFailure === undefined ? {} : { failure: dispatchFailure }),
            };
        }
        // Only a live review makes the waiting close; a settled step is handled by
        // the ordinary path and a never-started one is not a live review. A
        // successor run the trigger started for the same whole-scope unit is live
        // coverage too: this run waits on that shared review instead of steering.
        if (state === 'done' || state === 'cancelled')
            return undefined;
        // A whole-scope live review covers the unit only at its bound digest: the
        // run's ordinary digest or its scoped worktree digest must match the
        // current one. An older-digest run falls through to the explicit-start
        // remedy; a run without either digest keeps the liveness fallback.
        if (liveReview &&
            (expectedDigest === undefined ||
                (liveDigest === undefined && liveScopeDigest === undefined) ||
                liveDigest === expectedDigest ||
                liveScopeDigest === expectedDigest)) {
            return { uncovered: [], live: [run.id] };
        }
        if (siblingLiveRunId !== undefined) {
            // A sibling run covers the unit only at its bound digest, the same rule the
            // unit's own run follows.
            const siblingCovers = expectedDigest === undefined ||
                (siblingLiveDigest === undefined && siblingScopeDigest === undefined) ||
                siblingLiveDigest === expectedDigest ||
                siblingScopeDigest === expectedDigest;
            if (siblingCovers)
                return { uncovered: [], live: [siblingLiveRunId] };
        }
        // A parked review step with no verdict and no live reviewer is an obligation,
        // not a live review: the close names the explicit start the owner runs.
        if (step.executor === 'review') {
            return {
                uncovered: [
                    `the ${definition.id} review step "${step.id}" has not started; start it with ${reviewStartCommand(change, retryReviewDefinitionId(definition))}`,
                ],
                live: [],
                ...(dispatchFailure === undefined ? {} : { failure: dispatchFailure }),
            };
        }
        return undefined;
    }
    const settledUnitOf = taskUnitSettlementOf(workspace, definition, step);
    const units = await reviewUnits(workspace, change, settledUnitOf);
    if (units === undefined)
        return undefined;
    const rule = reviewerBinding(workspace)?.taskRule;
    const live = [];
    const uncovered = [];
    for (const unit of units) {
        // A section whose advertised command would exceed the explicit-start bound
        // expands into per-task units, each carrying its own settlement, so the
        // refusal never prints a selector the explicit start rejects.
        const expanded = unit.section !== undefined &&
            (sectionUnitIdentity(change, unit) === undefined || !sectionCommandFits(change, unit))
            ? await Promise.all(unit.missing.map(async (task) => {
                const taskUnit = { covered: unit.covered, missing: [task] };
                const settled = await settledUnitOf(change, taskUnit);
                return settled === undefined ? taskUnit : { ...taskUnit, settled };
            }))
            : [unit];
        for (const entryUnit of expanded) {
            const covering = liveUnitRuns(change, entryUnit, openRuns, sectionUnitIdentity(change, entryUnit) !== undefined);
            if (covering.length > 0) {
                for (const entry of covering)
                    if (!live.includes(entry.id))
                        live.push(entry.id);
                continue;
            }
            uncovered.push(reviewUnitText(change, entryUnit, { ...(rule === undefined ? {} : { rule }), openRuns }));
        }
    }
    // A failed attempt leaves the unit due; its class and attempt count stay
    // visible in the refusal instead of being replaced by a fresh start. A due
    // unit whose start failed is named too, even when another run already refuses.
    const failed = run.steps.find((entry) => entry.id === step.id);
    const failure = failed?.state === 'failed' && failed.reason !== undefined
        ? `The last review attempt on run "${run.id}" failed: ${failed.reason.slice(0, 300)}`
        : undefined;
    const causes = [failure, dispatchFailure].filter((text) => text !== undefined);
    return { uncovered, live, ...(causes.length === 0 ? {} : { failure: causes.join(' ') }) };
}
/** Whether a definition is a review gate; those starts are exempt from `maxRuns`. */
function isReviewDefinition(definition) {
    return definition.settings.gate === 'review';
}
/** Read one change's tasks.md; a review cannot resolve its tasks without it. */
async function readTasksPlan(workspace, change) {
    try {
        return await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
    }
    catch {
        throw new Error(`the change "${change}" has no readable tasks.md; fix openspec/changes/${change}/tasks.md and retry`);
    }
}
/**
 * Resolve a section run against one tasks.md copy: the submitted covered ids
 * must still be checked tasks of the same section, so a changed set needs a
 * fresh review instead of a silently widened one. Exported for tests that build
 * a settled section record at the current digest.
 */
export function resolveSectionReview(markdown, run, change, frozen) {
    const coverage = sectionCoverage(markdown, run.key, run.taskIds);
    if ('error' in coverage) {
        throw new InputMutationError(`section "${run.key}" in change "${change}" ${frozen ? 'changed while the review snapshot was prepared' : 'changed before the review'}: ${coverage.error}; re-run the review`);
    }
    return sectionReviewOf(coverage.section, coverage.covered, run.recordId);
}
function notifyObserver(notify) {
    if (notify === undefined)
        return;
    try {
        notify();
    }
    catch {
        // Observation is read-only instrumentation: never change host behavior.
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** A workspace-keyed in-memory map that folds drive case and slash spelling. */
class WorkspaceKeyedMap {
    entries = new Map();
    get(workspace) {
        return this.entries.get(workspaceStoreKey(workspace));
    }
    set(workspace, value) {
        this.entries.set(workspaceStoreKey(workspace), value);
        return this;
    }
    delete(workspace) {
        return this.entries.delete(workspaceStoreKey(workspace));
    }
    [Symbol.iterator]() {
        return this.entries.entries();
    }
    values() {
        return this.entries.values();
    }
}
/**
 * Reject a raw value the resolved schema would silently normalize or accept
 * while `apply` rejects it: an explicit null defaulted away, a non-finite
 * number, or a null root configuration. Omitted values still take their
 * defaults.
 */
function configIssue(node, raw, path = []) {
    if (raw === null && path.length === 0) {
        return { message: 'workflows config must not be null', path: [] };
    }
    if (!isRecord(raw))
        return undefined;
    for (const [key, ref] of Object.entries(node.dict ?? {})) {
        if (!Object.hasOwn(raw, key))
            continue;
        const child = ref;
        const childPath = [...path, key];
        const value = raw[key];
        if (value === null && child.meta !== undefined && Object.hasOwn(child.meta, 'default')) {
            return { message: `workflows ${childPath.join('.')} must not be null`, path: childPath };
        }
        if (typeof value === 'number' && !Number.isFinite(value) && child.type === 'number') {
            return {
                message: `workflows ${childPath.join('.')} must be a finite number`,
                path: childPath,
            };
        }
        const issue = configIssue(child, value, childPath);
        if (issue !== undefined)
            return issue;
    }
    return undefined;
}
/** Reject an invalid continuousExecution block with its full field name. */
function continuousExecutionIssue(raw) {
    if (!isRecord(raw) || !Object.hasOwn(raw, 'continuousExecution'))
        return undefined;
    const resolved = resolveContinuousExecutionSettings(raw.continuousExecution);
    return resolved.ok ? undefined : { message: resolved.issue.message, field: resolved.issue.field };
}
/** A schema integer bounded by the range the consumer enforces. */
function boundedInteger(bounds) {
    return z.number().min(bounds[0]).max(bounds[1]).step(1);
}
/** Whether a start may run a reviewer: explicit always, automatic only when enabled. */
export function reviewAutostartAllows(explicit, autostart) {
    return explicit || autostart !== false;
}
/**
 * Whether an automatic start may activate this step: only a review step needs
 * autostart. A workflow that collects evidence first still starts with autostart
 * off, and the review guard applies when it reaches its review step.
 */
export function reviewAdmissionAllows(activated, explicit, autostart) {
    return activated?.executor !== 'review' || reviewAutostartAllows(explicit, autostart);
}
const configSchema = z.object({
    allowIntent: z.boolean().default(false),
    maxRuns: z.natural().default(DEFAULT_MAX_RUNS),
    zeroLatencyPreparedHandlers: z.boolean().default(true),
    checkpointApplicability: z.any(),
    verify: z.any(),
    reviewers: z.any(),
    reviewAutostart: z.boolean().default(true),
    reviewDisplay: z.union([z.const('quiet'), z.const('parent')]).default('parent'),
    reviewQueue: z.object({
        enabled: z.boolean().default(DEFAULT_REVIEW_QUEUE.enabled),
        concurrency: z.any(),
        maxQueued: z.any(),
        maxAttempts: boundedInteger(REVIEW_QUEUE_LIMITS.maxAttempts)
            .default(DEFAULT_REVIEW_QUEUE.maxAttempts)
            .volatile(),
        baseDelayMs: boundedInteger(REVIEW_QUEUE_LIMITS.baseDelayMs)
            .default(DEFAULT_REVIEW_QUEUE.baseDelayMs)
            .volatile(),
        maxDelayMs: boundedInteger(REVIEW_QUEUE_LIMITS.maxDelayMs)
            .default(DEFAULT_REVIEW_QUEUE.maxDelayMs)
            .volatile(),
        waitTimeoutMs: z.any(),
    }),
    timeouts: z.object({
        review: boundedInteger(REVIEW_TIMEOUT_LIMITS).default(DEFAULT_REVIEW_TIMEOUT_MS).volatile(),
    }),
    continuousExecution: z.object({
        enabled: z.boolean().default(CONTINUOUS_EXECUTION_DEFAULTS.enabled),
        maxWriteLanes: z.number().min(1).step(1).default(CONTINUOUS_EXECUTION_DEFAULTS.maxWriteLanes),
        assessmentIntervalSeconds: boundedInteger([
            ASSESSMENT_INTERVAL_LIMITS.min,
            ASSESSMENT_INTERVAL_LIMITS.max,
        ]).default(CONTINUOUS_EXECUTION_DEFAULTS.assessmentIntervalSeconds),
    }),
});
/**
 * Cordis's schema hook. The review budget and timeout are volatile, so an
 * admission, retry, or attempt re-reads them through `resolveReviewQueue` /
 * `resolveReviewTimeoutSource` without a remount. The structural fields stay
 * ordinary: the mirror, verify commands, and reviewers cannot change behavior
 * of an already-running engine this way. `apply` still validates every value
 * fail-loud at load. The wrapper refuses an explicit null that a schema default
 * would otherwise turn into the default value.
 */
export const Config = new Proxy(configSchema, {
    apply(target, thisArg, args) {
        const issue = configIssue(configSchema, args[0]);
        if (issue !== undefined)
            throw new Error(issue.message);
        const continuous = continuousExecutionIssue(args[0]);
        if (continuous !== undefined)
            throw new Error(continuous.message);
        return Reflect.apply(target, thisArg, args);
    },
    get(target, key, receiver) {
        if (key === '~standard') {
            return {
                version: 1,
                vendor: 'schemastery',
                validate(value) {
                    const issue = configIssue(configSchema, value);
                    if (issue !== undefined)
                        return { issues: [issue] };
                    const continuous = continuousExecutionIssue(value);
                    if (continuous !== undefined) {
                        return {
                            issues: [{ message: continuous.message, path: continuous.field.split('.') }],
                        };
                    }
                    return configSchema['~standard'].validate(value);
                },
            };
        }
        return Reflect.get(target, key, receiver);
    },
});
export function apply(ctx, config = {}, observers) {
    if (config.allowIntent !== undefined && typeof config.allowIntent !== 'boolean') {
        throw new Error('workflows allowIntent must be a boolean');
    }
    if (config.maxRuns !== undefined && (!Number.isInteger(config.maxRuns) || config.maxRuns < 1)) {
        throw new Error('workflows maxRuns must be a positive integer');
    }
    if (config.reviewAutostart !== undefined && typeof config.reviewAutostart !== 'boolean') {
        throw new Error('workflows reviewAutostart must be a boolean');
    }
    if (config.zeroLatencyPreparedHandlers !== undefined &&
        typeof config.zeroLatencyPreparedHandlers !== 'boolean') {
        throw new Error('workflows zeroLatencyPreparedHandlers must be a boolean');
    }
    const resolvedContinuousExecution = resolveContinuousExecutionSettings(config.continuousExecution);
    if (!resolvedContinuousExecution.ok)
        throw new Error(resolvedContinuousExecution.issue.message);
    const continuousExecutionConfig = resolvedContinuousExecution.config;
    const engineAllowIntent = config.allowIntent === true;
    const maxRuns = config.maxRuns ?? DEFAULT_MAX_RUNS;
    const checkpointApplicability = resolveCheckpointApplicability(config.checkpointApplicability);
    const verifySettings = resolveVerifySettings(config.verify);
    // The review settings are validated before any listener registers: a bad
    // range or an option a registered provider cannot honor fails the load.
    const providerOptionsSupport = (provider) => {
        try {
            const runtime = ctx.get?.('subagents');
            const entry = runtime?.getProvider?.(provider);
            return entry === undefined ? undefined : entry.capabilities?.agentOptions === true;
        }
        catch {
            return undefined;
        }
    };
    const reviewers = resolveReviewers(config.reviewers, providerOptionsSupport);
    // Live: every review attempt and settlement read re-reads the reference.
    const reviewTimeoutMs = resolveReviewTimeoutSource(config.timeouts);
    // A bad display value fails the load before any listener registers.
    const requestedReviewDisplay = resolveReviewDisplay(config.reviewDisplay);
    // Resolve the queue now so an invalid range fails the load; admission is
    // wired after the guarded run writer exists. The retired concurrency,
    // maxQueued, and waitTimeoutMs values are accepted and ignored.
    const reviewQueue = resolveReviewQueue(config.reviewQueue);
    // A malformed shipped trigger or definition refuses the plugin load, naming
    // the field. The registry then holds one merged installed catalog.
    definitionsRegistry.seedShipped();
    const services = hostServices(ctx);
    if (services === undefined) {
        console.error('workflows: required Host services are unavailable; the recorder is inert');
        return;
    }
    const handlerLatency = new HandlerLatencyRecorder();
    const handlerSpanObserver = observers?.handlerSpan;
    if (handlerSpanObserver !== undefined) {
        handlerLatency.subscribe((span) => handlerSpanObserver({ ...span }));
    }
    const heavyTasks = new HostHeavyTasks(observers?.workerEntry === undefined ? {} : { workerEntry: observers.workerEntry });
    // Inline-only builds (source tests without the compiled worker entry, or an
    // install without lib/runtime/worker-entry.js) have no worker to degrade.
    // The adapter owns the resolved entry path (sibling of the compiled runtime).
    const workerEntryConfigured = heavyTasks.workerEntryAvailable();
    /**
     * Structured fail-closed refusal for protected actions while a configured
     * heavy worker is degraded. Ordinary commands never consult this guard.
     */
    const protectedWorkerRefusal = (operation) => {
        if (!workerEntryConfigured)
            return undefined;
        if (heavyTasks.health() !== 'degraded')
            return undefined;
        return `the ${operation} is refused: WORKER_DEGRADED — the workflows worker is degraded; retry the ${operation} after recovery`;
    };
    const workerWorktreeDigest = (workspace, signal) => workerWorktreeDigestFor(heavyTasks, workspace, signal);
    const workerReviewSignature = (workspace, kind, changeDir, signal) => workerReviewSignatureFor(heavyTasks, workspace, kind, changeDir, signal);
    const workerSpecDigest = (workspace, change) => workerSpecDigestFor(heavyTasks, workspace, change);
    const workerVerifyEvidence = (evidence, context, item) => workerVerifyEvidenceFor(heavyTasks, evidence, context, item);
    const mutationQueue = new WorkflowMutationQueue();
    const mutationIdentities = new Map();
    const pendingMutationsBySession = new Map();
    const mutationTargets = new Map();
    const mutationCancelRequests = new Set();
    const mutationRunRequests = new Map();
    const mutationRequestRuns = new Map();
    const mutationKeyOf = (scope, requestId) => JSON.stringify([scope.workspace, scope.session, requestId]);
    const forgetPendingMutation = (key) => {
        const identity = mutationIdentities.get(key);
        if (identity !== undefined) {
            const session = identity.scope.session;
            const pending = pendingMutationsBySession.get(session);
            pending?.delete(key);
            if (pending !== undefined && pending.size === 0)
                pendingMutationsBySession.delete(session);
        }
        mutationTargets.delete(key);
        mutationCancelRequests.delete(key);
    };
    const unlinkMutationRun = (key) => {
        const previous = mutationRequestRuns.get(key);
        if (previous === undefined)
            return;
        const stale = mutationRunRequests.get(previous);
        stale?.delete(key);
        if (stale?.size === 0)
            mutationRunRequests.delete(previous);
        mutationRequestRuns.delete(key);
    };
    const forgetMutation = (key) => {
        forgetPendingMutation(key);
        unlinkMutationRun(key);
        mutationIdentities.delete(key);
    };
    /**
     * Bind a request to its run when the run is first durable, before the
     * accepted receipt is published: a later run cancellation or terminal write
     * then reaches the still-submitted request.
     */
    const linkMutationRun = (scope, requestId, runId) => {
        const key = mutationKeyOf(scope, requestId);
        const identity = mutationIdentities.get(key);
        if (identity === undefined || mutationCancelRequests.has(key))
            return;
        const current = mutationQueue.receipt(identity.scope, identity.requestId);
        if (current === undefined || current.status === 'cancelled' || current.status === 'failed') {
            return;
        }
        if (current.status === 'submitted')
            mutationTargets.set(key, runId);
        const previous = mutationRequestRuns.get(key);
        if (previous !== undefined && previous !== runId) {
            const stale = mutationRunRequests.get(previous);
            stale?.delete(key);
            if (stale?.size === 0)
                mutationRunRequests.delete(previous);
        }
        const requests = mutationRunRequests.get(runId) ?? new Set();
        requests.add(key);
        mutationRunRequests.set(runId, requests);
        mutationRequestRuns.set(key, runId);
    };
    mutationQueue.subscribe((receipt, scope) => {
        if (receipt.status === 'submitted')
            return;
        const key = mutationKeyOf(scope, receipt.requestId);
        if (receipt.status !== 'accepted' || receipt.runId === undefined) {
            forgetMutation(key);
            return;
        }
        forgetPendingMutation(key);
        if (receipt.phase === 'completed' ||
            receipt.phase === 'failed' ||
            receipt.phase === 'cancelled' ||
            receipt.phase === 'interrupted') {
            forgetMutation(key);
            return;
        }
        const previous = mutationRequestRuns.get(key);
        if (previous !== undefined && previous !== receipt.runId) {
            const stale = mutationRunRequests.get(previous);
            stale?.delete(key);
            if (stale?.size === 0)
                mutationRunRequests.delete(previous);
        }
        const requests = mutationRunRequests.get(receipt.runId) ?? new Set();
        requests.add(key);
        mutationRunRequests.set(receipt.runId, requests);
        mutationRequestRuns.set(key, receipt.runId);
    });
    const progressRunMutation = (runId, phase, reason) => {
        const requests = mutationRunRequests.get(runId);
        if (requests === undefined)
            return;
        const terminal = phase === 'completed' ||
            phase === 'failed' ||
            phase === 'cancelled' ||
            phase === 'interrupted';
        for (const key of [...requests]) {
            const identity = mutationIdentities.get(key);
            if (identity === undefined) {
                requests.delete(key);
                continue;
            }
            mutationQueue.progress(identity.scope, identity.requestId, phase, reason);
            if (!terminal)
                continue;
            requests.delete(key);
            if (mutationRequestRuns.get(key) === runId)
                mutationRequestRuns.delete(key);
            const current = mutationQueue.receipt(identity.scope, identity.requestId);
            if (current === undefined || current.status !== 'submitted')
                mutationIdentities.delete(key);
        }
        if (requests.size === 0)
            mutationRunRequests.delete(runId);
    };
    const cancelSessionMutations = (sessionId, reason) => {
        const pending = pendingMutationsBySession.get(sessionId);
        if (pending === undefined)
            return;
        for (const key of [...pending]) {
            const identity = mutationIdentities.get(key);
            if (identity === undefined)
                continue;
            mutationQueue.cancelRequest(identity.scope, identity.requestId, reason);
        }
    };
    const cancelRunMutations = (runId, reason) => {
        for (const [key, target] of [...mutationTargets]) {
            if (target !== runId || mutationCancelRequests.has(key))
                continue;
            const identity = mutationIdentities.get(key);
            if (identity === undefined)
                continue;
            mutationQueue.cancelRequest(identity.scope, identity.requestId, reason);
        }
    };
    const enqueueWorkflowsMutation = (mutation) => {
        const result = mutationQueue.enqueue(mutation);
        if (!result.ok || result.receipt.status !== 'submitted')
            return result;
        const scope = {
            workspace: mutation.scope.workspace,
            session: mutation.scope.session,
        };
        const requestId = result.receipt.requestId;
        const key = mutationKeyOf(scope, requestId);
        if (result.joined && mutationIdentities.has(key))
            return result;
        if (!result.joined) {
            // A fresh entry may reuse an id whose earlier terminal receipt was evicted.
            forgetPendingMutation(key);
            unlinkMutationRun(key);
        }
        mutationIdentities.set(key, { scope, requestId });
        const pending = pendingMutationsBySession.get(scope.session) ?? new Set();
        pending.add(key);
        pendingMutationsBySession.set(scope.session, pending);
        if (mutation.operation === 'start')
            return result;
        try {
            // The tool fingerprint is [operation, definitionId, runId, change, task, section].
            const fingerprint = JSON.parse(mutation.fingerprint);
            if (Array.isArray(fingerprint) && typeof fingerprint[2] === 'string') {
                mutationTargets.set(key, fingerprint[2]);
                if (mutation.operation === 'cancel')
                    mutationCancelRequests.add(key);
            }
        }
        catch {
            // A malformed fingerprint is refused by admission; no target to cancel.
        }
        return result;
    };
    try {
        const receiptsService = {
            receipt: (scope, requestId) => mutationQueue.receipt(scope, requestId),
            list: (scope) => mutationQueue.list(scope),
            subscribe: (listener) => mutationQueue.subscribe(listener),
        };
        ctx.provide('workflowsMutationReceipts', receiptsService);
    }
    catch (error) {
        console.error(`workflows: the mutation receipt service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    ctx.effect(() => () => {
        for (const sessionId of [...pendingMutationsBySession.keys()]) {
            cancelSessionMutations(sessionId, 'the workflows host was disposed');
        }
        mutationQueue.stop('the workflows host was disposed');
    });
    const handlerEvents = {
        'agent/pre-step': { handler: 'agent/pre-step', next: true },
        'tools/pre-execute': { handler: 'tools/pre-execute', next: true },
        'tools/execute': { handler: 'tools/execute', next: true },
        'tools/result': { handler: 'tools/result', next: false },
        'agent/turn-stopping': { handler: 'agent/turn-stopping', next: false },
        'agent/created': { handler: 'agent/created', next: false },
        'agent/disposed': { handler: 'agent/disposed', next: false },
        'subagent/start': { handler: 'subagent/start', next: false },
        'subagent/end': { handler: 'subagent/end', next: false },
    };
    const measuredOnFor = (target) => {
        return ((name, listener) => {
            const event = handlerEvents[name];
            const wrapped = event === undefined
                ? listener
                : event.next
                    ? (...args) => {
                        const next = args[args.length - 1];
                        return handlerLatency.measureWithNext(event.handler, next, (tracked) => {
                            const forwarded = [...args];
                            forwarded[forwarded.length - 1] = tracked;
                            return listener(...forwarded);
                        });
                    }
                    : (...args) => handlerLatency.measure(event.handler, () => listener(...args));
            return Reflect.apply(target.on, target, [name, wrapped]);
        });
    };
    const measuredOn = measuredOnFor(ctx);
    const executionScopeResolver = {
        activeChanges: async (workspace) => [...(await activeChangeNames(workspace))].sort(),
        readChange: async (workspace, change) => {
            try {
                const markdown = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
                const tasks = numberedTasks(markdown).map((task) => ({ id: task.id, text: task.text }));
                const owned = reviewOwnedPaths(markdown);
                return {
                    tasks,
                    paths: owned.length > 0 ? [...owned] : [`openspec/changes/${change}/`],
                };
            }
            catch {
                return undefined;
            }
        },
    };
    const executionMetrics = new ExecutionMetrics();
    const flashReviewer = reviewers.flash;
    const executionAssessmentRoute = flashReviewer === undefined
        ? { available: false, reason: 'the reviewers.flash assessment route is not configured' }
        : {
            provider: flashReviewer.provider,
            ...(flashReviewer.model === undefined ? {} : { model: flashReviewer.model }),
            ...(flashReviewer.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: flashReviewer.reasoningEffort }),
            available: true,
        };
    const executionRuntimeAdapter = {
        runtime: () => optionalService('subagents'),
        agent: (sessionId) => ctx.get('agents')?.get(sessionId),
    };
    let leadContinuationAllowed;
    const executionService = createContinuousExecutionManager({
        config: continuousExecutionConfig,
        resolver: executionScopeResolver,
        auth: () => HostAuth.load().catch(() => undefined),
        runtime: executionRuntimeAdapter,
        metrics: executionMetrics,
        assessmentRoute: executionAssessmentRoute,
        continuationAllowed: (workspace, rootSessionId) => leadContinuationAllowed === undefined
            ? true
            : leadContinuationAllowed(workspace, rootSessionId),
    });
    try {
        ctx.provide('workflowsExecution', executionService);
    }
    catch (error) {
        console.error(`workflows: the execution service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    ctx.effect(() => () => {
        void executionService.dispose();
    });
    // Feature plugins contribute their read-only definitions through this host
    // service; no package scan and no profile path list is consulted.
    try {
        const definitionsService = {
            register: (contribution) => definitionsRegistry.register(contribution),
        };
        ctx.provide('workflowsDefinitions', definitionsService);
    }
    catch (error) {
        console.error(`workflows: the definitions registry service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    // A user-clicked archive is authorized by the click itself: the service writes
    // the host-signed receipt for the click and repeats the archive gate checks.
    // The feature plugin reads it at request time, so providing it here covers a
    // host that loads the engine after the OpenSpec plugin.
    try {
        const archiveGateService = {
            authorizeAndCheck: async (workspace, change) => {
                const workerRefusal = protectedWorkerRefusal('archive');
                if (workerRefusal !== undefined) {
                    return { ok: false, reason: workerRefusal };
                }
                const outcome = await protectedActions.runProtected({
                    workspace,
                    operation: 'archive',
                    session: 'archive-click',
                    turn: '0',
                    callId: `archive-click:${change}`,
                    operationFingerprint: `archive-click:${workspaceStoreKey(workspace)}:${change}`,
                    // The user click is the final authorization and never needs the
                    // trigger catalog; an empty definitions state is authoritative here.
                    definitions: { state: 'empty', revision: 'archive-click' },
                    gate: () => ({ allow: true }),
                    run: async () => await authorizeArchiveFromClick(workspace, change),
                });
                if (!outcome.ok) {
                    return { ok: false, reason: `${outcome.status} ${outcome.code}: ${outcome.reason}` };
                }
                return outcome.value;
            },
        };
        ctx.provide('workflowsArchiveGate', archiveGateService);
    }
    catch (error) {
        console.error(`workflows: the archive gate service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    // The OpenSpec change card reads these static facts at request time, and the
    // card and session rows poll the live half from the review scheduler below.
    try {
        const reviewStatusService = {
            // The card's settled integration unit is gated by the same installed,
            // owned definition the agent archive gate enforces.
            summaries: async (workspace, changes) => reviewStatusSummaries(workspace, changes, {
                integration: integrationReviewEvidence(await definitionsFor(workspace), legacySignalState()),
                runGit: defaultGit,
            }),
            live: async (workspace) => (await liveReviewsIn(workspace)).live,
            // The automation monitor reads the same integration obligation the agent
            // archive path enforces; a refusal means the current PASS is missing.
            integrationPass: async (workspace, change) => (await integrationArchiveRefusal(workspace, change, await definitionsFor(workspace))) ===
                undefined,
            integrationStatus: async (workspace, change) => {
                const readiness = await integrationReadinessOf(workspace, change);
                const merge = await readMergeState(workspace, change).catch(() => undefined);
                const conversion = mergeStateStatusOf(merge);
                const state = conversion.state;
                const conflictAt = conversion.conflictAt;
                const mergeDetail = conversion.detail;
                const mergeRemedy = conversion.remedy;
                const effectiveReadiness = mergeDetail === undefined
                    ? readiness
                    : {
                        ...readiness,
                        ready: false,
                        detail: readiness.detail === '' ? mergeDetail : `${readiness.detail}; ${mergeDetail}`,
                        remedy: readiness.remedy === ''
                            ? (mergeRemedy ?? 'repair the workspace merge state and retry')
                            : readiness.remedy,
                    };
                return {
                    readiness: effectiveReadiness,
                    state,
                    ...(conflictAt === undefined ? {} : { conflictAt }),
                };
            },
            // The automation lane wait reads the settled verdicts of the lane's own
            // worktree: a unit that never settled reports no verdict, never a pass.
            sectionVerdicts: async (workspace, change, sections) => {
                const definitions = await definitionsFor(workspace);
                return reviewStatusSectionVerdicts(workspace, change, sections, mergeSettledReviews(settledReviewsByWorkspace.get(workspace) ?? [], await durableReviewsFor(workspace, definitions)));
            },
            assignmentStatus: async (workspace, request) => reviewStatusAssignmentStatus(workspace, request, {
                runGit: defaultGit,
                definitions: await definitionsFor(request.worktree ?? workspace),
                authenticatedRun: authenticatedRunLookup,
            }),
        };
        ctx.provide('workflowsReviewStatus', reviewStatusService);
    }
    catch (error) {
        console.error(`workflows: the review status service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    let workflowsMergeGateService;
    try {
        const mergeGateService = {
            authorize: async (input) => {
                const workerRefusal = protectedWorkerRefusal('merge');
                if (workerRefusal !== undefined)
                    return { ok: false, reason: workerRefusal };
                const { live, settled } = await reviewFeedFacts(input.workspace);
                const newest = new Map();
                for (const entry of settled) {
                    const key = `${entry.change}\u0000${entry.unit}\u0000${settledTaskUnitKey(entry)}`;
                    const prior = newest.get(key);
                    if (prior === undefined || Date.parse(entry.settledAt) > Date.parse(prior.settledAt)) {
                        newest.set(key, entry);
                    }
                }
                const handoff = await readLaneHandoff(input.workspace, input.change);
                if (!handoff.ok) {
                    return {
                        ok: false,
                        reason: `the managed merge is refused: ${handoff.reason}`,
                    };
                }
                return await authorizeMerge({
                    ...input,
                    lanes: input.lanes ?? handoff.deliveries,
                    live: input.live ?? live,
                    settled: input.settled ?? [...newest.values()],
                    runGit: input.runGit ?? defaultGit,
                });
            },
            baseUpdate: async (input) => {
                const workerRefusal = protectedWorkerRefusal('managed base update');
                if (workerRefusal !== undefined)
                    return { ok: false, reason: workerRefusal };
                return await runManagedBaseUpdate({ ...input, runGit: input.runGit ?? defaultGit });
            },
        };
        workflowsMergeGateService = mergeGateService;
        ctx.provide('workflowsMergeGate', mergeGateService);
    }
    catch (error) {
        console.error(`workflows: the merge gate service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    // The backlog monitor signs the standard adoption receipt for the owner's
    // GitHub review; the implementation job verifies the same receipt without
    // writing and reads the plan digest of a remote commit tree. Both run inside
    // the backlog Host tools, never from a model-supplied review record.
    try {
        const automationReceiptService = createAutomationReceiptService({
            auth: async () => storedAuth ?? (await ensureAuth()),
            runGit: defaultGit,
            now: () => Date.now(),
        });
        ctx.provide('workflowsAutomationReceipt', automationReceiptService);
    }
    catch (error) {
        console.error(`workflows: the automation receipt service could not be provided (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
    }
    /**
     * The clicked-archive path the OpenSpec host route calls. The carrier admits
     * the request and the route resolves the live session's workspace, so a call
     * exists only when a user clicked the button.
     */
    async function authorizeArchiveFromClick(workspace, change) {
        const workerRefusal = protectedWorkerRefusal('archive');
        if (workerRefusal !== undefined)
            return { ok: false, reason: workerRefusal };
        const auth = storedAuth ?? (await ensureAuth());
        if (auth === undefined) {
            return {
                ok: false,
                reason: 'the host key is unavailable, so the archive click could not be authorized',
            };
        }
        return authorizeUserArchive(workspace, change, auth);
    }
    const journal = new Journal();
    /** Latest turn per session, so a tool result belongs to a turn. */
    const turns = new Map();
    // The turn a watcher recovered from the durable journal after a reload. It
    // stays out of the live map so pre-step and adoption still see the turn as
    // unobserved, while tool and command starts get a cancellation binding.
    const recoveredTurns = new Map();
    /** De-duplication identities already evaluated for one session. */
    const seen = new Map();
    /** One health writer per workspace, created on its first event. */
    const healths = new Map();
    let pluginDisposed = false;
    /** Shared dependency-graph review preparation: strict consumers verify inputs; prewarm never authorizes. */
    const hostPreparation = new HostReviewPreparation();
    const prewarmPreparation = new HostReviewPreparation();
    const releaseHostPreparation = registerHostPreparationInvalidator(hostPreparation);
    const releasePrewarmPreparation = registerHostPreparationInvalidator(prewarmPreparation);
    /** The session most recently observed in each workspace. */
    const activeSession = new WorkspaceKeyedMap();
    /**
     * The due review units each workspace's last close/event evaluation reported:
     * a unit with no live or waiting run. The feed serves them only until a
     * settlement or a run covers the unit, and a close replaces its task lanes
     * before re-evaluating them.
     */
    const dueReviewsByWorkspace = new WorkspaceKeyedMap();
    /**
     * One automatic review start per unit per watcher batch: two distinct paths of
     * one debounced scan select the unit once, while a later batch may start it
     * again. Keyed workspace\0definition\0unit; bounded by insertion order.
     */
    /**
     * One automatic review start per unit per watcher batch: two distinct paths of
     * one debounced scan select the unit once, while a later batch may start it
     * again. The claim lives until every queued path of the scan has run.
     */
    const batchClaims = createBatchClaims();
    /**
     * Whole-scope units this turn's trigger evaluation skipped (autostart off).
     * The close steers only from this current evaluation, never from retained
     * panel rows, which may belong to an earlier worktree.
     */
    const skippedWholeScope = new Set();
    const skippedWholeScopeKey = (workspace, session, turn, change, definition) => `${workspace}\u0000${session}\u0000${String(turn)}\u0000${change}\u0000${definition}`;
    /**
     * The due rows a restart must not lose: every mutation persists the workspace's
     * rows, so each obligation (and every observing session's attribution) is
     * served after a restart without re-deriving it from involvement.
     */
    const dueLoaded = new Set();
    const dueRestored = new Set();
    const dueWrites = new Map();
    const dueFile = (workspace) => join(workspace, '.dsh', 'workflows', 'due.json');
    const isDueRow = (value) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value))
            return false;
        const row = value;
        const optionalString = (input) => input === undefined || typeof input === 'string';
        const stringList = (input) => input === undefined ||
            (Array.isArray(input) && input.every((entry) => typeof entry === 'string'));
        const conflictAt = (input) => input === undefined ||
            (typeof input === 'object' &&
                input !== null &&
                !Array.isArray(input) &&
                typeof input.baseHead === 'string' &&
                typeof input.branchHead === 'string');
        return (typeof row.session === 'string' &&
            typeof row.change === 'string' &&
            typeof row.definition === 'string' &&
            (row.unit === 'spec' || row.unit === 'tasks' || row.unit === 'integration') &&
            typeof row.command === 'string' &&
            optionalString(row.label) &&
            optionalString(row.unitKey) &&
            optionalString(row.title) &&
            optionalString(row.digest) &&
            optionalString(row.since) &&
            stringList(row.sessions) &&
            stringList(row.covered) &&
            conflictAt(row.conflictAt));
    };
    const persistDueReviews = (workspace) => {
        const rows = dueReviewsByWorkspace.get(workspace) ?? [];
        const previous = dueWrites.get(workspace) ?? Promise.resolve();
        const next = previous
            .catch(() => undefined)
            .then(async () => {
            const directory = join(workspace, '.dsh', 'workflows');
            await mkdir(directory, { recursive: true }).catch(() => undefined);
            // The cache is workspace state: never follow a linked parent or
            // destination out of the workspace, and replace the file atomically.
            const workspaceReal = await realpath(workspace).catch(() => undefined);
            const directoryReal = await realpath(directory).catch(() => undefined);
            if (workspaceReal === undefined || directoryReal === undefined)
                return;
            if (!isInside(workspaceReal, directoryReal))
                return;
            const target = join(directoryReal, 'due.json');
            if (!isInside(workspaceReal, target))
                return;
            const temporary = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
            // Exclusive creation: an existing link at the name is never followed, and
            // a failed write leaves the previous cache in place.
            const handle = await open(temporary, 'wx').catch(() => undefined);
            if (handle === undefined)
                return;
            try {
                await handle.writeFile(`${JSON.stringify({ v: 1, rows })}\n`, 'utf8');
                await handle.close();
                const renamed = await rename(temporary, target).then(() => true, () => false);
                if (!renamed)
                    await rm(temporary, { force: true }).catch(() => undefined);
            }
            catch {
                await handle.close().catch(() => undefined);
                await rm(temporary, { force: true }).catch(() => undefined);
            }
        });
        dueWrites.set(workspace, next);
    };
    const dueLoads = new Map();
    /** Load the persisted rows once; false means no usable file, so the seed runs. */
    const ensureDueLoaded = (workspace) => {
        const pending = dueLoads.get(workspace);
        if (pending !== undefined)
            return pending;
        const load = (async () => {
            const text = await readFile(dueFile(workspace), 'utf8').catch(() => undefined);
            dueLoaded.add(workspace);
            if (text === undefined)
                return false;
            try {
                const parsed = JSON.parse(text);
                const rows = typeof parsed === 'object' &&
                    parsed !== null &&
                    Array.isArray(parsed.rows)
                    ? parsed.rows.filter(isDueRow)
                    : [];
                if (rows.length > 0) {
                    dueReviewsByWorkspace.set(workspace, [
                        ...rows,
                        ...(dueReviewsByWorkspace.get(workspace) ?? []),
                    ]);
                }
                dueRestored.add(workspace);
                return true;
            }
            catch {
                return false;
            }
        })();
        dueLoads.set(workspace, load);
        return load;
    };
    const recordDueReview = (workspace, entry, persist = true) => {
        // Stamp the observation: a retained verdict older than it is history and
        // must not suppress the row the current evaluation found due.
        const stamped = { ...entry, since: new Date(journal.time()).toISOString() };
        dueReviewsByWorkspace.set(workspace, retainDueReview(dueReviewsByWorkspace.get(workspace) ?? [], stamped));
        if (persist)
            persistDueReviews(workspace);
    };
    /** Every change a session is involved in, for turn-close conditions. */
    const involvedChangesBySession = new Map();
    /**
     * Bind one change to a session's involvement and persist it, so a successful
     * note attributes the change even in a session that wrote nothing else.
     */
    const rememberInvolvement = async (workspace, session, change) => {
        const key = `${workspace}\0${session}`;
        const merged = await mergeInvolvement(workspace, session, [change], [...(involvedChangesBySession.get(key) ?? [])]);
        involvedChangesBySession.set(key, new Set(merged.changes));
        if (merged.unreadable) {
            throw new Error('the session involvement record could not be read; no attribution was written. Retry the call.');
        }
    };
    /**
     * This turn's change-artifact writes, kept per session beyond the bounded
     * tool observation buffer so a long turn cannot lose its changedSpec
     * attribution, and as a set so a second change does not replace a first.
     */
    const specWritesBySession = new Map();
    /** Whether a session is a root agent; the legacy gates exclude children. */
    const rootSessions = new Map();
    /** One change-tree watcher per workspace, started on its first event. */
    const watchers = new Map();
    const watching = new Set();
    /** A per-workspace mutation counter that makes a restored edit detectable. */
    const mutationEpochs = new Map();
    /** Whether a workspace's change source started successfully. */
    const watchHealthy = new Map();
    let listenerCount = 0;
    let scopedFailures = 0;
    let registrationError;
    /** The merged shadow catalog; a contribution can arrive after load. */
    const installedTriggers = () => definitionsRegistry.triggers().map((entry) => entry.trigger);
    /** The count every published health file must use right now. */
    const publishedListenerCount = (workspace) => Math.max(0, listenerCount + (watchHealthy.get(workspace) === true ? 1 : 0) - scopedFailures);
    const healthFor = (workspace) => {
        const existing = healths.get(workspace);
        if (existing !== undefined)
            return existing;
        const health = new WorkflowHealth({
            root: workflowsDirectory(workspace),
            triggerCount: definitionsRegistry.triggers().length,
        });
        health.setListenerCount(publishedListenerCount(workspace));
        if (registrationError !== undefined)
            health.recordError(registrationError);
        void health.start().catch((error) => {
            console.error(`workflows: health could not start (${String(error)})`);
        });
        healths.set(workspace, health);
        return health;
    };
    /** Register one required observer, publishing a failure instead of throwing. */
    const listen = (register) => {
        try {
            register();
            listenerCount += 1;
        }
        catch (error) {
            registrationError ??= error;
        }
    };
    /** The engine gates register without changing the observability listener count. */
    const listenEngine = (register) => {
        try {
            register();
        }
        catch (error) {
            registrationError ??= error;
        }
    };
    /** A scoped per-agent registration failure is visible and lowers the count. */
    const failScopedListener = (error) => {
        scopedFailures += 1;
        registrationError ??= error;
        for (const [workspace, health] of healths) {
            health.recordError(error);
            health.setListenerCount(publishedListenerCount(workspace));
        }
    };
    /** Publish one contained observer failure as the health's last error. */
    const publishListenerError = (workspace, error) => {
        if (workspace === undefined)
            return;
        try {
            healthFor(workspace).recordError(error);
        }
        catch {
            // Health reporting never breaks dispatch.
        }
    };
    /** Approved definitions per workspace, loaded once on first observation. */
    const definitionsByWorkspace = new WorkspaceKeyedMap();
    let storedAuth;
    let authPromise;
    const runInBackground = (workspace, label, work) => {
        void workspace;
        void label;
        return new Promise((resolvePromise, rejectPromise) => {
            const timer = setTimeout(() => {
                void Promise.resolve().then(work).then(resolvePromise, rejectPromise);
            }, 0);
            timer.unref?.();
        });
    };
    const backgroundTask = (workspace, label, work) => {
        if (pluginDisposed)
            return;
        void runInBackground(workspace, label, async () => {
            if (pluginDisposed)
                return;
            try {
                await work();
            }
            catch (error) {
                publishListenerError(workspace, error);
            }
        }).catch(() => undefined);
    };
    const submitRuntimeEvent = (workspace, kind, payload, context = {}) => {
        // The reducer-backed runtime is not wired until its host rule reducer exists;
        // persisting events without one would leave them permanently unapplied.
        void workspace;
        void kind;
        void payload;
        void context;
    };
    /** Monotonic significant external activity; synthetic pending-close steps do not bump it. */
    const externalActivityEpochs = new Map();
    const workspaceExternalActivityEpochs = new Map();
    const PENDING_CLOSE_STEER = 'workflows state is being prepared; retry close';
    const bumpWorkspaceExternalActivity = (workspace) => {
        const workspaceKey = workspaceStoreKey(workspace);
        workspaceExternalActivityEpochs.set(workspaceKey, (workspaceExternalActivityEpochs.get(workspaceKey) ?? 0) + 1);
    };
    const bumpExternalActivity = (workspace, sessionId) => {
        externalActivityEpochs.set(sessionId, (externalActivityEpochs.get(sessionId) ?? 0) + 1);
        bumpWorkspaceExternalActivity(workspace);
    };
    const recordedTurnStopPayloads = new WeakSet();
    const pendingCloseStepEpochs = new Map();
    const closeStepEpochKey = (workspace, sessionId, turn) => `${workspaceStoreKey(workspace)}\u0000${sessionId}\u0000${String(turn)}`;
    const changeLeadProofs = new Map();
    const changeLeadProofPreparing = new Set();
    const prepareChangeLeadProof = (workspace, sessionId, generation, proofKey) => {
        if (!executionService.enabled || pluginDisposed)
            return;
        if (changeLeadProofPreparing.has(proofKey))
            return;
        changeLeadProofPreparing.add(proofKey);
        backgroundTask(workspace, 'change-lead-state', async () => {
            try {
                let proof;
                try {
                    const state = await executionService.snapshotState(workspace);
                    const assignment = Object.values(state.changeLeads ?? {}).find((entry) => entry.state === 'active' && entry.leadSessionId === sessionId);
                    proof =
                        assignment === undefined
                            ? { status: 'unassigned', registryGeneration: state.generation }
                            : { status: 'assigned', assignment, registryGeneration: state.generation };
                }
                catch (error) {
                    proof = {
                        status: 'unavailable',
                        reason: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
                    };
                }
                if (pluginDisposed || sessionGeneration(sessionId) !== generation)
                    return;
                if (changeLeadProofs.size >= 256) {
                    const oldest = changeLeadProofs.keys().next().value;
                    if (oldest !== undefined)
                        changeLeadProofs.delete(oldest);
                }
                changeLeadProofs.set(proofKey, proof);
            }
            finally {
                changeLeadProofPreparing.delete(proofKey);
            }
        });
    };
    /** Load the host key; a failed load is reported and retried on the next call. */
    const ensureAuth = () => {
        if (authPromise !== undefined)
            return authPromise;
        let pending;
        pending = HostAuth.load()
            .then((auth) => {
            storedAuth = auth;
            return auth;
        })
            .catch((error) => {
            console.error(`workflows: the host key could not be loaded (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
            if (authPromise === pending)
                authPromise = undefined;
            return undefined;
        });
        authPromise = pending;
        return pending;
    };
    /** One durable owner-intake queue per canonical workspace, created on first observation. */
    const ownerIntakes = new Map();
    const ownerIntakeKey = (workspace) => workspaceStoreKey(workspace);
    const ownerInputValue = (value) => {
        if (!isRecord(value))
            return undefined;
        const { eventId, sourceKind, rootSessionId, originTurn, workspaceId, repositoryId } = value;
        if (typeof eventId !== 'string' ||
            typeof sourceKind !== 'string' ||
            typeof rootSessionId !== 'string' ||
            typeof workspaceId !== 'string' ||
            typeof repositoryId !== 'string' ||
            typeof originTurn !== 'number' ||
            !Number.isSafeInteger(originTurn)) {
            return undefined;
        }
        return value;
    };
    const ownerIntakeFor = (workspace) => {
        const key = ownerIntakeKey(workspace);
        const existing = ownerIntakes.get(key);
        if (existing !== undefined)
            return existing;
        const storage = new OwnershipTrackingOwnerIntakeFileStorage({
            workspaceId: key,
            file: ownerIntakeStateFile(workspace),
            key: async () => {
                const auth = await ensureAuth();
                if (auth === undefined)
                    throw new Error('the workflows host key is unavailable');
                return auth.runtimeJournalKey();
            },
        });
        const intake = new ObservedOwnerIntakeRetry({
            workspaceId: key,
            projections: new ProjectionStore(),
            storage,
            apply: async (observation) => {
                const input = ownerInputValue(storage.payloadOf(observation.eventId));
                if (input === undefined) {
                    return {
                        status: 'unresolved',
                        reason: 'the owner observation payload is unavailable or invalid',
                    };
                }
                try {
                    // A disabled or disposed execution service ignores the event without
                    // applying it; settling would forget the owner obligation, so keep the
                    // durable entry pending until a later attempt can actually handle it.
                    if (!executionService.enabled) {
                        return { status: 'retry', reason: 'continuous execution is disabled' };
                    }
                    const result = await executionService.recordOwnerEvent(input);
                    if (pluginDisposed) {
                        return { status: 'retry', reason: 'the execution service is disposed' };
                    }
                    if (isRecord(result)) {
                        if (result.status === 'ignored' &&
                            (result.retryable === true || !executionService.enabled)) {
                            return {
                                status: 'retry',
                                reason: typeof result.reason === 'string' && result.reason.length > 0
                                    ? result.reason
                                    : 'the owner event write is temporarily unavailable',
                            };
                        }
                        if (result.status === 'unresolved') {
                            if (result.code === 'OWNER_DECISION_REQUIRED' &&
                                result.message === UNSUPPORTED_OWNER_TEXT_MESSAGE) {
                                return { status: 'applied' };
                            }
                            return {
                                status: 'unresolved',
                                reason: typeof result.message === 'string' && result.message.length > 0
                                    ? result.message
                                    : 'the owner event is unresolved',
                            };
                        }
                    }
                    return { status: 'applied' };
                }
                catch (error) {
                    return {
                        status: 'retry',
                        reason: error instanceof Error ? error.message : 'the owner event write failed',
                    };
                }
            },
        });
        const handle = { intake, storage };
        ownerIntakes.set(key, handle);
        void intake.start().catch(() => undefined);
        return handle;
    };
    const ownerIntakeReadOnlyStates = new Map();
    const ownerIntakeReadOnlyRefreshes = new Map();
    /** Refresh the cross-process read-only queue view without taking ownership. */
    const refreshOwnerIntakeReadOnly = (workspace) => {
        const key = ownerIntakeKey(workspace);
        const inFlight = ownerIntakeReadOnlyRefreshes.get(key);
        if (inFlight !== undefined)
            return inFlight;
        const run = (async () => {
            let state;
            try {
                const auth = await ensureAuth();
                state =
                    auth === undefined
                        ? { kind: 'invalid' }
                        : await readOwnerIntakeStateReadOnly(workspace, auth.runtimeJournalKey());
            }
            catch {
                state = { kind: 'invalid' };
            }
            ownerIntakeReadOnlyStates.set(key, { state, readAt: Date.now() });
        })().finally(() => {
            ownerIntakeReadOnlyRefreshes.delete(key);
        });
        ownerIntakeReadOnlyRefreshes.set(key, run);
        return run;
    };
    const ownerIntakeDecisionFor = (workspace, handle, sessionId) => {
        const local = handle.intake.checkProtected(sessionId);
        if (local.allowed || local.reason !== 'owner_intake_unavailable')
            return local;
        const localBlocked = handle.intake
            .records()
            .filter((record) => record.scopeId === sessionId || record.conflictScopes?.includes(sessionId) === true);
        const localBlock = localBlocked.length === 0
            ? undefined
            : Object.freeze({
                allowed: false,
                reason: localBlocked.some((record) => record.status === 'unresolved')
                    ? 'owner_intake_unresolved'
                    : 'owner_intake_pending',
                eventIds: Object.freeze(localBlocked.map((record) => record.eventId)),
                retryable: !localBlocked.some((record) => record.status === 'unresolved'),
            });
        if (!handle.storage.ownershipBusy)
            return localBlock ?? local;
        if (handle.intake.hasGlobalLocalBlock)
            return localBlock ?? local;
        const key = ownerIntakeKey(workspace);
        const snapshot = ownerIntakeReadOnlyStates.get(key);
        const fresh = snapshot !== undefined && Date.now() - snapshot.readAt <= 1_000;
        if (!fresh) {
            void refreshOwnerIntakeReadOnly(workspace).catch(() => undefined);
        }
        const remote = snapshot === undefined ? undefined : ownerIntakeReadOnlyDecision(snapshot.state, sessionId);
        const remoteBlock = remote !== undefined && !remote.allowed && remote.reason !== 'owner_intake_unavailable'
            ? remote
            : undefined;
        if (localBlock !== undefined || remoteBlock !== undefined) {
            const blocks = [localBlock, remoteBlock].filter((entry) => entry !== undefined);
            const unresolved = blocks.some((entry) => entry.reason === 'owner_intake_unresolved');
            return Object.freeze({
                allowed: false,
                reason: unresolved ? 'owner_intake_unresolved' : 'owner_intake_pending',
                eventIds: Object.freeze([...new Set(blocks.flatMap((entry) => entry.eventIds))]),
                retryable: !unresolved,
            });
        }
        // A stale or missing read-only view can never authorize protected work.
        if (!fresh || remote === undefined || !remote.allowed) {
            return remote !== undefined && !remote.allowed && remote.reason === 'owner_intake_unavailable'
                ? remote
                : local;
        }
        // Verify the authoritative signed queue immediately before allowing: the
        // cached async snapshot may predate a newly saved remote observation.
        const auth = storedAuth;
        if (auth === undefined)
            return local;
        const authoritative = ownerIntakeReadOnlyDecision(readOwnerIntakeStateReadOnlySync(workspace, auth.runtimeJournalKey()), sessionId);
        return authoritative;
    };
    const ownerIntakeRefusal = (decision, operation) => {
        const listed = decision.eventIds.slice(0, 5).join(', ');
        const more = decision.eventIds.length > 5 ? ` and ${String(decision.eventIds.length - 5)} more` : '';
        const subject = listed === '' ? 'the owner observation' : `owner observation ${listed}${more}`;
        if (decision.reason === 'owner_intake_pending') {
            return `the ${operation} is refused: ${subject} for this session is still pending; retry the ${operation} after it settles`;
        }
        if (decision.reason === 'owner_intake_unresolved') {
            return `the ${operation} is refused: ${subject} is unresolved and needs reconciliation`;
        }
        return `the ${operation} is refused: the durable owner-intake state is not ready or is unreadable; retry the ${operation} after it loads, or repair the runtime store if the failure persists`;
    };
    const ownerIntakeBlock = (workspace, sessionId, operation) => {
        const decision = ownerIntakeDecisionFor(workspace, ownerIntakeFor(workspace), sessionId);
        return decision.allowed
            ? undefined
            : { decision, reason: ownerIntakeRefusal(decision, operation) };
    };
    const ownerIntakeCheck = (workspace, sessionId, operation) => ownerIntakeBlock(workspace, sessionId, operation)?.reason;
    const ownerIntakeRevision = (workspace, sessionId) => {
        const handle = ownerIntakes.get(ownerIntakeKey(workspace));
        if (handle === undefined)
            return 'absent';
        const decision = ownerIntakeDecisionFor(workspace, handle, sessionId);
        if (decision.allowed)
            return 'allow';
        const digest = createHash('sha256')
            .update(decision.eventIds.join('\u0000'))
            .digest('hex')
            .slice(0, 16);
        return `${decision.reason}:${decision.retryable ? 'retry' : 'final'}:${digest}`;
    };
    /** The legacy sources the installed profile proves through its tools. */
    const installedLegacySources = () => {
        const installed = new Set();
        try {
            const tools = ctx.get('tools');
            for (const plugin of KNOWN_LEGACY_SOURCES) {
                const names = LEGACY_TOOL_NAMES[plugin] ?? [];
                if (names.some((name) => tools?.get?.(name) !== undefined))
                    installed.add(plugin);
            }
        }
        catch {
            // An unreadable tool registry proves nothing; ownership then refuses defer.
        }
        return installed;
    };
    /**
     * The legacy per-signal state: installed providers plus the signals whose
     * gate-only switch is on. The legacy plugins publish their switch through a
     * small status service; a missing service means the signal does not steer.
     */
    const legacySignalState = () => {
        const installed = installedLegacySources();
        const enabled = new Set();
        try {
            const checkpoint = ctx.get('goalContinuityStatus');
            if (checkpoint?.automation === true) {
                enabled.add('goal-continuity/work_checkpoint');
            }
        }
        catch {
            // An unreadable status service proves nothing; the signal stays disabled.
        }
        return { installed, enabled };
    };
    /** Load the installed registry set plus the approved local overrides. */
    const definitionLoads = new WorkspaceKeyedMap();
    /** The registry revision each cached workspace load was built from. */
    const definitionLoadRevisions = new WorkspaceKeyedMap();
    /** A failed load is not a ready empty catalog; protected commands stay closed. */
    const definitionLoadFailed = new WorkspaceKeyedMap();
    /** The load sequence per workspace; a superseded load may not publish. */
    const definitionLoadIds = new WorkspaceKeyedMap();
    const loadDefinitions = (workspace) => {
        const revision = definitionsRegistry.revision;
        const existing = definitionLoads.get(workspace);
        if (existing !== undefined &&
            existing.revision === revision &&
            definitionLoadFailed.get(workspace) !== true) {
            return existing.promise;
        }
        if (pluginDisposed)
            return Promise.resolve();
        const loadId = (definitionLoadIds.get(workspace) ?? 0) + 1;
        definitionLoadIds.set(workspace, loadId);
        const publish = (definitions) => {
            if (!mayPublishDefinitionLoad(loadId, revision, definitionLoadIds.get(workspace), definitionLoadRevisions.get(workspace))) {
                return;
            }
            definitionsByWorkspace.set(workspace, definitions);
            definitionLoadRevisions.set(workspace, revision);
            definitionLoadFailed.set(workspace, false);
        };
        const promise = (async () => {
            try {
                if (await hasLocalDefinitionFiles(workspace))
                    await ensureAuth();
                const legacy = legacySignalState();
                const shippedCandidates = definitionsRegistry.definitions().map((entry) => entry.definition);
                const loaded = await loadApprovedDefinitions(workspace, {
                    ...(storedAuth === undefined ? {} : { auth: storedAuth }),
                    shipped: shippedCandidates,
                    installedLegacy: legacy.installed,
                    enabledLegacy: legacy.enabled,
                });
                // The release-bound parity report gates every `own` definition; the
                // verified profile settings are applied only after its template check.
                const parity = readParityReport();
                const parityCheck = parityLoadIssues(loaded.definitions, parity.report, shippedParityReportPath(), parity.error, legacy);
                // A stale approved local override may not silently remove the shipped
                // gate: the certified shipped definition replaces it when it passes the
                // same ownership and parity rules.
                const fallback = shippedFallbackForRefusedOverrides(loaded.definitions, shippedCandidates, parityCheck.refused, parity.report, shippedParityReportPath(), parity.error, legacy);
                const loadErrors = [...loaded.errors, ...parityCheck.issues, ...fallback.issues];
                const accepted = [
                    ...loaded.definitions.filter((definition) => !parityCheck.refused.has(definition.id) && !fallback.replaced.has(definition.id)),
                    ...fallback.definitions,
                ].map((definition) => withVerifySettings(definition, verifySettings));
                if (pluginDisposed)
                    return;
                publish(accepted);
                // A run is authoritative only when signed, so an active definition
                // needs the host key ready before its first event.
                if (accepted.some((definition) => definition.trigger.mode === 'active')) {
                    void ensureAuth();
                }
                // Definition-load refusals are diagnostics, not listener failures: they
                // must not overwrite the health strip's single last-error slot.
                for (const message of loadErrors) {
                    console.error(`workflows: ${message.slice(0, 300)}`);
                }
            }
            catch (error) {
                if (!pluginDisposed) {
                    publish([]);
                    definitionLoadFailed.set(workspace, true);
                    console.error(`workflows: the definitions could not be loaded (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
                }
            }
        })();
        definitionLoads.set(workspace, { revision, promise });
        return promise;
    };
    /** The approved definitions of one workspace, loaded on first use. */
    const definitionsFor = async (workspace) => {
        // A contribution that registered while a load was in flight changes the
        // revision; re-read once so the caller never sees the stale catalog.
        for (let attempt = 0; attempt < 2; attempt += 1) {
            await loadDefinitions(workspace);
            if (definitionLoadRevisions.get(workspace) === definitionsRegistry.revision)
                break;
        }
        return [...(definitionsByWorkspace.get(workspace) ?? [])];
    };
    /**
     * Ready definitions for a latency-bounded handler: synchronous when loaded,
     * otherwise one short wait for the in-flight load. Undefined means the
     * catalog is not proven ready, so a protected command must fail closed now.
     */
    const definitionsReady = (workspace) => {
        const loaded = definitionsByWorkspace.get(workspace);
        if (loaded !== undefined &&
            definitionLoadRevisions.get(workspace) === definitionsRegistry.revision &&
            definitionLoadFailed.get(workspace) !== true) {
            return [...loaded];
        }
        return undefined;
    };
    const definitionsForBounded = async (workspace) => {
        const loaded = definitionsReady(workspace);
        if (loaded !== undefined)
            return loaded;
        backgroundTask(workspace, 'definitions', async () => {
            await loadDefinitions(workspace);
        });
        return undefined;
    };
    /** Start one run for an active trigger; persistence happens before success. */
    const startDefinitionRun = async (workspace, definition, event, blocked = false, extraContext = {}, cancelled) => {
        const auth = storedAuth;
        if (auth === undefined) {
            void ensureAuth();
            return {
                ok: false,
                reason: 'the host key is not ready yet; no unsigned run is created',
            };
        }
        // The number of due review units is bounded by the plan, not by the run
        // history, so a review start is exempt from the generic open-run limit.
        if (blocked && !isReviewDefinition(definition)) {
            return {
                ok: false,
                reason: `the run limit (${String(maxRuns)}) is reached; finish or cancel an open run first`,
            };
        }
        reserveStart(workspace);
        try {
            const dedupeKey = obligationDedupeKey(definition.id, definition.trigger, event, typeof extraContext.name === 'string' ? extraContext.name : undefined);
            // A conditional run's identity includes the change it evaluated, and the
            // persisted key must match what a reload seeds back into sessionSeen.
            const scopedKey = dedupeKey !== undefined &&
                definition.trigger.condition !== undefined &&
                typeof extraContext.name === 'string'
                ? `${dedupeKey}\0${extraContext.name}`
                : dedupeKey;
            const session = event.session ?? '';
            const entryGeneration = sessionGeneration(session);
            const reviewStep = definition.steps.find((step) => step.executor === 'review');
            const runContext = await withResolutionConflict(workspace, definition, {
                ...(event.name === undefined ? {} : { name: event.name }),
                ...extraContext,
            });
            const capturedReviewKey = reviewStep === undefined ? undefined : reviewKeyOfContext(reviewStep, runContext);
            const run = createRun({
                definition: { id: definition.id, name: definition.name, version: definition.version },
                trigger: definition.trigger.kind,
                session: event.session ?? '',
                workspace,
                context: runContext,
                steps: definition.steps.map((step) => step.id),
                now: journal.time(),
                ...(scopedKey === undefined ? {} : { dedupeKey: scopedKey }),
                ...(capturedReviewKey === undefined ? {} : { reviewKey: capturedReviewKey }),
                ...(reviewStep === undefined
                    ? {}
                    : {
                        reviewRule: reviewIdentityOf(definition, reviewStep),
                        reviewStore: reviewStoreOf(definition, reviewStep),
                    }),
            });
            // A queued trigger evaluation can run after the session was disposed.
            creationCounter += 1;
            runCreationOrder.set(run.id, creationCounter);
            knownRunsById.set(run.id, run.session);
            const fenced = endedSessionIds.has(session) || entryGeneration !== sessionGeneration(session);
            writeRunSync(workspace, fenced
                ? setRunStatus(run, 'interrupted', journal.time(), 'the session ended before the run started')
                : run, auth, cancelled === undefined ? {} : { cancelled });
            _lifecycleEpoch += 1;
            void refreshPromptRuns(workspace);
            return { ok: true, runId: run.id };
        }
        catch (error) {
            return { ok: false, reason: runFailure(error) };
        }
        finally {
            releaseStart(workspace);
        }
    };
    /** The prompt's active runs per workspace, refreshed after every transition. */
    const promptRunsByWorkspace = new WorkspaceKeyedMap();
    /** Worker-rendered prompt text per workspace and session ('' is workspace-wide). */
    const promptTextByWorkspace = new WorkspaceKeyedMap();
    const promptRenderGenerations = new Map();
    const sessionWorkspaces = new Map();
    let promptWorkspace;
    /** Run listing through the worker index when available, else the direct reader. */
    const loadIndexedRuns = async (workspace, auth, stopped) => {
        try {
            const result = await heavyTasks.run('verified-history/load', { workspace, hmacKeyHex: auth.runtimeJournalKey().toString('hex') }, { workspace });
            return { runs: result.runs, complete: true };
        }
        catch (error) {
            if (isHeavyFenceError(error))
                return { runs: [], complete: false };
            const listing = await listAuthenticatedRunsReporting(workspace, auth, {
                ...(stopped === undefined ? {} : { stopped }),
            });
            return { runs: listing.runs, complete: listing.complete };
        }
    };
    /** Prompt run listing through the worker index when available, else the direct reader. */
    const loadPromptRuns = async (workspace, auth) => {
        const indexed = await loadIndexedRuns(workspace, auth);
        return indexed.complete ? [...indexed.runs] : undefined;
    };
    /** Render one listing's bounded prompt lines through the worker, per session and workspace-wide. */
    const renderPromptTexts = async (workspace, runs) => {
        const sessions = new Set(['']);
        for (const run of runs) {
            if (typeof run.session === 'string' && run.session !== '')
                sessions.add(run.session);
        }
        const texts = new Map();
        for (const session of sessions) {
            const selected = session === '' ? runs : runs.filter((run) => run.session === session);
            const summaries = selected.map((run) => ({
                id: run.id,
                status: run.status,
                definition: { id: run.definition.id },
                steps: run.steps.map((step) => ({ id: step.id, state: step.state })),
                ...(run.branchPath === undefined ? {} : { branchPath: run.branchPath }),
                ...(run.nextStep === undefined ? {} : { nextStep: run.nextStep }),
            }));
            try {
                const result = await heavyTasks.run('prompt/active-runs', { runs: summaries }, { workspace });
                texts.set(session, result.text);
            }
            catch (error) {
                if (isHeavyFenceError(error))
                    throw error;
                texts.set(session, renderActiveRunsContext(selected));
            }
        }
        return texts;
    };
    const refreshPromptRuns = async (workspace) => {
        const auth = storedAuth;
        if (auth === undefined)
            return;
        try {
            const runs = await loadPromptRuns(workspace, auth);
            if (runs === undefined)
                return;
            const active = runs.filter((run) => run.status === 'running' || run.status === 'blocked' || run.status === 'interrupted');
            promptRunsByWorkspace.set(workspace, active);
            promptWorkspace = workspace;
            const key = workspaceStoreKey(workspace);
            const generation = (promptRenderGenerations.get(key) ?? 0) + 1;
            promptRenderGenerations.set(key, generation);
            void runInBackground(workspace, 'prompt-render', async () => {
                try {
                    const texts = await renderPromptTexts(workspace, active);
                    if (pluginDisposed || promptRenderGenerations.get(key) !== generation)
                        return;
                    promptTextByWorkspace.set(workspace, texts);
                }
                catch (error) {
                    if (!isHeavyFenceError(error))
                        publishListenerError(workspace, error);
                }
            }).catch(() => undefined);
        }
        catch {
            // Keep the last good prompt when a refresh cannot read the store.
        }
    };
    /** The session a prompt assembly scope names, when the engine supplies one. */
    const scopeSession = (scope) => {
        if (typeof scope === 'string')
            return scope;
        if (scope === null || typeof scope !== 'object')
            return undefined;
        const record = scope;
        for (const key of ['sessionId', 'session', 'id']) {
            if (typeof record[key] === 'string')
                return record[key];
        }
        return undefined;
    };
    /** The active runs for the assembly's session, or the last refreshed workspace. */
    const activePromptRuns = (context) => {
        const session = scopeSession(context?.scope);
        const workspace = session === undefined ? promptWorkspace : (sessionWorkspaces.get(session) ?? promptWorkspace);
        if (workspace === undefined)
            return [];
        const runs = promptRunsByWorkspace.get(workspace) ?? [];
        // Another session's run is viewable in the UI but is not this session's
        // obligation; an unknown scope keeps the workspace-scoped list.
        return session === undefined ? runs : runs.filter((run) => run.session === session);
    };
    /** Precomputed worker-rendered prompt text; undefined keeps the synchronous fallback. */
    const preparedPromptText = (context) => {
        const session = scopeSession(context?.scope);
        const workspace = session === undefined ? promptWorkspace : (sessionWorkspaces.get(session) ?? promptWorkspace);
        if (workspace === undefined)
            return undefined;
        return promptTextByWorkspace.get(workspace)?.get(session ?? '');
    };
    /**
     * A task-review record the crash never wrote: when publication was interrupted
     * between the portable approval and the local record, the gate's own approval
     * match stands in for the missing record and no local record is synthesized.
     */
    const portableRecoveredEvidence = (workspace, evidence, context) => {
        if (evidence?.kind !== 'record' || evidence.rule !== 'task-review')
            return undefined;
        const change = context.name;
        if (typeof change !== 'string')
            return undefined;
        // A section run records the section id in `taskId` and the covered task ids
        // in `taskIds`; the approval set is keyed by the tasks, so validate all.
        const ids = Array.isArray(context.taskIds)
            ? context.taskIds.filter((id) => typeof id === 'string')
            : [];
        if (ids.length === 0 && typeof context.taskId === 'string')
            ids.push(context.taskId);
        if (ids.length === 0)
            return undefined;
        for (const id of ids) {
            const task = taskOf(workspace, change, id);
            if (task === undefined)
                return undefined;
            const match = portableTaskReview(workspace, change, task, evidence.rule, reviewerBinding(workspace));
            if (match.mismatch.length > 0)
                return undefined;
        }
        return {
            kind: 'record',
            path: `openspec/changes/${change}/reviews/${ids[0]}.json`,
            detail: 'recovered from the portable approval; the local record was never written',
        };
    };
    /**
     * The recovery reconciliation: a review run whose authoritative record names
     * it is classified by what the record proves - an accepted PASS settles the
     * review step without completing the run, a settling non-PASS blocks it
     * without approval, and a start/transport/discarded-input ERROR proves no
     * outcome and keeps the retry eligibility. Pending steps after the review
     * still settle from their own evidence (completion coverage, owner approval);
     * a run interrupted before the review keeps its pending step and interrupted
     * status. No PASS is synthesized and no record is written.
     */
    const coverageStepOf = (definition) => definition.steps.find((step) => step.id === 'complete-review' &&
        step.executor === 'main' &&
        step.evidence?.kind === 'check' &&
        step.evidence.source === 'task-review-coverage');
    /** Automatic completion runs only an effectively owned completion step. */
    const completionOwnedByEngine = (definition) => {
        const step = coverageStepOf(definition);
        if (step === undefined)
            return false;
        const legacy = legacySignalState();
        const resolved = resolveOwnership(definition, legacy.installed, legacy.enabled);
        const ownership = resolved.steps.find((entry) => entry.id === step.id)?.ownership ?? resolved.ownership;
        return ownership === 'own';
    };
    /**
     * A settled review step with recorded evidence must still satisfy its PASS
     * contract at that same record before automatic completion relies on it.
     */
    const reviewPassEvidenceCurrent = async (workspace, run, reviewStep) => {
        const stored = run.steps.find((step) => step.id === reviewStep.id);
        if (stored?.state !== 'done' || stored.evidence?.kind !== 'record')
            return true;
        if (stored.evidence.detail ===
            'recovered from the portable approval; the local record was never written') {
            const recovered = portableRecoveredEvidence(workspace, reviewStep.evidence, run.context);
            return (recovered !== undefined &&
                recovered.path === stored.evidence.path &&
                recovered.detail === stored.evidence.detail);
        }
        const contract = passContractOf(reviewStep.evidence ?? { kind: 'declaration' });
        if (contract === undefined)
            return true;
        const check = await workerVerifyEvidence(contract, {
            workspace,
            values: run.context,
            runGit: defaultGit,
        });
        return (check.ok &&
            (stored.evidence.path === undefined || check.evidence.path === stored.evidence.path) &&
            (stored.evidence.digest === undefined || check.evidence.digest === stored.evidence.digest));
    };
    /** Record the observed coverage boundary; settlement is stamped after the write. */
    const stampReviewCoverage = (run, definition, at) => {
        const reviewStep = definition.steps.find((step) => step.executor === 'review');
        if (reviewStep === undefined)
            return run;
        const coverageStep = coverageStepOf(definition);
        if (coverageStep !== undefined) {
            const coverage = run.steps.find((step) => step.id === coverageStep.id);
            if (coverage?.state === 'done' &&
                coverage.evidence?.kind === 'check' &&
                coverage.evidence.callId === 'task-review-coverage') {
                return stampReviewPhase(run, reviewStep.id, { coverageAt: at });
            }
            return run;
        }
        return run;
    };
    /** Record the persisted terminal settlement once. */
    const stampReviewSettlement = (run, definition, at) => {
        const reviewStep = definition.steps.find((step) => step.executor === 'review');
        if (reviewStep === undefined)
            return run;
        const coverageStep = coverageStepOf(definition);
        if (coverageStep !== undefined) {
            const coverage = run.steps.find((step) => step.id === coverageStep.id);
            if (coverage?.state === 'done' &&
                coverage.evidence?.kind === 'check' &&
                coverage.evidence.callId === 'task-review-coverage') {
                return stampReviewPhase(run, reviewStep.id, { settledAt: at });
            }
            return run;
        }
        const review = run.steps.find((step) => step.id === reviewStep.id);
        return review !== undefined && review.state !== 'open'
            ? stampReviewPhase(run, reviewStep.id, { settledAt: at })
            : run;
    };
    const reconcileRecoveredRun = async (workspace, run) => {
        await loadDefinitions(workspace);
        const definitions = definitionsByWorkspace.get(workspace) ?? [];
        const definition = definitions.find((entry) => entry.id === run.definition.id);
        if (definition === undefined)
            return undefined;
        const reviewStep = definition.steps.find((step) => step.executor === 'review');
        if (reviewStep === undefined)
            return undefined;
        const pending = pendingStep(run);
        // A gated flow (the intake) is reconciled only when its owned review is the
        // pending step and its authoritative record names the run; every other
        // unfinished gated run keeps the documented interrupted recovery.
        if (definition.settings.gate !== 'review') {
            if (pending !== reviewStep.id)
                return undefined;
            const legacy = legacySignalState();
            const resolution = resolveOwnership(definition, legacy.installed, legacy.enabled);
            const owned = resolution.steps.find((entry) => entry.id === reviewStep.id)?.ownership ??
                resolution.ownership;
            if (owned !== 'own')
                return undefined;
        }
        const reviewIndex = definition.steps.indexOf(reviewStep);
        const pendingIndex = pending === undefined ? -1 : definition.steps.findIndex((step) => step.id === pending);
        /**
         * Settle only the eligible task-review coverage step from current portable
         * evidence. Any other pending obligation stays open for its own owner.
         */
        const settleRemaining = async (current) => {
            const coverageStep = coverageStepOf(definition);
            if (coverageStep === undefined || coverageStep.evidence === undefined)
                return current;
            if (!completionOwnedByEngine(definition))
                return current;
            const stored = current.steps.find((entry) => entry.id === coverageStep.id);
            if (stored === undefined || (stored.state !== 'open' && stored.state !== 'blocked')) {
                return current;
            }
            const change = typeof current.context.name === 'string' ? current.context.name : undefined;
            if (change === undefined || !reviewedUnitCurrent(workspace, change, current.context)) {
                return current;
            }
            const check = await workerVerifyEvidence(coverageStep.evidence, {
                workspace,
                values: current.context,
                runGit: defaultGit,
            });
            // Intermediate deferral (unchecked tasks remain) is not final coverage,
            // and a refused or mismatched check leaves the obligation open.
            if (!check.ok ||
                check.evidence.kind !== 'check' ||
                check.evidence.callId !== 'task-review-coverage') {
                return current;
            }
            const now = journal.time();
            const settled = settleStep(current, coverageStep.id, 'done', {
                at: now,
                evidence: check.evidence,
            });
            // Coverage and final settlement are distinct boundaries: the settlement
            // timestamp is stamped only after the completion write is persisted.
            return stampReviewCoverage(setRunStatus(settled, 'running', now), definition, now);
        };
        if (pending === reviewStep.id) {
            const change = typeof run.context.name === 'string' ? run.context.name : undefined;
            if (change === undefined)
                return undefined;
            const recordId = typeof run.context.taskId === 'string' ? run.context.taskId : undefined;
            let recordPath;
            try {
                recordPath = localReviewRecordPath({
                    definition: reviewStoreOf(definition, reviewStep),
                    change,
                    scope: reviewStep.review?.scope ?? 'whole',
                    ...(reviewStep.review?.phase === undefined ? {} : { phase: reviewStep.review.phase }),
                    ...(recordId === undefined ? {} : { taskId: recordId }),
                });
            }
            catch {
                recordPath = undefined;
            }
            const record = recordPath === undefined
                ? undefined
                : await readUnitReviewRecord(workspace, definition, reviewStep, change, recordId);
            if (record !== undefined &&
                (record.runId === run.id || record.runId === undefined) &&
                recordPath !== undefined) {
                const stored = run.steps.find((entry) => entry.id === reviewStep.id);
                const verdict = record.verdict;
                const digest = typeof record.digest === 'string' ? record.digest : undefined;
                if (verdict === 'PASS' &&
                    reviewStep.review?.phase === 'integration' &&
                    reviewStep.review?.scope !== 'task') {
                    await reconcileConflictObligation({
                        workspace,
                        change,
                        runGit: defaultGit,
                    }).catch(() => undefined);
                }
                // A record published by an older build omits `runId`; it proves the
                // unit's round only through the step contract (an accepted PASS). A
                // record naming a different run never settles this one. A gated flow's
                // owned review must always name the recovering run: an unattributed
                // older PASS cannot settle an intake that crashed before publishing.
                const namesRun = record.runId === run.id;
                if (definition.settings.gate !== 'review' && !namesRun)
                    return undefined;
                if (verdict === 'ERROR' && !isTerminalReviewError(record.failureClass)) {
                    // A start, transport, or discarded-input ERROR proves no attempt
                    // outcome: it keeps the retry eligibility instead of reusing a stored
                    // blocked settlement (a stale blocked step must not mask a retry).
                    return undefined;
                }
                if (namesRun &&
                    stored?.state === 'blocked' &&
                    stored.evidence?.kind === 'record' &&
                    stored.evidence.path === recordPath &&
                    stored.evidence.digest === digest) {
                    // Recovery already classified this record. The structured settlement
                    // is the identity: when it matches, the previous reason and timestamp
                    // stay untouched. A missing or changed signature must derive its
                    // reason from the same current record, never pair a stale sentence
                    // with a newly computed verdict identity.
                    const recordFindings = Array.isArray(record.findings)
                        ? record.findings
                        : [];
                    const settlement = {
                        verdict: verdict === 'FINDINGS'
                            ? 'FINDINGS'
                            : verdict === 'ERROR'
                                ? 'ERROR'
                                : 'PASS',
                        findings: recordFindings.length,
                        classes: concentratedClassText(concentratedFindingClasses(recordFindings)) ?? '',
                    };
                    const current = stored.settlement;
                    if (current?.verdict === settlement.verdict &&
                        current.findings === settlement.findings &&
                        current.classes === settlement.classes) {
                        return run;
                    }
                    const reason = verdict === 'PASS'
                        ? stored.reason
                        : (() => {
                            const freshRound = reviewFreshRoundCommand({
                                definition,
                                run,
                                change,
                                ...(typeof run.context.section === 'string' && run.context.section !== ''
                                    ? { section: run.context.section }
                                    : {}),
                                ...(recordId === undefined ? {} : { taskId: recordId }),
                            });
                            const remedy = verdict === 'FINDINGS'
                                ? `${FINDINGS_REPAIR_GUIDANCE}, then re-review the repaired unit, or ${freshRound}`
                                : `fix the findings so the reviewed digest moves, or ${freshRound}`;
                            const classSummary = concentratedClassSuffix(recordFindings);
                            const detail = verdict === 'ERROR' && typeof record.error === 'string'
                                ? `: ${record.error.slice(0, 160)}`
                                : '';
                            const failureClass = verdict === 'ERROR' && typeof record.failureClass === 'string'
                                ? ` (${record.failureClass})`
                                : '';
                            const digestText = digest ?? '';
                            return verdict === 'FINDINGS'
                                ? `the review settled on FINDINGS (${String(recordFindings.length)} P0/P1) at digest ${digestText} (record ${recordPath})${classSummary}; ${remedy}`
                                : `the review settled on ERROR${failureClass} at digest ${digestText} (record ${recordPath})${detail}${classSummary}; ${remedy}`;
                        })();
                    const settled = settleStep(run, reviewStep.id, 'blocked', {
                        at: journal.time(),
                        ...(reason === undefined ? {} : { reason }),
                        evidence: stored.evidence,
                        settlement,
                        ...(typeof record.failureClass === 'string'
                            ? { failureClass: record.failureClass }
                            : {}),
                    });
                    return setRunStatus(settled, 'blocked', journal.time(), reason);
                }
                const evidence = { kind: 'record', path: recordPath, digest: digest ?? '' };
                // The fresh-round remedy names the recovered unit, so following it
                // retries this section or task instead of the first unapproved unit. A
                // gated flow's shared whole-spec review retries through the built-in
                // model-startable definition, never the flow that refuses a model start.
                const retryDefinition = retryReviewDefinitionId(definition);
                const selector = definition.settings.gate !== 'review'
                    ? ''
                    : typeof run.context.section === 'string' && run.context.section !== ''
                        ? `, section: ${JSON.stringify(sectionSelector(run.context.section))}`
                        : recordId === undefined
                            ? ''
                            : `, task: ${JSON.stringify(recordId)}`;
                if (verdict === 'PASS' && digest !== undefined) {
                    const declared = reviewStep.evidence ?? { kind: 'declaration' };
                    const check = await workerVerifyEvidence(declared, {
                        workspace,
                        values: run.context,
                        runGit: defaultGit,
                        records: new Map([[recordPath, record]]),
                    });
                    let accepted = check.ok && check.evidence.path === recordPath && check.evidence.digest === digest;
                    const acceptedEvidence = check.ok && check.evidence.path === recordPath && check.evidence.digest === digest
                        ? check.evidence
                        : evidence;
                    let cleanDetail;
                    if (!accepted &&
                        reviewStep.review?.phase === 'integration' &&
                        reviewStep.review?.scope !== 'task') {
                        const clean = await verifyCleanIntegrationCoverage({
                            workspace,
                            change,
                            record,
                            runGit: defaultGit,
                        });
                        accepted = clean.ok;
                        cleanDetail = clean.detail;
                    }
                    if (accepted) {
                        const reviewedRun = setRunStatus(settleStep(run, reviewStep.id, 'done', {
                            at: journal.time(),
                            evidence: acceptedEvidence,
                        }), 'running', journal.time());
                        // A gated flow settles only its owned review here; subsequent
                        // steps belong to normal advancement. A final required review that
                        // leaves every step done completes the run instead of leaving a
                        // running run for the next restart to interrupt.
                        if (definition.settings.gate !== 'review') {
                            const incomplete = definition.steps.some((step) => reviewedRun.steps.find((entry) => entry.id === step.id)?.state !== 'done');
                            const gatedAt = journal.time();
                            return incomplete
                                ? stampReviewSettlement(reviewedRun, definition, gatedAt)
                                : stampReviewSettlement(setRunStatus(reviewedRun, 'completed', gatedAt), definition, gatedAt);
                        }
                        const reviewed = await settleRemaining(reviewedRun);
                        if (reviewed === undefined)
                            return undefined;
                        // Coverage completion is finalised after the completion write is
                        // persisted so coverageAt and settledAt remain distinct events.
                        if (coverageStepOf(definition) !== undefined)
                            return reviewed;
                        const stillPending = definition.steps.some((step) => reviewed.steps.find((entry) => entry.id === step.id)?.state !== 'done');
                        // A single-step review has no remaining required step: the accepted
                        // PASS finishes it instead of leaving a running run behind.
                        const reviewedAt = journal.time();
                        return stillPending
                            ? stampReviewSettlement(reviewed, definition, reviewedAt)
                            : stampReviewSettlement(setRunStatus(reviewed, 'completed', reviewedAt), definition, reviewedAt);
                    }
                    const reason = `the stored PASS at ${recordPath} does not satisfy the step: ${check.ok
                        ? 'the verified evidence is not this record'
                        : (cleanDetail ?? check.failure.detail)}`;
                    if (!namesRun)
                        return undefined;
                    return setRunStatus(settleStep(run, reviewStep.id, 'blocked', {
                        at: journal.time(),
                        reason: reason.slice(0, 400),
                        evidence,
                    }), 'blocked', journal.time(), reason.slice(0, 400));
                }
                if (!namesRun)
                    return undefined;
                if (verdict === 'FINDINGS') {
                    const recordFindings = Array.isArray(record.findings)
                        ? record.findings
                        : [];
                    const findings = recordFindings.length;
                    const reason = `the review settled on FINDINGS (${String(findings)} P0/P1) at digest ${digest ?? ''} (record ${recordPath})${concentratedClassSuffix(recordFindings)}; ${FINDINGS_REPAIR_GUIDANCE}, then re-review the repaired unit, or start a fresh round with workflows(action: "start", definitionId: "${retryDefinition}", change: "${change}"${selector})`;
                    return setRunStatus(settleStep(run, reviewStep.id, 'blocked', {
                        at: journal.time(),
                        reason,
                        evidence,
                        // Persist the structured settlement now: the first unchanged
                        // close compares it instead of demoting the record to failed.
                        settlement: {
                            verdict: 'FINDINGS',
                            findings,
                            classes: concentratedClassText(concentratedFindingClasses(recordFindings)) ?? '',
                        },
                    }), 'blocked', journal.time(), reason);
                }
                if (verdict === 'ERROR' && isTerminalReviewError(record.failureClass)) {
                    const recordFindings = Array.isArray(record.findings)
                        ? record.findings
                        : [];
                    const detail = typeof record.error === 'string' ? `: ${record.error.slice(0, 160)}` : '';
                    const reason = `the review settled on ERROR (invalid-output) at digest ${digest ?? ''} (record ${recordPath})${detail}${concentratedClassSuffix(recordFindings)}; fix the findings so the reviewed digest moves, or start a fresh round with workflows(action: "start", definitionId: "${retryDefinition}", change: "${change}"${selector})`;
                    return setRunStatus(settleStep(run, reviewStep.id, 'blocked', {
                        at: journal.time(),
                        reason,
                        evidence,
                        failureClass: 'invalid-output',
                        settlement: {
                            verdict: 'ERROR',
                            findings: recordFindings.length,
                            classes: concentratedClassText(concentratedFindingClasses(recordFindings)) ?? '',
                        },
                    }), 'blocked', journal.time(), reason);
                }
                // A start/transport/discarded-input ERROR proves no attempt outcome: it
                // keeps the existing retry eligibility instead of settling the unit.
                return undefined;
            }
            // The local record was never written (the crash fell between the
            // committed approval and the record): portable coverage can still prove
            // a handled round, exactly as before. A local publication that exists but
            // could not be read is not absence: never mark the step done over it.
            if (record === undefined) {
                if (recordPath !== undefined &&
                    (await workspaceFilePresence(workspace, recordPath)) !== 'absent') {
                    return undefined;
                }
                const recovered = portableRecoveredEvidence(workspace, reviewStep.evidence, run.context);
                if (recovered === undefined)
                    return undefined;
                const reviewed = await settleRemaining(setRunStatus(settleStep(run, reviewStep.id, 'done', {
                    at: journal.time(),
                    evidence: recovered,
                }), 'running', journal.time()));
                if (reviewed === undefined)
                    return undefined;
                if (coverageStepOf(definition) !== undefined)
                    return reviewed;
                const stillPending = definition.steps.some((step) => reviewed.steps.find((entry) => entry.id === step.id)?.state !== 'done');
                const recoveredAt = journal.time();
                return stillPending
                    ? stampReviewSettlement(reviewed, definition, recoveredAt)
                    : stampReviewSettlement(setRunStatus(reviewed, 'completed', recoveredAt), definition, recoveredAt);
            }
            return undefined;
        }
        // A pending step before the review means the run never reached the review:
        // keep its pending step and interrupted status.
        if (pendingIndex !== -1 && pendingIndex < reviewIndex)
            return undefined;
        if (!(await reviewPassEvidenceCurrent(workspace, run, reviewStep)))
            return undefined;
        const recordedCoverage = (() => {
            const coverageStep = coverageStepOf(definition);
            if (coverageStep === undefined || coverageStep.evidence === undefined)
                return undefined;
            const review = run.steps.find((entry) => entry.id === reviewStep.id);
            const coverage = run.steps.find((entry) => entry.id === coverageStep.id);
            if (review?.state !== 'done' ||
                coverage?.state !== 'done' ||
                review.phases?.coverageAt === undefined ||
                review.phases.settledAt !== undefined) {
                return undefined;
            }
            return coverageStep;
        })();
        if (recordedCoverage !== undefined) {
            // The coverage write was persisted but the settlement write was interrupted:
            // revalidate both current evidence sets before the shared finalizer commits.
            const change = typeof run.context.name === 'string' ? run.context.name : undefined;
            if (change === undefined ||
                !reviewedUnitCurrent(workspace, change, run.context) ||
                !completionOwnedByEngine(definition)) {
                return undefined;
            }
            const check = await workerVerifyEvidence(recordedCoverage.evidence ?? { kind: 'declaration' }, {
                workspace,
                values: run.context,
                runGit: defaultGit,
            });
            if (!check.ok ||
                check.evidence.kind !== 'check' ||
                check.evidence.callId !== 'task-review-coverage') {
                return undefined;
            }
            return { ...run };
        }
        const remaining = await settleRemaining(run);
        return remaining === run ? undefined : remaining;
    };
    /**
     * A recovered task review can owe its completion after startup: another lane's
     * approval arrives later, and the close skips another session's runs. This
     * reclaim re-verifies the pending steps on each close, session-independently
     * and under the run's lock; it writes only a settlement, never a record.
     */
    const reclaimRecoveredRuns = async (workspace, session, auth, definitions, runs, stopped) => {
        const settledById = new Map();
        const candidates = runs.filter((run) => {
            // Another session's run is never advanced by this close; the exception is
            // an interrupted run, whose pending completion only evidence can settle.
            if (run.session === session && run.status !== 'interrupted')
                return false;
            // An interrupted run still owes its completion when the crash left the
            // review settled and only the completion step pending.
            if (run.status !== 'running' && run.status !== 'blocked' && run.status !== 'interrupted') {
                return false;
            }
            if (!run.steps.some((step) => step.state === 'open' || step.state === 'blocked'))
                return false;
            const definition = definitions.find((entry) => entry.id === run.definition.id);
            if (definition === undefined)
                return false;
            if (!definition.steps.some((step) => step.executor === 'review'))
                return false;
            if (reviewLive(run))
                return false;
            if (disposalFenced.has(run.id) || endedRunIds.has(run.id))
                return false;
            if (stopped() || ownerTurnStopped(run.session))
                return false;
            return !endedSessionIds.has(run.session);
        });
        for (const candidate of candidates) {
            try {
                const generation = runGeneration(candidate.id);
                await withRunLock(workspace, candidate.id, async () => {
                    if (pluginDisposed ||
                        stopped() ||
                        ownerTurnStopped(candidate.session) ||
                        runGeneration(candidate.id) !== generation) {
                        return;
                    }
                    const current = await readAuthenticatedRun(workspace, candidate.id, auth);
                    if (current === undefined ||
                        (current.status !== 'running' &&
                            current.status !== 'blocked' &&
                            current.status !== 'interrupted')) {
                        return;
                    }
                    if (endedRunIds.has(current.id) ||
                        disposalFenced.has(current.id) ||
                        endedSessionIds.has(current.session) ||
                        pluginDisposed ||
                        stopped() ||
                        runGeneration(candidate.id) !== generation) {
                        return;
                    }
                    if (reviewLive(current))
                        return;
                    const settled = await reconcileRecoveredRun(workspace, current);
                    if (settled === undefined || settled === current)
                        return;
                    if (stopped() || ownerTurnStopped(current.session))
                        return;
                    if (endedRunIds.has(current.id) ||
                        disposalFenced.has(current.id) ||
                        endedSessionIds.has(current.session) ||
                        pluginDisposed ||
                        stopped() ||
                        runGeneration(candidate.id) !== generation) {
                        return;
                    }
                    const reclaimDefinition = definitions.find((entry) => entry.id === current.definition.id);
                    const reclaimChange = typeof current.context.name === 'string' ? current.context.name : undefined;
                    if (reclaimDefinition !== undefined && coverageStepOf(reclaimDefinition) !== undefined) {
                        const finalized = await finalizeCoverageSettlement(workspace, settled, reclaimDefinition, auth, {
                            expectedUpdatedAt: current.updatedAt,
                            guard: () => endedRunIds.has(current.id) ||
                                disposalFenced.has(current.id) ||
                                endedSessionIds.has(current.session) ||
                                pluginDisposed ||
                                stopped() ||
                                ownerTurnStopped(current.session) ||
                                runGeneration(candidate.id) !== generation ||
                                reviewScheduler.publicationsBusy(workspace) ||
                                reviewScheduler.hasPendingRollback(workspace),
                            checkActive: async () => {
                                if (reclaimChange === undefined)
                                    return false;
                                const names = await activeChangeNames(workspace).catch(() => undefined);
                                return names?.has(reclaimChange) === true;
                            },
                        }).catch(() => undefined);
                        if (finalized !== undefined)
                            settledById.set(current.id, finalized);
                        return;
                    }
                    const published = await writeCommit(workspace, settled, auth, () => endedRunIds.has(current.id) ||
                        disposalFenced.has(current.id) ||
                        endedSessionIds.has(current.session) ||
                        pluginDisposed ||
                        stopped() ||
                        ownerTurnStopped(current.session) ||
                        runGeneration(candidate.id) !== generation).catch(() => false);
                    if (!published)
                        return;
                    settledById.set(current.id, settled);
                });
            }
            catch {
                // A reclaim failure never blocks the close; the next close retries it.
            }
        }
        return settledById;
    };
    /**
     * Persist an eligible coverage completion in two observed steps: the verified
     * coverage boundary first, then the settlement boundary after the first write
     * is durable. Any failed guard or write leaves settlement unknown.
     */
    const finalizeCoverageSettlement = async (workspace, candidate, definition, auth, options) => {
        const reviewStep = definition.steps.find((step) => step.executor === 'review');
        const coverageStep = coverageStepOf(definition);
        if (reviewStep === undefined ||
            coverageStep === undefined ||
            !completionOwnedByEngine(definition)) {
            return undefined;
        }
        const review = candidate.steps.find((step) => step.id === reviewStep.id);
        const coverage = candidate.steps.find((step) => step.id === coverageStep.id);
        if (review?.state !== 'done' ||
            coverage?.state !== 'done' ||
            coverage.evidence?.kind !== 'check' ||
            coverage.evidence.callId !== 'task-review-coverage') {
            return undefined;
        }
        const changeName = typeof candidate.context.name === 'string' ? candidate.context.name : undefined;
        const activeNow = () => {
            if (changeName === undefined || changeName === 'archive' || !CHANGE_NAME.test(changeName)) {
                return false;
            }
            try {
                return readdirSync(join(workspace, 'openspec', 'changes')).includes(changeName);
            }
            catch {
                return false;
            }
        };
        // The synchronous predicate runs again after the temp write and on every
        // rename retry, so an archive moving the change mid-write stops publication.
        const publishGuard = () => options.guard() || !activeNow();
        if (publishGuard())
            return undefined;
        const stored = await readAuthenticatedRun(workspace, candidate.id, auth).catch(() => undefined);
        if (stored === undefined ||
            stored.updatedAt !== options.expectedUpdatedAt ||
            publishGuard() ||
            !(await options.checkActive()) ||
            publishGuard()) {
            return undefined;
        }
        if (review.phases?.settledAt !== undefined) {
            const done = definition.steps.every((step) => candidate.steps.find((entry) => entry.id === step.id)?.state === 'done');
            if (done && candidate.status !== 'completed') {
                const completed = setRunStatus(candidate, 'completed', journal.time());
                const published = await writeCommit(workspace, completed, auth, publishGuard).catch(() => false);
                return published ? completed : undefined;
            }
            return candidate;
        }
        const coverageAt = review.phases?.coverageAt ?? journal.time();
        const firstAt = journal.time();
        let first = stampReviewPhase(candidate, reviewStep.id, { coverageAt });
        first = setRunStatus(first, 'running', firstAt);
        const wroteFirst = await writeCommit(workspace, first, auth, publishGuard).catch(() => false);
        if (!wroteFirst || publishGuard())
            return undefined;
        const settledAt = journal.time();
        const pendingAfter = definition.steps.some((step) => first.steps.find((entry) => entry.id === step.id)?.state !== 'done');
        let finalRun = stampReviewPhase(first, reviewStep.id, { settledAt });
        if (!pendingAfter)
            finalRun = setRunStatus(finalRun, 'completed', settledAt);
        if (publishGuard() || !(await options.checkActive()) || publishGuard())
            return undefined;
        const fresh = await readAuthenticatedRun(workspace, candidate.id, auth).catch(() => undefined);
        if (fresh === undefined ||
            fresh.updatedAt !== first.updatedAt ||
            publishGuard() ||
            reviewScheduler.publicationsBusy(workspace) ||
            reviewScheduler.hasPendingRollback(workspace)) {
            return undefined;
        }
        const wroteFinal = await writeCommit(workspace, finalRun, auth, publishGuard).catch(() => false);
        return wroteFinal ? finalRun : undefined;
    };
    /**
     * Deterministic task-review completion: an authoritative PASS publication or
     * a reused accepted PASS lets the engine settle the owned coverage step from
     * current portable evidence, without another model turn. The run lock makes a
     * concurrent ordinary advance observe the settled state and do nothing.
     */
    const advanceEligibleCompletion = async (workspace, change) => {
        const auth = storedAuth;
        if (auth === undefined || pluginDisposed)
            return;
        for (let pass = 0; pass < 8; pass += 1) {
            // Wait for an in-flight publication/rollback transaction to finish before
            // reading approvals: temporary approvals must never satisfy coverage.
            await reviewScheduler.whenPublicationsSettled(workspace);
            if (pluginDisposed || reviewScheduler.hasPendingRollback(workspace))
                return;
            // An archived change cannot advance or be recreated by a completion check.
            const activeAtRequest = await activeChangeNames(workspace).catch(() => undefined);
            if (activeAtRequest === undefined || !activeAtRequest.has(change))
                return;
            let runs;
            try {
                const listing = await stableRuns(workspace, auth);
                if (!listing.stable)
                    return;
                runs = listing.runs;
            }
            catch {
                return;
            }
            const definitions = await definitionsFor(workspace).catch(() => []);
            let retryForPublication = false;
            for (const run of runs) {
                if (run.context.name !== change)
                    continue;
                if (run.status !== 'running' && run.status !== 'blocked' && run.status !== 'interrupted') {
                    continue;
                }
                const definition = definitions.find((entry) => entry.id === run.definition.id);
                if (definition === undefined)
                    continue;
                const reviewStep = definition.steps.find((step) => step.executor === 'review');
                if (reviewStep === undefined)
                    continue;
                const coverage = coverageStepOf(definition);
                if (coverage === undefined)
                    continue;
                const reviewStored = run.steps.find((step) => step.id === reviewStep.id);
                const coverageStored = run.steps.find((step) => step.id === coverage.id);
                if ((reviewStarting.has(run.id) || reviewScheduler.liveRunById(run.id) !== undefined) &&
                    (reviewStored?.state === 'open' || reviewStored?.state === 'blocked')) {
                    continue;
                }
                const pending = pendingStep(run);
                const coverageRecordedPendingSettlement = coverageStored?.state === 'done' &&
                    reviewStored?.phases?.coverageAt !== undefined &&
                    reviewStored?.phases?.settledAt === undefined;
                if (pending !== coverage.id &&
                    pending !== reviewStep.id &&
                    !coverageRecordedPendingSettlement) {
                    continue;
                }
                let retryThis = false;
                await withRunLock(workspace, run.id, async () => {
                    const generation = runGeneration(run.id);
                    const current = await readAuthenticatedRun(workspace, run.id, auth);
                    if (current === undefined)
                        return;
                    const currentReview = current.steps.find((step) => step.id === reviewStep.id);
                    const currentCoverage = current.steps.find((step) => step.id === coverage.id);
                    const currentPending = pendingStep(current);
                    const currentCoverageRecorded = currentCoverage?.state === 'done' &&
                        currentReview?.phases?.coverageAt !== undefined &&
                        currentReview?.phases?.settledAt === undefined;
                    if (currentPending !== coverage.id &&
                        currentPending !== reviewStep.id &&
                        !currentCoverageRecorded) {
                        return;
                    }
                    if ((reviewStarting.has(current.id) ||
                        reviewScheduler.liveRunById(current.id) !== undefined) &&
                        (currentReview?.state === 'open' || currentReview?.state === 'blocked')) {
                        return;
                    }
                    const sessionGenerationAtStart = sessionGeneration(current.session);
                    if (current.status !== 'running' &&
                        current.status !== 'blocked' &&
                        current.status !== 'interrupted') {
                        return;
                    }
                    const sessionStopped = () => ownerTurnStopped(current.session);
                    const otherFence = () => pluginDisposed ||
                        runGeneration(run.id) !== generation ||
                        sessionGeneration(current.session) !== sessionGenerationAtStart ||
                        endedRunIds.has(current.id) ||
                        disposalFenced.has(current.id) ||
                        endedSessionIds.has(current.session) ||
                        sessionStopped() ||
                        reviewScheduler.hasPendingRollback(workspace);
                    let publicationSeen = false;
                    const fenced = () => {
                        if (!pluginDisposed && reviewScheduler.publicationsBusy(workspace)) {
                            publicationSeen = true;
                        }
                        return otherFence() || reviewScheduler.publicationsBusy(workspace);
                    };
                    const checkActive = async () => {
                        const names = await activeChangeNames(workspace).catch(() => undefined);
                        return names?.has(change) === true;
                    };
                    if (otherFence())
                        return;
                    if (!(await checkActive()) || otherFence())
                        return;
                    if (reviewScheduler.publicationsBusy(workspace)) {
                        retryThis = true;
                        return;
                    }
                    if (!(await reviewPassEvidenceCurrent(workspace, current, reviewStep)))
                        return;
                    const settled = await reconcileRecoveredRun(workspace, current);
                    const base = settled ?? current;
                    if (otherFence())
                        return;
                    if (reviewScheduler.publicationsBusy(workspace)) {
                        retryThis = true;
                        return;
                    }
                    await finalizeCoverageSettlement(workspace, base, definition, auth, {
                        expectedUpdatedAt: current.updatedAt,
                        guard: fenced,
                        checkActive,
                    });
                    if (publicationSeen && !otherFence())
                        retryThis = true;
                }).catch(() => undefined);
                if (retryThis) {
                    retryForPublication = true;
                    break;
                }
            }
            if (!retryForPublication)
                return;
        }
    };
    /** Mark unfinished runs from a previous process interrupted, never completed. */
    const recoveries = new Map();
    const recoveriesSettled = new Set();
    // Runs whose recovery write failed: a retry pass touches only these ids, so a
    // run that resumed since the failure is never re-interrupted.
    const failedRecoveries = new Map();
    /** One startup recovery per workspace; later agents must not re-interrupt live runs. */
    const recoverIfNeeded = (workspace) => {
        const existing = recoveries.get(workspace);
        if (existing !== undefined)
            return existing;
        const promise = (async () => {
            try {
                if ((await storedRuns(workspace)).length === 0 || pluginDisposed) {
                    if (!pluginDisposed)
                        recoveriesSettled.add(workspace);
                    return;
                }
                const auth = await ensureAuth();
                if (auth === undefined || pluginDisposed)
                    return;
                const retry = failedRecoveries.get(workspace);
                const result = await recoverRuns(workspace, auth, journal.time(), (run) => reconcileRecoveredRun(workspace, run), retry);
                if (result.recovered.length > 0) {
                    console.error(`workflows: ${String(result.recovered.length)} unfinished run(s) marked interrupted; resume or cancel them instead of auto-completing`);
                }
                if (result.reconciled.length > 0) {
                    console.error(`workflows: ${String(result.reconciled.length)} run(s) reconciled from their authoritative review record`);
                }
                if (result.failed.length > 0) {
                    // Retry only the runs whose own write failed; a run that resumed in
                    // the meantime must not be re-interrupted by a workspace-wide pass.
                    // The failure also keeps a load-time adoption scan available.
                    failedRecoveries.set(workspace, new Set(result.failed));
                    recoveries.delete(workspace);
                    recoveriesSettled.delete(workspace);
                    console.error(`workflows: ${String(result.failed.length)} run(s) failed to recover (${result.failed.join(', ')}); the next event retries only them`);
                }
                else {
                    failedRecoveries.delete(workspace);
                }
                if (!pluginDisposed && result.reconciled.length > 0) {
                    const definitions = await definitionsFor(workspace).catch(() => []);
                    for (const id of result.reconciled) {
                        const run = await readAuthenticatedRun(workspace, id, auth).catch(() => undefined);
                        if (run === undefined || run.status === 'completed')
                            continue;
                        const definition = definitions.find((entry) => entry.id === run.definition.id);
                        if (definition === undefined || coverageStepOf(definition) === undefined)
                            continue;
                        const generation = runGeneration(id);
                        const sessionGen = sessionGeneration(run.session);
                        const change = typeof run.context.name === 'string' ? run.context.name : undefined;
                        await finalizeCoverageSettlement(workspace, run, definition, auth, {
                            expectedUpdatedAt: run.updatedAt,
                            guard: () => pluginDisposed ||
                                runGeneration(id) !== generation ||
                                sessionGeneration(run.session) !== sessionGen ||
                                endedRunIds.has(id) ||
                                disposalFenced.has(id) ||
                                endedSessionIds.has(run.session) ||
                                ownerTurnStopped(run.session),
                            checkActive: async () => {
                                if (change === undefined)
                                    return false;
                                const names = await activeChangeNames(workspace).catch(() => undefined);
                                return names?.has(change) === true;
                            },
                        }).catch(() => undefined);
                    }
                }
                if (!pluginDisposed) {
                    // An interrupted task review can owe only its coverage completion.
                    // Include it in the existing completion check on load, under the same
                    // evidence, active-change, and lifecycle guards as any other advance.
                    const definitions = await definitionsFor(workspace).catch(() => []);
                    const completable = new Set();
                    const loaded = await listAuthenticatedRuns(workspace, auth).catch(() => []);
                    for (const run of loaded) {
                        if (run.status !== 'interrupted')
                            continue;
                        const change = typeof run.context.name === 'string' ? run.context.name : undefined;
                        if (change === undefined)
                            continue;
                        const definition = definitions.find((entry) => entry.id === run.definition.id);
                        if (definition === undefined)
                            continue;
                        const coverageStep = coverageStepOf(definition);
                        const reviewStep = definition.steps.find((entry) => entry.executor === 'review');
                        if (coverageStep === undefined || reviewStep === undefined)
                            continue;
                        const review = run.steps.find((entry) => entry.id === reviewStep.id);
                        const coverage = run.steps.find((entry) => entry.id === coverageStep.id);
                        if (review?.state !== 'done' || coverage === undefined)
                            continue;
                        const pendingCoverage = coverage.state === 'open' || coverage.state === 'blocked';
                        const recordedCoverage = coverage.state === 'done' &&
                            review.phases?.coverageAt !== undefined &&
                            review.phases.settledAt === undefined;
                        if (pendingCoverage || recordedCoverage)
                            completable.add(change);
                    }
                    for (const change of completable) {
                        await advanceEligibleCompletion(workspace, change).catch(() => undefined);
                    }
                }
                if (!pluginDisposed) {
                    // Retention runs at boot, before the next session adds history.
                    await pruneRuns(workspace, { auth });
                    await refreshPromptRuns(workspace);
                    if (!failedRecoveries.has(workspace))
                        recoveriesSettled.add(workspace);
                }
            }
            catch (error) {
                recoveriesSettled.delete(workspace);
                console.error(`workflows: run recovery failed (${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)})`);
            }
        })();
        recoveries.set(workspace, promise);
        return promise;
    };
    /** Begin health for a session workspace as soon as the session is known. */
    const observeSession = (session) => {
        try {
            const workspace = workspaceFor(services, session);
            if (workspace !== undefined) {
                hostHeavyTasksByWorkspace.set(workspaceStoreKey(workspace), heavyTasks);
                activeSession.set(workspace, String(session.id));
                sessionWorkspaces.set(String(session.id), workspace);
                const header = session.header;
                rootSessions.set(String(session.id), header.origin !== 'subagent' &&
                    (header.delegationDepth ?? 0) === 0 &&
                    header.parentSession === undefined);
                seedCheckedTasks(workspace, String(session.id));
                healthFor(workspace);
                ownerIntakeFor(workspace);
                watchChanges(workspace);
                void loadDefinitions(workspace);
                recoverIfNeeded(workspace);
            }
        }
        catch {
            // A session without a usable workspace keeps the rest of the host working.
        }
    };
    ctx.effect(() => () => {
        pluginDisposed = true;
        void heavyTasks.dispose();
        for (const [key, tasks] of hostHeavyTasksByWorkspace) {
            if (tasks === heavyTasks)
                hostHeavyTasksByWorkspace.delete(key);
        }
        releaseHostPreparation();
        releasePrewarmPreparation();
        hostPreparation.dispose();
        prewarmPreparation.dispose();
        for (const health of healths.values())
            health.dispose();
        healths.clear();
        for (const handle of ownerIntakes.values()) {
            void handle.intake.dispose().catch(() => undefined);
        }
        ownerIntakes.clear();
        for (const watcher of watchers.values())
            void watcher.dispose();
        watchers.clear();
        watching.clear();
    });
    const sessionEventAt = new Map();
    const turnMetrics = new Map();
    /** Bounded per-session observations the evidence verifier may consume. */
    const sessionToolCalls = new Map();
    /** A monotonic observation counter; eviction must not reuse sequence numbers. */
    const observationSeq = new Map();
    /** Invocation order per call, so a result recorded later keeps its call order. */
    const pendingCallSeq = new Map();
    /** In-process tool-result records still applying observations for a session. */
    const pendingObservations = new Map();
    const observationKey = (workspace, session) => `${workspaceStoreKey(workspace)}\u0000${session}`;
    const trackObservation = (workspace, session, work) => {
        const key = observationKey(workspace, session);
        const pending = pendingObservations.get(key) ?? new Set();
        pending.add(work);
        pendingObservations.set(key, pending);
        void work.finally(() => {
            pending.delete(work);
            if (pending.size === 0 && pendingObservations.get(key) === pending) {
                pendingObservations.delete(key);
            }
        });
    };
    const awaitObservations = async (workspace, session) => {
        const key = observationKey(workspace, session);
        for (;;) {
            const pending = pendingObservations.get(key);
            if (pending === undefined || pending.size === 0)
                return;
            await Promise.allSettled([...pending]);
        }
    };
    const observationsPending = (workspace, session) => (pendingObservations.get(observationKey(workspace, session))?.size ?? 0) > 0;
    const nextObservationSeq = (session) => {
        const next = observationSeq.get(session) ?? 0;
        observationSeq.set(session, next + 1);
        return next;
    };
    const sessionShellResults = new Map();
    /** The turn-start implementation fingerprint, so a shell-only code edit still counts. */
    const implementationBaseline = new Map();
    /** Read a turn-start Git fingerprint without ever waiting for Git. */
    const baselineFingerprintOf = (session, turn) => {
        const entry = implementationBaseline.get(session);
        if (entry === undefined || entry.turn !== turn)
            return { uncertain: false };
        return {
            uncertain: entry.tainted === true,
            ...(entry.fingerprint === undefined ? {} : { fingerprint: entry.fingerprint }),
        };
    };
    /** Session-scoped live lane assignments per change; an exit removes its entry. */
    const laneAssignments = new Map();
    /** Reservation ownership by child handle, independent of the lane assignment. */
    const laneRootChildren = new Map();
    const laneAssignmentsFor = (session, change) => {
        let changes = laneAssignments.get(session);
        if (changes === undefined) {
            changes = new Map();
            laneAssignments.set(session, changes);
        }
        let lanes = changes.get(change);
        if (lanes === undefined) {
            lanes = new Map();
            changes.set(change, lanes);
        }
        return lanes;
    };
    const pendingLaneStarts = new Map();
    /** Failed calls whose in-flight root preparation must not publish a reservation. */
    const cancelledLaneStarts = new Set();
    /** Started children whose tagged call has not been joined to them yet. */
    const observedLaneChildren = new Map();
    /** Successful worker-call results, until a start event names their child. */
    const laneStartResults = new Map();
    /** Resolved child identities from receipts, keyed by session and call. */
    const laneStartReceipts = new Map();
    /** Children that ended before their tagged call could be joined. */
    const retiredLaneChildren = new Set();
    const retiredLaneRuns = new Set();
    /** The child handle each retired run id settled under, keyed by session and run id. */
    const retiredLaneRunHandles = new Map();
    /** A retired handle is remembered with the session that owned it. */
    const retiredLaneChild = (session, handle) => retiredLaneChildren.has(`${session}\u0000${handle}`);
    const retiredLaneTokens = (session) => new Set([...retiredLaneChildren]
        .filter((key) => key.startsWith(`${session}\u0000`))
        .map((key) => key.slice(key.indexOf('\u0000') + 1)));
    const retiredLaneRunTokens = (session) => new Set([...retiredLaneRuns]
        .filter((key) => key.startsWith(`${session}\u0000`))
        .map((key) => key.slice(key.indexOf('\u0000') + 1)));
    /** A live child is addressed by its owning session and handle. */
    const laneChildKey = (session, handle) => `${session}\u0000${handle}`;
    /** Roots a permitted cold resume reacquired, consumed by its scoped start. */
    const pendingLaneResumes = new Map();
    /** Bind one tagged call to its returned child handle and publish the assignment. */
    const completeLaneStart = (session, pending, handle, workspace) => {
        cancelledLaneStarts.delete(`${session}\u0000${pending.callId}`);
        const queue = pendingLaneStarts.get(session) ?? [];
        const left = queue.filter((entry) => entry.callId !== pending.callId);
        if (left.length === 0)
            pendingLaneStarts.delete(session);
        else
            pendingLaneStarts.set(session, left);
        laneStartResults.delete(`${session}\u0000${pending.callId}`);
        laneStartReceipts.delete(`${session}\u0000${pending.callId}`);
        observedLaneChildren.delete(handle);
        laneRootChildren.set(laneChildKey(session, handle), {
            callId: pending.callId,
            session,
            ...(pending.store === undefined ? {} : { store: pending.store }),
            ...(pending.root === undefined ? {} : { root: pending.root }),
            ...(pending.change === '' ? {} : { change: pending.change }),
            lane: pending.planTag ?? pending.laneKey,
        });
        laneAssignmentsFor(session, pending.change).set(pending.planTag ?? pending.laneKey, {
            laneKey: pending.laneKey,
            ...(pending.planTag === undefined ? {} : { planTag: pending.planTag }),
            ...(pending.change === '' ? {} : { change: pending.change }),
            fingerprint: pending.fingerprint,
            handle,
            callId: pending.callId,
            mode: pending.mode,
            ...(pending.scope === undefined ? {} : { scope: pending.scope }),
            ...(pending.root === undefined ? {} : { root: pending.root }),
        });
        if (pending.mode === 'write') {
            void markLaneRootLive(workspace, pending.callId, handle, session, pending.store).catch(() => undefined);
            if (pending.change !== '') {
                void recordLaneDispatch(workspace, pending.change, pending.planTag ?? pending.laneKey, handle).catch(() => undefined);
            }
        }
    };
    /** Join a stored result text and a start event for one call. */
    const joinLaneStart = (session, pending, text, child, workspace) => {
        const tokens = new Set(text.split(/[^A-Za-z0-9_-]+/u).filter((token) => token !== ''));
        if (!tokens.has(child.handle) && !tokens.has(child.runId))
            return false;
        completeLaneStart(session, pending, child.handle, workspace);
        return true;
    };
    /** One ad-hoc lane of the checkpoint record the tag names, as the guard sees it. */
    const goalCheckpointLane = async (workspace, session, turn, tag, checkpointRoot = workspace) => {
        if (tag.laneId === undefined || PLAN_LANE_ID.test(tag.laneId))
            return undefined;
        const directory = join(checkpointRoot, '.dsh', 'work-checkpoints', sessionHash(session));
        let names;
        try {
            names = await readdir(directory);
        }
        catch {
            return undefined;
        }
        const candidates = names
            .map((name) => Number(/^(\d+)\.json$/u.exec(name)?.[1] ?? Number.NaN))
            .filter((value) => Number.isSafeInteger(value) && (turn === undefined || value <= turn))
            .sort((left, right) => right - left);
        const candidate = candidates[0];
        if (candidate === undefined)
            return undefined;
        try {
            const raw = JSON.parse(await readFile(join(directory, `${String(candidate)}.json`), 'utf8'));
            if (typeof raw !== 'object' || raw === null)
                return undefined;
            const record = raw;
            // The initial tag must name this exact checkpoint record, not merely an
            // ad-hoc lane id some later record happens to carry.
            if (record.checkpoint !== tag.checkpointId || !Array.isArray(record.lanes))
                return undefined;
            const fingerprints = new Map();
            if (Array.isArray(record.laneFingerprints)) {
                for (const entry of record.laneFingerprints) {
                    if (typeof entry !== 'object' || entry === null)
                        continue;
                    const value = entry;
                    if (typeof value.fingerprint !== 'string')
                        continue;
                    const digestId = typeof value.idDigest === 'string'
                        ? value.idDigest
                        : typeof value.id === 'string'
                            ? createHash('sha256').update(value.id).digest('hex').slice(0, 16)
                            : undefined;
                    if (digestId !== undefined)
                        fingerprints.set(digestId, value.fingerprint);
                }
            }
            for (const entry of record.lanes) {
                if (typeof entry !== 'object' || entry === null)
                    continue;
                const lane = entry;
                if (lane.id !== tag.laneId &&
                    lane.idDigest !==
                        createHash('sha256')
                            .update(tag.laneId ?? '')
                            .digest('hex')
                            .slice(0, 16)) {
                    continue;
                }
                if (typeof lane.owner !== 'string')
                    continue;
                const scope = Array.isArray(lane.scope)
                    ? lane.scope.filter((item) => typeof item === 'string')
                    : [];
                const fingerprint = fingerprints.get(createHash('sha256')
                    .update(tag.laneId ?? '')
                    .digest('hex')
                    .slice(0, 16));
                if (fingerprint === undefined)
                    return undefined;
                return {
                    id: tag.laneId ?? '',
                    owner: lane.owner,
                    scope,
                    mode: lane.mode === 'read' ? 'read' : 'write',
                    fingerprint,
                };
            }
        }
        catch {
            return undefined;
        }
        return undefined;
    };
    /** The lane one tagged worker start names, resolved before dispatch. */
    const laneStartTarget = async (workspace, session, turn, args, checkpointRoot = workspace) => {
        const tags = startTagsOf(args);
        if (tags.length !== 1)
            return undefined;
        const tag = tags[0];
        // The installed subagent tool forwards only cwd; workdir is a shell field.
        const cwd = typeof args.cwd === 'string' ? args.cwd : undefined;
        try {
            const managed = await executionService.resolveLaneStart({
                workspace,
                sessionId: session,
                ...(turn === undefined ? {} : { turn }),
                checkpointId: tag.kind === 'checkpoint'
                    ? (tag.checkpointId ?? '')
                    : turn === undefined
                        ? ''
                        : checkpointIdFor(session, turn),
                laneId: tag.kind === 'checkpoint'
                    ? (tag.laneId ?? '')
                    : `${tag.change ?? ''}#${String(tag.n ?? '')}`,
                kind: tag.kind,
                ...(tag.kind === 'plan' ? { change: tag.change, n: tag.n } : {}),
                arguments: args,
                ...(cwd === undefined ? {} : { cwd }),
            });
            if (managed !== undefined &&
                managed.confirmed === true &&
                managed.checkpointId !== undefined &&
                managed.assignmentId !== undefined &&
                managed.fingerprint !== '') {
                return {
                    callId: '',
                    change: tag.kind === 'plan' ? (tag.change ?? '') : '',
                    laneKey: managed.laneKey,
                    ...(tag.kind === 'plan' ? { planTag: `${tag.change ?? ''}#${String(tag.n ?? '')}` } : {}),
                    fingerprint: managed.fingerprint,
                    mode: managed.mode,
                    ...(managed.scope === undefined ? {} : { scope: managed.scope }),
                    ...(managed.root === undefined ? {} : { root: managed.root }),
                    ...(managed.root === undefined ? {} : { store: managed.root }),
                    ...(cwd !== undefined
                        ? { cwd }
                        : managed.root !== undefined
                            ? { cwd: managed.root }
                            : {}),
                };
            }
        }
        catch {
            // An unverifiable managed binding falls through to the ordinary record path.
        }
        if (tag.kind === 'plan') {
            const change = tag.change ?? '';
            let plan;
            try {
                plan = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
            }
            catch {
                return undefined;
            }
            const lane = taskLanes(plan).find((entry) => entry.n === tag.n);
            if (lane === undefined || lane.title === '')
                return undefined;
            return {
                callId: '',
                change,
                laneKey: lane.title,
                planTag: `${change}#${String(lane.n)}`,
                fingerprint: laneFingerprint(change, lane),
                mode: lane.mode,
                // The assignment carries the heading's owned paths so the owning close
                // can refuse a lead write inside the live worker's scope.
                scope: lane.owned,
                ...(cwd === undefined ? {} : { cwd }),
            };
        }
        const lane = await goalCheckpointLane(workspace, session, turn, tag, checkpointRoot);
        if (lane === undefined)
            return undefined;
        return {
            callId: '',
            change: '',
            laneKey: lane.id,
            fingerprint: lane.fingerprint,
            mode: lane.mode,
            scope: lane.scope,
            ...(cwd === undefined ? {} : { cwd }),
        };
    };
    /** The current pre-step index per session, for checkpoint freshness. */
    const turnSteps = new Map();
    /** The checked task ids last seen per session and change, for the delta. */
    const checkedTasksSeen = new Map();
    /** Every newly-checked task id for a tasks.md change, newest last. */
    const checkedSeedBySession = new Map();
    const checkedTaskDelta = async (workspace, session, change, path, created) => {
        await checkedSeedBySession.get(session)?.catch(() => undefined);
        try {
            const markdown = readFileSync(join(workspace, path), 'utf8');
            const ids = checkedTaskIds(markdown);
            const key = `${session}\u0000${change}`;
            // A created plan has no baseline: every checked task in it is new work.
            const previous = created ? new Set() : checkedTasksSeen.get(key);
            checkedTasksSeen.set(key, new Set(ids));
            if (previous === undefined)
                return [];
            return ids.filter((id) => !previous.has(id));
        }
        catch {
            // A vanished or unreadable tasks.md resets the baseline: restoring the
            // file must count every checked task as newly checked again.
            checkedTasksSeen.set(`${session}\u0000${change}`, new Set());
            return [];
        }
    };
    /** The goal-continuity session key: a SHA-256 prefix of the session id. */
    const sessionHash = (session) => createHash('sha256').update(session).digest('hex').slice(0, 16);
    /** Seed the checked-task baselines from the current workspace changes, off the listener. */
    const seedCheckedTasks = (workspace, session) => {
        const seed = (async () => {
            let changes;
            try {
                changes = await readdir(join(workspace, 'openspec', 'changes'));
            }
            catch {
                // No readable change tree yet; the first event seeds the baseline.
                return;
            }
            for (const change of changes) {
                // The archive collection is not an active change, and one incomplete
                // change must not stop the remaining baselines from seeding.
                if (!CHANGE_NAME.test(change) || change === 'archive')
                    continue;
                const key = `${session}\u0000${change}`;
                if (checkedTasksSeen.has(key))
                    continue;
                try {
                    const markdown = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
                    if (!checkedTasksSeen.has(key)) {
                        checkedTasksSeen.set(key, new Set(checkedTaskIds(markdown)));
                    }
                }
                catch {
                    // An incomplete change has no tasks.md; keep seeding the rest.
                }
            }
        })();
        checkedSeedBySession.set(session, seed);
        void seed.finally(() => {
            if (checkedSeedBySession.get(session) === seed)
                checkedSeedBySession.delete(session);
        });
    };
    /** The session's current main-step owner; a second run waits for it to settle. */
    const mainStepOwners = new Map();
    /** The session's per-turn review-refusal delivery count; a new turn resets it. */
    const reviewRefusals = new Map();
    /** Separate per-turn owner-intake close refusal bound; other obligations keep their budget. */
    const ownerIntakeCloseRefusals = new Map();
    /** Runs whose session ended; a later stale advance must not revive them. */
    const endedRunIds = new Set();
    /** Sessions whose agent was disposed; fenced synchronously before any store read. */
    const endedSessionIds = new Set();
    /** Per-run lifecycle generations; a disposal or resume invalidates in-flight advances. */
    const runGenerations = new Map();
    /** A monotonic creation order, so a disposal batch never touches newer runs. */
    let creationCounter = 0;
    const runCreationOrder = new Map();
    /** Run ids known before a disposal; fenced until an explicit resume. */
    const knownRunsById = new Map();
    const disposalFenced = new Set();
    /** Global lifecycle epoch, bumped by every generation bump. */
    let _lifecycleEpoch = 0;
    /** Per-session lifecycle generations; a disposal invalidates in-flight advances. */
    const sessionGenerations = new Map();
    const sessionGeneration = (session) => sessionGenerations.get(session) ?? 0;
    const bumpSessionGeneration = (session) => {
        _lifecycleEpoch += 1;
        sessionGenerations.set(session, sessionGeneration(session) + 1);
    };
    const runGeneration = (runId) => runGenerations.get(runId) ?? 0;
    const bumpRunGeneration = (runId) => {
        _lifecycleEpoch += 1;
        runGenerations.set(runId, runGeneration(runId) + 1);
    };
    /**
     * Read the runs together with the generation snapshot, retrying when a
     * resume/disposal lands during the asynchronous read so a snapshot read
     * before the bump cannot be paired with the post-bump generation.
     */
    const stableRuns = async (workspace, auth, stopped) => {
        const snapshot = (runs, stable, revision) => {
            for (const run of runs)
                knownRunsById.set(run.id, run.session);
            return {
                runs,
                generations: new Map(runs.map((run) => [run.id, runGeneration(run.id)])),
                stable,
                ...(revision === undefined ? {} : { revision }),
            };
        };
        // Every attempt is checked the same way, the last one included: a read that
        // finally succeeds must still decide the close, and a listing that missed a
        // file must never pass as stable.
        let last;
        for (let attempt = 0; attempt < 4; attempt += 1) {
            if (stopped?.() === true)
                break;
            const epoch = runStoreRevision(workspace);
            let listing;
            try {
                listing = await listAuthenticatedRunsReporting(workspace, auth, {
                    ...(stopped === undefined ? {} : { stopped }),
                });
            }
            catch {
                // A failed listing or stat is an incomplete read, not an empty store.
                continue;
            }
            if (stopped?.() === true)
                break;
            last = listing;
            if (listing.complete && runStoreRevision(workspace) === epoch) {
                return snapshot(listing.runs, true, listing.revision);
            }
        }
        // Never act on an unchecked snapshot: a run created, resumed or cancelled
        // during the last read is not bound to the generations captured here.
        return snapshot(last?.runs ?? [], false);
    };
    /**
     * The last authenticated snapshot per workspace. Every event used to re-read
     * the whole run history under the admission lock; the snapshot is exact until
     * the store revision moves. A reuse confirms that revision with the same
     * metadata proof the cross-process snapshot uses, so an in-place replacement
     * no directory observer can see still invalidates the warm value.
     */
    const stableSnapshots = new Map();
    const stableRunsCached = async (workspace, auth, stopped) => {
        if (stopped?.() === true)
            return { runs: [], generations: new Map(), stable: false };
        const key = workspaceStoreKey(workspace);
        const cached = stableSnapshots.get(key);
        if (cached !== undefined) {
            const proof = await readRunStoreProof(workspace, stopped).catch(() => undefined);
            if (stopped?.() === true)
                return { runs: [], generations: new Map(), stable: false };
            if (proof?.complete === true && proof.revision === cached.revision)
                return cached.value;
            stableSnapshots.delete(key);
        }
        for (let attempt = 0; attempt < 4; attempt += 1) {
            if (stopped?.() === true)
                return { runs: [], generations: new Map(), stable: false };
            const revision = runStoreRevision(workspace);
            const probe = await runsDirectoryProbe(workspace);
            if (stopped?.() === true)
                return { runs: [], generations: new Map(), stable: false };
            const value = await stableRuns(workspace, auth, stopped);
            if (stopped?.() === true)
                return { runs: [], generations: new Map(), stable: false };
            // A write by another process moves the directory probe. A read that
            // straddles such a change may mix two store states, so it is neither
            // returned nor stored under the newer marker: discard it and read again.
            if (probe !== (await runsDirectoryProbe(workspace)))
                continue;
            if (value.stable && runStoreRevision(workspace) === revision) {
                if (value.revision !== undefined) {
                    stableSnapshots.set(key, { revision: value.revision, value });
                }
            }
            return value;
        }
        // The store kept moving across every attempt: report the read as unstable
        // so no caller gates on evidence a concurrent change may have superseded.
        return { ...(await stableRuns(workspace, auth, stopped)), stable: false };
    };
    /**
     * Conservative predictive preparation after a checked task is observed: only
     * the shared worktree index/digest and verified run history are warmed at P4.
     * No snapshot, lease, record or reviewer is created, and the next consumer
     * always verifies its own captured inputs.
     */
    const prewarmEffects = new Map();
    const prewarmReviewInputs = (workspace, change) => {
        if (pluginDisposed || !CHANGE_NAME.test(change))
            return;
        const key = `${workspaceStoreKey(workspace)}\u0000${change}`;
        if (prewarmEffects.has(key))
            return;
        const work = (async () => {
            const auth = storedAuth;
            if (auth === undefined)
                return;
            const changeDigest = await workerSpecDigest(workspace, change).catch(() => undefined);
            if (changeDigest === undefined || pluginDisposed)
                return;
            await prewarmPreparation.prewarm({
                workspace,
                scopeId: `prewarm:${change}`,
                inputDigest: changeDigest,
                reviewScope: `change:${change}`,
                changeDigest,
                worktree: workspace,
                runGit: defaultGit,
                verifyHistory: async () => {
                    try {
                        const snapshot = await stableRunsCached(workspace, auth, () => pluginDisposed);
                        if (pluginDisposed || !snapshot.stable || snapshot.revision === undefined) {
                            return { verified: false, revision: snapshot.revision ?? '' };
                        }
                        return {
                            verified: true,
                            revision: snapshot.revision,
                        };
                    }
                    catch {
                        return { verified: false, revision: '' };
                    }
                },
                prepareSnapshotInputs: () => ({ changeDigest }),
                verifyFreshness: async () => !pluginDisposed &&
                    (await workerSpecDigest(workspace, change).catch(() => undefined)) === changeDigest,
            });
        })();
        let tracked;
        tracked = work
            .catch(() => undefined)
            .finally(() => {
            if (prewarmEffects.get(key) === tracked)
                prewarmEffects.delete(key);
        });
        prewarmEffects.set(key, tracked);
    };
    /** The last turn whose user message was classified, one classification per turn. */
    const intentTurns = new Map();
    /** The turn whose early lane evaluation already ran per session. */
    const laneEarlyTurns = new Map();
    const laneEarlyRunning = new Set();
    /**
     * The lane-assignment refusal for one change, shared by the turn close and the
     * early pre-step evaluation. It fails open on an uncertified parity report for
     * either owned gate — the close delivers that certification refusal — and never
     * prunes lane decisions: a note that decides a completed lane is still evidence
     * the close's progress gate reads.
     */
    /** The session directory and its Git worktree root for printed lane paths. */
    const lanePathsFor = async (agent, _workspace) => {
        // The working directory and Git's top level can be reported in different
        // forms (a short 8.3 name vs its long form); a relative path between them
        // would otherwise be nonsense. Both are compared in canonical form.
        const canonical = async (path) => {
            try {
                return await realpath(path);
            }
            catch {
                return path;
            }
        };
        const effectiveCwd = await canonical(sessionCwd(services, agent.session));
        try {
            const top = (await defaultGit(['rev-parse', '--show-toplevel'], effectiveCwd))
                .toString()
                .trim();
            return {
                sessionCwd: effectiveCwd,
                leadRoot: top === '' ? effectiveCwd : await canonical(top),
            };
        }
        catch {
            return { sessionCwd: effectiveCwd, leadRoot: effectiveCwd };
        }
    };
    const ownedLaneRefusal = async (workspace, session, change, turn, calls, codeChanged, retainedTicks, agent) => {
        const parity = readParityReport();
        const uncertified = ['task-progress', 'lane-assignment'].some((group) => retiredGateIssue(parity.report, parity.error, shippedParityReportPath(), group) !==
            undefined);
        if (uncertified)
            return undefined;
        const managed = await executionService
            .checkpointContext(workspace, session, journal.time())
            .catch(() => undefined);
        const decision = await evaluateOwnedLaneGate({
            workspace,
            change,
            calls,
            turn,
            codeChanged,
            session,
            assignments: [...laneAssignmentsFor(session, change).values()],
            checkpointRoot: agent.session.header.cwd ?? workspace,
            resolvePaths: () => lanePathsFor(agent, workspace),
            ...(retainedTicks === undefined ? {} : { retainedTicks: [...retainedTicks] }),
            ...(managed === undefined ? {} : { managed }),
        });
        return decision.decision === 'refuse' ? decision.steer : undefined;
    };
    const metricsFor = (session, turn) => {
        const existing = turnMetrics.get(session);
        if (existing !== undefined && existing.turn === turn)
            return existing;
        const fresh = { turn, toolCalls: 0, written: 0, workers: 0, ticked: new Map() };
        turnMetrics.set(session, fresh);
        return fresh;
    };
    /** Notify the optional observer after one journal record was durably appended. */
    const notifyJournalAppended = (workspace, record, evaluations) => {
        const observer = observers?.journalAppended;
        notifyObserver(observer === undefined
            ? undefined
            : () => observer(workspace, structuredClone(record), structuredClone(evaluations)));
    };
    /** Record one engine-only evaluation in the same journal the recorder writes. */
    const recordEngineEvaluation = async (workspace, session, turn, kind, subject, summary, rows) => {
        const { record: bounded } = journal.record({
            at: journal.time(),
            session,
            ...(turn === undefined ? {} : { turn }),
            kind,
            subject,
            summary,
            bytes: Buffer.byteLength(summary, 'utf8'),
            truncated: false,
            ...(rows.length === 0 ? {} : { triggers: rows }),
        });
        healthFor(workspace).markEvent(bounded.at);
        sessionEventAt.set(session, bounded.at);
        const result = await journal.append(workspace, bounded);
        if (!result.ok) {
            healthFor(workspace).setJournalWritable(false);
            healthFor(workspace).recordError(result.error);
        }
        else
            notifyJournalAppended(workspace, bounded, rows);
    };
    const recordNow = async (workspace, input, event, cancelled, deferReviewDispatch = false, skipRecovery = false, requestedAt) => {
        // A stopped turn starts no review: every asynchronous step below re-checks
        // the caller's signal before a trigger may create or persist a run.
        const stopped = () => cancelled?.() === true;
        const eventRequestedAt = requestedAt ?? journal.time();
        const explicitTargets = new Map();
        const health = healthFor(workspace);
        activeSession.set(workspace, input.session);
        const entrySessionGeneration = sessionGeneration(input.session);
        await loadDefinitions(workspace);
        const workspaceDefinitions = definitionsByWorkspace.get(workspace) ?? [];
        const definitionEvents = definitionEventsOf(input, event, workspace);
        const activeTriggerKinds = new Set(workspaceDefinitions
            .filter((definition) => definition.trigger.mode === 'active')
            .map((definition) => definition.trigger.kind));
        // Observational fast lane: events that cannot match any active definition
        // never pay recovery, history verification or workspace admission. They
        // still evaluate shadow triggers, attribute writes and journal the event.
        const observational = event.kind !== 'fs.change' &&
            definitionEvents.every((definitionEvent) => !activeTriggerKinds.has(definitionEvent.kind));
        if (observational) {
            if (stopped())
                return;
            const sessionSeen = seen.get(input.session) ?? new Map();
            seen.set(input.session, sessionSeen);
            const records = evaluateEvent(installedTriggers(), event, sessionSeen, true, input.at);
            const definitionRows = [];
            const metrics = input.turn === undefined ? undefined : turnMetrics.get(input.session);
            for (const definitionEvent of definitionEvents) {
                const rows = await evaluateDefinitions(workspaceDefinitions, definitionEvent, {
                    resolveApplicability: (definition) => {
                        if (definition.trigger.applicability === 'code-write') {
                            if (rootSessions.get(input.session) !== true)
                                return false;
                            const calls = (sessionToolCalls.get(input.session) ?? []).filter((call) => call.turn === undefined || call.turn === input.turn);
                            return (lastCodeWriteAt(calls, workspace) !== undefined ||
                                (metrics?.turn === input.turn && metrics?.lastWriteAt !== undefined));
                        }
                        if (definition.trigger.applicability !== 'checkpoint-required')
                            return undefined;
                        if (rootSessions.get(input.session) !== true)
                            return false;
                        const current = input.turn !== undefined && metrics !== undefined && metrics.turn === input.turn
                            ? metrics
                            : undefined;
                        return checkpointRequired({
                            toolCalls: current?.toolCalls ?? 0,
                            ...(current?.lastTool === undefined ? {} : { lastTool: current.lastTool }),
                            ...(current?.lastAskOutcome === undefined
                                ? {}
                                : { lastAskOutcome: current.lastAskOutcome }),
                            written: current?.written ?? 0,
                            workers: current?.workers ?? 0,
                            minToolCalls: checkpointApplicability.minToolCalls,
                            requireWrite: checkpointApplicability.requireWrite,
                        });
                    },
                    isDuplicate: (key) => sessionSeen.has(key),
                    markKey: (key) => sessionSeen.set(key, input.at),
                });
                for (const row of rows) {
                    definitionRows.push({
                        id: `definition:${row.definition}`,
                        matched: row.matched,
                        reason: row.reason,
                        ...(row.path === undefined ? {} : { path: row.path }),
                        ...(row.filter === undefined ? {} : { filter: row.filter }),
                        ...(row.detail === undefined ? {} : { detail: row.detail }),
                        ...(row.runId === undefined ? {} : { runId: row.runId }),
                    });
                }
            }
            const conditionalDefinitions = workspaceDefinitions.filter((definition) => definition.trigger.condition !== undefined);
            const sessionWrites = sessionToolCalls.get(input.session) ?? [];
            const pendingChanges = attributedChangeNames(workspace, sessionWrites, input.turn);
            const sessionKey = `${workspace}\0${input.session}`;
            const known = involvedChangesBySession.get(sessionKey);
            const needsInvolvement = conditionalDefinitions.length > 0 || known !== undefined || pendingChanges.length > 0;
            if (needsInvolvement && (pendingChanges.length > 0 || known === undefined)) {
                const merged = await mergeInvolvement(workspace, input.session, pendingChanges, [
                    ...(known ?? []),
                ]);
                involvedChangesBySession.set(sessionKey, new Set(merged.changes));
            }
            if (pendingChanges.length > 0) {
                const writes = specWritesBySession.get(sessionKey) ?? {
                    turn: input.turn,
                    changes: new Set(),
                };
                if (writes.turn !== input.turn) {
                    writes.turn = input.turn;
                    writes.changes.clear();
                }
                for (const change of pendingChanges)
                    writes.changes.add(change);
                specWritesBySession.set(sessionKey, writes);
            }
            const evaluations = [...records, ...definitionRows];
            const { record: bounded } = journal.record({
                ...input,
                ...(evaluations.length === 0 ? {} : { triggers: evaluations }),
            });
            health.markEvent(bounded.at);
            sessionEventAt.set(input.session, bounded.at);
            void journal.append(workspace, bounded).then((result) => {
                if (result.ok) {
                    notifyJournalAppended(workspace, bounded, evaluations);
                    return;
                }
                health.setJournalWritable(false);
                health.recordError(result.error);
                console.error(`workflows: the session journal could not be written (${result.error})`);
            });
            watchChanges(workspace);
            return;
        }
        if (!skipRecovery)
            await recoverIfNeeded(workspace);
        // A watcher event must never persist a partial map over the rows a restart
        // had already saved for other changes.
        await ensureDueLoaded(workspace);
        const trace = phaseTrace(input.session);
        const seed = () => seedTriggerIdentities(workspace, input.session, stopped);
        try {
            // The seed runs whether or not a step trace is open; only its timing is
            // conditional, so a missing trace can never skip restoring identities.
            await (trace === undefined ? seed() : trace.measure('history-seeding', seed));
        }
        catch {
            // A later event retries the seed; evaluation still proceeds.
        }
        if (stopped())
            return;
        const sessionSeen = seen.get(input.session) ?? new Map();
        seen.set(input.session, sessionSeen);
        if ((definitionsByWorkspace.get(workspace) ?? []).some((definition) => definition.trigger.mode === 'active')) {
            try {
                await ensureAuth();
            }
            catch {
                // A run start is suppressed and journaled if the key cannot load.
            }
        }
        // Prepare verified run history outside the shared hold: only the final
        // freshness/cancellation check and reservation belong under it.
        const prepareKnown = async () => {
            if (storedAuth === undefined)
                return undefined;
            const preparedAuth = storedAuth;
            try {
                const read = () => stableRunsCached(workspace, preparedAuth, stopped);
                return trace === undefined
                    ? await read()
                    : await trace.measure('history-verification', read);
            }
            catch {
                return undefined;
            }
        };
        let preparedKnown = await prepareKnown();
        if (stopped())
            return;
        let releaseAdmission = async () => undefined;
        let acquiredHold = false;
        for (let attempt = 0; attempt < 64; attempt += 1) {
            const recordWait = trace?.begin('shared-wait');
            releaseAdmission = await acquireAdmission(workspace, {
                session: input.session,
                ...(input.turn === undefined ? {} : { turn: input.turn }),
            });
            if (recordWait !== undefined)
                trace?.end(recordWait);
            acquiredHold = true;
            // A stop that lands while this event waits for shared access starts nothing.
            if (stopped()) {
                await releaseAdmission();
                return;
            }
            if (storedAuth === undefined)
                break;
            const expected = preparedKnown?.revision;
            const fresh = preparedKnown?.stable === true &&
                expected !== undefined &&
                (await readRunStoreProof(workspace, stopped)
                    .then((proof) => proof.complete && proof.revision === expected)
                    .catch(() => false));
            if (fresh)
                break;
            await releaseAdmission();
            acquiredHold = false;
            if (stopped())
                return;
            preparedKnown = await prepareKnown();
        }
        if (!acquiredHold)
            return;
        const recordHold = trace?.begin('shared-hold');
        try {
            let stableKnownCache = preparedKnown;
            const stableKnownNow = async () => (stableKnownCache ??= {
                runs: [],
                generations: new Map(),
                stable: storedAuth === undefined,
            });
            let startedThisEvent = 0;
            const records = evaluateEvent(installedTriggers(), event, sessionSeen, true, input.at);
            const metrics = input.turn === undefined ? undefined : turnMetrics.get(input.session);
            // The checked-task delta names the task a task-review run reads. It is
            // computed here, not added to the observed fs.change event.
            const changedName = event.kind === 'fs.change'
                ? /^openspec\/changes\/([^/]+)\//u.exec(event.subject)?.[1]
                : undefined;
            // A watcher notification is attributed to whichever session is active at
            // delivery time; it is content, not proof this session made the edit.
            const taskReviewTaskIds = changedName !== undefined && /(?:^|\/)tasks\.md$/u.test(event.subject)
                ? await checkedTaskDelta(workspace, input.session, changedName, event.subject, event.change === 'created')
                : [];
            // Lane-first selection over every checked task of the change: every
            // checked task of a resolvable section without a current PASS is one unit
            // covering the section's checked tasks.
            const taskReviewUnits = taskReviewTaskIds.length > 0 && changedName !== undefined
                ? await reviewUnits(workspace, changedName)
                : undefined;
            // A plan edit removes work as well as adds it: reconcile the change's task
            // rows from the evaluated plan even when no task was newly checked.
            if (changedName !== undefined &&
                /(?:^|\/)tasks\.md$/u.test(event.subject) &&
                storedAuth !== undefined) {
                const reconciledUnits = taskReviewUnits ?? (await reviewUnits(workspace, changedName).catch(() => undefined));
                if (reconciledUnits !== undefined) {
                    const title = (definitionsByWorkspace.get(workspace) ?? []).find((entry) => entry.id === 'task-review')?.name ?? 'task-review';
                    dueReviewsByWorkspace.set(workspace, reconcileDueReviews(dueReviewsByWorkspace.get(workspace) ?? [], changedName, 'task-review', 'tasks', taskDueRowsOf(input.session, changedName, title, reconciledUnits), new Date(journal.time()).toISOString()));
                    persistDueReviews(workspace);
                }
            }
            const definitionRows = [];
            const conditionalDefinitions = (definitionsByWorkspace.get(workspace) ?? []).filter((definition) => definition.trigger.condition !== undefined);
            // The session's latest change, shared by the condition context and the
            // run context a conditional turn-close run records. A write made in this
            // turn is attributed immediately: the fs watcher debounces and its event
            // would arrive after the close. OpenSpec writes are tracked from the
            // observed write/edit calls because the code-write metrics exclude them.
            const sessionWrites = sessionToolCalls.get(input.session) ?? [];
            const pendingChanges = attributedChangeNames(workspace, sessionWrites, input.turn);
            const sessionKey = `${workspace}\0${input.session}`;
            const known = involvedChangesBySession.get(sessionKey);
            // The merge-write shares the batch start's queue and re-reads the record
            // inside it, so a concurrent start's change is never replaced by this
            // handler's snapshot.
            const needsInvolvement = conditionalDefinitions.length > 0 || known !== undefined || pendingChanges.length > 0;
            const involvedSet = new Set(needsInvolvement
                ? (await mergeInvolvement(workspace, input.session, pendingChanges, [...(known ?? [])]))
                    .changes
                : []);
            if (needsInvolvement)
                involvedChangesBySession.set(sessionKey, involvedSet);
            if (pendingChanges.length > 0) {
                const writes = specWritesBySession.get(sessionKey) ?? {
                    turn: input.turn,
                    changes: new Set(),
                };
                if (writes.turn !== input.turn) {
                    writes.turn = input.turn;
                    writes.changes.clear();
                }
                for (const change of pendingChanges)
                    writes.changes.add(change);
                specWritesBySession.set(sessionKey, writes);
            }
            // A persisted involvement outlives the change's archive: an archived or
            // deleted change is not involved, so no conditional definition (the
            // whole-spec review) starts a round for it.
            const activeChanges = involvedSet.size === 0 ? undefined : await activeChangeNames(workspace);
            const involvedChanges = activeChanges === undefined
                ? []
                : [...involvedSet].filter((change) => activeChanges.has(change));
            const specWrites = specWritesBySession.get(sessionKey);
            const changedSpecFor = (change) => change !== undefined &&
                specWrites !== undefined &&
                specWrites.turn === input.turn &&
                specWrites.changes.has(change);
            const conditionsFor = async (definitionEvent, change) => {
                if (conditionalDefinitions.length === 0)
                    return undefined;
                const conditionChange = definitionEvent.name ?? change;
                // The worktree digest runs git on every close; only a predicate that
                // reads it pays that cost.
                const needsWorktree = conditionalDefinitions.some((definition) => conditionNeedsWorktree(definition.trigger.condition));
                // The shared readiness reads Git and the review stores, so only a
                // matching integration condition pays that cost.
                const needsIntegration = conditionChange !== undefined &&
                    conditionalDefinitions.some((definition) => conditionNeedsIntegration(definition.trigger.condition) &&
                        triggerEventMatches(definition, definitionEvent));
                const integrationReady = conditionChange !== undefined && needsIntegration
                    ? await integrationReadinessOf(workspace, conditionChange).then((readiness) => readiness.ready, () => false)
                    : undefined;
                let conditionContext;
                try {
                    conditionContext = await buildConditionContext({
                        workspace,
                        ...(conditionChange === undefined ? {} : { change: conditionChange }),
                        ...(integrationReady === undefined ? {} : { integrationReady }),
                        event: {
                            kind: definitionEvent.kind,
                            ...(definitionEvent.tool === undefined ? {} : { tool: definitionEvent.tool }),
                            ...(definitionEvent.command === undefined
                                ? {}
                                : { command: definitionEvent.command }),
                            ...(definitionEvent.path === undefined ? {} : { path: definitionEvent.path }),
                        },
                        ...(needsWorktree ? { runGit: defaultGit } : {}),
                        // Involvement is retained by session and change: a review condition
                        // must still fire on a later turn that writes nothing new.
                        involved: conditionChange !== undefined,
                        changedSpec: changedSpecFor(change),
                    });
                }
                catch (error) {
                    // A malformed context is an error state, not a false condition: the
                    // cause stays in health and every condition-bearing definition reports
                    // error instead of a predicate that simply did not hold. An
                    // unconditional definition must still be evaluated for this event.
                    publishListenerError(workspace, error);
                    return { conditionError: 'the condition context could not be built' };
                }
                return { conditions: evaluateConditions(conditionalDefinitions, conditionContext) };
            };
            const evaluationChanges = involvedChanges.length === 0 ? [undefined] : involvedChanges;
            const workspaceDefinitions = definitionsByWorkspace.get(workspace) ?? [];
            // Unconditional definitions run once per event; only a condition-bearing
            // definition is evaluated again for each involved change.
            const conditionalOnlyDefinitions = workspaceDefinitions.filter((definition) => definition.trigger.condition !== undefined);
            for (const definitionEvent of definitionEventsOf(input, event, workspace)) {
                for (const [changeIndex, currentChange] of evaluationChanges.entries()) {
                    const conditionDecision = await conditionsFor(definitionEvent, currentChange);
                    const candidates = changeIndex === 0 ? workspaceDefinitions : conditionalOnlyDefinitions;
                    // A settled whole-scope unit starts no reviewer. Gather the settlement
                    // only for active review definitions this event already matches, then
                    // suppress the definition for the event and record why; an ordinary
                    // event pays no digest work.
                    const suppressed = new Map();
                    for (const definition of candidates) {
                        if (definition.trigger.mode === 'shadow')
                            continue;
                        const suppressedStep = wholeScopeReviewStepOf(definition);
                        if (suppressedStep === undefined)
                            continue;
                        // A workflow that collects evidence before its review still starts;
                        // only a definition whose activated step is the review is suppressed.
                        if (definition.steps[0]?.executor !== 'review')
                            continue;
                        if (!triggerEventMatches(definition, definitionEvent))
                            continue;
                        const suppressedChange = definitionEvent.name ??
                            triggerCapture(definition, definitionEvent) ??
                            (definition.trigger.condition === undefined ? undefined : currentChange);
                        if (suppressedChange === undefined)
                            continue;
                        const settled = await settledWholeScopeOf(workspace, definition, suppressedStep, suppressedChange, reviewTimeoutMs());
                        if (settled !== undefined) {
                            // A matching PASS or older verdict suppresses the event start,
                            // but an unconsumed explicit retry of this session still owns its
                            // resume. The full matcher decides: a foreign or ineligible run
                            // must not lift the suppression and start a fresh local round.
                            const auth = storedAuth;
                            const runs = auth === undefined ? [] : (await stableKnownNow()).runs;
                            const published = await publishedReviewRunId(workspace, definition, suppressedStep, suppressedChange);
                            const reviewKey = reviewKeyOfContext(suppressedStep, { name: suppressedChange });
                            const retry = runs.filter((run) => run.context.explicitReview === true &&
                                run.context.explicitReviewConsumed !== true);
                            const explicitRetry = reviewKey === undefined
                                ? undefined
                                : resumeCandidateFor({
                                    runs: retry,
                                    definition,
                                    definitionVersion: definition.version,
                                    session: input.session,
                                    step: suppressedStep,
                                    reviewKey,
                                    ...(published === undefined ? {} : { publishedRunId: published }),
                                    ...(suppressedStep.review?.phase === 'integration'
                                        ? {
                                            enforceConflict: true,
                                            ...(await currentConflictAt(workspace, suppressedChange).then((conflictAt) => (conflictAt === undefined ? {} : { conflictAt }))),
                                        }
                                        : {}),
                                });
                            if (explicitRetry !== undefined) {
                                explicitTargets.set(`${definition.id}\0${suppressedChange}`, explicitRetry.id);
                            }
                            else {
                                suppressed.set(definition.id, { change: suppressedChange, settled });
                            }
                        }
                    }
                    const rows = await evaluateDefinitions(suppressed.size === 0
                        ? candidates
                        : candidates.filter((definition) => !suppressed.has(definition.id)), definitionEvent, {
                        // A newly checked task must reach the per-task live-run guard even
                        // when the whole-file content key was already seen for another
                        // task's run; the guard below still prevents duplicates.
                        ...(conditionDecision === undefined ? {} : conditionDecision),
                        isDuplicate: (key, definition) => definition?.id === 'task-review' && taskReviewTaskIds.length > 0
                            ? false
                            : sessionSeen.has(definition?.trigger.condition !== undefined && currentChange !== undefined
                                ? `${key}\0${currentChange}`
                                : key),
                        markKey: (key, definition) => sessionSeen.set(definition.trigger.condition !== undefined && currentChange !== undefined
                            ? `${key}\0${currentChange}`
                            : key, input.at),
                        startRun: async (definition, matched, capture) => {
                            const stableKnown = await stableKnownNow();
                            const knownRuns = stableKnown.runs;
                            if (!stableKnown.stable) {
                                return {
                                    ok: false,
                                    reason: 'the run history could not be read completely; no run was started; retry',
                                };
                            }
                            const runLimitReached = storedAuth !== undefined && atRunLimit(workspace, knownRuns);
                            // A suppressed start would drop the turn's obligation, so an
                            // unverified listing still admits; capacity overshoot is the
                            // lesser cost and stays filed as hardening.
                            const limited = () => storedAuth !== undefined &&
                                (runLimitReached || liveSlotCount(knownRuns) + startedThisEvent >= maxRuns);
                            // The router checks and marks a conditional definition's key with
                            // its change suffix; persistence, seeding, and release use the
                            // same effective identity.
                            const effectiveTriggerKey = (key) => key !== undefined &&
                                definition.trigger.condition !== undefined &&
                                currentChange !== undefined
                                ? `${key}\0${currentChange}`
                                : key;
                            const reviewStepOf = (entry) => entry.steps.find((step) => step.executor === 'review');
                            const createRunFor = async (context, cancelled) => {
                                const outcome = await startDefinitionRun(workspace, definition, matched, limited(), context, cancelled);
                                if (!outcome.ok || outcome.runId === undefined) {
                                    throw new Error(outcome.reason ?? 'the run was not started');
                                }
                                const auth = storedAuth;
                                const created = auth === undefined
                                    ? undefined
                                    : await readAuthenticatedRun(workspace, outcome.runId, auth);
                                if (created === undefined) {
                                    throw new Error(`run "${outcome.runId}" could not be authenticated after it started`);
                                }
                                return created;
                            };
                            const mapOutcome = (started) => {
                                if (started.kind === 'started') {
                                    return { ok: true, runId: started.run.id };
                                }
                                if (started.kind === 'live')
                                    return { ok: true, runId: started.run.id };
                                if (started.kind === 'stopped') {
                                    return { ok: false, reason: 'the turn was stopped' };
                                }
                                if (started.kind === 'skipped') {
                                    return { ok: false, reason: 'no eligible review unit for this change' };
                                }
                                if (started.kind === 'deferred') {
                                    return { ok: false, reason: started.reason };
                                }
                                if (started.kind === 'overflow') {
                                    return {
                                        ok: false,
                                        reason: SECTION_OVERFLOW_REASON,
                                    };
                                }
                                return { ok: false, reason: started.reason };
                            };
                            if (definition.id === 'task-review') {
                                // The watcher coalesces writes, so every newly checked task
                                // reaches one unit start; a section with two or more missing
                                // records is one unit instead of one run per task.
                                if (taskReviewTaskIds.length === 0) {
                                    return { ok: false, reason: 'no newly checked task in this tasks.md change' };
                                }
                                if (capture === undefined) {
                                    return { ok: false, reason: 'the change name was not captured from the path' };
                                }
                                let first;
                                let suppressed;
                                // Live-only coverage: an interrupted run with an open review
                                // step is never a duplicate here; the start helper resumes it.
                                const liveRuns = knownRuns.filter((run) => {
                                    if (run.definition.id !== 'task-review')
                                        return false;
                                    if (run.context.name !== capture)
                                        return false;
                                    if (run.status !== 'running' && run.status !== 'blocked')
                                        return false;
                                    if (!reviewStepPending(run, definition))
                                        return false;
                                    if (reviewLive(run) || reviewStarting.has(run.id))
                                        return true;
                                    const reviewStep = reviewStepOf(definition);
                                    const key = reviewStep === undefined
                                        ? undefined
                                        : reviewKeyOfContext(reviewStep, run.context);
                                    return (key !== undefined &&
                                        resumedReviewUnits.get(`${workspace}\u0000${run.definition.id}\u0000${key}`) === run.id);
                                });
                                const attempted = new Set();
                                // Task ids a review started by this event already covers: two
                                // sections can share a task (identical text hashes alike), and
                                // the pre-event live list does not see either start.
                                const startedCovered = new Set();
                                const taskIdsOf = (values) => Array.isArray(values.taskIds)
                                    ? values.taskIds.filter((id) => typeof id === 'string')
                                    : typeof values.taskId === 'string'
                                        ? [values.taskId]
                                        : [];
                                // A section that grew over the context limit while the start
                                // waited falls back to the refreshed section's missing tasks,
                                // including a task checked during the wait.
                                const refreshedMissingOf = async (sectionKey, fallback) => {
                                    const refreshed = await reviewUnits(workspace, capture);
                                    return (refreshed?.find((entry) => entry.section?.key === sectionKey)?.missing ??
                                        fallback);
                                };
                                const start = async (context) => {
                                    if (stopped())
                                        return { ok: false, reason: 'the turn was stopped' };
                                    const batchUnitKey = typeof context.section === 'string'
                                        ? `${String(context.name ?? '')}\u0000section:${context.section}`
                                        : typeof context.taskId === 'string'
                                            ? `${String(context.name ?? '')}\u0000task:${context.taskId}`
                                            : undefined;
                                    const auth = storedAuth;
                                    if (auth === undefined) {
                                        return {
                                            ok: false,
                                            reason: 'the host key is unavailable; no run was created',
                                        };
                                    }
                                    // Claim only once the start is about to dispatch; the batch's
                                    // claim lives until every queued path of that scan has run.
                                    const claimed = batchUnitKey !== undefined &&
                                        batchClaims.claim(workspace, definition.id, batchUnitKey, event.batch);
                                    if (batchUnitKey !== undefined && !claimed) {
                                        return { ok: false, reason: 'the unit already started in this batch' };
                                    }
                                    const started = await startOrResumeReview({
                                        workspace,
                                        sessionId: input.session,
                                        auth,
                                        definition,
                                        step: reviewStepOf(definition),
                                        activationStep: definition.steps[0],
                                        context,
                                        explicit: false,
                                        requestedAt: eventRequestedAt,
                                        cancelled,
                                        ...(deferReviewDispatch ? { deferred: REVIEW_START_DEFERRED_REASON } : {}),
                                        runs: knownRuns,
                                        historyComplete: stableKnown.stable,
                                        dedupeKey: effectiveTriggerKey(obligationDedupeKey(definition.id, definition.trigger, matched, typeof context.name === 'string' ? context.name : undefined)),
                                        create: createRunFor,
                                    });
                                    const outcome = mapOutcome(started);
                                    if (started.kind === 'started' && !started.resumed)
                                        startedThisEvent += 1;
                                    // A skipped automatic start leaves the checked unit due: the
                                    // panel needs the row now, not only at the next close. A
                                    // deferred start leaves the same row: its trigger key stays
                                    // unconsumed until an owner event supplies cancellation.
                                    if ((started.kind === 'skipped' || started.kind === 'deferred') &&
                                        capture !== undefined) {
                                        const dueTaskId = typeof context.taskId === 'string' ? context.taskId : undefined;
                                        const dueSection = typeof context.section === 'string' ? context.section : undefined;
                                        const dueTask = dueTaskId === undefined ? undefined : taskOf(workspace, capture, dueTaskId);
                                        const dueCovered = coveredTaskIds(context);
                                        // A section whose explicit command exceeds the bound is
                                        // offered as its per-task starts, never as a command the
                                        // explicit start would reject.
                                        if (dueSection !== undefined &&
                                            !reviewContextWithinBound({ ...context, explicitReview: true })) {
                                            for (const task of await refreshedMissingOf(dueSection, [])) {
                                                const row = taskOf(workspace, capture, task.id);
                                                recordDueReview(workspace, {
                                                    session: input.session,
                                                    change: capture,
                                                    definition: definition.id,
                                                    unit: 'tasks',
                                                    unitKey: `task:${task.id}`,
                                                    ...(row === undefined ? {} : { label: `${row.number} ${row.text}` }),
                                                    title: definition.name,
                                                    covered: [task.id],
                                                    command: reviewStartCommand(capture, definition.id, `task: ${JSON.stringify(task.id)}`),
                                                });
                                            }
                                        }
                                        else {
                                            recordDueReview(workspace, {
                                                session: input.session,
                                                change: capture,
                                                definition: definition.id,
                                                unit: 'tasks',
                                                ...(dueCovered.length === 0 ? {} : { covered: dueCovered }),
                                                ...(dueSection !== undefined
                                                    ? { unitKey: `section:${sectionRecordId(dueSection)}` }
                                                    : dueTaskId === undefined
                                                        ? {}
                                                        : { unitKey: `task:${dueTaskId}` }),
                                                ...(dueSection !== undefined
                                                    ? {
                                                        label: typeof context.sectionTitle === 'string'
                                                            ? context.sectionTitle
                                                            : dueSection,
                                                    }
                                                    : dueTask === undefined
                                                        ? {}
                                                        : { label: `${dueTask.number} ${dueTask.text}` }),
                                                title: definition.name,
                                                command: reviewStartCommand(capture, definition.id, dueSection !== undefined
                                                    ? `section: ${JSON.stringify(sectionSelector(dueSection))}`
                                                    : dueTaskId === undefined
                                                        ? undefined
                                                        : `task: ${JSON.stringify(dueTaskId)}`),
                                            });
                                        }
                                    }
                                    // Coverage is the returned run's persisted selection, not the
                                    // section's original ids: a refreshed start can drop a task
                                    // the next section still needs.
                                    if (started.kind === 'started' || started.kind === 'live') {
                                        for (const id of taskIdsOf(started.run.context))
                                            startedCovered.add(id);
                                    }
                                    if (outcome.ok) {
                                        first ??= outcome;
                                    }
                                    else {
                                        suppressed ??= outcome;
                                    }
                                    return outcome;
                                };
                                // Task identity hashes only the text, so two checked tasks with
                                // the same text share an id and must not start two runs.
                                const startTask = async (taskId) => {
                                    if (attempted.has(taskId) || startedCovered.has(taskId))
                                        return;
                                    attempted.add(taskId);
                                    const duplicate = liveRuns.find((run) => run.context.taskId === taskId ||
                                        (Array.isArray(run.context.taskIds) &&
                                            run.context.taskIds.includes(taskId)));
                                    if (duplicate !== undefined) {
                                        suppressed ??= {
                                            ok: false,
                                            reason: `a live run "${duplicate.id}" already covers task "${taskId}"`,
                                        };
                                        return;
                                    }
                                    if ((await start({ name: capture, taskId })).ok)
                                        startedCovered.add(taskId);
                                };
                                if (taskReviewUnits === undefined) {
                                    // An unreadable plan keeps the per-task start.
                                    for (const taskId of new Set(taskReviewTaskIds))
                                        await startTask(taskId);
                                }
                                else {
                                    for (const unit of taskReviewUnits) {
                                        // A unit starts only when one of its missing tasks is new.
                                        if (!unit.missing.some((task) => taskReviewTaskIds.includes(task.id))) {
                                            continue;
                                        }
                                        const section = unit.section;
                                        if (section === undefined) {
                                            for (const task of unit.missing)
                                                await startTask(task.id);
                                            continue;
                                        }
                                        const recordId = sectionRecordId(section.key);
                                        if (attempted.has(recordId))
                                            continue;
                                        attempted.add(recordId);
                                        // A run that covers only part of the section leaves the
                                        // expanded lane due: the section starts again through the
                                        // same unit key and the provider serializes the thread.
                                        const coveredIds = unit.covered.map((task) => task.id);
                                        const startedOverlap = coveredIds.some((id) => startedCovered.has(id));
                                        const covering = startedOverlap
                                            ? undefined
                                            : liveRuns.find((run) => 
                                            // A section run's taskId is its record id, not covered
                                            // work: its coverage is the task ids alone.
                                            coveredIds.every((id) => coveredTaskIds(run.context).includes(id)));
                                        if (startedOverlap || covering !== undefined) {
                                            suppressed ??= {
                                                ok: false,
                                                reason: startedOverlap
                                                    ? `a review started by this tasks.md change already covers a task in section "${section.key}"`
                                                    : `a live run "${covering?.id ?? ''}" already covers section "${section.key}"`,
                                            };
                                            continue;
                                        }
                                        const context = {
                                            name: capture,
                                            taskId: recordId,
                                            section: section.key,
                                            sectionTitle: section.title,
                                            taskIds: unit.covered.map((task) => task.id),
                                        };
                                        // The section identity is a required run key, not prompt
                                        // payload: over the limit the unit falls back per task. The
                                        // explicit-start bound reserves its extra context fields, so
                                        // the disabled close never offers a selector that start rejects.
                                        if (!reviewContextWithinBound(context)) {
                                            for (const task of await refreshedMissingOf(section.key, unit.missing)) {
                                                await startTask(task.id);
                                            }
                                            continue;
                                        }
                                        const outcome = await start(context);
                                        if (outcome.reason === SECTION_OVERFLOW_REASON) {
                                            // The section grew over the limit while the start waited:
                                            // review the refreshed missing tasks individually.
                                            for (const task of await refreshedMissingOf(section.key, unit.missing)) {
                                                await startTask(task.id);
                                            }
                                        }
                                    }
                                }
                                return (first ??
                                    suppressed ?? { ok: false, reason: 'the observational run was not started' });
                            }
                            const extraContext = definition.id === 'retro' &&
                                matched.turn !== undefined &&
                                matched.session !== undefined
                                ? {
                                    checkpoint: `.dsh/work-checkpoints/${sessionHash(String(matched.session))}/${String(matched.turn)}.json`,
                                }
                                : {};
                            // A conditional turn-close run records the change its condition
                            // evaluated, so change-scoped evidence can resolve there too.
                            const contextName = capture ??
                                (definition.trigger.condition === undefined ? undefined : currentChange);
                            if (stopped())
                                return { ok: false, reason: 'the turn was stopped' };
                            const context = contextName === undefined ? extraContext : { name: contextName, ...extraContext };
                            const auth = storedAuth;
                            if (auth === undefined) {
                                return { ok: false, reason: 'the host key is unavailable; no run was created' };
                            }
                            const batchClaimed = event.batch !== undefined &&
                                definition.settings.gate === 'review' &&
                                reviewStepOf(definition)?.review?.scope !== 'task' &&
                                contextName !== undefined;
                            if (batchClaimed &&
                                !batchClaims.claim(workspace, definition.id, `change:${String(contextName)}`, event.batch)) {
                                return { ok: false, reason: 'the unit already started in this batch' };
                            }
                            const started = await startOrResumeReview({
                                workspace,
                                sessionId: input.session,
                                auth,
                                definition,
                                step: reviewStepOf(definition),
                                activationStep: definition.steps[0],
                                context,
                                explicit: false,
                                runs: knownRuns,
                                historyComplete: stableKnown.stable,
                                requestedAt: eventRequestedAt,
                                ...(() => {
                                    const target = explicitTargets.get(`${definition.id}\0${String(context.name ?? '')}`);
                                    return target === undefined ? {} : { targetId: target };
                                })(),
                                cancelled,
                                ...(deferReviewDispatch && reviewStepOf(definition) !== undefined
                                    ? { deferred: REVIEW_START_DEFERRED_REASON }
                                    : {}),
                                dedupeKey: effectiveTriggerKey(obligationDedupeKey(definition.id, definition.trigger, matched, contextName)),
                                create: createRunFor,
                            });
                            const outcome = mapOutcome(started);
                            if (started.kind === 'started' && !started.resumed)
                                startedThisEvent += 1;
                            // A whole-scope unit the start left due (autostart off, refused,
                            // or failed) stays visible with the explicit start the gate names.
                            const dueStep = reviewStepOf(definition);
                            if (!outcome.ok &&
                                contextName !== undefined &&
                                definition.settings.gate === 'review' &&
                                dueStep !== undefined &&
                                dueStep.review?.scope !== 'task') {
                                // The gate's phase-specific reviewed-inputs digest is the whole-
                                // scope obligation identity a settlement must match to cover it.
                                const scopeDigest = await currentWholeScopeDigest(workspace, dueStep, contextName, reviewTimeoutMs()).catch(() => undefined);
                                const conflictAt = dueStep.review?.phase === 'integration'
                                    ? await currentConflictAt(workspace, contextName).catch(() => undefined)
                                    : undefined;
                                recordDueReview(workspace, {
                                    session: input.session,
                                    change: contextName,
                                    definition: definition.id,
                                    unit: dueStep.review?.phase === 'integration' ? 'integration' : 'spec',
                                    title: definition.name,
                                    ...(scopeDigest === undefined ? {} : { digest: scopeDigest }),
                                    ...(conflictAt === undefined ? {} : { conflictAt }),
                                    command: reviewStartCommand(contextName, definition.id),
                                });
                            }
                            if ((started.kind === 'skipped' || started.kind === 'deferred') &&
                                contextName !== undefined) {
                                skippedWholeScope.add(skippedWholeScopeKey(workspace, input.session, input.turn, contextName, definition.id));
                            }
                            return outcome;
                        },
                        resolveApplicability: (definition) => {
                            if (definition.trigger.applicability === 'code-write') {
                                // The verify definition observes only a turn that wrote code.
                                if (rootSessions.get(input.session) !== true)
                                    return false;
                                const calls = (sessionToolCalls.get(input.session) ?? []).filter((call) => call.turn === undefined || call.turn === input.turn);
                                return (lastCodeWriteAt(calls, workspace) !== undefined ||
                                    (metrics?.turn === input.turn && metrics?.lastWriteAt !== undefined));
                            }
                            if (definition.trigger.applicability !== 'checkpoint-required')
                                return undefined;
                            // The legacy checkpoint gate excludes subagent sessions.
                            if (rootSessions.get(input.session) !== true)
                                return false;
                            const current = input.turn !== undefined && metrics !== undefined && metrics.turn === input.turn
                                ? metrics
                                : undefined;
                            return checkpointRequired({
                                toolCalls: current?.toolCalls ?? 0,
                                ...(current?.lastTool === undefined ? {} : { lastTool: current.lastTool }),
                                ...(current?.lastAskOutcome === undefined
                                    ? {}
                                    : { lastAskOutcome: current.lastAskOutcome }),
                                written: current?.written ?? 0,
                                workers: current?.workers ?? 0,
                                minToolCalls: checkpointApplicability.minToolCalls,
                                requireWrite: checkpointApplicability.requireWrite,
                            });
                        },
                    });
                    for (const [definitionId, entry] of suppressed) {
                        const definition = candidates.find((candidate) => candidate.id === definitionId);
                        if (definition === undefined)
                            continue;
                        rows.push({
                            definition: definitionId,
                            trigger: definition.trigger.kind,
                            matched: true,
                            reason: 'run-suppressed',
                            detail: settledWholeScopeSuppression(definition, entry.change, entry.settled),
                        });
                    }
                    for (const row of rows) {
                        definitionRows.push({
                            id: `definition:${row.definition}`,
                            matched: row.matched,
                            reason: row.reason,
                            ...(row.path === undefined ? {} : { path: row.path }),
                            ...(row.filter === undefined ? {} : { filter: row.filter }),
                            ...(row.detail === undefined ? {} : { detail: row.detail }),
                            ...(row.runId === undefined ? {} : { runId: row.runId }),
                        });
                    }
                }
            }
            const evaluations = [...records, ...definitionRows];
            // A deferred observational run whose trigger later evaluates as not
            // applicable is completed so retention can prune it, never left blocked.
            // Skip it on an unstable read: a run cancelled during the final listing
            // must not be completed from the stale snapshot.
            // A stopped turn must not change durable run state either.
            if (stopped())
                return;
            const stableKnown = storedAuth === undefined ? undefined : await stableKnownNow();
            if (storedAuth !== undefined && stableKnown?.stable === true) {
                for (const row of definitionRows) {
                    if (row.reason !== 'not-applicable')
                        continue;
                    const definitionId = row.id.slice('definition:'.length);
                    const existing = stableKnown.runs.find((run) => run.definition.id === definitionId &&
                        run.session === input.session &&
                        (run.status === 'running' || run.status === 'blocked'));
                    if (existing === undefined)
                        continue;
                    await persistRun(workspace, completeNotApplicable(existing, input.at), storedAuth, stableKnown.generations.get(existing.id), entrySessionGeneration, existing.updatedAt, stopped);
                }
            }
            const { record: bounded } = journal.record({
                ...input,
                ...(evaluations.length === 0 ? {} : { triggers: evaluations }),
            });
            // The event was observed even if its record cannot be written.
            health.markEvent(bounded.at);
            sessionEventAt.set(input.session, bounded.at);
            void journal.append(workspace, bounded).then((result) => {
                if (result.ok) {
                    notifyJournalAppended(workspace, bounded, evaluations);
                    return;
                }
                health.setJournalWritable(false);
                health.recordError(result.error);
                console.error(`workflows: the session journal could not be written (${result.error})`);
            });
            watchChanges(workspace);
        }
        finally {
            if (recordHold !== undefined)
                trace?.end(recordHold);
            await releaseAdmission();
        }
    };
    /** Preserve observation order per session while definitions and keys load. */
    const recordQueues = new Map();
    /**
     * Turns whose stop signal has aborted. A queued watcher event looks this up
     * when it finally runs, so a user stop during the wait starts nothing.
     */
    const stoppedTurnKeys = new Set();
    /** Sessions whose restored executions were checked for a recovery milestone. */
    const executionRecoveryChecked = new Set();
    /** Latest goal/change event identity per session, so each change is a distinct milestone. */
    const executionGoalMilestoneSeen = new Map();
    /** A direct user stop also stops every managed execution owned by the session. */
    const stopManagedExecution = (workspace, sessionId) => {
        revokePreparedProtected({ workspace, session: sessionId }, 'the managed execution was stopped');
        if (!executionService.enabled)
            return;
        void executionService.stopSession(workspace, sessionId, 'owner_stop').catch(() => undefined);
    };
    /**
     * Turn signals already watched for the stop mark. The pre-step payload carries
     * the turn's cancellation signal from its first step, so a stop before the
     * close reaches the same set the queued starts read.
     */
    const watchedTurnSignals = new WeakSet();
    /** A turn's cancellation state, looked up by the turn that owns the start. */
    const turnCancelled = (sessionId, turn) => turn !== undefined && stoppedTurnKeys.has(`${sessionId}\u0000${turn}`);
    const ownerTurnStopped = (sessionId) => {
        const turn = turns.get(sessionId) ?? recoveredTurns.get(sessionId);
        return turn !== undefined && turnCancelled(sessionId, turn);
    };
    leadContinuationAllowed = (_workspace, rootSessionId) => {
        const turn = turns.get(rootSessionId) ?? recoveredTurns.get(rootSessionId);
        return turn === undefined ? true : !turnCancelled(rootSessionId, turn);
    };
    /**
     * Callers parked in a pre-step wait, by stop key. A stop releases them at once
     * so a queued turn leaves while its predecessor keeps the queue, instead of
     * waiting for that predecessor to finish.
     */
    const stopWaiters = new Map();
    /** Mark one turn stopped and wake every wait that turn still holds. */
    const markStopped = (stopKey) => {
        stoppedTurnKeys.add(stopKey);
        const separator = stopKey.indexOf('\u0000');
        const stoppedSessionId = separator < 0 ? stopKey : stopKey.slice(0, separator);
        const stoppedWorkspace = sessionWorkspaces.get(stoppedSessionId);
        if (stoppedWorkspace !== undefined)
            heavyTasks.fence(stoppedWorkspace);
        revokePreparedProtected({ session: stoppedSessionId }, 'the user stopped the turn');
        cancelSessionMutations(stoppedSessionId, 'the user stopped the turn');
        const waiters = stopWaiters.get(stopKey);
        if (waiters === undefined)
            return;
        stopWaiters.delete(stopKey);
        for (const release of [...waiters])
            release();
    };
    /**
     * A wait a stop can end early. `woken` settles on the turn's stop key or the
     * caller's own signal, whichever comes first; `done` unregisters it.
     */
    const parkStop = (session, turn, signal) => {
        let release;
        const woken = new Promise((resolve) => {
            release = resolve;
        });
        const stopKey = turn === undefined ? undefined : `${session}\u0000${turn}`;
        const cleared = () => {
            if (stopKey === undefined)
                return;
            stopWaiters.get(stopKey)?.delete(release);
        };
        if (signal?.aborted === true)
            release();
        else
            signal?.addEventListener('abort', release, { once: true });
        if (stopKey !== undefined) {
            const waiters = stopWaiters.get(stopKey) ?? new Set();
            waiters.add(release);
            stopWaiters.set(stopKey, waiters);
        }
        return {
            woken,
            done: () => {
                cleared();
                signal?.removeEventListener('abort', release);
            },
        };
    };
    /**
     * The step whose phase trace is still open, per session. A step's trace stays
     * open past its own pre-step listener so the tool listeners it spans record
     * their own pairs into the same trace.
     */
    const stepTraces = new Map();
    /** The open trace of one session, if a step is being measured there. */
    const phaseTrace = (session) => stepTraces.get(session)?.trace;
    /** Start measuring one step; the trace reads the journal's own clock. */
    const beginStepPhases = (session, turn, step) => {
        const trace = new PhaseTrace(() => journal.time());
        stepTraces.set(session, { turn, step, trace });
        return trace;
    };
    /**
     * Journal one step's paired marks and close its trace. An unfinished pair is
     * journaled with its start only, so an interrupted step stays distinguishable
     * from a measured zero.
     */
    const flushStepPhases = (workspace, session) => {
        const open = stepTraces.get(session);
        if (open === undefined)
            return;
        stepTraces.delete(session);
        // Snapshot only after the events already queued for this session have run,
        // and keep the telemetry append outside the event queue so a slow journal
        // write never delays the next step or reorders observed events.
        const previous = recordQueues.get(session) ?? Promise.resolve();
        void previous
            .catch(() => undefined)
            .then(async () => {
            const { spans, dropped } = open.trace.snapshot();
            if (spans.length === 0)
                return;
            const interrupted = open.trace.unfinished();
            const summary = `step ${String(open.step)} ${interrupted ? 'interrupted' : 'measured'}`;
            const { record: bounded } = journal.record({
                at: journal.time(),
                session,
                turn: open.turn,
                step: open.step,
                kind: 'agent/step-phases',
                subject: interrupted ? 'interrupted' : 'complete',
                summary,
                bytes: Buffer.byteLength(summary, 'utf8'),
                truncated: dropped,
                phases: spans,
            });
            const result = await journal.append(workspace, bounded);
            if (result.ok) {
                notifyJournalAppended(workspace, bounded, []);
                return;
            }
            healthFor(workspace).setJournalWritable(false);
            healthFor(workspace).recordError(result.error);
        })
            .catch(() => undefined);
    };
    const record = (workspace, input, event, cancelled, deferReviewDispatch = false, skipRecovery = false, requestedAt) => {
        // The originating event's arrival precedes any wait behind an earlier event.
        const arrivalAt = requestedAt ?? journal.time();
        batchClaims.begin(workspace, event.batch);
        const inputSession = input.session;
        const inputTurn = input.turn;
        // Observed to queued: the wait behind earlier events of the same session.
        const trace = phaseTrace(inputSession);
        const queueWait = trace?.begin('queue-wait');
        const previous = recordQueues.get(inputSession) ?? Promise.resolve();
        const stop = cancelled === undefined
            ? undefined
            : cancelled()
                ? { woken: Promise.resolve(), done: () => undefined }
                : parkStop(inputSession, inputTurn);
        // The chain always waits for its predecessor so surviving events stay in
        // order; a stopped caller leaves early, and its abandoned slot is skipped
        // when the predecessor finally clears.
        const chain = previous
            .catch(() => undefined)
            .then(async () => {
            stop?.done();
            if (queueWait !== undefined)
                trace?.end(queueWait);
            try {
                if (cancelled?.() === true)
                    return;
                const resolvedInput = 'prepare' in input ? await input.prepare() : input;
                if (cancelled?.() === true)
                    return;
                await recordNow(workspace, resolvedInput, event, cancelled, deferReviewDispatch, skipRecovery, arrivalAt);
            }
            catch (error) {
                publishListenerError(workspace, error);
            }
            finally {
                batchClaims.finish(workspace, event.batch);
            }
        })
            .catch(() => undefined);
        recordQueues.set(inputSession, chain);
        void chain.then(() => {
            if (recordQueues.get(inputSession) === chain)
                recordQueues.delete(inputSession);
        });
        if (stop === undefined)
            return chain;
        // Early completion for the stopped caller; the queue chain keeps waiting.
        return Promise.race([
            chain,
            stop.woken.then(() => {
                if (queueWait !== undefined)
                    trace?.end(queueWait);
            }),
        ]);
    };
    // One change-tree watcher per workspace; it starts on the workspace's first
    // observed event and attributes a change to the session active there.
    const watchChanges = (workspace) => {
        // A review snapshot is a disposable frozen checkout: watching its change
        // tree only leaks a file watcher per snapshot and reports its own teardown.
        const normalized = workspace.replaceAll('\\', '/').toLowerCase();
        const snapshots = `/${SNAPSHOT_DIR}/`.toLowerCase();
        if (normalized.includes(snapshots) || normalized.endsWith(snapshots.slice(0, -1)))
            return;
        if (watchers.has(workspace) || watching.has(workspace))
            return;
        watching.add(workspace);
        let watchFailed = false;
        void startFsChangeWatcher({
            workspace,
            fs: services.fs,
            onChange: measuredCallback(handlerLatency, 'fs/change', async (event) => {
                if (pluginDisposed)
                    return;
                const eventRequestedAt = journal.time();
                // A live review must see any file mutation, including one restored
                // before settle; the per-workspace epoch is its cheap proof.
                // An approval is a review output, not a reviewed input; it must not
                // invalidate the live review that published it.
                const changedPath = event.path.replaceAll('\\\\', '/');
                const workflowStatePath = changedPath.startsWith('.dsh/workflows/') || changedPath.includes('/.dsh/workflows/');
                if (!workflowStatePath)
                    bumpWorkspaceExternalActivity(workspace);
                const approvalChange = /^openspec\/changes\/([^/]+)\/reviews\//u.exec(changedPath)?.[1];
                if (approvalChange === undefined) {
                    mutationEpochs.set(workspace, (mutationEpochs.get(workspace) ?? 0) + 1);
                }
                // A portable approval publication can supply the last required current
                // evidence for another session's waiting task review.
                if (approvalChange !== undefined)
                    void advanceEligibleCompletion(workspace, approvalChange);
                const session = activeSession.get(workspace);
                if (session === undefined)
                    return;
                // A reload clears the in-memory turn map while a turn may still be
                // open: recover its boundary from the durable journal for attribution
                // only. With neither a live map entry nor a durable open boundary the
                // event cannot be bound to a cancellation state, so its review start is
                // deferred until an owner event supplies one (the edit still journals
                // and reconciles due work). The recovered turn must not enter the live
                // map, or the pre-step would mistake it for a turn it already saw and
                // skip the implementation fingerprint.
                const liveTurn = turns.get(session);
                // Capture the owner's state when the edit arrives: a running-to-idle
                // transition during the journal read must not turn a possibly-stopped
                // turn into an ordinary idle auto-start.
                const ownerWasRunning = services.agents.get(session)?.status === 'running';
                const turn = liveTurn ?? (await journalTurnOf(workspace, session));
                if (turn !== undefined && liveTurn === undefined)
                    recoveredTurns.set(session, turn);
                const summary = `${event.change} ${event.path}`;
                record(workspace, {
                    at: journal.time(),
                    session,
                    ...(turn === undefined ? {} : { turn }),
                    kind: 'fs.change',
                    subject: event.path,
                    summary,
                    bytes: Buffer.byteLength(summary, 'utf8'),
                    truncated: false,
                }, {
                    kind: 'fs.change',
                    subject: event.path,
                    change: event.change,
                    ...(event.hash === undefined ? {} : { hash: event.hash }),
                    batch: event.batch,
                }, 
                // The originating turn's cancellation, read when the queued event
                // finally runs rather than when it was observed.
                turn === undefined ? undefined : () => stoppedTurnKeys.has(`${session}\u0000${turn}`), 
                // No turn binding while the owner may be executing one: this event
                // has no cancellation key to recheck, so leave its review start due
                // until an owner event supplies one. An idle session has no stop to
                // miss, so an external edit keeps its ordinary auto-start.
                liveTurn === undefined && turn === undefined && ownerWasRunning, false, eventRequestedAt);
            }),
            onError: (error) => {
                if (pluginDisposed)
                    return;
                watchFailed = true;
                watchHealthy.set(workspace, false);
                healthFor(workspace).recordError(error);
                healthFor(workspace).setListenerCount(publishedListenerCount(workspace));
                console.error(`workflows: the change watcher reported an error (${error.message})`);
            },
            onRescan: (reason) => {
                if (pluginDisposed)
                    return;
                healthFor(workspace).recordError(new Error(reason));
            },
        })
            .then((watcher) => {
            if (pluginDisposed) {
                void watcher.dispose();
                return;
            }
            watching.delete(workspace);
            watchers.set(workspace, watcher);
            watchHealthy.set(workspace, !watchFailed);
            healthFor(workspace).setListenerCount(publishedListenerCount(workspace));
        })
            .catch((error) => {
            if (pluginDisposed)
                return;
            watching.delete(workspace);
            watchHealthy.set(workspace, false);
            healthFor(workspace).recordError(error);
            healthFor(workspace).setListenerCount(publishedListenerCount(workspace));
            console.error(`workflows: the change watcher could not start (${error instanceof Error ? error.message : String(error)})`);
        });
    };
    listen(() => measuredOn('agent/pre-step', async (payload, next) => {
        const eventRequestedAt = journal.time();
        let workspace;
        let trace;
        let beforeOperation;
        /**
         * Delegate with the listener's own work paired on each side of `next()`.
         * Every exit path uses this, so a stop can never leave a start mark open.
         */
        const delegate = async () => {
            if (beforeOperation !== undefined) {
                trace?.end(beforeOperation);
                beforeOperation = undefined;
            }
            const result = await next();
            const afterOperation = trace?.begin(listenerAfterPhase('agent/pre-step'));
            try {
                return result;
            }
            finally {
                if (afterOperation !== undefined)
                    trace?.end(afterOperation);
            }
        };
        try {
            const session = payload.agent.session;
            workspace = workspaceFor(services, session);
            // The turn's cancellation signal exists from the first pre-step: mark the
            // stop key here, not only at the close, so a queued start that observes
            // it after a stop never commits a resume or dispatches a reviewer.
            const stopKey = `${String(session.id)}\u0000${String(payload.turn)}`;
            const preStepSignal = payload.signal;
            const preStepSessionId = String(session.id);
            const stopSignalHandler = () => {
                markStopped(stopKey);
                if (workspace !== undefined)
                    stopManagedExecution(workspace, preStepSessionId);
            };
            if (preStepSignal !== undefined && !watchedTurnSignals.has(preStepSignal)) {
                watchedTurnSignals.add(preStepSignal);
                if (preStepSignal.aborted)
                    stopSignalHandler();
                else
                    preStepSignal.addEventListener('abort', stopSignalHandler, {
                        once: true,
                    });
            }
            if (workspace !== undefined) {
                const activeWorkspace = workspace;
                const sessionId = String(session.id);
                // Close the previous step's pairs before this one starts measuring.
                flushStepPhases(activeWorkspace, sessionId);
                trace = beginStepPhases(sessionId, payload.turn, payload.step);
                beforeOperation = trace.begin(listenerBeforePhase('agent/pre-step'));
                const previousTurn = turns.get(sessionId);
                turns.set(sessionId, payload.turn);
                const incomingText = lastUserText(payload.messages);
                const syntheticPendingStep = previousTurn === payload.turn &&
                    (incomingText === undefined || incomingText === PENDING_CLOSE_STEER);
                if (syntheticPendingStep) {
                    const stepEpochKey = closeStepEpochKey(activeWorkspace, sessionId, payload.turn);
                    pendingCloseStepEpochs.set(stepEpochKey, (pendingCloseStepEpochs.get(stepEpochKey) ?? 0) + 1);
                }
                if (!syntheticPendingStep)
                    bumpExternalActivity(activeWorkspace, sessionId);
                recoveredTurns.delete(sessionId);
                turnSteps.set(sessionId, payload.step);
                metricsFor(sessionId, payload.turn);
                const origin = session.header.origin === 'subagent' ? 'subagent' : 'root';
                if (origin === 'root' && executionService.enabled) {
                    try {
                        executionService.registerWorkspace(activeWorkspace);
                        const recoveryKey = `${activeWorkspace}\u0000${sessionId}`;
                        if (!executionRecoveryChecked.has(recoveryKey)) {
                            executionRecoveryChecked.add(recoveryKey);
                            void runInBackground(activeWorkspace, 'execution-recovery', () => executionService.recordRecovery(activeWorkspace, sessionId)).catch(() => undefined);
                        }
                        let goalEpochValue;
                        try {
                            const continuity = optionalService('goalContinuityStatus');
                            const rawEpoch = continuity?.epochFor?.(payload.agent);
                            if (isRecord(rawEpoch) &&
                                typeof rawEpoch.goalId === 'string' &&
                                typeof rawEpoch.objectiveDigest === 'string' &&
                                typeof rawEpoch.materialCounter === 'number') {
                                goalEpochValue = `${rawEpoch.goalId}:${String(rawEpoch.materialCounter)}:${rawEpoch.objectiveDigest}`;
                            }
                        }
                        catch {
                            goalEpochValue = undefined;
                        }
                        const events = session.snapshotEvents();
                        if (Array.isArray(events)) {
                            let eventTurn = 0;
                            let latestGoalChange;
                            const ownerIntake = ownerIntakeFor(activeWorkspace);
                            for (const [index, event] of events.entries()) {
                                if (!isRecord(event))
                                    continue;
                                const data = isRecord(event.data) ? event.data : undefined;
                                if (event.type === 'turn/start') {
                                    if (typeof data?.turn === 'number')
                                        eventTurn = data.turn;
                                    continue;
                                }
                                if (event.type === 'goal/change') {
                                    const id = `${typeof event.seq === 'number' ? String(event.seq) : String(index)}:${typeof data?.operation === 'string' ? data.operation : 'change'}`;
                                    latestGoalChange = id;
                                    continue;
                                }
                                if (event.type !== 'user/message' || data === undefined)
                                    continue;
                                const source = isRecord(data.source) ? data.source : undefined;
                                const direct = source?.kind === 'user';
                                const clarification = source?.kind === 'user-question-reply';
                                if (!direct && !clarification)
                                    continue;
                                const turn = typeof data.turn === 'number' ? data.turn : eventTurn;
                                if (turn !== payload.turn)
                                    continue;
                                const sequence = typeof event.seq === 'number' ? String(event.seq) : String(index);
                                const eventId = direct ? `user:${sequence}` : `clarification:${sequence}`;
                                const text = typeof data.text === 'string' ? data.text : contentText(data.content);
                                const ownerInput = {
                                    eventId,
                                    sourceKind: direct
                                        ? 'direct_owner_event'
                                        : 'authenticated_clarification',
                                    rootSessionId: sessionId,
                                    originTurn: payload.turn,
                                    workspaceId: activeWorkspace,
                                    repositoryId: activeWorkspace,
                                    ...(text === undefined ? {} : { text }),
                                    ...(goalEpochValue === undefined ? {} : { goalEpoch: goalEpochValue }),
                                };
                                const intakeEventId = `${sessionId}\u0000${eventId}`;
                                ownerIntake.storage.remember(intakeEventId, ownerInput);
                                void ownerIntake.intake
                                    .submit({ eventId: intakeEventId, scopeId: sessionId })
                                    .catch(() => undefined);
                            }
                            if (latestGoalChange !== undefined &&
                                executionGoalMilestoneSeen.get(sessionId) !== latestGoalChange) {
                                executionGoalMilestoneSeen.set(sessionId, latestGoalChange);
                                void runInBackground(activeWorkspace, 'execution-milestone', () => executionService.recordSessionMilestone(activeWorkspace, sessionId, 'goal_change', undefined, `goal:${latestGoalChange}`)).catch(() => undefined);
                            }
                        }
                    }
                    catch {
                        // Owner intake observation is contained; a failure never breaks the turn.
                    }
                }
                // A new root turn starts against the implementation state it inherited:
                // comparing it at the close catches a shell edit no write was observed for.
                // The Git walk runs in the background; the model never waits for it.
                if (previousTurn !== payload.turn ||
                    implementationBaseline.get(sessionId)?.turn !== payload.turn) {
                    if (origin === 'root') {
                        const pending = runInBackground(activeWorkspace, 'implementation-baseline', () => implementationFingerprint(activeWorkspace, defaultGit, payload.signal));
                        implementationBaseline.set(sessionId, {
                            turn: payload.turn,
                            pending,
                            tainted: false,
                        });
                        void pending.then((fingerprint) => {
                            const current = implementationBaseline.get(sessionId);
                            if (current?.pending !== pending)
                                return;
                            const tainted = fingerprint === undefined || current.tainted === true;
                            implementationBaseline.set(sessionId, {
                                turn: payload.turn,
                                ...(tainted ? { tainted: true } : {}),
                                ...(fingerprint === undefined ? {} : { fingerprint }),
                            });
                        }, (error) => {
                            const current = implementationBaseline.get(sessionId);
                            if (current?.pending === pending) {
                                implementationBaseline.set(sessionId, { turn: payload.turn, tainted: true });
                            }
                            if (payload.signal?.aborted === true) {
                                if (executionService.enabled) {
                                    void executionService
                                        .stopSession(activeWorkspace, sessionId, 'owner_stop')
                                        .catch(() => undefined);
                                }
                            }
                            else {
                                publishListenerError(activeWorkspace, error);
                            }
                        });
                    }
                    else {
                        implementationBaseline.delete(sessionId);
                    }
                }
                const summary = `step ${String(payload.step)}`;
                const recorder = trace.measure('recorder', () => record(activeWorkspace, {
                    at: journal.time(),
                    session: String(session.id),
                    turn: payload.turn,
                    step: payload.step,
                    kind: 'agent/pre-step',
                    subject: origin,
                    summary,
                    bytes: Buffer.byteLength(summary, 'utf8'),
                    truncated: false,
                }, { kind: 'agent.turn-start', subject: origin }, () => payload.signal?.aborted === true, false, false, eventRequestedAt));
                void recorder.catch((error) => publishListenerError(activeWorkspace, error));
                if (payload.signal?.aborted === true) {
                    if (executionService.enabled) {
                        void executionService
                            .stopSession(activeWorkspace, sessionId, 'owner_stop')
                            .catch(() => undefined);
                    }
                    return delegate();
                }
                const text = lastUserText(payload.messages);
                if (text !== undefined && intentTurns.get(sessionId) !== payload.turn) {
                    intentTurns.set(sessionId, payload.turn);
                    const intentTurn = payload.turn;
                    const intentSignal = payload.signal;
                    const intentGeneration = sessionGeneration(sessionId);
                    backgroundTask(activeWorkspace, 'intent', async () => {
                        const intentAborted = () => pluginDisposed ||
                            intentGeneration !== sessionGeneration(sessionId) ||
                            intentSignal?.aborted === true ||
                            turnCancelled(sessionId, intentTurn);
                        let classification;
                        try {
                            classification = await workerIntentClassificationFor(heavyTasks, activeWorkspace, text, intentSignal, true);
                        }
                        catch {
                            return;
                        }
                        if (intentAborted())
                            return;
                        if (classification !== undefined) {
                            submitRuntimeEvent(activeWorkspace, 'owner/intent', {
                                intent: classification.intent,
                                confidence: classification.confidence,
                                classifier: classification.classifier,
                            }, { sessionId, turnId: String(intentTurn) });
                        }
                        await ensureAuth().catch(() => undefined);
                        const definitions = await definitionsFor(activeWorkspace);
                        if (intentAborted())
                            return;
                        const intentDefinitions = definitions.filter((definition) => definition.trigger.kind === 'intent');
                        if (classification === undefined || intentDefinitions.length === 0)
                            return;
                        await recorder.catch(() => undefined);
                        if (intentAborted())
                            return;
                        await recoverIfNeeded(activeWorkspace);
                        if (intentAborted())
                            return;
                        const intentAuth = storedAuth;
                        const prepareIntentHistory = async () => {
                            if (intentAuth === undefined)
                                return { runs: [], complete: true };
                            const snapshot = await stableRunsCached(activeWorkspace, intentAuth, intentAborted);
                            return {
                                runs: [...snapshot.runs],
                                complete: snapshot.stable && snapshot.revision !== undefined,
                                ...(snapshot.revision === undefined ? {} : { revision: snapshot.revision }),
                            };
                        };
                        let intentHistory = await prepareIntentHistory();
                        if (intentAborted())
                            return;
                        let releaseIntentAdmission = await acquireAdmission(activeWorkspace, {
                            session: sessionId,
                            turn: intentTurn,
                            ...(intentSignal === undefined ? {} : { signal: intentSignal }),
                        });
                        if (intentAborted()) {
                            await releaseIntentAdmission();
                            return;
                        }
                        const intentRevisionIsCurrent = async () => {
                            if (intentAuth === undefined)
                                return true;
                            const expected = intentHistory.revision;
                            if (intentHistory.complete !== true || expected === undefined)
                                return false;
                            try {
                                const proof = await readRunStoreProof(activeWorkspace, intentAborted);
                                return proof.complete && proof.revision === expected;
                            }
                            catch {
                                return false;
                            }
                        };
                        let intentComplete = intentHistory.complete;
                        if (intentAuth !== undefined) {
                            for (let attempt = 0; attempt < 64 && intentComplete; attempt += 1) {
                                if (await intentRevisionIsCurrent())
                                    break;
                                await releaseIntentAdmission();
                                if (intentAborted())
                                    return;
                                const revisionBefore = runStoreRevision(activeWorkspace);
                                intentHistory = await prepareIntentHistory();
                                const revisionAfter = runStoreRevision(activeWorkspace);
                                intentComplete = intentHistory.complete && revisionBefore === revisionAfter;
                                if (intentAborted())
                                    return;
                                releaseIntentAdmission = await acquireAdmission(activeWorkspace, {
                                    session: sessionId,
                                    turn: intentTurn,
                                    ...(intentSignal === undefined ? {} : { signal: intentSignal }),
                                });
                                if (intentAborted()) {
                                    await releaseIntentAdmission();
                                    return;
                                }
                            }
                            if (intentComplete && !(await intentRevisionIsCurrent()))
                                intentComplete = false;
                        }
                        const intentRuns = [...intentHistory.runs];
                        try {
                            const intentFull = !intentComplete ||
                                (intentAuth !== undefined && atRunLimit(activeWorkspace, intentRuns));
                            let intentStarted = 0;
                            const sessionSeen = seen.get(sessionId) ?? new Map();
                            seen.set(sessionId, sessionSeen);
                            const intentContext = {
                                allowIntent: engineAllowIntent,
                                confirmed: true,
                                enabled: true,
                                ready: true,
                                session: sessionId,
                                workspace: activeWorkspace,
                                turn: intentTurn,
                                isDuplicate: (key) => sessionSeen.has(key),
                                markKey: (key) => {
                                    sessionSeen.set(key, journal.time());
                                },
                            };
                            const startIntentRun = async (definition) => {
                                const auth = storedAuth;
                                if (auth === undefined) {
                                    return {
                                        ok: false,
                                        reason: 'the host key is unavailable; no run was created',
                                    };
                                }
                                if (!isReviewDefinition(definition) &&
                                    (intentFull || liveSlotCount(intentRuns) + intentStarted >= maxRuns)) {
                                    return {
                                        ok: false,
                                        reason: !intentComplete
                                            ? 'the run history could not be read completely; no run was created'
                                            : `the run limit (${String(maxRuns)}) is reached; finish or cancel an open run first`,
                                    };
                                }
                                if (!intentComplete) {
                                    return {
                                        ok: false,
                                        reason: 'the run history could not be read completely; no run was created',
                                    };
                                }
                                reserveStart(activeWorkspace);
                                try {
                                    if (intentAborted()) {
                                        return { ok: false, reason: 'the turn was stopped; no run was started' };
                                    }
                                    const key = intentDedupeKey(definition, classification, {
                                        session: sessionId,
                                        turn: intentTurn,
                                    });
                                    const entryGeneration = sessionGeneration(sessionId);
                                    const run = createRun({
                                        definition: {
                                            id: definition.id,
                                            name: definition.name,
                                            version: definition.version,
                                        },
                                        trigger: 'intent',
                                        session: sessionId,
                                        workspace: activeWorkspace,
                                        context: {
                                            intent: classification.intent,
                                            confidence: classification.confidence,
                                            classifier: classification.classifier,
                                        },
                                        steps: definition.steps.map((step) => step.id),
                                        now: journal.time(),
                                        ...(key === undefined ? {} : { dedupeKey: key }),
                                    });
                                    creationCounter += 1;
                                    runCreationOrder.set(run.id, creationCounter);
                                    knownRunsById.set(run.id, run.session);
                                    const fenced = endedSessionIds.has(sessionId) ||
                                        entryGeneration !== sessionGeneration(sessionId);
                                    const published = await writeRun(activeWorkspace, fenced
                                        ? setRunStatus(run, 'interrupted', journal.time(), 'the session ended before the run started')
                                        : run, auth, { cancelled: intentAborted });
                                    if (!published || intentAborted()) {
                                        await writeRun(activeWorkspace, setRunStatus(run, 'interrupted', journal.time(), 'the turn was stopped before the run started'), auth).catch(() => undefined);
                                        return { ok: false, reason: 'the turn was stopped; no run was started' };
                                    }
                                    _lifecycleEpoch += 1;
                                    intentStarted += 1;
                                    return { ok: true, runId: run.id };
                                }
                                catch (error) {
                                    return { ok: false, reason: runFailure(error) };
                                }
                                finally {
                                    releaseStart(activeWorkspace);
                                }
                            };
                            const rows = [];
                            for (const definition of intentDefinitions) {
                                const row = await workerIntentEvaluationFor(heavyTasks, activeWorkspace, definition, classification, {
                                    allowIntent: intentContext.allowIntent,
                                    confirmed: intentContext.confirmed,
                                    enabled: intentContext.enabled,
                                    ready: intentContext.ready,
                                    session: intentContext.session,
                                    workspace: intentContext.workspace,
                                    turn: intentContext.turn,
                                }, [...sessionSeen.keys()], intentSignal, true);
                                if (intentAborted())
                                    return;
                                if (!row.matched) {
                                    rows.push(row);
                                    continue;
                                }
                                const key = intentDedupeKey(definition, classification, {
                                    session: sessionId,
                                    turn: intentTurn,
                                });
                                if (definition.trigger.mode !== 'active') {
                                    if (key !== undefined)
                                        intentContext.markKey(key);
                                    rows.push({ ...row, reason: 'would-fire' });
                                    continue;
                                }
                                if (!engineAllowIntent || !definition.settings.allowIntent) {
                                    const reason = definition.settings.allowIntent
                                        ? 'active intent stays shadow because allowIntent is false'
                                        : 'active intent refused because this definition did not opt in with allowIntent';
                                    rows.push({
                                        ...row,
                                        reason: 'would-fire',
                                        detail: row.detail === undefined ? reason : `${row.detail}; ${reason}`,
                                    });
                                    continue;
                                }
                                const outcome = await startIntentRun(definition);
                                if (outcome.ok) {
                                    if (key !== undefined)
                                        intentContext.markKey(key);
                                    rows.push({
                                        ...row,
                                        reason: 'run-created',
                                        ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
                                    });
                                }
                                else {
                                    const reason = outcome.reason ?? 'the run was not started';
                                    rows.push({
                                        ...row,
                                        reason: 'run-suppressed',
                                        detail: row.detail === undefined ? reason : `${row.detail}; ${reason}`,
                                    });
                                }
                            }
                            await recordEngineEvaluation(activeWorkspace, sessionId, intentTurn, 'intent', classification.intent, `intent ${classification.intent} (${classification.confidence.toFixed(2)})`, rows.map((row) => ({
                                id: `definition:${row.definition}`,
                                matched: row.matched,
                                reason: row.reason,
                                ...(row.path === undefined ? {} : { path: row.path }),
                                ...(row.filter === undefined ? {} : { filter: row.filter }),
                                ...(row.detail === undefined ? {} : { detail: row.detail }),
                                ...(row.runId === undefined ? {} : { runId: row.runId }),
                            })));
                        }
                        finally {
                            await releaseIntentAdmission();
                        }
                    });
                }
                const seededFork = session.header.isSeeded === true;
                if (!seededFork &&
                    rootSessions.get(sessionId) === true &&
                    laneEarlyTurns.get(sessionId) !== payload.turn) {
                    const metrics = turnMetrics.get(sessionId);
                    const signal = payload.signal;
                    if (metrics !== undefined &&
                        metrics.turn === payload.turn &&
                        metrics.ticked.size > 0 &&
                        signal?.aborted !== true) {
                        const earlyKey = `${workspaceStoreKey(activeWorkspace)}\u0000${sessionId}\u0000${String(payload.turn)}`;
                        if (!laneEarlyRunning.has(earlyKey)) {
                            laneEarlyRunning.add(earlyKey);
                            const turn = payload.turn;
                            const agent = payload.agent;
                            const generation = sessionGeneration(sessionId);
                            const tickedSnapshot = new Map([...metrics.ticked].map(([change, ids]) => [change, new Set(ids)]));
                            const calls = [...(sessionToolCalls.get(sessionId) ?? [])];
                            const baseline = baselineFingerprintOf(sessionId, turn);
                            const lastWriteAt = metrics.lastWriteAt;
                            backgroundTask(activeWorkspace, 'lane-early', async () => {
                                try {
                                    const stopped = () => pluginDisposed ||
                                        generation !== sessionGeneration(sessionId) ||
                                        signal?.aborted === true ||
                                        turnCancelled(sessionId, turn);
                                    if (stopped())
                                        return;
                                    const active = await activeChangeNames(activeWorkspace).catch(() => undefined);
                                    if (active === undefined || stopped())
                                        return;
                                    const tickedChanges = [...tickedSnapshot.keys()].filter((change) => active.has(change));
                                    if (tickedChanges.length === 0)
                                        return;
                                    laneEarlyTurns.set(sessionId, turn);
                                    let currentFingerprint;
                                    try {
                                        currentFingerprint =
                                            baseline.uncertain || baseline.fingerprint === undefined
                                                ? undefined
                                                : await implementationFingerprint(activeWorkspace, defaultGit, signal);
                                    }
                                    catch (error) {
                                        if (stopped())
                                            return;
                                        throw error;
                                    }
                                    if (stopped())
                                        return;
                                    const implementationChanged = baseline.uncertain ||
                                        (currentFingerprint !== undefined &&
                                            currentFingerprint !== baseline.fingerprint);
                                    const codeChanged = implementationChanged ||
                                        codeChangedThisTurn(calls, activeWorkspace, turn) ||
                                        lastWriteAt !== undefined;
                                    const changes = (await involvedChangesOf(activeWorkspace, sessionId, turn))
                                        .changes;
                                    for (const change of tickedChanges)
                                        changes.add(change);
                                    const texts = [];
                                    for (const change of [...changes].sort()) {
                                        if (stopped())
                                            return;
                                        const text = await ownedLaneRefusal(activeWorkspace, sessionId, change, turn, calls, codeChanged, tickedSnapshot.get(change), agent);
                                        if (text !== undefined)
                                            texts.push(text);
                                    }
                                    if (texts.length > 0 && !stopped()) {
                                        const message = {
                                            id: randomUUID(),
                                            role: 'user',
                                            content: [{ type: 'text', text: texts.join('\n') }],
                                            source: { kind: 'workflows-gate' },
                                        };
                                        agent.steer(message);
                                        const remove = () => {
                                            try {
                                                agent.inbox.remove(message.id);
                                            }
                                            catch {
                                                // A disposed agent owns no inbox any more.
                                            }
                                        };
                                        if (stopped())
                                            remove();
                                        else
                                            signal?.addEventListener('abort', remove, { once: true });
                                    }
                                    submitRuntimeEvent(activeWorkspace, 'owner/milestone', {
                                        kind: 'early-lane',
                                        changes: changes.size,
                                        refused: texts.length > 0,
                                    }, { sessionId, turnId: String(turn) });
                                }
                                finally {
                                    laneEarlyRunning.delete(earlyKey);
                                }
                            });
                        }
                    }
                }
                // The owner's first live event after a load adopts each stranded
                // host-ended review once; another session's event never consumes it.
                // Adoption and recovery never hold the model step behind store I/O.
                void adoptInterruptedReviews(activeWorkspace, sessionId, payload.agent, payload.turn, eventRequestedAt, payload.signal).catch((error) => publishListenerError(activeWorkspace, error));
            }
        }
        catch (error) {
            // A phase cut off by a throw is measured work, not an unfinished step:
            // close the pairs the failure left open before the flush reads them.
            for (const phase of ['intent', 'shared-wait', 'shared-hold'])
                trace?.end(phase);
            // An observer never fails a step, but its failure stays visible.
            publishListenerError(workspace, error);
        }
        return delegate();
    }));
    listen(() => measuredOn('agent/turn-stopping', async (payload) => {
        if (recordedTurnStopPayloads.has(payload))
            return;
        recordedTurnStopPayloads.add(payload);
        const eventRequestedAt = journal.time();
        let workspace;
        try {
            const session = payload.agent.session;
            workspace = workspaceFor(services, session);
            if (workspace === undefined)
                return;
            turns.set(String(session.id), payload.turn);
            // The turn's last step closes here; a stop leaves its open pair started
            // so the surface reports it as unfinished rather than measured.
            flushStepPhases(workspace, String(session.id));
            const summary = `turn ${String(payload.turn)} stop attempt`;
            const stopWorkspace = workspace;
            const stopSessionId = String(session.id);
            if (payload.signal !== undefined) {
                payload.signal.addEventListener('abort', () => stopManagedExecution(stopWorkspace, stopSessionId), { once: true });
            }
            if (payload.signal?.aborted === true) {
                if (executionService.enabled) {
                    void executionService
                        .stopSession(stopWorkspace, stopSessionId, 'owner_stop')
                        .catch(() => undefined);
                }
                return;
            }
            if (payload.agent.session.header.origin !== 'subagent') {
                void executionService.recordSessionMilestone(workspace, String(session.id), 'turn_close', undefined, `turn:${String(payload.turn)}`);
            }
            void record(workspace, {
                at: journal.time(),
                session: String(session.id),
                turn: payload.turn,
                kind: 'agent/turn-stopping',
                subject: 'stop-attempt',
                summary,
                bytes: Buffer.byteLength(summary, 'utf8'),
                truncated: false,
            }, { kind: 'agent.turn-stop', subject: 'stop-attempt' }, () => payload.signal?.aborted === true, false, false, eventRequestedAt);
        }
        catch (error) {
            // An observer never fails a turn, but its failure stays visible.
            publishListenerError(workspace, error);
        }
    }));
    /**
     * The last turn the durable journal recorded for a session. A reload empties
     * the in-memory turn map; the journal still names the open turn, so a tool
     * result that is the owner's first event after the reload can still adopt.
     */
    const journalTurnOf = async (workspace, session) => {
        // The journal can span several pages; the newest boundary is the last one
        // on the final page.
        const records = [];
        let cursor = 0;
        for (;;) {
            const page = await journal.read(workspace, session, cursor, 10_000).catch(() => undefined);
            if (page === undefined)
                break;
            records.push(...page.records);
            if (page.next === undefined)
                break;
            cursor = Number(page.next);
        }
        for (let index = records.length - 1; index >= 0; index -= 1) {
            const record = records[index];
            // Only a turn boundary proves liveness: observational records (a file
            // change stamped with the last turn) must not authorize adoption.
            if (record?.kind !== 'agent/pre-step' && record?.kind !== 'agent/turn-stopping')
                continue;
            return record.kind === 'agent/turn-stopping' ? undefined : record.turn;
        }
        return undefined;
    };
    listen(() => measuredOn('tools/result', (exec, result) => {
        const eventRequestedAt = journal.time();
        let workspace;
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return;
            const session = agent.session;
            workspace = workspaceFor(services, session);
            if (workspace === undefined)
                return;
            const activeWorkspace = workspace;
            if (recognizeFileWrite({ name: exec.name, arguments: exec.arguments }) !== undefined) {
                invalidatePreparedReviewInputs(workspace);
                invalidateHostReviewPreparation(workspace);
            }
            if (!ownedCalls.has(String(exec.callId))) {
                bumpExternalActivity(workspace, String(session.id));
            }
            const resultBaseline = implementationBaseline.get(String(session.id));
            if (resultBaseline?.pending !== undefined)
                resultBaseline.tainted = true;
            const statusRead = isWorkflowsStatusCall(exec.name, exec.arguments);
            // A failed tagged start assigns nothing and releases the pending or
            // already-bound reservation; a successful one is bound on its scoped
            // subagent/start.
            if (result.isError) {
                const sessionId = String(session.id);
                const callId = String(exec.callId);
                cancelledLaneStarts.add(`${sessionId}\u0000${callId}`);
                if (cancelledLaneStarts.size > 512) {
                    const oldest = cancelledLaneStarts.values().next().value;
                    if (oldest !== undefined)
                        cancelledLaneStarts.delete(oldest);
                }
                const queue = pendingLaneStarts.get(sessionId) ?? [];
                const failedPending = queue.find((entry) => entry.callId === callId);
                let affected = failedPending !== undefined;
                if (affected) {
                    const left = queue.filter((entry) => entry.callId !== callId);
                    if (left.length === 0)
                        pendingLaneStarts.delete(sessionId);
                    else
                        pendingLaneStarts.set(sessionId, left);
                }
                for (const [change, lanes] of [...(laneAssignments.get(sessionId) ?? [])]) {
                    for (const [key, assignment] of [...lanes]) {
                        if (assignment.callId !== callId)
                            continue;
                        lanes.delete(key);
                        affected = true;
                    }
                    if (lanes.size === 0)
                        laneAssignments.get(sessionId)?.delete(change);
                }
                // Only a failed worker start clears a root entry: a failed message to a
                // live resumed writer must keep its reservation until the child exits.
                if (failedPending !== undefined) {
                    for (const [key, reserved] of [...laneRootChildren]) {
                        if (reserved.callId === callId && reserved.session === sessionId) {
                            laneRootChildren.delete(key);
                        }
                    }
                }
                for (const [key, resumed] of [...pendingLaneResumes]) {
                    // Only this sender's failed call releases its pending resume; the
                    // reservation itself is freed under the recorded owner.
                    if ((resumed.requestedCallId ?? resumed.callId) !== callId ||
                        resumed.requestedBy !== sessionId) {
                        continue;
                    }
                    pendingLaneResumes.delete(key);
                    void releaseLaneRoot(workspace, callId, resumed.session, resumed.store).catch(() => undefined);
                }
                // A child that already started keeps its root until its scoped exit;
                // only a launch that never bound a child releases here.
                const started = [...laneRootChildren].some(([, reserved]) => reserved.callId === callId && reserved.session === sessionId);
                // Only a call the lane module knows can hold a reservation; an
                // unrelated failed tool call must not touch the lane store.
                if (affected && !started) {
                    void releaseLaneRoot(workspace, callId, sessionId, failedPending?.store).catch(() => undefined);
                }
            }
            // A successful worker receipt names an activation, not the child
            // identity. Resolve it through this parent's catalog and require the
            // exact child and direct parent before binding.
            if (!result.isError && WORKER_TOOL_NAMES.has(exec.name)) {
                const sessionId = String(session.id);
                const callId = String(exec.callId);
                const key = `${sessionId}\u0000${callId}`;
                const pending = (pendingLaneStarts.get(sessionId) ?? []).find((entry) => entry.callId === callId);
                if (pending !== undefined) {
                    const resultText = boundedWorkerReceiptText(result, 20_000);
                    const tokens = new Set(resultText.split(/[^A-Za-z0-9_-]+/u).filter((token) => token !== ''));
                    const retiredHere = retiredLaneTokens(sessionId);
                    const retiredRunsHere = retiredLaneRunTokens(sessionId);
                    if ([...tokens].some((token) => retiredHere.has(token) || retiredRunsHere.has(token))) {
                        cancelledLaneStarts.add(`${sessionId}\u0000${callId}`);
                        const queue = pendingLaneStarts.get(sessionId) ?? [];
                        const left = queue.filter((entry) => entry.callId !== callId);
                        if (left.length === 0)
                            pendingLaneStarts.delete(sessionId);
                        else
                            pendingLaneStarts.set(sessionId, left);
                        laneStartResults.delete(key);
                        laneStartReceipts.delete(key);
                        if (pending.root !== undefined) {
                            // The child ended before this response: keep its settled root before
                            // the reservation goes away, or a resume would look rootless.
                            const pendingRoot = pending.root;
                            void (async () => {
                                const retiredHandle = [...retiredHere].find((handle) => tokens.has(handle)) ??
                                    [...tokens]
                                        .map((token) => retiredLaneRunHandles.get(`${sessionId}\u0000${token}`))
                                        .find((handle) => handle !== undefined);
                                const saved = retiredHandle === undefined
                                    ? false
                                    : await rememberRetiredRoot(await laneRootStoreRoot(workspace), retiredHandle, pendingRoot, sessionId);
                                if (saved) {
                                    await releaseLaneRoot(workspace, callId, sessionId, pending.store).catch(() => undefined);
                                }
                            })().catch(() => undefined);
                        }
                        return;
                    }
                    const direct = [...observedLaneChildren.values()].find((entry) => entry.parentSessionId === sessionId &&
                        (tokens.has(entry.handle) || tokens.has(entry.runId)) &&
                        !retiredLaneChild(sessionId, entry.handle));
                    if (direct !== undefined) {
                        completeLaneStart(sessionId, pending, direct.handle, workspace);
                    }
                    void (async () => {
                        const subagents = optionalService('subagents');
                        let resolved;
                        if (subagents !== undefined) {
                            const valueName = typeof result.value === 'object' && result.value !== null
                                ? result.value.name
                                : undefined;
                            const receipt = (typeof valueName === 'string' &&
                                /^[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*$/u.test(valueName)
                                ? valueName
                                : undefined) ??
                                /started\s+(?:subagent\s+)?([a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*)(?![A-Za-z0-9_-])/u.exec(resultText)?.[1] ??
                                /"name"\s*:\s*"([a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*)"/u.exec(resultText)?.[1];
                            if (receipt !== undefined && receipt !== 'lead') {
                                try {
                                    const id = await subagents.resolveName(agent, receipt, AbortSignal.timeout(1_000));
                                    if (id !== undefined && id !== '')
                                        resolved = String(id);
                                }
                                catch {
                                    // The recognized receipt name is not a catalog member.
                                }
                            }
                        }
                        const current = (pendingLaneStarts.get(sessionId) ?? []).find((entry) => entry.callId === callId);
                        if (current === undefined)
                            return;
                        if (resolved !== undefined && retiredLaneChild(sessionId, resolved)) {
                            const queue = pendingLaneStarts.get(sessionId) ?? [];
                            const left = queue.filter((entry) => entry.callId !== callId);
                            if (left.length === 0)
                                pendingLaneStarts.delete(sessionId);
                            else
                                pendingLaneStarts.set(sessionId, left);
                            laneStartResults.delete(key);
                            laneStartReceipts.delete(key);
                            if (current.root !== undefined) {
                                // The child ended before this response: keep its settled root before
                                // the reservation goes away, or a resume would look rootless.
                                const retiredHandle = resolved ??
                                    [...retiredHere].find((handle) => tokens.has(handle)) ??
                                    [...tokens]
                                        .map((token) => retiredLaneRunHandles.get(`${sessionId}\u0000${token}`))
                                        .find((handle) => handle !== undefined);
                                const storeRoot = await laneRootStoreRoot(workspace);
                                const saved = retiredHandle === undefined
                                    ? false
                                    : await rememberRetiredRoot(storeRoot, retiredHandle, current.root, sessionId);
                                if (saved) {
                                    await releaseLaneRoot(workspace, callId, sessionId, current.store).catch(() => undefined);
                                }
                            }
                            return;
                        }
                        if (resolved !== undefined) {
                            const observed = observedLaneChildren.get(resolved);
                            if (observed !== undefined &&
                                observed.parentSessionId === sessionId &&
                                !retiredLaneChild(sessionId, observed.handle)) {
                                completeLaneStart(sessionId, current, observed.handle, workspace);
                            }
                            else if (observed !== undefined &&
                                retiredLaneChild(sessionId, observed.handle) &&
                                current.root !== undefined) {
                                // The child ended before this response: keep its settled root before
                                // the reservation goes away, or a resume would look rootless.
                                const storeRoot = await laneRootStoreRoot(workspace);
                                const saved = await rememberRetiredRoot(storeRoot, observed.handle, current.root, sessionId);
                                if (saved) {
                                    await releaseLaneRoot(workspace, callId, sessionId, current.store).catch(() => undefined);
                                }
                            }
                            else {
                                laneStartReceipts.set(key, resolved);
                            }
                            return;
                        }
                        const observed = [...observedLaneChildren.values()].find((entry) => entry.parentSessionId === sessionId &&
                            (tokens.has(entry.handle) || tokens.has(entry.runId)) &&
                            !retiredLaneChild(sessionId, entry.handle));
                        if (observed !== undefined) {
                            completeLaneStart(sessionId, current, observed.handle, workspace);
                        }
                        else {
                            laneStartResults.set(key, resultText);
                        }
                    })();
                }
            }
            const metrics = metricsFor(String(session.id), turns.get(String(session.id)) ?? 0);
            metrics.toolCalls += 1;
            metrics.lastTool = exec.name;
            if (exec.name === 'ask_user_question') {
                const askText = boundedToolResultText(result, 8_192);
                metrics.lastAskOutcome = askText.complete
                    ? askResultOutcome(askText.text, result.isError)
                    : undefined;
            }
            const args = typeof exec.arguments === 'object' && exec.arguments !== null
                ? exec.arguments
                : {};
            // Match the goal-continuity evidence collection: only a successful
            // write with a path and a successfully started worker count.
            if (!result.isError) {
                if ((exec.name === 'write' || exec.name === 'edit') &&
                    typeof args.file_path === 'string') {
                    metrics.written += 1;
                    if (!ignoredWrite(resolve(workspace, args.file_path))) {
                        metrics.lastWriteAt = journal.time();
                        metrics.lastWritePath = args.file_path;
                    }
                }
                if (WORKER_TOOL_NAMES.has(exec.name)) {
                    metrics.workers += 1;
                }
            }
            const summary = toolSummary(exec.name, result.isError, '');
            const metadata = boundedToolResultMetadata(result, { maxRecordBytes: MAX_RECORD_BYTES });
            const bytes = metadata.bytes;
            const sessionId = String(session.id);
            const shellOutcome = shellOutcomeOf(result);
            const isShellTool = exec.name === 'pwsh' || exec.name === 'bash';
            const observed = sessionToolCalls.get(sessionId) ?? [];
            const writeResult = typeof result.value === 'object' && result.value !== null
                ? result.value
                : undefined;
            const observation = {
                callId: String(exec.callId),
                name: exec.name,
                arguments: args,
                ok: isShellTool ? shellOutcome.ok : !result.isError,
                at: journal.time(),
                detail: metadata.detail,
                seq: pendingCallSeq.get(String(exec.callId)) ?? nextObservationSeq(sessionId),
                ...(turns.get(sessionId) === undefined ? {} : { turn: turns.get(sessionId) }),
                ...(turnSteps.get(sessionId) === undefined ? {} : { step: turnSteps.get(sessionId) }),
            };
            observed.push(observation);
            if (observation.ok &&
                (exec.name === 'write' || exec.name === 'edit') &&
                typeof args.file_path === 'string') {
                const changedPath = args.file_path.replaceAll('\\', '/').replace(/^\.\//u, '');
                if (/^openspec\//u.test(changedPath) ||
                    /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|tsconfig[^/]*\.json)$/u.test(changedPath)) {
                    void executionService.recordWorkspaceMilestone(workspace, 'dependency_change', undefined, `change:${String(exec.callId)}`);
                }
            }
            // Plan parsing is heavy evidence work: retain tick ids and prewarm from
            // a background adapter using the written content, never the handler.
            if (observation.ok &&
                (exec.name === 'write' || exec.name === 'edit') &&
                typeof args.file_path === 'string' &&
                (typeof writeResult?.after === 'string' ||
                    writeResult?.before === null ||
                    typeof writeResult?.before === 'string')) {
                const afterWrite = writeResult;
                void runInBackground(activeWorkspace, 'tool-result-ticks', async () => {
                    if (pluginDisposed)
                        return;
                    const ticks = taskTicksOf(activeWorkspace, {
                        ...observation,
                        ...(typeof afterWrite?.after === 'string' ? { after: afterWrite.after } : {}),
                        ...(afterWrite?.before === null || typeof afterWrite?.before === 'string'
                            ? { before: afterWrite.before }
                            : {}),
                    });
                    if (ticks === undefined || ticks.taskIds.length === 0)
                        return;
                    let retained = metrics.ticked.get(ticks.change);
                    if (retained === undefined) {
                        retained = new Set();
                        metrics.ticked.set(ticks.change, retained);
                    }
                    for (const taskId of ticks.taskIds)
                        retained.add(taskId);
                    prewarmReviewInputs(activeWorkspace, ticks.change);
                }).catch((error) => publishListenerError(workspace, error));
            }
            if (observed.length > 100)
                observed.shift();
            sessionToolCalls.set(sessionId, observed);
            pendingCallSeq.delete(String(exec.callId));
            if (observation.ok &&
                observation.seq !== undefined &&
                (exec.name === 'work_checkpoint' || WORKER_TOOL_NAMES.has(exec.name))) {
                void executionService.recordHostObservation(workspace, sessionId, observation.callId, observation.seq, {
                    kind: exec.name === 'work_checkpoint' ? 'checkpoint' : 'worker_start',
                    arguments: args,
                });
            }
            const command = isShellTool ? shellCommandOf(exec) : undefined;
            if (command !== undefined &&
                shellOutcome.ok &&
                shellOutcome.background !== true &&
                shellOutcome.aborted !== true &&
                (shellOutcome.cwd === undefined || sameCheckDirectory(shellOutcome.cwd, workspace)) &&
                verifySettings.commands.some((configured) => commandMatches(configured, command))) {
                metrics.lastCheckAt = journal.time();
            }
            // A background or unreadable shell result cannot satisfy a check.
            if (command !== undefined && shellOutcome.background !== true) {
                const results = sessionShellResults.get(sessionId) ?? [];
                results.push({
                    callId: String(exec.callId),
                    command,
                    at: journal.time(),
                    foreground: true,
                    exitCode: shellOutcome.exitCode,
                    ok: shellOutcome.ok,
                    ...(shellOutcome.timedOut === true ? { timedOut: true } : {}),
                    ...(shellOutcome.signal === undefined ? {} : { signal: shellOutcome.signal }),
                    ...(shellOutcome.sandboxDenied === true ? { sandboxDenied: true } : {}),
                    ...(shellOutcome.aborted === true ? { aborted: true } : {}),
                    ...(shellOutcome.cwd === undefined ? {} : { cwd: shellOutcome.cwd }),
                });
                if (results.length > 50)
                    results.shift();
                sessionShellResults.set(sessionId, results);
            }
            const resultSession = String(session.id);
            const resultTurn = turns.get(resultSession);
            const baseRecord = {
                at: journal.time(),
                session: resultSession,
                ...(resultTurn === undefined ? {} : { turn: resultTurn }),
                kind: 'tools/result',
                subject: exec.name,
                callId: String(exec.callId),
                ok: !result.isError,
                summary,
                truncated: metadata.truncated,
            };
            const recordInput = bytes !== undefined
                ? { ...baseRecord, bytes }
                : {
                    session: resultSession,
                    ...(resultTurn === undefined ? {} : { turn: resultTurn }),
                    prepare: () => runInBackground(activeWorkspace, 'tool-result-bytes', async () => ({
                        ...baseRecord,
                        bytes: toolResultByteLength(result),
                    })),
                };
            const observationWork = record(workspace, recordInput, { kind: 'tool.result', subject: exec.name, tool: exec.name }, undefined, false, statusRead).catch((error) => publishListenerError(workspace, error));
            trackObservation(workspace, sessionId, observationWork);
            // A mid-turn reload can make this tool result the owner's first live
            // event: the same bounded adoption pass runs here. The turn comes from
            // the live map, or from the durable journal only with a live execution
            // signal proving the invocation was not stopped; a historical number
            // alone leaves the attempt for the next event.
            void (async () => {
                if (statusRead)
                    return;
                const sessionKey = String(session.id);
                // A tool result without a live execution signal cannot prove a live
                // turn, even when the in-memory map holds a turn recovered from the
                // journal by a watcher event.
                if (exec.signal === undefined || exec.signal.aborted)
                    return;
                let ownerTurn = turns.get(sessionKey);
                if (ownerTurn === undefined) {
                    ownerTurn = await journalTurnOf(workspace, sessionKey);
                }
                if (ownerTurn === undefined || turnCancelled(sessionKey, ownerTurn))
                    return;
                await adoptInterruptedReviews(workspace, sessionKey, agent, ownerTurn, eventRequestedAt, exec.signal);
            })().catch((error) => publishListenerError(workspace, error));
        }
        catch (error) {
            // Observability never breaks tool dispatch; the failure is published.
            publishListenerError(workspace, error);
        }
    }));
    // DSH dispatches `subagent/start` and `subagent/end` inside the delegating
    // parent's scoped context and passes only the run info to listeners. A
    // A listener bound to one agent's context sees that agent's own worker starts;
    // bind every created agent (subagents included), prefer the child session's
    // recorded direct parent, and de-duplicate by run so an enclosing scope that
    // also sees a descendant's event cannot add a second record.
    const parentByRun = new Map();
    const recordedLifecycles = new Set();
    const parentSessionFor = (info, fallback) => {
        const remembered = parentByRun.get(String(info.runId));
        if (remembered !== undefined)
            return remembered;
        try {
            const child = services.agents.get(String(info.id));
            const direct = child?.session.header.parentSession;
            if (direct !== undefined) {
                parentByRun.set(String(info.runId), String(direct));
                return String(direct);
            }
        }
        catch {
            // A provider without a live child falls back to the scoped owner.
        }
        return String(fallback.session.id);
    };
    const recordSubagent = (owner, kind, info) => {
        const lifecycle = `${kind}:${String(info.runId)}`;
        if (recordedLifecycles.has(lifecycle))
            return;
        const sessionId = parentSessionFor(info, owner);
        const parent = services.agents.get(sessionId);
        const session = parent?.session ?? owner.session;
        const workspace = workspaceFor(services, session);
        if (workspace === undefined)
            return;
        recordedLifecycles.add(lifecycle);
        const summary = kind === 'subagent/start'
            ? `child ${String(info.id)} started via ${info.provider}`
            : `child ${String(info.id)} ended: ${describe(info.stopReason)}`;
        const turn = turns.get(sessionId);
        void record(workspace, {
            at: journal.time(),
            session: sessionId,
            ...(turn === undefined ? {} : { turn }),
            kind,
            subject: String(info.id),
            summary,
            bytes: Buffer.byteLength(summary, 'utf8'),
            truncated: false,
        }, {
            kind: kind === 'subagent/start' ? 'subagent.start' : 'subagent.end',
            subject: String(info.id),
        }).catch((error) => publishListenerError(workspace, error));
    };
    const bindings = new Map();
    const unbindLifecycle = (agent) => {
        const owned = bindings.get(agent);
        if (owned === undefined)
            return;
        bindings.delete(agent);
        for (const dispose of owned) {
            try {
                dispose();
            }
            catch {
                // A listener that cannot unbind cannot keep the disposed agent retained.
            }
        }
    };
    ctx.effect(() => () => {
        for (const agent of [...bindings.keys()])
            unbindLifecycle(agent);
    });
    const bindLifecycle = (agent) => {
        if (bindings.has(agent))
            return;
        const measuredOnAgent = measuredOnFor(agent.ctx);
        const owned = [];
        try {
            owned.push(measuredOnAgent('subagent/start', (info) => {
                try {
                    recordSubagent(agent, 'subagent/start', info);
                    const session = String(agent.session.id);
                    const workspace = workspaceFor(services, agent.session);
                    if (workspace === undefined)
                        return;
                    const parent = String(info.parentSessionId ?? session);
                    // A start belongs to this parent only; a foreign-parent child must
                    // never satisfy a pending tagged call.
                    if (parent !== session)
                        return;
                    {
                        const childAgent = services.agents.get(String(info.id));
                        const childCwd = childAgent === undefined
                            ? undefined
                            : (childAgent.session.header.cwd ?? sessionCwd(services, childAgent.session));
                        const subagentRuntime = optionalService('subagents');
                        const assignmentId = subagentRuntime === undefined
                            ? undefined
                            : capturedAssignmentIdForChild(subagentRuntime, String(info.id));
                        void executionService
                            .observeRuntime(workspace, {
                            ...(assignmentId === undefined ? {} : { assignmentId }),
                            childId: String(info.id),
                            runId: String(info.runId),
                            parentSessionId: parent,
                            ...(childCwd === undefined ? {} : { cwd: childCwd }),
                            accepted: true,
                            active: true,
                            provider: String(info.provider ?? ''),
                        })
                            .catch(() => undefined);
                    }
                    const runId = String(info.runId ?? '');
                    const handle = String(info.id);
                    const resumed = pendingLaneResumes.get(`${session}\u0000${handle}`);
                    if (resumed !== undefined) {
                        pendingLaneResumes.delete(`${session}\u0000${handle}`);
                        laneRootChildren.set(laneChildKey(session, handle), {
                            callId: resumed.callId,
                            session: resumed.session,
                            ...(resumed.store === undefined ? {} : { store: resumed.store }),
                            root: resumed.root,
                            ...(resumed.change === undefined ? {} : { change: resumed.change }),
                            ...(resumed.lane === undefined ? {} : { lane: resumed.lane }),
                        });
                        const resumedWorkspace = workspaceFor(services, agent.session);
                        if (resumedWorkspace !== undefined) {
                            if (resumed.change !== undefined && resumed.lane !== undefined) {
                                void recordLaneDispatch(resumedWorkspace, resumed.change, resumed.lane, handle).catch(() => undefined);
                            }
                            void (async () => {
                                await forgetRetiredRoot(await laneRootStoreRoot(resumedWorkspace), handle, String(agent.session.id));
                            })().catch(() => undefined);
                        }
                        if (resumedWorkspace !== undefined) {
                            void markLaneRootLive(resumedWorkspace, resumed.callId, handle, resumed.session, resumed.store).catch(() => undefined);
                        }
                        return;
                    }
                    if (retiredLaneChild(session, handle))
                        return;
                    const queue = pendingLaneStarts.get(session) ?? [];
                    // Older hosts and tests still carry the call id as the run id.
                    const byCall = queue.find((entry) => entry.callId === runId || `run-${entry.callId}` === runId);
                    if (byCall !== undefined) {
                        completeLaneStart(session, byCall, handle, workspace);
                        return;
                    }
                    const child = { handle, runId };
                    observedLaneChildren.set(handle, { ...child, parentSessionId: parent });
                    for (const pending of queue) {
                        const key = `${session}\u0000${pending.callId}`;
                        if (laneStartReceipts.get(key) === handle) {
                            completeLaneStart(session, pending, handle, workspace);
                            return;
                        }
                        const text = laneStartResults.get(key);
                        if (text !== undefined && joinLaneStart(session, pending, text, child, workspace)) {
                            return;
                        }
                    }
                }
                catch (error) {
                    publishListenerError(workspaceFor(services, agent.session), error);
                }
            }));
            owned.push(measuredOnAgent('subagent/end', (info) => {
                try {
                    recordSubagent(agent, 'subagent/end', info);
                    {
                        const endSession = String(agent.session.id);
                        const endWorkspace = workspaceFor(services, agent.session);
                        const endParent = String(info.parentSessionId ?? endSession);
                        if (endWorkspace !== undefined) {
                            const endedChild = services.agents.get(String(info.id));
                            const endedCwd = endedChild === undefined
                                ? undefined
                                : (endedChild.session.header.cwd ?? sessionCwd(services, endedChild.session));
                            const subagentRuntime = optionalService('subagents');
                            const assignmentId = subagentRuntime === undefined
                                ? undefined
                                : capturedAssignmentIdForChild(subagentRuntime, String(info.id));
                            void executionService
                                .observeRuntime(endWorkspace, {
                                ...(assignmentId === undefined ? {} : { assignmentId }),
                                childId: String(info.id),
                                runId: String(info.runId),
                                parentSessionId: endParent,
                                ...(endedCwd === undefined ? {} : { cwd: endedCwd }),
                                exited: true,
                                stopReason: describe(info.stopReason),
                            })
                                .then(async () => {
                                await executionService.recordSessionMilestone(endWorkspace, endParent, 'worker_end', undefined, `worker:${String(info.runId ?? info.id)}:end`);
                                await executionService.recordSessionMilestone(endWorkspace, endParent, 'resource_release', undefined, `worker:${String(info.runId ?? info.id)}:release`);
                                await executionService.deliverLeadReturns(endWorkspace);
                            })
                                .catch(() => undefined);
                        }
                    }
                    // An exited child no longer assigns its lane, and its root is free.
                    const session = String(agent.session.id);
                    const workspace = workspaceFor(services, agent.session);
                    const handle = String(info.id);
                    // A writer's root survives its exit: a cold resume may not reopen a
                    // root another live writer now holds.
                    const reserved = laneRootChildren.get(laneChildKey(session, handle));
                    if (reserved !== undefined)
                        laneRootChildren.delete(laneChildKey(session, handle));
                    const exitingLanes = [];
                    for (const [change, lanes] of [...(laneAssignments.get(session) ?? [])]) {
                        for (const assignment of lanes.values()) {
                            if (assignment.handle !== handle || assignment.mode !== 'write')
                                continue;
                            exitingLanes.push({
                                change,
                                lane: assignment.planTag ?? assignment.laneKey,
                                ...(assignment.root === undefined ? {} : { root: assignment.root }),
                                assignment: assignment.handle,
                            });
                        }
                    }
                    if (workspace !== undefined) {
                        // A host reload empties the in-memory map: recover the root and the
                        // reservation from the durable store so exit still delivers and releases it.
                        void (async () => {
                            const ownerSession = String(agent.session.id);
                            const durable = await laneRootReservationOfChild(workspace, handle, ownerSession).catch(() => undefined);
                            const deliver = async (change, lane, root, assignment) => {
                                if (root === undefined)
                                    return;
                                try {
                                    const head = (await defaultGit(['rev-parse', 'HEAD'], root))
                                        .toString('utf8')
                                        .trim();
                                    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)) {
                                        await recordLaneDelivery(workspace, change, lane, head, assignment);
                                    }
                                }
                                catch {
                                    // A lane whose head cannot be read stays unresolved in the handoff.
                                }
                            };
                            if (exitingLanes.length > 0) {
                                await Promise.all(exitingLanes.map((entry) => deliver(entry.change, entry.lane, entry.root ?? reserved?.root ?? durable?.root, entry.assignment)));
                            }
                            else {
                                const fallbackChange = reserved?.change ?? durable?.change;
                                const fallbackLane = reserved?.lane ?? durable?.lane;
                                if (fallbackChange !== undefined && fallbackLane !== undefined) {
                                    await deliver(fallbackChange, fallbackLane, reserved?.root ?? durable?.root, handle);
                                }
                            }
                            const durableRoot = reserved?.root ??
                                durable?.root ??
                                (await laneRootOfChild(workspace, handle, ownerSession));
                            let saved = durableRoot === undefined;
                            if (durableRoot !== undefined) {
                                const linkChange = exitingLanes[0]?.change ?? reserved?.change ?? durable?.change;
                                const linkLane = exitingLanes[0]?.lane ?? reserved?.lane ?? durable?.lane;
                                saved = await rememberRetiredRoot(await laneRootStoreRoot(workspace), handle, durableRoot, ownerSession, {
                                    ...(linkChange === undefined ? {} : { change: linkChange }),
                                    ...(linkLane === undefined ? {} : { lane: linkLane }),
                                });
                            }
                            // Release once, by the exiting run's call id. A child-scoped
                            // release could remove the reservation a resume just reacquired.
                            if (!saved)
                                return;
                            if (reserved !== undefined) {
                                cancelledLaneStarts.add(`${reserved.session}\u0000${reserved.callId}`);
                                await releaseLaneRoot(workspace, reserved.callId, reserved.session, reserved.store);
                            }
                            else {
                                if (durable?.callId !== undefined) {
                                    cancelledLaneStarts.add(`${ownerSession}\u0000${durable.callId}`);
                                }
                                await releaseLaneRootByChild(workspace, handle, session);
                            }
                        })().catch(() => undefined);
                    }
                    retiredLaneChildren.add(`${session}\u0000${handle}`);
                    if (String(info.runId) !== '') {
                        retiredLaneRuns.add(`${session}\u0000${String(info.runId)}`);
                        retiredLaneRunHandles.set(`${session}\u0000${String(info.runId)}`, handle);
                    }
                    observedLaneChildren.delete(handle);
                    for (const pending of [...(pendingLaneStarts.get(session) ?? [])]) {
                        const key = `${session}\u0000${pending.callId}`;
                        const receipt = laneStartReceipts.get(key);
                        const text = laneStartResults.get(key);
                        const tokens = text === undefined
                            ? new Set()
                            : new Set(text.split(/[^A-Za-z0-9_-]+/u).filter((token) => token !== ''));
                        if (receipt !== handle && !tokens.has(handle) && !tokens.has(String(info.runId))) {
                            continue;
                        }
                        const queue = pendingLaneStarts.get(session) ?? [];
                        const left = queue.filter((entry) => entry.callId !== pending.callId);
                        if (left.length === 0)
                            pendingLaneStarts.delete(session);
                        else
                            pendingLaneStarts.set(session, left);
                        laneStartResults.delete(key);
                        laneStartReceipts.delete(key);
                        if (workspace !== undefined && pending.root !== undefined) {
                            void releaseLaneRoot(workspace, pending.callId, session, pending.store).catch(() => undefined);
                        }
                    }
                    for (const [change, lanes] of [...(laneAssignments.get(session) ?? [])]) {
                        for (const [key, assignment] of [...lanes]) {
                            if (assignment.handle !== handle)
                                continue;
                            lanes.delete(key);
                        }
                        if (lanes.size === 0)
                            laneAssignments.get(session)?.delete(change);
                    }
                }
                catch (error) {
                    publishListenerError(workspaceFor(services, agent.session), error);
                }
            }));
            bindings.set(agent, owned);
        }
        catch (error) {
            for (const dispose of owned) {
                try {
                    dispose();
                }
                catch {
                    // A partially bound agent must not keep the successful listener alive.
                }
            }
            failScopedListener(error);
        }
    };
    listen(() => measuredOn('agent/created', ({ agent }) => {
        try {
            // A new agent generation makes the session live again.
            endedSessionIds.delete(String(agent.session.id));
            // A recreated agent may resume the session's interrupted runs: drop the
            // disposal's run-level fences with the session fence.
            for (const [runId, ownerSession] of knownRunsById) {
                if (ownerSession !== String(agent.session.id))
                    continue;
                endedRunIds.delete(runId);
                disposalFenced.delete(runId);
            }
            bindLifecycle(agent);
            observeSession(agent.session);
        }
        catch {
            // A listener that cannot bind leaves the rest of the host working.
        }
        return undefined;
    }));
    /** A disposed session can no longer satisfy its runs; mark them interrupted. */
    const markSessionRunsInterrupted = async (sessionId, workspace, expectedGenerations, disposalSeq) => {
        const auth = storedAuth ?? (await ensureAuth());
        if (auth === undefined)
            return;
        const observed = await listAuthenticatedRuns(workspace, auth);
        for (const run of observed) {
            if (run.session !== sessionId)
                continue;
            if (run.status !== 'running' && run.status !== 'blocked')
                continue;
            // A run created after the disposal event belongs to the replacement
            // agent and must survive this batch.
            if ((runCreationOrder.get(run.id) ?? 0) > disposalSeq)
                continue;
            // Bind to the generation captured when the disposal event arrived; a run
            // resumed afterwards must not be interrupted by this delayed batch.
            if ((expectedGenerations.get(run.id) ?? 0) !== runGeneration(run.id))
                continue;
            await withRunLock(workspace, run.id, async () => {
                if ((expectedGenerations.get(run.id) ?? 0) !== runGeneration(run.id))
                    return;
                const current = await readAuthenticatedRun(workspace, run.id, auth);
                if (current === undefined)
                    return;
                if (current.status !== 'running' && current.status !== 'blocked')
                    return;
                endedRunIds.add(run.id);
                await writeCommit(workspace, setRunStatus(current, 'interrupted', journal.time(), 'the session ended while this run was unfinished'), auth);
                // Invalidate any advance after the interrupted state is durable, so a
                // concurrent reader cannot pair the new generation with the old file.
                bumpRunGeneration(run.id);
            });
        }
        await refreshPromptRuns(workspace);
    };
    listen(() => measuredOn('agent/disposed', ({ agent }) => {
        unbindLifecycle(agent);
        // Fence the session synchronously; the store read below is asynchronous
        // and an in-flight advance must not win the race. The session generation
        // keeps the invalidation after a recreated agent clears the fence.
        endedSessionIds.add(String(agent.session.id));
        bumpSessionGeneration(String(agent.session.id));
        revokePreparedProtected({ session: String(agent.session.id) }, 'the session was disposed');
        cancelSessionMutations(String(agent.session.id), 'the session was disposed');
        const disposedWorkspace = workspaceFor(services, agent.session);
        if (disposedWorkspace !== undefined)
            heavyTasks.fence(disposedWorkspace);
        const expectedGenerations = new Map(runGenerations);
        // Runs created after this event belong to the replacement agent.
        const disposalSeq = creationCounter;
        // Fence only this disposed session's runs synchronously: a recreated
        // agent must not complete them while the batch is still listing, while
        // another live session's runs must keep advancing.
        const disposedSession = String(agent.session.id);
        for (const [runId, ownerSession] of knownRunsById) {
            if (ownerSession !== disposedSession)
                continue;
            disposalFenced.add(runId);
        }
        try {
            const workspace = disposedWorkspace;
            if (workspace === undefined)
                return undefined;
            void markSessionRunsInterrupted(String(agent.session.id), workspace, expectedGenerations, disposalSeq).catch((error) => publishListenerError(workspace, error));
        }
        catch (error) {
            publishListenerError(workspaceFor(services, agent.session), error);
        }
        return undefined;
    }));
    // A reload or late mount keeps observing agents that are already live; a
    // quiet workspace still gets its health file and self-check at boot.
    try {
        for (const agent of services.agents.list()) {
            bindLifecycle(agent);
            observeSession(agent.session);
        }
    }
    catch {
        // An unreadable registry leaves the recorder inert for existing agents.
    }
    // The four main observers are registered; the per-workspace change source is
    // the fifth expected listener. A failed registration lowers the count so
    // health reports listener-down instead of healthy.
    for (const [workspace, health] of healths) {
        health.setListenerCount(publishedListenerCount(workspace));
    }
    /* ------------------------------------------------------------------ */
    /* obligation engine wiring                                            */
    /* ------------------------------------------------------------------ */
    const ownedCalls = new OwnedCalls();
    /** In-flight run starts count against maxRuns until their write settles. */
    const reservedStarts = new Map();
    const reserveStart = (workspace) => {
        reservedStarts.set(workspace, (reservedStarts.get(workspace) ?? 0) + 1);
    };
    const releaseStart = (workspace) => {
        const left = (reservedStarts.get(workspace) ?? 1) - 1;
        if (left <= 0)
            reservedStarts.delete(workspace);
        else
            reservedStarts.set(workspace, left);
    };
    const atRunLimit = (workspace, runs) => liveSlotCount(runs) + (reservedStarts.get(workspace) ?? 0) >= maxRuns;
    /**
     * Enter the workspace's short cross-process shared access. The lock file is
     * shared by every host process of the workspace; a stopped turn leaves the
     * wait without acquiring it. The returned release is idempotent.
     */
    const acquireAdmission = async (workspace, stop) => {
        const stopped = () => stop !== undefined &&
            (turnCancelled(stop.session, stop.turn) || stop.signal?.aborted === true);
        const noop = async () => undefined;
        if (stopped())
            return noop;
        let releaseLock;
        try {
            releaseLock = await acquireFileLock(workspace, 'admission', {
                timeoutMs: 30_000,
                pollMs: 5,
                ...(stop?.signal === undefined ? {} : { signal: stop.signal }),
                stopped,
            });
        }
        catch (error) {
            if (stopped() && error instanceof AdmissionLockError)
                return noop;
            throw error;
        }
        if (stopped()) {
            await releaseLock();
            return noop;
        }
        let released = false;
        return async () => {
            if (released)
                return;
            released = true;
            await releaseLock();
        };
    };
    /** Dedupe keys whose triggering call has not finished starting its run yet. */
    const inFlightTriggers = new Set();
    const optionalService = (name) => {
        try {
            return ctx.get?.(name);
        }
        catch {
            return undefined;
        }
    };
    /**
     * Execute one progress note for the calling session. The note also attributes
     * the change to this session, so the close evaluates its gates.
     */
    const executeNote = async (workspace, session, input) => {
        const written = await writeProgressNote(workspace, input, {
            now: journal.time(),
            session,
        });
        // The gate reads the persisted note's resource directly; no separate serial
        // decision is kept, so a later note cannot resurrect a completed lane.
        await rememberInvolvement(workspace, session, input.change);
        return written;
    };
    /** The host subagent runner for the subagent executor; absent without the seam. */
    /** The host subagent runner for the subagent and review executors. */
    const hostSubagentRunner = (agent, resolveDisplay) => {
        if (resolveDisplay === undefined) {
            // Resolve lazily: a service registered after the plugin loads must still
            // start a review, and the absent case must name the reviewer at run time.
            const runtime = optionalService('subagents');
            return runtime === undefined ? undefined : buildSubagentRunner(runtime, agent);
        }
        if (optionalService('subagents') === undefined)
            return undefined;
        // A review resolves the runtime per attempt and uses that same instance for
        // both the provider lookup and the activation: a service replacement while
        // the review waits must never mix an external decision with an in-process
        // start (or the reverse).
        const runners = [];
        let current;
        return {
            run: (request, signal) => {
                // A new attempt must never report the previous runner's activation.
                current = undefined;
                const runtime = optionalService('subagents');
                if (runtime === undefined) {
                    throw new ProviderStartError(`review target "${request.reviewer ?? request.provider}" (provider "${request.provider}") cannot start: the host subagent service is unavailable; register a subagent provider or restart the host with the subagent service, then re-run the review`, 'the host subagent service is unavailable');
                }
                const provider = typeof runtime.getProvider === 'function'
                    ? runtime.getProvider(request.provider)
                    : undefined;
                const runner = buildSubagentRunner(runtime, agent);
                runners.push(runner);
                current = runner;
                return runner.run({ ...request, delivery: resolveDisplay(provider) }, signal);
            },
            // No current runner (or one without confirmation) supplies no activation
            // time; the scheduler never substitutes the resolved startup wait for it.
            awaitStart: () => current?.awaitStart?.() ?? Promise.resolve(undefined),
            waitForTeardown: async () => {
                let failure;
                for (const runner of [...runners]) {
                    try {
                        await runner.waitForTeardown?.();
                    }
                    catch (error) {
                        failure ??= error;
                    }
                }
                if (failure !== undefined)
                    throw failure;
            },
        };
    };
    /**
     * The effective display for one attempt. The provider is the one the runner
     * will start, and the host identity is read at the same moment.
     */
    const reviewDisplayDelivery = (provider) => {
        const profile = optionalService('profileContext');
        return startReviewDisplay({
            requested: requestedReviewDisplay,
            inProcess: isContinuableProvider(provider),
            ...(profile === undefined ? {} : { profile }),
        }) === 'quiet'
            ? 'caller'
            : 'parent';
    };
    const rawUserQuestions = optionalService('userQuestions');
    /** The live agent is the answerer scope, so the adapter is built per agent. */
    const questionsFor = (agent) => rawUserQuestions === undefined ? undefined : adaptUserQuestions(rawUserQuestions, agent);
    const shellWorkdirOf = (exec) => {
        const args = exec.arguments;
        if (typeof args !== 'object' || args === null)
            return undefined;
        const record = args;
        const workdir = record.workdir ?? record.cwd;
        return typeof workdir === 'string' && workdir !== '' ? workdir : undefined;
    };
    const shellCommandOf = (exec) => {
        const args = exec.arguments;
        if (typeof args !== 'object' || args === null)
            return undefined;
        const record = args;
        if (exec.name === 'terminal_send') {
            return typeof record.text === 'string' ? record.text : undefined;
        }
        if (exec.name === 'pwsh' || exec.name === 'bash') {
            return typeof record.command === 'string' ? record.command : undefined;
        }
        return undefined;
    };
    const managedMergeDecisionKey = (decision) => {
        switch (decision.kind) {
            case 'ignore':
                return 'ignore';
            case 'deny':
                return `deny:${decision.reason}`;
            case 'lane-assembly':
                return 'lane-assembly';
            case 'base-update':
                return `base-update:${decision.change}\u0000${decision.branch}\u0000${decision.base}`;
            case 'change-merge':
                return `change-merge:${decision.change}\u0000${decision.branch}\u0000${decision.base}\u0000${decision.changeWorkspace}`;
        }
    };
    const managedMergeDecisions = new Map();
    const preparedManagedMerges = new Map();
    const managedMergePreparing = new Set();
    const managedMergeWorkdir = (workspace, exec) => {
        const declared = shellWorkdirOf(exec);
        return declared === undefined
            ? normalize(workspace)
            : normalize(isAbsolute(declared) ? declared : join(workspace, declared));
    };
    const expectedBranchRef = (branch) => branch.startsWith('refs/') ? branch : `refs/heads/${branch.replace(/^refs\/heads\//u, '')}`;
    const symbolicHeadRef = async (workdir) => {
        try {
            const raw = await defaultGit(['symbolic-ref', '-q', 'HEAD'], workdir);
            const text = typeof raw === 'string' ? raw : raw.toString('utf8');
            const trimmed = text.trim();
            return trimmed === '' ? undefined : trimmed;
        }
        catch {
            return undefined;
        }
    };
    const managedMergeCommandKey = (workspace, sessionId, generation, workdir, command) => [
        workspaceStoreKey(workspace),
        sessionId,
        String(generation),
        normalize(workdir),
        command.trim(),
    ].join('\u0000');
    const managedMergeCallKey = (workspace, callId) => callId === undefined || String(callId) === ''
        ? undefined
        : `${workspace}\u0000${String(callId)}`;
    const managedChangeNames = async (workspace) => {
        const names = new Set();
        const active = await readdir(join(workspace, 'openspec', 'changes'), {
            withFileTypes: true,
        }).catch(() => []);
        for (const entry of active) {
            if (entry.isDirectory() && CHANGE_NAME.test(entry.name))
                names.add(entry.name);
        }
        const archived = await readdir(join(workspace, 'openspec', 'changes', 'archive'), {
            withFileTypes: true,
        }).catch(() => []);
        for (const entry of archived) {
            if (!entry.isDirectory())
                continue;
            const name = entry.name.replace(/^\d{4}-\d{2}-\d{2}-/u, '');
            if (CHANGE_NAME.test(name))
                names.add(name);
        }
        return [...names];
    };
    const changeFromBranch = (branch, changes) => {
        const name = branchChangeName(branch);
        return name !== undefined && changes.includes(name) ? name : undefined;
    };
    const branchChangeName = (branch) => {
        const bare = branch.replace(/^refs\/heads\//u, '');
        for (const prefix of ['automation/impl/', 'automation/change/', 'change/', 'chg/', 'lane/']) {
            if (bare.startsWith(prefix)) {
                const name = bare.slice(prefix.length);
                if (CHANGE_NAME.test(name))
                    return name;
            }
        }
        return CHANGE_NAME.test(bare) ? bare : undefined;
    };
    const worktreeEntries = async (workspace) => {
        try {
            const raw = (await defaultGit(['worktree', 'list', '--porcelain'], workspace)).toString('utf8');
            const entries = [];
            for (const block of raw.split(/\r?\n\r?\n/u)) {
                const lines = block.split(/\r?\n/u);
                const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
                const ref = lines.find((line) => line.startsWith('branch '))?.slice('branch '.length);
                if (path !== undefined && ref !== undefined) {
                    entries.push({
                        path: resolve(path.trim()),
                        branch: ref.replace(/^refs\/heads\//u, '').trim(),
                    });
                }
            }
            return entries;
        }
        catch {
            // No worktree mapping: authorization falls back to the session workspace.
            return [];
        }
    };
    const worktreeForBranch = async (workspace, branch) => {
        const wanted = branch.replace(/^refs\/heads\//u, '');
        return (await worktreeEntries(workspace)).find((entry) => entry.branch === wanted)?.path;
    };
    const managedMergeDecision = async (workspace, command) => {
        // Parse before touching Git: ordinary shell commands must not spawn git.
        const shape = parseMergeCommand(command, { base: 'main' });
        if (shape === undefined || shape.kind === 'merge-control')
            return { kind: 'ignore' };
        let current;
        try {
            const branch = (await defaultGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspace))
                .toString('utf8')
                .trim();
            current = branch !== '' && branch !== 'HEAD' ? branch : undefined;
        }
        catch {
            current = undefined;
        }
        const baseline = parseMergeCommand(command, {
            ...(current === undefined ? {} : { branch: current }),
            base: 'main',
        });
        if (baseline === undefined)
            return { kind: 'ignore' };
        if (baseline.kind === 'merge-control')
            return { kind: 'ignore' };
        if (baseline.kind === 'merge-unsafe' && !baseline.detail.startsWith('the merge source')) {
            return { kind: 'deny', reason: `the managed merge command is unsafe: ${baseline.detail}` };
        }
        const changes = await managedChangeNames(workspace);
        if (baseline.kind === 'managed-merge') {
            if (baseline.merge === 'lane-assembly') {
                // A lane merge is an assembly only inside the change branch itself.
                // Merging lane/<change> into the target checkout is the final change
                // merge and must pass authorization like any other change-merge.
                if (current !== undefined &&
                    current !== 'main' &&
                    current !== 'master' &&
                    changeFromBranch(current, changes) !== undefined) {
                    return { kind: 'lane-assembly' };
                }
            }
            if (baseline.merge === 'base-update') {
                if (current === undefined || current === 'main' || current === 'master') {
                    return { kind: 'deny', reason: 'the managed base update runs on the change branch' };
                }
                const change = changeFromBranch(current, changes) ?? (changes.length === 1 ? changes[0] : undefined);
                if (change === undefined) {
                    return {
                        kind: 'deny',
                        reason: 'the managed base update does not identify one change branch in this workspace',
                    };
                }
                return { kind: 'base-update', change, branch: current, base: baseline.source };
            }
        }
        const candidateChanges = new Set(changes);
        for (const entry of await worktreeEntries(workspace)) {
            if (sameWorkspace(entry.path, workspace))
                continue;
            const named = branchChangeName(entry.branch);
            if (named === undefined || named === 'main' || named === 'master')
                continue;
            if ((await managedChangeNames(entry.path)).includes(named))
                candidateChanges.add(named);
        }
        for (const change of candidateChanges) {
            for (const candidate of [
                `automation/impl/${change}`,
                `chg/${change}`,
                `change/${change}`,
                change,
                `lane/${change}`,
            ]) {
                const parsed = parseMergeCommand(command, { branch: candidate, base: 'main' });
                if (parsed?.kind !== 'managed-merge' || parsed.merge !== 'change-merge')
                    continue;
                const sourceCommit = await resolveCommit(workspace, parsed.source, defaultGit);
                if (sourceCommit === undefined)
                    continue;
                const sourceWorktree = await worktreeForBranch(workspace, parsed.source);
                let changeWorkspace = workspace;
                if (sourceWorktree !== undefined) {
                    if (!(await managedChangeNames(sourceWorktree)).includes(change))
                        continue;
                    changeWorkspace = sourceWorktree;
                }
                else if (!changes.includes(change)) {
                    continue;
                }
                const base = current !== undefined && current !== change && current !== 'main' ? current : 'main';
                if (current === undefined || current === parsed.source) {
                    return {
                        kind: 'deny',
                        reason: 'the managed change merge runs in the target checkout with the change branch as its source',
                    };
                }
                return {
                    kind: 'change-merge',
                    change,
                    branch: parsed.source,
                    base,
                    changeWorkspace,
                };
            }
        }
        return {
            kind: 'deny',
            reason: baseline.kind === 'merge-unsafe'
                ? `the managed merge command cannot be classified safely: ${baseline.detail}`
                : 'the managed merge command names no known change branch',
        };
    };
    const managedMergeFailure = (reason) => ({
        isError: true,
        error: { message: reason },
        content: [{ type: 'text', text: reason }],
    });
    /** Whether a tool call is the observational `workflows status` read. */
    const isWorkflowsStatusCall = (name, args) => name === 'workflows' &&
        typeof args === 'object' &&
        args !== null &&
        args.action === 'status';
    const changeDirectoryExists = async (workspace, name) => {
        try {
            return (await stat(join(workspace, 'openspec', 'changes', name))).isDirectory();
        }
        catch {
            return false;
        }
    };
    const shellOutcomeOf = (result) => {
        const record = typeof result === 'object' && result !== null
            ? result
            : undefined;
        const value = record !== undefined && typeof record.value === 'object' && record.value !== null
            ? record.value
            : undefined;
        const unreadable = {
            readable: false,
            ok: false,
            exitCode: 1,
            exitCodeConfirmed: false,
        };
        if (record === undefined || value === undefined)
            return unreadable;
        if (value.kind !== 'foreground')
            return { ...unreadable, background: true };
        const exitCode = value.exitCode;
        const signal = value.signal;
        if (typeof exitCode !== 'number' && exitCode !== null)
            return unreadable;
        if (typeof signal !== 'string' && signal !== null)
            return unreadable;
        if (typeof value.timedOut !== 'boolean' || typeof value.aborted !== 'boolean') {
            return unreadable;
        }
        let denied = false;
        let runnerFailed = false;
        if (value.sandbox !== undefined) {
            const sandbox = value.sandbox;
            if (typeof sandbox !== 'object' ||
                sandbox === null ||
                typeof sandbox.denied !== 'boolean') {
                return unreadable;
            }
            const sandboxRecord = sandbox;
            denied = sandboxRecord.denied === true;
            runnerFailed = sandboxRecord.runnerFailed === true;
        }
        const ok = record.isError !== true &&
            exitCode === 0 &&
            signal === null &&
            value.timedOut === false &&
            value.aborted === false &&
            !denied &&
            !runnerFailed;
        return {
            readable: true,
            ok,
            exitCode: typeof exitCode === 'number' ? exitCode : 1,
            // A sandbox runner failure reports a synthetic code; the command never
            // ran, so its exit is not a confirmed command outcome.
            exitCodeConfirmed: typeof exitCode === 'number' && !runnerFailed,
            ...(value.timedOut === true ? { timedOut: true } : {}),
            ...(value.aborted === true ? { aborted: true } : {}),
            ...(typeof signal === 'string' ? { signal } : {}),
            ...(denied ? { sandboxDenied: true } : {}),
            ...(runnerFailed ? { runnerFailed: true } : {}),
            ...(typeof value.cwd === 'string' && value.cwd !== '' ? { cwd: value.cwd } : {}),
        };
    };
    /** A host-owned tool dispatch through the registered tool service, if present. */
    /**
     * The bounded failure message of one tool result. The host puts it on
     * `error.message` and repeats it as text content; either names the cause.
     */
    const toolFailureDetail = (result) => {
        if (typeof result !== 'object' || result === null)
            return undefined;
        const record = result;
        const error = record.error;
        if (typeof error === 'object' && error !== null) {
            const message = error.message;
            if (typeof message === 'string' && message.trim() !== '')
                return message.slice(0, 200);
        }
        const content = record.content;
        if (!Array.isArray(content))
            return undefined;
        for (const block of content) {
            if (typeof block !== 'object' || block === null)
                continue;
            const text = block.text;
            if (typeof text === 'string' && text.trim() !== '')
                return text.slice(0, 200);
        }
        return undefined;
    };
    /** The structured `error.info.code` one tool result carries, if any. */
    const toolErrorCode = (result) => {
        if (typeof result !== 'object' || result === null)
            return undefined;
        const error = result.error;
        if (typeof error !== 'object' || error === null)
            return undefined;
        const info = error.info;
        if (typeof info !== 'object' || info === null)
            return undefined;
        const code = info.code;
        return typeof code === 'string' ? code : undefined;
    };
    /**
     * Whether the host confirmed a call never reached its tool body: the batch
     * reports `ABORTED_BEFORE_DISPATCH` with a synthetic result. An empty or lost
     * result carries no such confirmation and stays a failure.
     */
    const abortedBeforeDispatch = (result) => toolErrorCode(result) === 'ABORTED_BEFORE_DISPATCH';
    /**
     * Whether the host cancelled a call after it started: the registry reports
     * `ABORTED` and replaces the result, so no command outcome or exit code is
     * left. Only a plain exit code is a confirmed command result.
     */
    const abortedAfterDispatch = (result) => toolErrorCode(result) === 'ABORTED';
    /**
     * Whether the native sandbox reported itself unavailable: it throws a
     * structured error with no shell value, so the command never ran.
     */
    const sandboxUnavailable = (result) => toolErrorCode(result) === 'SANDBOX_UNAVAILABLE';
    const liveToolRunner = (agent) => {
        const tools = ctx.get('tools');
        if (typeof tools?.execute !== 'function')
            return undefined;
        const execute = tools.execute.bind(tools);
        return {
            async call(request, signal) {
                const batch = await execute({
                    // The host executor takes model-shaped tool-call blocks: a `type` and
                    // the JSON string the model would send, not a decoded object.
                    calls: [
                        {
                            type: 'tool-call',
                            id: request.callId,
                            name: request.name,
                            arguments: JSON.stringify(request.arguments),
                        },
                    ],
                    // The turn stop must cancel the dispatch; the host timeout still
                    // bounds a call no turn owns.
                    signal: signal === undefined
                        ? AbortSignal.timeout(60_000)
                        : AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
                    agent,
                });
                const first = batch.results[0];
                if (first === undefined) {
                    return { ok: false, error: `the ${request.name} tool call failed: no result` };
                }
                if (abortedBeforeDispatch(first.result)) {
                    return {
                        ok: false,
                        notStarted: true,
                        error: `the ${request.name} tool call was aborted before dispatch`,
                    };
                }
                const isShellTool = request.name === 'pwsh' || request.name === 'bash' || request.name === 'terminal_send';
                if (isShellTool && sandboxUnavailable(first.result)) {
                    // The native sandbox reports a structured error with no shell value:
                    // the command never ran, so use the retryable not-started path.
                    return {
                        ok: false,
                        runnerFailed: true,
                        error: `the ${request.name} sandbox is unavailable`,
                    };
                }
                const shell = isShellTool ? shellOutcomeOf(first.result) : undefined;
                const failure = toolFailureDetail(first.result);
                const failed = (detail, exitCode) => ({
                    ok: false,
                    error: `the ${request.name} tool call failed${detail === undefined ? '' : `: ${detail}`}`,
                    ...(exitCode === undefined ? {} : { exitCode }),
                });
                if (abortedAfterDispatch(first.result) || shell?.aborted === true) {
                    return {
                        ok: false,
                        aborted: true,
                        error: `the ${request.name} tool call was aborted`,
                    };
                }
                if (shell !== undefined && (shell.background === true || !shell.ok)) {
                    // The sandbox runner failed before the command body ran: this is the
                    // retryable not-started refusal, not a command failure.
                    if (shell.runnerFailed === true) {
                        return {
                            ok: false,
                            runnerFailed: true,
                            error: `the ${request.name} sandbox runner failed before the command ran`,
                        };
                    }
                    // Only a plain non-zero exit is a confirmed command result; a timeout,
                    // signal, sandbox denial, or unreadable result leaves no exit code.
                    const confirmedExit = shell.exitCodeConfirmed &&
                        shell.exitCode !== 0 &&
                        shell.timedOut !== true &&
                        shell.signal === undefined &&
                        shell.sandboxDenied !== true;
                    return failed(failure ?? `exit code ${String(shell.exitCode)}`, confirmedExit ? shell.exitCode : undefined);
                }
                if (shell === undefined &&
                    first.result?.isError === true) {
                    return failed(failure);
                }
                // The host already observed its own dispatch; record it for evidence
                // verification even if the result event is delivered later.
                const sessionId = String(agent.session.id);
                const observed = sessionToolCalls.get(sessionId) ?? [];
                observed.push({
                    callId: request.callId,
                    name: request.name,
                    arguments: { ...request.arguments },
                    ok: true,
                    at: journal.time(),
                    detail: JSON.stringify(first.result).slice(0, 500),
                    seq: pendingCallSeq.get(String(request.callId)) ?? nextObservationSeq(sessionId),
                    ...(turns.get(sessionId) === undefined ? {} : { turn: turns.get(sessionId) }),
                    ...(turnSteps.get(sessionId) === undefined ? {} : { step: turnSteps.get(sessionId) }),
                });
                if (observed.length > 100)
                    observed.shift();
                sessionToolCalls.set(sessionId, observed);
                pendingCallSeq.delete(String(request.callId));
                const command = request.arguments.command;
                if (typeof command === 'string' && (request.name === 'pwsh' || request.name === 'bash')) {
                    const results = sessionShellResults.get(sessionId) ?? [];
                    results.push({
                        callId: request.callId,
                        command,
                        at: journal.time(),
                        foreground: true,
                        exitCode: shell?.exitCode ?? 0,
                        ...(shell?.timedOut === true ? { timedOut: true } : {}),
                        ...(shell?.signal === undefined ? {} : { signal: shell.signal }),
                        ...(shell?.sandboxDenied === true ? { sandboxDenied: true } : {}),
                        ...(shell?.cwd === undefined ? {} : { cwd: shell.cwd }),
                    });
                    if (results.length > 50)
                        results.shift();
                    sessionShellResults.set(sessionId, results);
                }
                return { ok: true };
            },
        };
    };
    /** Serialize lifecycle commits per run so a stale advance cannot win a race. */
    const runWriteLocks = new Map();
    const withRunLock = async (workspace, runId, action) => {
        const key = `${workspaceStoreKey(workspace)}\u0000${runId}`;
        const previous = runWriteLocks.get(key) ?? Promise.resolve();
        let release = () => undefined;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => current);
        runWriteLocks.set(key, tail);
        await previous.catch(() => undefined);
        const lockName = `run-${runId.replace(/[^A-Za-z0-9._-]+/gu, '_')}`;
        let releaseFile;
        try {
            releaseFile = await acquireFileLock(workspace, lockName);
            return await action();
        }
        finally {
            await releaseFile?.().catch(() => undefined);
            release();
            if (runWriteLocks.get(key) === tail)
                runWriteLocks.delete(key);
        }
    };
    /** Write one run without a lock/expected check; commits use the guards below. */
    const writeCommit = async (workspace, run, auth, cancelled, onPublished) => {
        const published = await writeRun(workspace, run, auth, cancelled === undefined ? {} : { cancelled });
        _lifecycleEpoch += 1;
        if (published) {
            onPublished?.();
            if (run.status === 'completed')
                progressRunMutation(run.id, 'completed');
            else if (run.status === 'failed')
                progressRunMutation(run.id, 'failed', run.reason);
            else if (run.status === 'cancelled')
                progressRunMutation(run.id, 'cancelled', run.reason);
            else if (run.status === 'interrupted') {
                progressRunMutation(run.id, 'interrupted', run.reason);
            }
            const observer = observers?.runPersisted;
            notifyObserver(observer === undefined ? undefined : () => observer(workspace, structuredClone(run)));
        }
        return published;
    };
    /** Persist an advance unless the run's snapshot, session or state moved. */
    const persistRunLocked = async (workspace, run, auth, generation, capturedSessionGeneration, expectedUpdatedAt, cancelled, resuming) => {
        const current = await readAuthenticatedRun(workspace, run.id, auth);
        if (current === undefined)
            return run;
        // The stop may have landed while this read was pending: never write then.
        if (cancelled?.() === true)
            return current;
        const sessionStale = () => capturedSessionGeneration !== undefined &&
            capturedSessionGeneration !== sessionGeneration(run.session);
        const ended = () => endedRunIds.has(run.id) || endedSessionIds.has(run.session) || disposalFenced.has(run.id);
        const interruptedFrom = () => interruptEndedRun(current, true, journal.time()) ?? current;
        // A disposal already fenced the session: persist the interrupted state,
        // keeping the prior durable pending steps so resume works.
        if (ended()) {
            const replacement = interruptedFrom();
            if (replacement !== current)
                await writeCommit(workspace, replacement, auth, cancelled);
            return replacement;
        }
        // A completed-soft run is terminal without its review: a late reviewer
        // publication must never restore its open step or drop the violation.
        if (!runReplaceable(current, run))
            return current;
        // A resume replaced this snapshot's lifecycle; its stale advance must not
        // touch the resumed state.
        if (generation !== undefined && generation !== runGeneration(run.id))
            return current;
        // A newer session generation means this advance came from an older agent
        // lifetime; reject it. A real disposal is caught by `ended()` above (or by
        // the post-write fence below), so a re-created session never interrupts a
        // resumed run.
        if (sessionStale())
            return current;
        if ((expectedUpdatedAt !== undefined && current.updatedAt !== expectedUpdatedAt) ||
            current.status === 'cancelled' ||
            // A resume's own interrupted->running transition is its intent; the
            // disposal and session fences above still protect it.
            (current.status === 'interrupted' &&
                run.status !== 'interrupted' &&
                run.status !== 'completed' &&
                run.status !== 'cancelled' &&
                resuming !== true)) {
            // The stored state is newer; the stale advance must not be written.
            return current;
        }
        // An advance built before the review admission must not lose the retry
        // attempt facts a concurrent admission already stamped on the stored
        // step. Take the higher count and keep the stored failure class only
        // while it is still the newer fact; a successful settlement clears it.
        const reviewStepIds = new Set((definitionsByWorkspace.get(workspace)?.find((entry) => entry.id === run.definition.id)
            ?.steps ?? [])
            .filter((entry) => entry.executor === 'review')
            .map((entry) => entry.id));
        const withAttempts = () => {
            const storedSteps = new Map(current.steps.map((step) => [step.id, step]));
            // The queue's live facts cover the window before its write lands: this
            // lifecycle snapshot may otherwise predate the retry stamp entirely.
            const live = reviewScheduler.attemptFacts(run.id);
            let changed = false;
            const steps = run.steps.map((step) => {
                // Only a review step carries retry and input-selection facts across a
                // stale lifecycle write; a non-review step keeps the gate's own counts.
                if (!reviewStepIds.has(step.id))
                    return step;
                const stored = storedSteps.get(step.id);
                // The selected input mode has one writer: persistReviewMode. Lifecycle
                // writes keep the signed selection (a resume clears it before preparation).
                const reviewMode = resuming === true ? undefined : stored?.reviewMode;
                const fallbackReason = resuming === true ? undefined : stored?.fallbackReason;
                const retryKnown = stored?.attempts !== undefined || live.attempts !== undefined;
                const incoming = step.attempts;
                const base = Math.max(stored?.attempts ?? 0, live.attempts ?? 0);
                const attempts = !retryKnown
                    ? incoming
                    : incoming === undefined
                        ? base
                        : incoming === 0
                            ? 0
                            : Math.max(incoming, base);
                const settled = step.state === 'done' || step.state === 'cancelled';
                // A failed attempt keeps its class visible while the unit is still due;
                // a successful settlement must never inherit an old retry class.
                const retryClass = stored?.failureClass ?? live.failureClass;
                // A resume reopens a failed step with zero attempts: its cleared
                // failure class must not be restored by this stale lifecycle write.
                const failureClass = !settled && attempts !== 0 && step.failureClass === undefined ? retryClass : undefined;
                // A lifecycle snapshot may predate a boundary another writer already
                // stamped; the stored event times win and only a newer attempt's own
                // preparation/activation replaces them.
                const phases = mergeReviewPhases(step.state === 'open' ? clearReviewOutcomePhases(stored?.phases) : stored?.phases, step.state === 'open' ? clearReviewOutcomePhases(step.phases) : step.phases);
                const selectionChanged = reviewMode !== step.reviewMode ||
                    fallbackReason !== step.fallbackReason ||
                    JSON.stringify(phases) !== JSON.stringify(step.phases);
                if (attempts === step.attempts && failureClass === undefined && !selectionChanged) {
                    return step;
                }
                changed = true;
                const { fallbackReason: _staleReason, reviewMode: _staleMode, phases: _stalePhases, ...rest } = step;
                return {
                    ...rest,
                    // An absent count is omitted, never written: a signed payload cannot
                    // carry an explicitly undefined field.
                    ...(attempts === undefined ? {} : { attempts }),
                    ...(failureClass === undefined ? {} : { failureClass }),
                    ...(reviewMode === undefined ? {} : { reviewMode }),
                    ...(fallbackReason === undefined ? {} : { fallbackReason }),
                    ...(phases === undefined ? {} : { phases }),
                };
            });
            return changed ? { ...run, steps } : run;
        };
        const merged = withAttempts();
        if (merged !== current) {
            const published = await writeCommit(workspace, merged, auth, cancelled);
            if (!published)
                return current;
        }
        // A disposal can fence the session during the write; the lock serializes
        // the writers, but the fence and the session generation are set
        // synchronously, so re-check both after the write.
        if (ended() || sessionStale()) {
            const replacement = interruptedFrom();
            // The compensating interrupted state must land after a disposal raced the
            // successful rename, even though the cancelled predicate is now true.
            if (replacement !== merged)
                await writeCommit(workspace, replacement, auth);
            return replacement;
        }
        return merged;
    };
    const persistRun = async (workspace, run, auth, generation, capturedSessionGeneration, expectedUpdatedAt, cancelled) => withRunLock(workspace, run.id, () => persistRunLocked(workspace, run, auth, generation, capturedSessionGeneration, expectedUpdatedAt, cancelled));
    /**
     * Record the review attempt's selected input mode and fallback cause on its
     * step. The write keeps the stored revision: a diagnostic never advances the
     * lifecycle an in-flight advance was guarded by.
     */
    const persistReviewMode = async (workspace, runId, stepId, reviewMode, fallbackReason) => {
        const auth = storedAuth;
        if (auth === undefined)
            return;
        try {
            await withRunLock(workspace, runId, async () => {
                const stored = await readAuthenticatedRun(workspace, runId, auth);
                if (stored === undefined)
                    return;
                // A completed run is terminal: a losing advance resuming after the
                // winner committed never republishes diagnostics onto its state.
                if (stored.status === 'completed')
                    return;
                const entry = stored.steps.find((step) => step.id === stepId);
                if (entry === undefined ||
                    (entry.reviewMode === reviewMode && entry.fallbackReason === fallbackReason)) {
                    return;
                }
                const { fallbackReason: _previous, ...rest } = entry;
                const step = {
                    ...rest,
                    reviewMode,
                    ...(fallbackReason === undefined ? {} : { fallbackReason }),
                };
                const stamped = {
                    ...stored,
                    steps: stored.steps.map((candidate) => (candidate.id === stepId ? step : candidate)),
                };
                await writeCommit(workspace, stamped, auth);
            });
        }
        catch {
            // The selection is a diagnostic; a failed write never fails the review.
        }
    };
    /**
     * Record observed review-cycle boundaries on the stored review step. A
     * repeated observation keeps its established event time; a replacement
     * preparation first drops the previous attempt's own facts.
     */
    const persistReviewPhases = async (workspace, runId, stepId, phases, replaceAttempt = false, replaceActivation = false, confirm) => {
        const auth = storedAuth;
        if (auth === undefined)
            return;
        try {
            await withRunLock(workspace, runId, async () => {
                const stored = await readAuthenticatedRun(workspace, runId, auth);
                if (stored === undefined)
                    return;
                if (stored.status === 'completed')
                    return;
                if (confirm !== undefined && !confirm(stored))
                    return;
                const base = replaceAttempt
                    ? resetReviewAttemptPhases(stored, stepId)
                    : replaceActivation
                        ? resetReviewActivation(stored, stepId)
                        : stored;
                const stamped = stampReviewPhase(base, stepId, phases);
                const before = stored.steps.find((step) => step.id === stepId)?.phases;
                const after = stamped.steps.find((step) => step.id === stepId)?.phases;
                if (JSON.stringify(before) === JSON.stringify(after))
                    return;
                const written = await writeCommit(workspace, stamped, auth).catch(() => false);
                if (written) {
                    if (phases.snapshotPreparedAt !== undefined) {
                        progressRunMutation(runId, 'snapshot-ready');
                    }
                    if (phases.activationAt !== undefined)
                        progressRunMutation(runId, 'running');
                }
            });
        }
        catch {
            // A boundary is a diagnostic; a failed write never fails the review.
        }
    };
    /** Clear a superseded attempt's activation before its replacement starts. */
    const forgetReviewActivation = async (workspace, runId, stepId) => {
        const auth = storedAuth;
        if (auth === undefined)
            return;
        try {
            await withRunLock(workspace, runId, async () => {
                const stored = await readAuthenticatedRun(workspace, runId, auth);
                if (stored === undefined)
                    return;
                if (stored.status === 'completed')
                    return;
                const next = resetReviewActivation(stored, stepId);
                if (next === stored)
                    return;
                await writeCommit(workspace, next, auth).catch(() => false);
            });
        }
        catch {
            // An absent timestamp is the safe outcome of a failed clear.
        }
    };
    /**
     * Commit one resume inside the caller's per-run lock. A disposal that lands
     * while the write is pending keeps its interrupted state instead of the
     * resumed running one.
     */
    const commitResume = async (workspace, resumed, prior, sessionId, auth, entryGeneration, cancelled) => {
        if (cancelled?.() === true)
            return undefined;
        const runId = resumed.run.id;
        // A recreated agent clears the session fence; a run-level fence from the
        // same disposal is stale once that session is live again.
        if (!endedSessionIds.has(sessionId)) {
            endedRunIds.delete(runId);
            disposalFenced.delete(runId);
        }
        // The resuming flag below accepts the intended interrupted->running
        // transition; the disposal, session, generation, and freshness fences still
        // reject a concurrent disposal.
        const persisted = await persistRunLocked(workspace, resumed.run, auth, runGeneration(runId), sessionGeneration(sessionId), prior?.updatedAt, cancelled, true);
        if (persisted.status !== 'running' || persisted.updatedAt !== resumed.run.updatedAt) {
            bumpRunGeneration(runId);
            return undefined;
        }
        if (entryGeneration !== sessionGeneration(sessionId)) {
            const replacement = prior === undefined ? undefined : (interruptEndedRun(prior, true, journal.time()) ?? prior);
            if (replacement !== undefined)
                await writeCommit(workspace, replacement, auth);
            bumpRunGeneration(runId);
            return undefined;
        }
        endedRunIds.delete(runId);
        disposalFenced.delete(runId);
        endedSessionIds.delete(sessionId);
        bumpRunGeneration(runId);
        return resumed;
    };
    const settledReviewsByWorkspace = new WorkspaceKeyedMap();
    /**
     * The durable record scan is cached briefly; a 4s poll must not re-read the
     * tail each time, and a discarded run is hidden from the cache and from a scan
     * already in flight.
     */
    const durableReviews = createSettledReviewCache({
        read: (workspace, definitions) => settledFromRecords(workspace, definitions),
    });
    const durableReviewsFor = (workspace, definitions) => durableReviews
        .entriesFor(workspace, definitions)
        .catch(() => []);
    /** Host-owned read-only authenticated lookup; no key leaves the Host. */
    const authenticatedRunLookup = async (workspace, runId) => {
        const auth = storedAuth;
        if (auth === undefined)
            return undefined;
        return await readAuthenticatedRun(workspace, runId, auth).catch(() => undefined);
    };
    /** Retain one settlement until the owner clears it; a repeated run id replaces its row. */
    const rememberSettledFacts = (workspace, facts) => {
        const entry = reviewStatusSettled(workspace, facts, definitionsByWorkspace.get(workspace) ?? []);
        if (entry === undefined)
            return;
        settledReviewsByWorkspace.set(workspace, retainSettledReview(settledReviewsByWorkspace.get(workspace) ?? [], entry));
        // The verdict ends exactly the unit obligations it actually covers: a grown
        // or shrunk section or a moved digest keeps its own due row.
        const retained = dueReviewsByWorkspace.get(workspace) ?? [];
        const next = retained.filter((row) => !settledReviewCovers(entry, row));
        if (next.length !== retained.length) {
            dueReviewsByWorkspace.set(workspace, next);
            persistDueReviews(workspace);
        }
    };
    const rememberSettledReview = (status) => {
        // A fenced or discarded run keeps no stale PASS from its predecessor, and
        // drops any cached copy immediately; an already published terminal ERROR
        // stays observable in the retained tail.
        if (status.state === 'discarded') {
            durableReviews.discard(status.run.id);
            const previous = settledReviewsByWorkspace.get(status.workspace) ?? [];
            const next = discardSettledReview(previous, status.run.id);
            if (next.length !== previous.length)
                settledReviewsByWorkspace.set(status.workspace, next);
            return;
        }
        const verdict = status.verdict;
        if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR')
            return;
        rememberSettledFacts(status.workspace, {
            run: status.run,
            verdict,
            findings: status.findings,
            classes: status.classes,
            attempt: status.attempt,
            settledAt: status.settledAt,
            stepId: status.stepId,
            ...(status.digest === undefined ? {} : { digest: status.digest }),
            ...(status.scopeDigest === undefined ? {} : { scopeDigest: status.scopeDigest }),
            ...(status.conflictAt === undefined ? {} : { conflictAt: status.conflictAt }),
        });
    };
    /**
     * A terminal ERROR written before the scheduler ever admits the run (an
     * unresolved target, an unavailable service, or a disabled queue) still belongs
     * in the retained tail. It is the same record the gate would read.
     */
    const retainTerminalReview = (workspace, result, stepId) => {
        if (result.discarded === true)
            return;
        const record = result.record;
        if (record === undefined)
            return;
        const verdict = record.verdict;
        if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR')
            return;
        // An ERROR is terminal only when its verdict record was published; a failed
        // write leaves the obligation due for the next attempt.
        if (verdict === 'ERROR' && result.recordPath === undefined)
            return;
        rememberSettledFacts(workspace, {
            run: result.run,
            verdict,
            findings: record.findings.length,
            classes: concentratedFindingClasses(record.findings).classes,
            attempt: record.attempts ?? 1,
            // The executing phase, so an integration verdict never replaces the
            // earlier spec row of the same run.
            ...(stepId === undefined ? {} : { stepId }),
            // A whole-scope record binds the reviewed inputs; a task record's digest
            // is the unit digest and its coverage carries the identity instead.
            ...(record.scope === 'task' || record.digest === '' ? {} : { digest: record.digest }),
            ...(record.scopeDigest === undefined ? {} : { scopeDigest: record.scopeDigest }),
            ...(record.resolutionRevision === undefined
                ? {}
                : { conflictAt: record.resolutionRevision.conflictAt }),
            ...(record.failureClass === undefined ? {} : { failureClass: record.failureClass }),
            // The published record's own time keeps memory and disk on one order.
            settledAt: record.settledAt !== undefined && Number.isFinite(Date.parse(record.settledAt))
                ? Date.parse(record.settledAt)
                : Date.now(),
        });
    };
    /** Advance one run through its verified evidence; a deferred step never steers. */
    const reviewScheduler = new ReviewScheduler(reviewQueue, {
        // The live reference object, not a snapshot: its getters must survive so a
        // settings edit changes the next retry decision.
        readTimeoutMs: reviewTimeoutMs,
        // A failed reviewer's configured fallback is tried on the next attempt; a
        // limit or crash no longer costs a whole review round.
        nextReviewer: (current) => {
            if (current.fallback === undefined)
                return undefined;
            const fallback = resolveReviewer(reviewers, current.fallback);
            return fallback.ok ? fallback.reviewer : undefined;
        },
        onSettled: (status) => {
            rememberSettledReview(status);
            if (executionService.enabled &&
                (status.verdict === 'PASS' || status.verdict === 'FINDINGS' || status.verdict === 'ERROR')) {
                const attemptKey = `${status.run.id}:${status.stepId ?? 'settled'}`;
                void executionService.recordWorkspaceMilestone(status.workspace, 'review_result', undefined, attemptKey);
                if (status.run.definition.id === 'integration-review') {
                    void executionService.recordWorkspaceMilestone(status.workspace, 'integration_transition', undefined, `integration:${attemptKey}`);
                }
            }
            const observer = observers?.reviewSettled;
            notifyObserver(observer === undefined ? undefined : () => observer(structuredClone(status)));
        },
        onRecordedReview: (targetWorkspace, result, stepId) => {
            retainTerminalReview(targetWorkspace, result, stepId);
            if (executionService.enabled &&
                (result.record?.verdict === 'PASS' ||
                    result.record?.verdict === 'FINDINGS' ||
                    result.record?.verdict === 'ERROR')) {
                const attemptKey = `${result.run.id}:${stepId ?? 'recorded'}`;
                void executionService.recordWorkspaceMilestone(targetWorkspace, 'review_result', undefined, attemptKey);
                if (result.run.definition.id === 'integration-review') {
                    void executionService.recordWorkspaceMilestone(targetWorkspace, 'integration_transition', undefined, `integration:${attemptKey}`);
                }
            }
            // An accepted PASS is the publication boundary for the deterministic
            // coverage check: the pending completion step may settle without a
            // later model turn, including when another session supplied it.
            if (result.record?.verdict !== 'PASS')
                return;
            const change = result.run.context.name;
            if (typeof change === 'string')
                void advanceEligibleCompletion(targetWorkspace, change);
        },
        persistRun: async (targetWorkspace, settledRun) => {
            const auth = storedAuth;
            if (auth === undefined)
                return settledRun;
            // The settlement guard compares against the durable pre-settlement
            // revision, not the new timestamp the settlement itself carries.
            const stored = await readAuthenticatedRun(targetWorkspace, settledRun.id, auth).catch(() => undefined);
            // A reviewer settlement must not erase the current once-only refusal
            // budget or its recorded violations.
            const merged = stored === undefined
                ? settledRun
                : {
                    ...settledRun,
                    ...(stored.turnBlocks === undefined ? {} : { turnBlocks: stored.turnBlocks }),
                    ...(stored.turnBlocksTurn === undefined
                        ? {}
                        : { turnBlocksTurn: stored.turnBlocksTurn }),
                    violations: stored.violations,
                };
            const persisted = await persistRun(targetWorkspace, merged, auth, runGeneration(settledRun.id), undefined, stored?.updatedAt);
            // A cancelled or failed attempt must not hold the definition's turn key.
            forgetSettledTriggerKey(seen, settledRun);
            return persisted;
        },
        discardSnapshot: (targetWorkspace, key, owner) => 
        // A successor that already prepared this stable path owns the checkout;
        // the predecessor's delayed cleanup leaves it alone (lease guard).
        discardReviewSnapshot(targetWorkspace, key, defaultGit, undefined, owner),
        preserveThreads: (targetWorkspace, key, reviewCwd, sequence, settlement) => mergeReviewThread(targetWorkspace, key, reviewCwd, sequence, settlement),
        persistReviewAttempts: async (targetWorkspace, runId, stepId, attempts, failureClass) => {
            const auth = storedAuth;
            if (auth === undefined)
                return;
            // A retry's attempt facts belong on the stored review step: the status
            // and the projection read them there, while the run keeps its own
            // guarded lifecycle writes. This writer never waits on the per-run
            // lifecycle lock (the close holds it while the review starts).
            try {
                const stored = await readAuthenticatedRun(targetWorkspace, runId, auth);
                if (stored === undefined)
                    return;
                if (stored.status === 'completed')
                    return;
                const step = stored.steps.find((entry) => entry.id === stepId);
                if (step === undefined ||
                    (step.attempts === attempts && step.failureClass === failureClass)) {
                    return;
                }
                const stamped = {
                    ...stored,
                    steps: stored.steps.map((entry) => entry.id === stepId
                        ? {
                            ...entry,
                            attempts,
                            ...(failureClass === undefined ? {} : { failureClass }),
                        }
                        : entry),
                };
                await persistRun(targetWorkspace, stamped, auth, runGeneration(runId), undefined, stored.updatedAt);
            }
            catch {
                // Attempt facts are diagnostics; a failed write never fails a review.
            }
        },
        persistReviewPhases: (targetWorkspace, runId, stepId, phases, replaceAttempt, replaceActivation, confirm) => persistReviewPhases(targetWorkspace, runId, stepId, phases, replaceAttempt, replaceActivation, confirm),
        resetReviewActivation: (targetWorkspace, runId, stepId) => forgetReviewActivation(targetWorkspace, runId, stepId),
    });
    ctx.effect(() => () => {
        reviewScheduler.dispose();
    });
    /**
     * Whether a review run's reviewer is genuinely live in this host, in any
     * session: the review executor holds it, or this advance's admission is in
     * flight. The persisted running/blocked status is never liveness by itself,
     * and a run whose session is merely open but idle is not coverage either: a
     * settled FINDINGS run or a dead-session run must never block the next round.
     */
    const reviewStarting = new Map();
    /**
     * A unit whose interrupted run this host resumed, so a competing start sees
     * the winner before its reviewer is admitted: `workspace\0unitKey` -> run id.
     * A per-process hint; after a restart the run is interrupted and matched again.
     */
    const resumedReviewUnits = new Map();
    /** Runs this host resumed; a resumed run performs no fresh-round restart cleanup. */
    const resumedRunIds = new Set();
    /** Owner sessions whose one load-time adoption pass already ran. */
    const adoptionScannedSessions = new Set();
    /** Runs a load-time adoption attempted once; the queue's retry governs further tries. */
    const adoptionAttempts = new Set();
    const reviewLive = (run) => reviewStarting.has(run.id) || reviewScheduler.liveRunById(run.id) !== undefined;
    /** A review of the same workspace, unit identity, and change whose admission is in flight. */
    const startingReviewUnitId = (workspace, definition, step, change, definitions, exclude) => startingReviewUnitIdOf(reviewStarting.values(), workspace, definition, step, change, definitions, exclude);
    /** A unit checkout being prepared, keyed by workspace and unit key, until admission. */
    const preparedUnits = new Map();
    /** A review step still due to advance: open or blocked, not settled. */
    const reviewStepPending = (run, definition) => {
        const stepId = definition?.steps.find((step) => step.executor === 'review')?.id;
        const state = stepId === undefined ? undefined : run.steps.find((step) => step.id === stepId)?.state;
        return state === 'open' || state === 'blocked';
    };
    /** A persisted reservation owned by another process must not be dispatched twice. */
    const reviewStepReserved = (run, definition) => {
        if (run.status !== 'running' && run.status !== 'blocked')
            return false;
        const step = definition?.steps.find((entry) => entry.executor === 'review');
        const stored = step === undefined ? undefined : run.steps.find((entry) => entry.id === step.id);
        return ((stored?.state === 'open' || stored?.state === 'blocked') &&
            stored.evidence === undefined &&
            stored.settlement === undefined &&
            stored.phases?.verdictAt === undefined &&
            (stored.phases?.requestedAt !== undefined || stored.phases?.admittedAt !== undefined));
    };
    /**
     * A host reload kills a live reviewer and leaves its run interrupted with the
     * host-ended reason until some start path fires. The owner's first live event
     * after a load adopts each eligible run once: same session, host-ended,
     * verdict-less, pending review step, and either an explicit round or an
     * automatic round with reviewAutostart enabled. The run is resumed under its
     * lock and advanced here, so it never waits for another explicit start; a
     * moved selection ends the attempt without creating a fresh run.
     */
    const adoptionScans = new Map();
    const adoptInterruptedReviews = (workspace, sessionId, agent, turn, requestedAt, signal) => {
        const aborted = () => signal?.aborted === true;
        if (aborted())
            return Promise.resolve();
        const scanKey = `${workspace}\u0000${sessionId}`;
        if (adoptionScannedSessions.has(scanKey))
            return Promise.resolve();
        const existing = adoptionScans.get(scanKey);
        if (existing !== undefined)
            return existing;
        const scan = (async () => {
            // A reload can deliver the first owner event before the startup recovery
            // ran: recover and load the saved obligations before listing adoption
            // candidates, so a settle never races an unloaded due row. A recovery
            // write still owed keeps the scan available for the next owner event.
            await recoverIfNeeded(workspace).catch(() => undefined);
            await ensureDueLoaded(workspace).catch(() => undefined);
            const auth = storedAuth;
            if (auth === undefined)
                return;
            // Newest first: the round that carries the review is the newest resumable
            // one, matching the resume matcher's order.
            const adoptionListing = await listAuthenticatedRunsReporting(workspace, auth).catch(() => undefined);
            if (adoptionListing === undefined || !adoptionListing.complete)
                return;
            const runs = [...adoptionListing.runs].sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
            if (runs.length === 0) {
                adoptionScannedSessions.add(scanKey);
                return;
            }
            const definitions = await definitionsFor(workspace);
            const activeChanges = await activeChangeNames(workspace);
            const archivedChanges = await archivedChangeNames(workspace);
            // One winner per unit: the newest resumable round carries the review; an
            // older interrupted round of the same unit is left for the queue.
            const adoptedUnits = new Set();
            // A failed settlement or a recovery write still owed leaves the session
            // eligible for the next owner event.
            let incomplete = (failedRecoveries.get(workspace)?.size ?? 0) > 0;
            for (const run of runs) {
                if (signal?.aborted ?? false)
                    break;
                if (adoptionAttempts.has(run.id))
                    continue;
                if (run.status !== 'interrupted' || run.reason !== INTERRUPTED_REASON)
                    continue;
                if (run.session !== sessionId)
                    continue;
                const definition = definitions.find((entry) => entry.id === run.definition.id);
                const step = definition?.steps.find((entry) => entry.executor === 'review');
                if (definition === undefined || step === undefined)
                    continue;
                // Only a review step that is actually pending is adopted or settled: an
                // intake interrupted before its review keeps its run and pending step.
                if (!reviewStepPending(run, definition) || pendingStep(run) !== step.id)
                    continue;
                const changeName = typeof run.context.name === 'string' ? run.context.name : undefined;
                // The close's archived-change rule applies before adoption: a pending
                // review of an archived change is settled cancelled once, never reopened
                // for a failed attempt against artifacts that are gone.
                if (changeName !== undefined &&
                    !activeChanges.has(changeName) &&
                    archivedChanges.has(changeName)) {
                    let settledOk = false;
                    await withRunLock(workspace, run.id, async () => {
                        // A stop during the lock wait must not write: the run stays as it is.
                        if (aborted())
                            return;
                        const current = await readAuthenticatedRun(workspace, run.id, auth).catch(() => undefined);
                        if (current === undefined || current.status !== 'interrupted')
                            return;
                        if (aborted())
                            return;
                        const settled = setRunStatus(current, 'cancelled', journal.time(), 'the change was archived; the review no longer runs');
                        const published = await writeCommit(workspace, settled, auth, aborted).catch(() => false);
                        if (aborted()) {
                            // A stop that raced the rename restores the interrupted state.
                            if (published)
                                await writeCommit(workspace, current, auth).catch(() => undefined);
                            return;
                        }
                        // A rejected write keeps the run interrupted and its keys claimed.
                        if (!published)
                            return;
                        // A cancelled run releases every accepted trigger identity, only after
                        // the cancellation actually committed.
                        forgetSettledTriggerKey(seen, settled);
                        settledOk = true;
                    }).catch(() => undefined);
                    if (settledOk)
                        adoptionAttempts.add(run.id);
                    else
                        incomplete = true;
                    continue;
                }
                const unitKey = reviewKeyOfContext(step, run.context);
                const reservation = unitKey === undefined ? undefined : `${definition.id}\u0000${unitKey}`;
                if (reservation !== undefined && adoptedUnits.has(reservation))
                    continue;
                const explicit = run.context.explicitReview === true && run.context.explicitReviewConsumed !== true;
                // A session-ended interruption and an automatic round with autostart off
                // start nothing; only the explicit round may adopt without autostart.
                if (!explicit && !reviewAutostartAllows(false, config.reviewAutostart))
                    continue;
                adoptionAttempts.add(run.id);
                // The adoption inherits the owner event's cancellation: a stop ends the
                // shared wait instead of parking it behind a slow predecessor.
                const release = await acquireAdmission(workspace, {
                    session: sessionId,
                    ...(signal === undefined ? {} : { signal }),
                });
                try {
                    if (signal?.aborted ?? false)
                        break;
                    const started = await startOrResumeReview({
                        workspace,
                        sessionId,
                        auth,
                        definition,
                        step,
                        context: run.context,
                        explicit,
                        requestedAt,
                        ...(signal === undefined ? {} : { signal }),
                        cancelled: () => signal?.aborted === true,
                        targetId: run.id,
                        adoption: true,
                        runs,
                        historyComplete: true,
                        create: () => {
                            throw new Error('a load-time adoption never creates a fresh run');
                        },
                    });
                    // Reserve the unit only after the locked decision confirmed a resumed
                    // run or a live winner: a rejected newer candidate must not suppress an
                    // eligible older run of the same unit.
                    if (started.kind === 'started' || started.kind === 'live') {
                        if (reservation !== undefined)
                            adoptedUnits.add(reservation);
                    }
                    if (started.kind !== 'started')
                        continue;
                    reviewStarting.set(started.run.id, started.run);
                    try {
                        const legacy = legacySignalState();
                        await advanceRun(workspace, started.run, definition, agent, auth, legacy.installed, legacy.enabled, turn, undefined, undefined, signal, () => signal?.aborted === true);
                    }
                    finally {
                        reviewStarting.delete(started.run.id);
                    }
                }
                catch (error) {
                    publishListenerError(workspace, error);
                }
                finally {
                    await release();
                }
            }
            // Mark the session scanned only after every candidate was considered: a
            // stop mid-scan or a failed settlement leaves the attempt for the next event.
            if (!aborted() && !incomplete)
                adoptionScannedSessions.add(scanKey);
        })();
        adoptionScans.set(scanKey, scan);
        void scan.then(() => {
            if (adoptionScans.get(scanKey) === scan)
                adoptionScans.delete(scanKey);
        }, () => {
            if (adoptionScans.get(scanKey) === scan)
                adoptionScans.delete(scanKey);
        });
        return scan;
    };
    /**
     * The read-time review-step liveness for the status surface: live while the
     * executor or this advance's admission holds it, waiting on the live review
     * of its own unit (including an equal-coverage predecessor at another digest)
     * or the live review covering it across shapes, and orphaned when a pending
     * step has no executor. Nothing is persisted.
     */
    const reviewLivenessOf = (workspace, run, definitions) => {
        const definition = definitions.find((entry) => entry.id === run.definition.id);
        const reviewSteps = definition?.steps.filter((entry) => entry.executor === 'review') ?? [];
        // The running phase owns the indicator; the first step may already be closed.
        const step = reviewSteps.find((entry) => {
            const stored = run.steps.find((row) => row.id === entry.id);
            return stored !== undefined && (stored.state === 'open' || stored.state === 'blocked');
        }) ?? reviewSteps[0];
        if (definition === undefined || step === undefined)
            return undefined;
        const stored = run.steps.find((entry) => entry.id === step.id);
        if (stored === undefined || (stored.state !== 'open' && stored.state !== 'blocked')) {
            return undefined;
        }
        const attempt = stored.attempts ?? 1;
        if (reviewLive(run))
            return { state: 'live', attempt };
        const change = typeof run.context.name === 'string' ? run.context.name : '';
        if (change !== '') {
            const recordId = typeof run.context.taskId === 'string' ? run.context.taskId : undefined;
            const sameUnit = reviewScheduler.liveUnit({
                workspace,
                rule: reviewIdentityOf(definition, step),
                change,
                ...(recordId === undefined ? {} : { taskId: recordId }),
                phase: reviewPhase(step.review?.scope ?? 'whole', step.review?.phase),
            });
            if (sameUnit !== undefined && sameUnit.id !== run.id) {
                return { state: 'waiting', waitingOn: sameUnit.id };
            }
            const covered = Array.isArray(run.context.taskIds)
                ? run.context.taskIds.filter((entry) => typeof entry === 'string')
                : recordId === undefined
                    ? []
                    : [recordId];
            const covering = reviewScheduler.liveCovering(workspace, change, covered);
            if (covering !== undefined && covering.id !== run.id) {
                return { state: 'waiting', waitingOn: covering.id };
            }
        }
        // A settled step's reason names its verdict; an orphan has no executor, so
        // the step's own reason is the readable cause of the pending obligation. A
        // resumed run keeps its interruption reason, so a persisted settlement must
        // outrank it: the run reason is only the fallback for a step without one.
        const reason = (stored.settlement !== undefined
            ? (stored.reason ?? run.reason ?? '')
            : (run.reason ?? stored.reason ?? '')).slice(0, 200);
        return { state: 'orphaned', ...(reason === '' ? {} : { reason }) };
    };
    /**
     * The review feed the API and the OpenSpec card poll: the pending runs the
     * host keeps in memory plus this advance's in-flight admission, projected by
     * the same #7 rule, and the retained settlements from the live tail and the
     * durable records. It starts nothing, persists nothing, and writes no store.
     */
    /**
     * Restore the outstanding integration rows a restart lost: the first feed read
     * for a session re-derives them from its persisted involvement and the active
     * changes, so the panel shows the obligation before any close. It starts nothing.
     */
    const seededWholeScope = new Set();
    /** Saved lane rows are reconciled against the current plan once per read session. */
    const reconciledRestored = new Set();
    const seedOutstandingReviews = async (workspace, sessions) => {
        if (sessions.length === 0)
            return;
        const definitions = definitionsByWorkspace.get(workspace) ?? [];
        const wholeScope = definitions.filter((definition) => {
            const step = definition.steps.find((entry) => entry.executor === 'review');
            return definition.settings.gate === 'review' && step?.review?.scope !== 'task';
        });
        if (wholeScope.length === 0)
            return;
        // The exact active names, so a case-only rename never recreates a row under
        // the retired spelling; a failed listing keeps recovery unmarked.
        const listed = await readdir(join(workspace, 'openspec', 'changes')).catch(() => undefined);
        const active = listed === undefined
            ? undefined
            : new Set(listed.filter((name) => CHANGE_NAME.test(name) && name !== 'archive'));
        const timeoutMs = reviewTimeoutMs();
        // Recovery only runs on a successful exact-name listing: a failed listing
        // must not recreate a retired spelling from a case-insensitive filesystem.
        if (listed === undefined)
            return;
        for (const session of sessions) {
            const key = `${workspace}\u0000${session}`;
            if (seededWholeScope.has(key))
                continue;
            let failed = false;
            try {
                for (const change of await readInvolvement(workspace, session)) {
                    if (!CHANGE_NAME.test(change))
                        continue;
                    if (active !== undefined && !active.has(change))
                        continue;
                    const plan = await readWorkspaceFile(workspace, `openspec/changes/${change}/tasks.md`, 4 * 1024 * 1024).catch(() => undefined);
                    const tasks = plan === undefined ? [] : numberedTasks(plan.text);
                    const complete = tasks.length > 0 && tasks.every((task) => task.checked);
                    // Lane obligations: every unresolved unit of the current plan, with
                    // the same row shape the close advertises (per task when the explicit
                    // section command cannot fit).
                    const units = await reviewUnits(workspace, change).catch(() => undefined);
                    // A failed evaluation is not an empty plan: keep this change for a
                    // later poll while the rest of the session's changes recover now.
                    if (units === undefined) {
                        failed = true;
                        continue;
                    }
                    const taskReviewTitle = definitions.find((entry) => entry.id === 'task-review')?.name ?? 'task-review';
                    for (const unit of units ?? []) {
                        if (unit.settled !== undefined)
                            continue;
                        const section = unit.section;
                        const sectionRun = section !== undefined && sectionCommandFits(change, unit);
                        const rows = [];
                        if (section !== undefined && sectionRun) {
                            rows.push({
                                unitKey: `section:${sectionRecordId(section.key)}`,
                                label: section.title,
                                covered: unit.covered.map((entry) => entry.id),
                                selector: `section: ${JSON.stringify(sectionSelector(section.key))}`,
                            });
                        }
                        else if (section !== undefined) {
                            for (const task of unit.missing) {
                                rows.push({
                                    unitKey: `task:${task.id}`,
                                    label: `${task.number} ${task.text}`,
                                    covered: [task.id],
                                    selector: `task: ${JSON.stringify(task.id)}`,
                                });
                            }
                        }
                        else {
                            const task = unit.missing[0];
                            if (task === undefined)
                                continue;
                            rows.push({
                                unitKey: `task:${task.id}`,
                                label: `${task.number} ${task.text}`,
                                covered: [task.id],
                                selector: `task: ${JSON.stringify(task.id)}`,
                            });
                        }
                        for (const row of rows) {
                            recordDueReview(workspace, {
                                session,
                                change,
                                definition: 'task-review',
                                unit: 'tasks',
                                unitKey: row.unitKey,
                                label: row.label,
                                covered: row.covered,
                                title: taskReviewTitle,
                                command: reviewStartCommand(change, 'task-review', row.selector),
                            }, false);
                        }
                    }
                    // Whole-scope obligations: no current PASS, and an integration phase
                    // additionally needs a complete task list.
                    for (const definition of wholeScope) {
                        const step = definition.steps.find((entry) => entry.executor === 'review');
                        if (step === undefined)
                            continue;
                        const integration = step.review?.phase === 'integration';
                        if (integration && !complete)
                            continue;
                        const settled = await settledWholeScopeOf(workspace, definition, step, change, timeoutMs).catch(() => undefined);
                        if (settled?.verdict === 'PASS')
                            continue;
                        const digest = await currentWholeScopeDigest(workspace, step, change, timeoutMs).catch(() => undefined);
                        const conflictAt = integration
                            ? await currentConflictAt(workspace, change).catch(() => undefined)
                            : undefined;
                        recordDueReview(workspace, {
                            session,
                            change,
                            definition: definition.id,
                            unit: integration ? 'integration' : 'spec',
                            title: definition.name,
                            ...(digest === undefined ? {} : { digest }),
                            ...(conflictAt === undefined ? {} : { conflictAt }),
                            command: reviewStartCommand(change, definition.id),
                        }, false);
                    }
                }
                // Recovery of this session is complete only after every read succeeded.
                if (!failed)
                    seededWholeScope.add(key);
            }
            catch {
                // A failed read leaves recovery unmarked so the next feed read retries.
            }
        }
    };
    /**
     * The live and settled review facts one workspace's feed and integration
     * readiness share: the same liveness projection and durable records.
     */
    const reviewFeedFacts = async (workspace, authenticatedRun = authenticatedRunLookup, options = {}) => {
        await loadDefinitions(workspace);
        const runs = new Map();
        for (const run of promptRunsByWorkspace.get(workspace) ?? [])
            runs.set(run.id, run);
        for (const [id, run] of reviewStarting) {
            if (sameWorkspace(run.workspaceKey, workspace))
                runs.set(id, run);
        }
        const definitions = definitionsByWorkspace.get(workspace) ?? [];
        const candidates = [];
        for (const run of runs.values()) {
            const liveness = reviewLivenessOf(workspace, run, definitions);
            if (liveness === undefined)
                continue;
            candidates.push({ run, liveness, starting: reviewStarting.has(run.id) });
        }
        const liveBase = reviewStatusLive(workspace, {
            candidatesFor: () => candidates,
            definitionsFor: () => definitions,
            previewFor: (runId) => reviewScheduler.previewFor(runId),
            digestFor: (runId) => reviewScheduler.digestFor(runId),
            scopeDigestFor: (runId) => reviewScheduler.scopeDigestFor(runId),
            conflictAtFor: (runId) => reviewScheduler.conflictAtFor(runId),
            now: journal.time(),
            ...(options.includeExpired === true ? { includeExpired: true } : {}),
        });
        const live = await enrichLiveReviewDiagnostics(workspace, liveBase, definitions, authenticatedRun);
        const durable = await durableReviewsFor(workspace, definitions);
        const merged = mergeSettledReviews(settledReviewsByWorkspace.get(workspace) ?? [], durable, MAX_RETAINED_REVIEWS);
        const settled = await enrichSettledReviewDiagnostics(workspace, merged, definitions, authenticatedRun);
        return { live, settled };
    };
    /** The one shared integration-readiness decision for the current live facts. */
    const integrationReadinessOf = async (workspace, change, branch) => {
        const handoff = await readLaneHandoff(workspace, change);
        if (!handoff.ok) {
            return {
                ready: false,
                state: 'unverifiable',
                detail: handoff.reason,
                remedy: 'repair the persisted lane handoff and retry',
            };
        }
        const { live, settled } = await reviewFeedFacts(workspace);
        // Only the newest settlement of one unit decides its current outcome: an
        // earlier FINDINGS is history once a later PASS covers the same unit.
        const newest = new Map();
        for (const entry of settled) {
            const key = `${entry.change}\u0000${entry.unit}\u0000${settledTaskUnitKey(entry)}`;
            const prior = newest.get(key);
            if (prior === undefined || Date.parse(entry.settledAt) > Date.parse(prior.settledAt)) {
                newest.set(key, entry);
            }
        }
        return evaluateIntegrationReadiness({
            workspace,
            change,
            ...(branch === undefined ? {} : { branch }),
            lanes: handoff.deliveries,
            live,
            settled: [...newest.values()],
            runGit: defaultGit,
        });
    };
    async function liveReviewsIn(workspace, sessions = [], authenticatedRun = authenticatedRunLookup, options = {}) {
        await loadDefinitions(workspace);
        // The persisted rows are the exact pre-restart obligations; only a workspace
        // without them falls back to reconstructing from persisted involvement.
        const restored = await ensureDueLoaded(workspace);
        if (!restored) {
            await seedOutstandingReviews(workspace, sessions);
        }
        else {
            // Restored rows still obey the exact active-name listing: a rename or
            // archive made while the host was stopped retires its command.
            const listed = await readdir(join(workspace, 'openspec', 'changes')).catch(() => undefined);
            if (listed !== undefined) {
                const active = new Set(listed.filter((name) => CHANGE_NAME.test(name) && name !== 'archive'));
                const rows = (dueReviewsByWorkspace.get(workspace) ?? []).filter((row) => active.has(row.change));
                dueReviewsByWorkspace.set(workspace, rows);
            }
            // Saved lane rows still belong to the current checked tasks: a task
            // unchecked while the host was stopped retires its row before the feed.
            for (const session of sessions) {
                const key = `${workspace}\u0000${session}`;
                if (reconciledRestored.has(key))
                    continue;
                let failed = false;
                const changes = await readInvolvementResult(workspace, session);
                if (changes === undefined)
                    continue;
                for (const change of changes) {
                    if (!CHANGE_NAME.test(change))
                        continue;
                    // Reconcile only obligations this session already observed: recovery
                    // never grants a session a row it had not seen before the restart.
                    const attributed = (dueReviewsByWorkspace.get(workspace) ?? []).some((row) => row.change === change && (row.sessions ?? [row.session]).includes(session));
                    if (!attributed)
                        continue;
                    const units = await reviewUnits(workspace, change).catch(() => undefined);
                    if (units === undefined) {
                        failed = true;
                        continue;
                    }
                    // Saved lane rows are reconciled from the successful evaluation; the
                    // bounded plan read below only decides integration eligibility.
                    const title = (definitionsByWorkspace.get(workspace) ?? []).find((entry) => entry.id === 'task-review')?.name ?? 'task-review';
                    dueReviewsByWorkspace.set(workspace, reconcileDueReviews(dueReviewsByWorkspace.get(workspace) ?? [], change, 'task-review', 'tasks', taskDueRowsOf(session, change, title, units), new Date(journal.time()).toISOString()));
                    // A completion-triggered integration row is due only while the plan is
                    // complete: an offline reopen retires it before the first feed, while a
                    // failed plan read preserves the saved rows for a later retry.
                    const plan = await readWorkspaceFile(workspace, `openspec/changes/${change}/tasks.md`, 4 * 1024 * 1024).catch(() => undefined);
                    if (plan === undefined) {
                        failed = true;
                        continue;
                    }
                    const planTasks = numberedTasks(plan.text);
                    const complete = planTasks.length > 0 && planTasks.every((task) => task.checked);
                    if (!complete) {
                        const all = definitionsByWorkspace.get(workspace) ?? [];
                        dueReviewsByWorkspace.set(workspace, (dueReviewsByWorkspace.get(workspace) ?? []).filter((row) => {
                            if (row.change !== change)
                                return true;
                            const definition = all.find((entry) => entry.id === row.definition);
                            const step = definition?.steps.find((entry) => entry.executor === 'review');
                            return !(definition?.trigger.kind === 'turn.stopping' &&
                                step?.review?.phase === 'integration');
                        }));
                    }
                }
                if (!failed)
                    reconciledRestored.add(key);
            }
        }
        const { live, settled } = await reviewFeedFacts(workspace, authenticatedRun, options);
        // Only the due rows no run or verdict already covers: an explicit start
        // turns its unit into a live row instead of keeping both. The read stays
        // pure; the obligation ends when its settlement is recorded.
        const due = uncoveredDueReviews(dueReviewsByWorkspace.get(workspace) ?? [], live, settled);
        return { live, settled, ...(due.length === 0 ? {} : { due }) };
    }
    const advanceRun = async (workspace, run, definition, agent, auth, installedLegacy, enabledLegacy, turn, capturedGeneration, capturedSessionGeneration, stop, cancelled) => {
        // A user stop wins over this advance: an abort that lands during any await
        // below keeps the run as it is and dispatches/persists nothing.
        const aborted = () => stop?.aborted === true || cancelled?.() === true;
        if (aborted())
            return run;
        if (capturedGeneration !== undefined && capturedGeneration !== runGeneration(run.id)) {
            // The snapshot was read before a resume replaced its lifecycle; never
            // dispatch or persist from it.
            return (await readAuthenticatedRun(workspace, run.id, auth)) ?? run;
        }
        const generation = capturedGeneration ?? runGeneration(run.id);
        const sessionGenerationAtStart = capturedSessionGeneration ?? sessionGeneration(String(agent.session.id));
        if (sessionGenerationAtStart !== sessionGeneration(String(agent.session.id))) {
            // The session ended or was recreated while this snapshot waited.
            return (await readAuthenticatedRun(workspace, run.id, auth)) ?? run;
        }
        const writeMetrics = turnMetrics.get(String(agent.session.id));
        // Only a fully applicable deferred observation advances; a run whose
        // trigger is no longer applicable becomes terminal and pruneable.
        if (definition.trigger.applicability === 'checkpoint-required') {
            const metrics = turnMetrics.get(String(agent.session.id));
            const current = metrics !== undefined && metrics.turn === turn ? metrics : undefined;
            const applicable = checkpointRequired({
                toolCalls: current?.toolCalls ?? 0,
                ...(current?.lastTool === undefined ? {} : { lastTool: current.lastTool }),
                ...(current?.lastAskOutcome === undefined
                    ? {}
                    : { lastAskOutcome: current.lastAskOutcome }),
                written: current?.written ?? 0,
                workers: current?.workers ?? 0,
                minToolCalls: checkpointApplicability.minToolCalls,
                requireWrite: checkpointApplicability.requireWrite,
            });
            if (!applicable) {
                return await persistRun(workspace, completeNotApplicable(run, journal.time()), auth, generation, sessionGenerationAtStart, run.updatedAt, aborted);
            }
        }
        if (definition.trigger.applicability === 'code-write') {
            // The verify definition observes only a turn that wrote code; a
            // documentation-only or inspection turn completes the run as inapplicable.
            const calls = (sessionToolCalls.get(String(agent.session.id)) ?? []).filter((call) => call.turn === undefined || call.turn === turn);
            const writeAt = lastCodeWriteAt(calls, workspace) ??
                (writeMetrics?.turn === turn ? writeMetrics.lastWriteAt : undefined);
            if (writeAt === undefined) {
                return await persistRun(workspace, completeNotApplicable(run, journal.time()), auth, generation, sessionGenerationAtStart, run.updatedAt, aborted);
            }
        }
        const pending = run.steps.find((step) => step.state === 'open' || step.state === 'blocked');
        const sessionId = String(agent.session.id);
        // The host dispatch records into these live arrays, and the verifier must
        // read the same arrays it was handed.
        const toolCalls = sessionToolCalls.get(sessionId) ?? [];
        const shellResults = sessionShellResults.get(sessionId) ?? [];
        sessionToolCalls.set(sessionId, toolCalls);
        sessionShellResults.set(sessionId, shellResults);
        const runner = liveToolRunner(agent);
        const subagentRunner = hostSubagentRunner(agent);
        const questions = questionsFor(agent);
        const result = await advanceIntake({
            run,
            definition,
            values: run.context,
            evidenceContext: {
                workspace,
                runId: run.id,
                values: run.context,
                toolCalls,
                shellResults,
                checkCommands: verifySettings.commands,
                runGit: defaultGit,
                ...(lastCodeWriteAt(toolCalls, workspace) === undefined &&
                    writeMetrics?.lastWriteAt === undefined
                    ? {}
                    : { lastWriteAt: lastCodeWriteAt(toolCalls, workspace) ?? writeMetrics?.lastWriteAt }),
                ...(writeMetrics?.lastWritePath === undefined
                    ? {}
                    : { lastWritePath: writeMetrics.lastWritePath }),
                ...(writeMetrics?.lastCheckAt === undefined
                    ? {}
                    : { lastCheckAt: writeMetrics.lastCheckAt }),
                ...(pending?.requestedAt === undefined ? {} : { stepStartedAt: pending.requestedAt }),
            },
            owned: ownedCalls,
            ...(stop === undefined ? {} : { signal: stop }),
            ...(runner === undefined ? {} : { toolRunner: runner }),
            ...(subagentRunner === undefined ? {} : { subagentRunner }),
            ...(questions === undefined ? {} : { questions }),
            reviewStep: async ({ run: reviewRun, definition: reviewDefinition, step, context }) => {
                const spec = step.review;
                if (spec === undefined)
                    return undefined;
                // A review whose evidence declares the worktree digest binds its verdict
                // to the current worktree as well as the change artifacts.
                const bindsWorktree = step.evidence?.kind === 'record' && step.evidence.digest === 'current-worktree';
                const resolved = resolveReviewer(reviewers, spec.target);
                const reviewRunner = hostSubagentRunner(agent, reviewDisplayDelivery);
                const change = reviewRun.context.name;
                if (typeof change !== 'string' || !CHANGE_NAME.test(change))
                    return undefined;
                // A live fallback runs in the session's worktree, which may sit below
                // the OpenSpec workspace root; the activation and thread map both use it.
                const liveAttemptCwd = sessionCwd(services, agent.session);
                // A review started on a later turn keeps its identity in the run context.
                const initialSpecDigest = await workerSpecDigest(workspace, change);
                if (aborted())
                    return undefined;
                if (initialSpecDigest === undefined) {
                    return settleStep(reviewRun, step.id, 'failed', {
                        at: journal.time(),
                        reason: `the change artifacts for "${change}" are unreadable; fix openspec/changes/${change}/ and re-run`,
                    });
                }
                let specDigest = initialSpecDigest;
                const changeDir = join(workspace, 'openspec', 'changes', change);
                const section = sectionRunOf(reviewRun.context);
                const taskId = reviewRun.context.taskId;
                const task = section === undefined &&
                    spec.scope === 'task' &&
                    typeof taskId === 'string' &&
                    TASK_ID_PATTERN.test(taskId)
                    ? taskOf(workspace, change, taskId)
                    : undefined;
                const recordId = section?.recordId ?? task?.id;
                const storedStep = reviewRun.steps.find((entry) => entry.id === step.id);
                const recordedRoundDigest = storedStep?.evidence?.kind === 'record' ? storedStep.evidence.digest : undefined;
                const unitKeyOf = (resolved) => reviewUnitKey({
                    change,
                    scope: spec.scope,
                    ...(spec.phase === undefined ? {} : { phase: spec.phase }),
                    ...(task === undefined ? {} : { task: { id: task.id } }),
                    ...(resolved === undefined && section === undefined
                        ? {}
                        : { section: resolved ?? section }),
                });
                // A section run cannot write an ERROR record without its resolved
                // coverage, so resolve it before any failure can publish one.
                let sectionValue;
                // The resume hint is only the admission window's liveness. Any settling
                // exit before the scheduler handoff must forget it, or the next start
                // treats the blocked run as a live review and activates no reviewer.
                const forgetResumedUnit = () => {
                    const marker = `${workspace}\u0000${reviewRun.definition.id}\u0000${unitKeyOf(sectionValue)}`;
                    if (resumedReviewUnits.get(marker) === reviewRun.id)
                        resumedReviewUnits.delete(marker);
                };
                if (section !== undefined) {
                    let livePlan;
                    try {
                        livePlan = await readTasksPlan(workspace, change);
                        sectionValue = resolveSectionReview(livePlan, section, change, false);
                    }
                    catch (error) {
                        if (aborted())
                            return undefined;
                        // An older section run whose submitted checked set is a strict subset
                        // of the live plan retires once a newer round covers the expanded set.
                        // Check that before strict coverage resolution rejects the old set.
                        if (livePlan !== undefined) {
                            const planSection = taskSections(livePlan).find((entry) => entry.key === section.key);
                            const planCovered = (planSection?.covered ?? []).map((entry) => entry.id);
                            const submitted = section.taskIds;
                            if (planCovered.length > submitted.length &&
                                submitted.every((id) => planCovered.includes(id))) {
                                const widened = await readSettledReviewRound({
                                    workspace,
                                    definition: reviewDefinition,
                                    step,
                                    change,
                                    ...(recordId === undefined ? {} : { recordId }),
                                    settlingRunId: reviewRun.id,
                                    ...(recordedRoundDigest === undefined
                                        ? {}
                                        : { roundDigest: recordedRoundDigest }),
                                });
                                if (widened !== undefined &&
                                    widened.covered.length > submitted.length &&
                                    submitted.every((id) => widened.covered.includes(id))) {
                                    const reason = 'the section coverage expanded; the newer round covers this run’s checked tasks and carries the verdict';
                                    forgetResumedUnit();
                                    return setRunStatus(settleStep(reviewRun, step.id, 'cancelled', { at: journal.time(), reason }), 'cancelled', journal.time(), reason);
                                }
                            }
                        }
                        return settleStep(reviewRun, step.id, 'failed', {
                            at: journal.time(),
                            reason: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
                const unitKey = unitKeyOf(sectionValue);
                // A stored verdict settles this unit before any reviewer starts. A
                // whole-scope round is due only at its live prepared digest; a task or
                // section round is historical and is matched by the record at the unit's
                // path and the covered checked-task set. See `readSettledReviewRound`.
                const wholeDigests = async () => {
                    const snapshotTree = bindsWorktree
                        ? await reviewInputTree(workspace, { dir: changeDir }, defaultGit, AbortSignal.timeout(reviewTimeoutMs())).catch(() => undefined)
                        : undefined;
                    return [
                        reviewDigest({
                            scope: 'whole',
                            specDigest,
                            ...(snapshotTree === undefined ? {} : { tree: snapshotTree }),
                        }),
                    ];
                };
                // A scoped worktree record is current at its own `scopeDigest` even when
                // an unrelated file moved the full tree.
                const wholeScopeDigests = async () => {
                    if (!bindsWorktree)
                        return [];
                    const digest = await currentWholeScopeDigest(workspace, step, change, reviewTimeoutMs());
                    return digest === undefined ? [] : [digest];
                };
                const storedRound = await readSettledReviewRound({
                    workspace,
                    definition: reviewDefinition,
                    step,
                    change,
                    ...(recordId === undefined ? {} : { recordId }),
                    ...(spec.scope === 'task'
                        ? {
                            settlingRunId: reviewRun.id,
                            ...(recordedRoundDigest === undefined ? {} : { roundDigest: recordedRoundDigest }),
                        }
                        : {
                            digests: wholeDigests,
                            scopeDigests: wholeScopeDigests,
                            ...(spec.phase === 'integration'
                                ? await currentConflictAt(workspace, change).then((conflictAt) => conflictAt === undefined ? {} : { conflictAt })
                                : {}),
                        }),
                    ...(sectionValue === undefined
                        ? {}
                        : { covered: sectionValue.covered.map((entry) => entry.id) }),
                });
                if (storedRound !== undefined) {
                    // An explicit start bypasses the settlement only until its own round
                    // publishes a verdict; once its step carries a record at the unit
                    // path, the normal settlement applies to every later advance — even
                    // when another round later replaced the shared record. The consumed
                    // marker leaves the covered-approval validation active.
                    const stored = reviewRun.steps.find((entry) => entry.id === step.id);
                    const published = stored?.evidence?.kind === 'record' && stored.evidence.path === storedRound.recordPath;
                    const explicitPending = reviewRun.context.explicitReview === true &&
                        reviewRun.context.explicitReviewConsumed !== true;
                    if (!explicitPending || published) {
                        const settledRun = await settleStoredReviewRound({
                            run: reviewRun,
                            definition: reviewDefinition,
                            step,
                            context,
                            settled: storedRound,
                            now: journal.time(),
                        });
                        forgetResumedUnit();
                        return consumeReviewRequest(settledRun);
                    }
                }
                else if (sectionValue !== undefined) {
                    // An older section run retires when a newer round covers its checked
                    // tasks plus an expanded set and the live plan itself grew beyond the
                    // run's submitted coverage. A fresh run — expanded or shrunk — always
                    // matches the current plan and still dispatches its review. This does
                    // not depend on the step evidence, which the intake clears when it
                    // reopens a done review for a changed shared record.
                    const widenedRound = await readSettledReviewRound({
                        workspace,
                        definition: reviewDefinition,
                        step,
                        change,
                        ...(recordId === undefined ? {} : { recordId }),
                        settlingRunId: reviewRun.id,
                        ...(recordedRoundDigest === undefined ? {} : { roundDigest: recordedRoundDigest }),
                    });
                    const planSection = taskSections(await readTasksPlan(workspace, change)).find((entry) => entry.key === section?.key);
                    const planCovered = (planSection?.covered ?? []).map((entry) => entry.id);
                    const obsolete = widenedRound !== undefined &&
                        widenedRound.covered.length > sectionValue.covered.length &&
                        sectionValue.covered.every((task) => widenedRound.covered.includes(task.id)) &&
                        planCovered.length > sectionValue.covered.length &&
                        sectionValue.covered.every((task) => planCovered.includes(task.id));
                    if (obsolete) {
                        const reason = 'the section coverage expanded; the newer round covers this run’s checked tasks and carries the verdict';
                        forgetResumedUnit();
                        return setRunStatus(settleStep(reviewRun, step.id, 'cancelled', { at: journal.time(), reason }), 'cancelled', journal.time(), reason);
                    }
                }
                const failurePrepared = async () => {
                    const liveTree = spec.scope === 'task' || bindsWorktree
                        ? await workerWorktreeDigest(workspace).catch(() => undefined)
                        : undefined;
                    return {
                        specDigest,
                        artifactDigest: specDigest,
                        ...(liveTree === undefined ? {} : { tree: liveTree }),
                        ...(sectionValue === undefined ? {} : { section: sectionValue }),
                    };
                };
                // The stored verdict above was reconciled first. Automatic advances must
                // not go on to reviewer work when the shipped setup starts reviews only
                // from an explicit call; an unconsumed explicit start's own run may.
                const explicitReview = reviewRun.context.explicitReview === true &&
                    reviewRun.context.explicitReviewConsumed !== true;
                if (!reviewAutostartAllows(explicitReview, config.reviewAutostart))
                    return undefined;
                if (spec.scope !== 'task' && spec.phase === 'integration') {
                    // Every integration attempt, with or without a conflict, must pass
                    // the shared current readiness before any reviewer is admitted.
                    if (reviewDefinition.id === 'integration-review') {
                        const readiness = await integrationReadinessOf(workspace, change);
                        if (!readiness.ready) {
                            forgetResumedUnit();
                            return settleStep(reviewRun, step.id, 'failed', {
                                at: journal.time(),
                                reason: `integration review for "${change}" is not ready: ${readiness.detail}; ${readiness.remedy}`,
                            });
                        }
                    }
                    const currentConflict = await currentConflictAt(workspace, change).catch(() => undefined);
                    const recordedConflict = reviewConflictOfRun(reviewRun);
                    if (recordedConflict?.baseHead !== currentConflict?.baseHead ||
                        recordedConflict?.branchHead !== currentConflict?.branchHead) {
                        forgetResumedUnit();
                        return settleStep(reviewRun, step.id, 'failed', {
                            at: journal.time(),
                            reason: `integration review run ${reviewRun.id} covers another conflict resolution; start a fresh integration review`,
                        });
                    }
                }
                if (!resolved.ok) {
                    // A missing reviewer target is a review failure too: it writes an
                    // ERROR record with the target diagnostic instead of failing silently.
                    if (aborted())
                        return undefined;
                    const prepared = await failurePrepared();
                    if (aborted())
                        return undefined;
                    const failure = await recordReviewFailure({
                        run: reviewRun,
                        definition: reviewDefinition,
                        step,
                        reviewer: { id: spec.target, provider: 'unconfigured' },
                        context,
                        change,
                        ...(task === undefined ? {} : { task }),
                        prepared,
                        session: sessionId,
                        error: resolved.error,
                        failureClass: 'config',
                        now: journal.time(),
                        cancelled: aborted,
                    });
                    retainTerminalReview(workspace, failure, step.id);
                    // The stop can land during the record write: abandon the advance and
                    // leave the run open; the record stays as evidence.
                    if (aborted())
                        return undefined;
                    forgetResumedUnit();
                    return failure.run;
                }
                if (reviewRunner === undefined) {
                    // The unavailable service is a review failure, not a silent wait: it
                    // writes an ERROR record and settles the step from that evidence.
                    if (aborted())
                        return undefined;
                    const prepared = await failurePrepared();
                    if (aborted())
                        return undefined;
                    const failure = await recordReviewFailure({
                        run: reviewRun,
                        definition: reviewDefinition,
                        step,
                        reviewer: resolved.reviewer,
                        context,
                        change,
                        ...(task === undefined ? {} : { task }),
                        prepared,
                        session: sessionId,
                        error: `review target "${resolved.reviewer.id}" (provider "${resolved.reviewer.provider}") cannot start: the host subagent service is unavailable; register a subagent provider or restart the host with the subagent service, then re-run the review`,
                        failureClass: 'provider-not-started',
                        now: journal.time(),
                        cancelled: aborted,
                    });
                    retainTerminalReview(workspace, failure, step.id);
                    // The stop can land during the record write: abandon the advance and
                    // leave the run open; the record stays as evidence.
                    if (aborted())
                        return undefined;
                    forgetResumedUnit();
                    return failure.run;
                }
                // The admission identity is the single task id or the section record id;
                // the digest keeps two section contents apart.
                let startEpoch = mutationEpochs.get(workspace) ?? 0;
                const reviewRule = reviewIdentityOf(reviewDefinition, step);
                // The pre-snapshot admission identity names the reviewed worktree
                // content, so two different snapshots are not conflated beforehand.
                const admissionTree = spec.scope === 'task' || bindsWorktree
                    ? await workerWorktreeDigest(workspace).catch(() => undefined)
                    : undefined;
                const taskDigest = admissionTree === undefined
                    ? reviewDigest({ scope: spec.scope, specDigest })
                    : reviewDigest({ scope: spec.scope, specDigest, tree: admissionTree });
                const liveDigest = sectionValue === undefined
                    ? taskDigest
                    : admissionTree === undefined
                        ? sectionReviewDigest(sectionValue, specDigest)
                        : sectionReviewDigest(sectionValue, specDigest, admissionTree);
                const cleanupIds = sectionValue === undefined
                    ? task === undefined
                        ? []
                        : [task.id]
                    : sectionValue.covered.map((entry) => entry.id);
                // A fresh round supersedes any interrupted predecessor of its unit; a
                // resumed run must never cancel another interrupted run. The cleanup
                // runs with the queue enabled or disabled and carries this advance's
                // cancellation guard, so a stop during its lock wait writes nothing.
                const cleanupPredecessors = async (taskIds) => {
                    if (resumedRunIds.has(reviewRun.id))
                        return;
                    await supersedeInterruptedReviews({
                        definitions: definitionsByWorkspace.get(workspace) ?? [],
                        listRuns: () => listAuthenticatedRuns(workspace, auth),
                        readRun: (runId) => readAuthenticatedRun(workspace, runId, auth),
                        withRunLock: (runId, action) => withRunLock(workspace, runId, action),
                        writeRun: async (run, prior) => {
                            const published = await writeCommit(workspace, run, auth, aborted).catch(() => false);
                            if (!published)
                                return;
                            if (aborted()) {
                                // A stop that raced the rename restores the interrupted state.
                                await writeCommit(workspace, prior, auth).catch(() => undefined);
                                return;
                            }
                            // The cancelled predecessor leaves its session immediately:
                            // its accepted identities must not keep suppressing a replay.
                            const accepted = new Set(run.triggerKeys ?? []);
                            if (run.dedupeKey !== undefined)
                                accepted.add(run.dedupeKey);
                            const sessionMap = seen.get(run.session);
                            if (sessionMap !== undefined) {
                                for (const key of accepted)
                                    sessionMap.delete(key);
                            }
                        },
                        now: () => journal.time(),
                    }, {
                        change,
                        scope: spec.scope,
                        rule: reviewRule,
                        store: reviewStoreOf(reviewDefinition, step),
                        definitionId: reviewDefinition.id,
                        definitionVersion: reviewDefinition.version,
                        unitKey,
                        taskIds,
                        freshRunId: reviewRun.id,
                        cancelled: aborted,
                    });
                };
                if (reviewQueue.enabled) {
                    // The same workflow run must keep its one admission once the scheduler
                    // holds it, even when live inputs changed; the in-flight admission
                    // window is this advance's own and is guarded by the unit reservation.
                    if (reviewScheduler.liveRunById(reviewRun.id) !== undefined)
                        return undefined;
                    // A live review of the same unit at another digest is a predecessor
                    // still reading the stable unit path: prepare nothing over its
                    // checkout, and let the next close start this round after it settles.
                    const sameUnit = reviewScheduler?.liveUnit({
                        workspace,
                        rule: reviewRule,
                        change,
                        ...(recordId === undefined ? {} : { taskId: recordId }),
                        phase: reviewPhase(spec.scope, spec.phase),
                    });
                    if (sameUnit !== undefined && sameUnit.id !== reviewRun.id)
                        return undefined;
                    const live = reviewScheduler?.liveRun({
                        workspace,
                        rule: reviewRule,
                        change,
                        ...(recordId === undefined ? {} : { taskId: recordId }),
                        phase: reviewPhase(spec.scope, spec.phase),
                        digest: liveDigest,
                        reviewer: resolved.reviewer.id,
                    });
                    if (live !== undefined) {
                        // Another workflow's live review already covers this shared
                        // identity: keep this run and leave the step pending until the
                        // shared record satisfies it. Adopting that run would replace this
                        // run's steps with the foreign definition's.
                        return undefined;
                    }
                    // A pending section run and a per-task run that it covers share no
                    // record id, so the identity check above cannot see them overlap; a
                    // pending review of any covered task keeps this unit waiting too.
                    const coveredIds = sectionValue === undefined
                        ? task === undefined
                            ? []
                            : [task.id]
                        : sectionValue.covered.map((entry) => entry.id);
                    const covering = reviewScheduler?.liveCovering(workspace, change, coveredIds);
                    if (covering !== undefined && covering.id !== reviewRun.id)
                        return undefined;
                    await cleanupPredecessors(coveredIds);
                }
                else {
                    await cleanupPredecessors(cleanupIds);
                }
                // Reserve the unit before preparing it: the scheduler's live-unit check
                // cannot cover the interval until admission, and two concurrent starts
                // under different rules must not both rebuild the same checkout.
                const reservation = `${workspace}\u0000${unitKey}`;
                const holder = preparedUnits.get(reservation);
                if (holder !== undefined && holder !== reviewRun.id)
                    return undefined;
                preparedUnits.set(reservation, reviewRun.id);
                // The admission window starts before the asynchronous preparation: a
                // concurrent start, trigger, or close must see this run as live for the
                // whole prepare-then-enqueue span, not only once a snapshot exists.
                reviewStarting.set(reviewRun.id, reviewRun);
                // The admission now carries the run's liveness; the resume hint is spent.
                resumedReviewUnits.delete(`${workspace}\u0000${reviewRun.definition.id}\u0000${unitKey}`);
                progressRunMutation(reviewRun.id, 'preparing-inputs');
                try {
                    // Capture the complete reviewed input set before preparing it: a stat
                    // signature survives an edit-read-restore that a content digest hides.
                    let captured;
                    try {
                        captured = await workerReviewSignature(workspace, 'reviewed', changeDir);
                    }
                    catch (error) {
                        if (aborted())
                            return undefined;
                        return settleStep(reviewRun, step.id, 'failed', {
                            at: journal.time(),
                            reason: `the reviewed inputs could not be read (${error instanceof Error ? error.message : String(error)}); fix the workspace and re-run the review`,
                        });
                    }
                    if (aborted())
                        return undefined;
                    let capturedHash = signatureHash(captured);
                    const guardFor = (signature, tree) => async () => {
                        if ((mutationEpochs.get(workspace) ?? 0) !== startEpoch) {
                            return 'a watched change-tree mutation was observed during the run';
                        }
                        let current;
                        try {
                            current = await workerReviewSignature(workspace, 'reviewed', changeDir);
                        }
                        catch (error) {
                            return `the reviewed inputs could not be re-read (${error instanceof Error ? error.message : String(error)})`;
                        }
                        const changed = changedInputPaths(signature, current);
                        if (changed.length > 0) {
                            const sample = changed.slice(0, 5).join(', ');
                            return `${String(changed.length)} changed: ${sample}${changed.length > 5 ? ', …' : ''}`;
                        }
                        if ((await workerSpecDigest(workspace, change)) !== specDigest) {
                            return 'the change digest changed';
                        }
                        // The captured reviewed-input signature already excludes approvals
                        // and catches edit-read-restore; a worktree digest would flag them.
                        void tree;
                        return undefined;
                    };
                    // A transient durable-map fault leaves the settlement baseline
                    // unprovable: the live fallback still runs with an unknown baseline
                    // and skips its durable merge instead of recording a false zero.
                    const reviewThreadBaseline = async () => readReviewThreadSequenceStrict(workspace, unitKey);
                    const reviewThreadBaselineOption = async () => {
                        const sequence = await reviewThreadBaseline();
                        return sequence === undefined ? {} : { threadSequence: sequence };
                    };
                    // The decisive fallback stage of this preparation attempt: reset when
                    // a preparation starts and set only by a snapshot that could not be built.
                    let fallbackCategory;
                    const prepareInputsDirect = async (signature) => {
                        fallbackCategory = undefined;
                        let integrationEvidence = {};
                        if (bindsWorktree && spec.phase === 'integration') {
                            const unmerged = await unmergedPaths(workspace, defaultGit, AbortSignal.timeout(reviewTimeoutMs()));
                            if (unmerged === undefined) {
                                throw new InputMutationError('the Git index state of the change worktree cannot be read; repair the repository and retry');
                            }
                            if (unmerged.length > 0) {
                                throw new InputMutationError(`the Git index has unresolved entries (${unmerged.slice(0, 5).join(', ')}); complete or abort the merge before the integration review`);
                            }
                            const merge = await readMergeState(workspace, change);
                            if (!merge.ok) {
                                throw new InputMutationError(`the merge state cannot be read: ${merge.reason}`);
                            }
                            const reviewedHead = await resolveCommit(workspace, 'HEAD', defaultGit, AbortSignal.timeout(reviewTimeoutMs()));
                            if (reviewedHead === undefined) {
                                throw new InputMutationError('the change branch head cannot be read');
                            }
                            const state = merge.state;
                            const conflict = state?.state === 'review-required' ? state.conflictAt : undefined;
                            integrationEvidence = {
                                reviewedHead,
                                ...(state?.baseRef === undefined ? {} : { baseRef: state.baseRef }),
                                ...(state?.baseHead === undefined ? {} : { baseHead: state.baseHead }),
                                ...(conflict === undefined
                                    ? {}
                                    : { resolutionRevision: { head: reviewedHead, conflictAt: conflict } }),
                            };
                        }
                        // The change's plan headings declare the code paths the change owns;
                        // the scoped digest binds only those, so an unrelated commit does not
                        // make a settled unit due again. A plan with no owned paths keeps the
                        // full-tree digest fallback.
                        const scopePlan = await readTasksPlan(workspace, change).catch(() => undefined);
                        const scopeDigestOf = async (input) => {
                            const owned = scopePlan === undefined ? [] : reviewOwnedPaths(scopePlan, input.unit);
                            if (owned.length === 0)
                                return undefined;
                            const scopeTree = await scopedReviewTree(input.reviewCwd, input.frozenChangeDir, owned, defaultGit, AbortSignal.timeout(reviewTimeoutMs())).catch(() => undefined);
                            if (scopeTree === undefined)
                                return undefined;
                            return preparedReviewDigest({
                                specDigest: input.specDigest,
                                tree: scopeTree,
                                artifactDigest: input.specDigest,
                                ...(input.section === undefined ? {} : { section: input.section }),
                            }, step);
                        };
                        const taskScope = spec.scope === 'task' &&
                            (section !== undefined ||
                                (typeof taskId === 'string' && TASK_ID_PATTERN.test(taskId)));
                        if (!taskScope) {
                            const liveTree = bindsWorktree
                                ? await workerWorktreeDigest(workspace).catch(() => undefined)
                                : undefined;
                            const liveDigest = reviewDigest({
                                scope: spec.scope,
                                specDigest,
                                ...(liveTree === undefined ? {} : { tree: liveTree }),
                            });
                            const snapshot = await createReviewSnapshot(workspace, { dir: changeDir }, unitKey, defaultGit, AbortSignal.timeout(reviewTimeoutMs()), undefined, (category) => {
                                fallbackCategory = category;
                            }, reviewRun.id);
                            if (snapshot !== undefined) {
                                // The record binds the frozen content tree, so a write between the
                                // live hash and the snapshot cannot leave a PASS for code the
                                // reviewer never read.
                                const tree = bindsWorktree ? snapshot.tree : undefined;
                                const scopeDigest = bindsWorktree
                                    ? await scopeDigestOf({
                                        specDigest: snapshot.specDigest,
                                        reviewCwd: snapshot.worktree,
                                        frozenChangeDir: snapshot.changeDir,
                                        unit: {},
                                    })
                                    : undefined;
                                return {
                                    prepared: {
                                        specDigest: snapshot.specDigest,
                                        ...(tree === undefined ? {} : { tree }),
                                        reviewCwd: snapshot.worktree,
                                        threadSequence: snapshot.threadSequence,
                                        ...(scopeDigest === undefined ? {} : { scopeDigest }),
                                        ...integrationEvidence,
                                    },
                                    digest: reviewDigest({
                                        scope: spec.scope,
                                        specDigest: snapshot.specDigest,
                                        ...(tree === undefined ? {} : { tree }),
                                    }),
                                    liveDigest,
                                };
                            }
                            if (bindsWorktree && spec.phase === 'integration') {
                                // The index may have become conflicted while the snapshot was
                                // prepared: recheck before admitting a live integration round.
                                const refusal = await integrationLiveFallbackRefusal({
                                    workspace,
                                    ...(fallbackCategory === undefined ? {} : { fallbackCategory }),
                                    runGit: defaultGit,
                                    signal: AbortSignal.timeout(reviewTimeoutMs()),
                                });
                                if (refusal !== undefined)
                                    throw new InputMutationError(refusal);
                            }
                            // A snapshot that cannot be built falls back to the live inputs.
                            // A spec review only guards the plan artifacts; the worktree is not
                            // its reviewed scope. The integration fallback guards the union and
                            // binds the current content tree, which the evidence check recomputes.
                            const specCaptured = bindsWorktree
                                ? undefined
                                : await workerReviewSignature(workspace, 'spec', changeDir).catch(() => undefined);
                            const liveGuard = bindsWorktree
                                ? guardFor(signature, liveTree)
                                : async () => {
                                    if (specCaptured === undefined)
                                        return 'the change artifacts could not be read';
                                    const next = await workerReviewSignature(workspace, 'spec', changeDir).catch(() => undefined);
                                    if (next === undefined)
                                        return 'the change artifacts could not be re-read';
                                    const changed = changedInputPaths(specCaptured, next);
                                    if (changed.length === 0)
                                        return undefined;
                                    return `${String(changed.length)} change artifact(s) changed: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}`;
                                };
                            const fallbackTree = bindsWorktree
                                ? await reviewInputTree(workspace, { dir: changeDir }, defaultGit, AbortSignal.timeout(reviewTimeoutMs())).catch(() => undefined)
                                : undefined;
                            const scopeDigest = bindsWorktree
                                ? await scopeDigestOf({
                                    specDigest,
                                    reviewCwd: workspace,
                                    frozenChangeDir: changeDir,
                                    unit: {},
                                })
                                : undefined;
                            return {
                                prepared: {
                                    specDigest,
                                    ...(fallbackTree === undefined ? {} : { tree: fallbackTree }),
                                    liveGuard,
                                    liveCwd: liveAttemptCwd,
                                    ...(await reviewThreadBaselineOption()),
                                    ...(scopeDigest === undefined ? {} : { scopeDigest }),
                                    ...integrationEvidence,
                                },
                                digest: reviewDigest({
                                    scope: spec.scope,
                                    specDigest,
                                    ...(fallbackTree === undefined ? {} : { tree: fallbackTree }),
                                }),
                                liveDigest,
                            };
                        }
                        // The snapshot freezes the reviewed tree; when it cannot be built,
                        // the live worktree is reviewed under the mutation guard.
                        const snapshot = await createReviewSnapshot(workspace, { dir: changeDir }, unitKey, defaultGit, AbortSignal.timeout(reviewTimeoutMs()), undefined, (category) => {
                            fallbackCategory = category;
                        }, reviewRun.id);
                        const liveTree = await workerWorktreeDigest(workspace).catch(() => undefined);
                        // Re-resolve the section from the live plan: the submitted covered set
                        // never widens, and a changed checkbox needs a fresh review.
                        const liveSection = section === undefined
                            ? undefined
                            : resolveSectionReview(await readTasksPlan(workspace, change), section, change, false);
                        if (snapshot !== undefined) {
                            if (section !== undefined && liveSection !== undefined) {
                                // The frozen checkout is authoritative: the submitted coverage
                                // must still be checked in its copied tasks.md.
                                let frozenPlan;
                                try {
                                    frozenPlan = readFileSync(join(snapshot.worktree, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
                                }
                                catch {
                                    frozenPlan = undefined;
                                }
                                if (frozenPlan === undefined) {
                                    throw new InputMutationError(`the frozen tasks.md for change "${change}" is unreadable; re-run the review`);
                                }
                                const frozen = resolveSectionReview(frozenPlan, section, change, true);
                                const scopeDigest = await scopeDigestOf({
                                    specDigest: snapshot.specDigest,
                                    reviewCwd: snapshot.worktree,
                                    frozenChangeDir: snapshot.changeDir,
                                    section: frozen,
                                    unit: { sectionKey: section.key },
                                });
                                return {
                                    prepared: {
                                        specDigest: snapshot.specDigest,
                                        artifactDigest: snapshot.specDigest,
                                        tree: snapshot.tree,
                                        reviewCwd: snapshot.worktree,
                                        threadSequence: snapshot.threadSequence,
                                        section: frozen,
                                        ...(scopeDigest === undefined ? {} : { scopeDigest }),
                                    },
                                    digest: sectionReviewDigest(frozen, snapshot.specDigest, snapshot.tree),
                                    liveDigest: liveTree === undefined
                                        ? sectionReviewDigest(liveSection, specDigest)
                                        : sectionReviewDigest(liveSection, specDigest, liveTree),
                                };
                            }
                            if (task !== undefined) {
                                // The frozen checkout is authoritative: the selected task must
                                // still exist and be checked in its copied tasks.md.
                                let frozen;
                                try {
                                    frozen = readFileSync(join(snapshot.worktree, 'openspec', 'changes', change, 'tasks.md'), 'utf8');
                                }
                                catch {
                                    frozen = undefined;
                                }
                                if (frozen === undefined ||
                                    findTaskOf(frozen, task.id) === undefined ||
                                    !checkedTaskIds(frozen).includes(task.id)) {
                                    throw new InputMutationError(`task "${task.number === undefined ? task.id : `${task.number} ${task.text}`}" changed or became unchecked while the review snapshot was prepared in change "${change}"; re-run the review`);
                                }
                            }
                            const scopeDigest = task === undefined
                                ? undefined
                                : await scopeDigestOf({
                                    specDigest: snapshot.specDigest,
                                    reviewCwd: snapshot.worktree,
                                    frozenChangeDir: snapshot.changeDir,
                                    unit: { taskId: task.id },
                                });
                            return {
                                prepared: {
                                    specDigest: snapshot.specDigest,
                                    artifactDigest: snapshot.specDigest,
                                    tree: snapshot.tree,
                                    reviewCwd: snapshot.worktree,
                                    threadSequence: snapshot.threadSequence,
                                    ...(scopeDigest === undefined ? {} : { scopeDigest }),
                                },
                                digest: reviewDigest({
                                    scope: 'task',
                                    specDigest,
                                    tree: snapshot.tree,
                                    artifactDigest: snapshot.specDigest,
                                }),
                                liveDigest: liveTree === undefined
                                    ? reviewDigest({ scope: 'task', specDigest })
                                    : reviewDigest({ scope: 'task', specDigest, tree: liveTree }),
                            };
                        }
                        if (section !== undefined && liveSection !== undefined) {
                            const scopeDigest = await scopeDigestOf({
                                specDigest,
                                reviewCwd: workspace,
                                frozenChangeDir: changeDir,
                                section: liveSection,
                                unit: { sectionKey: section.key },
                            });
                            return {
                                prepared: {
                                    specDigest,
                                    artifactDigest: specDigest,
                                    ...(liveTree === undefined ? {} : { tree: liveTree }),
                                    liveGuard: guardFor(signature, liveTree),
                                    liveCwd: liveAttemptCwd,
                                    ...(await reviewThreadBaselineOption()),
                                    section: liveSection,
                                    ...(scopeDigest === undefined ? {} : { scopeDigest }),
                                },
                                digest: sectionReviewDigest(liveSection, specDigest, liveTree),
                                liveDigest: liveTree === undefined
                                    ? sectionReviewDigest(liveSection, specDigest)
                                    : sectionReviewDigest(liveSection, specDigest, liveTree),
                            };
                        }
                        if (task !== undefined && !isTaskChecked(workspace, change, task.id)) {
                            throw new InputMutationError(`task "${task.number === undefined ? task.id : `${task.number} ${task.text}`}" is no longer checked in change "${change}"; a live-fallback review never starts for an unchecked task`);
                        }
                        const scopeDigest = task === undefined
                            ? undefined
                            : await scopeDigestOf({
                                specDigest,
                                reviewCwd: workspace,
                                frozenChangeDir: changeDir,
                                unit: { taskId: task.id },
                            });
                        return {
                            prepared: {
                                specDigest,
                                artifactDigest: specDigest,
                                ...(liveTree === undefined ? {} : { tree: liveTree }),
                                liveGuard: guardFor(signature, liveTree),
                                liveCwd: liveAttemptCwd,
                                ...(await reviewThreadBaselineOption()),
                                ...(scopeDigest === undefined ? {} : { scopeDigest }),
                            },
                            digest: reviewDigest({
                                scope: 'task',
                                specDigest,
                                ...(liveTree === undefined ? {} : { tree: liveTree }),
                                artifactDigest: specDigest,
                            }),
                            liveDigest: liveTree === undefined
                                ? reviewDigest({ scope: 'task', specDigest })
                                : reviewDigest({ scope: 'task', specDigest, tree: liveTree }),
                        };
                    };
                    const prepareInputs = async (signature) => {
                        let preparedDirect;
                        let directFailure;
                        let directPromise;
                        const fallbackIsFresh = async (prepared) => {
                            if ((mutationEpochs.get(workspace) ?? 0) !== startEpoch)
                                return false;
                            if (prepared.prepared.specDigest !== specDigest)
                                return false;
                            const currentDigest = await workerSpecDigest(workspace, change).catch(() => undefined);
                            if ((mutationEpochs.get(workspace) ?? 0) !== startEpoch)
                                return false;
                            return currentDigest === specDigest;
                        };
                        const prepareScope = `${reviewDefinition.id}:${spec.scope}:${spec.phase ?? 'default'}:${change}:${unitKey}`;
                        const request = {
                            workspace,
                            scopeId: `review:${prepareScope}`,
                            inputDigest: `${signatureHash(signature)}:${specDigest}`,
                            reviewScope: prepareScope,
                            changeDigest: specDigest,
                            blocks: spec.phase === 'integration'
                                ? 'integration'
                                : explicitReview
                                    ? 'next-step'
                                    : 'close',
                            worktree: workspace,
                            runGit: defaultGit,
                            verifyHistory: async () => {
                                try {
                                    const snapshot = await stableRunsCached(workspace, auth, aborted);
                                    if (aborted() || !snapshot.stable || snapshot.revision === undefined) {
                                        return { verified: false, revision: snapshot.revision ?? '' };
                                    }
                                    return {
                                        verified: true,
                                        revision: snapshot.revision,
                                    };
                                }
                                catch {
                                    return { verified: false, revision: '' };
                                }
                            },
                            prepareSnapshotInputs: async (context) => {
                                fallbackCategory = undefined;
                                const attempt = prepareInputsDirect(signature);
                                const stage = (async () => {
                                    try {
                                        const prepared = await attempt;
                                        if (context.signal.aborted) {
                                            if (prepared.prepared.reviewCwd !== undefined) {
                                                await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                                            }
                                            context.signal.throwIfAborted();
                                        }
                                        preparedDirect = prepared;
                                        return prepared;
                                    }
                                    catch (error) {
                                        if (!context.signal.aborted)
                                            directFailure = error;
                                        throw error;
                                    }
                                })();
                                directPromise = stage;
                                return stage;
                            },
                            verifyFreshness: async (_captured, prepared) => {
                                if ((mutationEpochs.get(workspace) ?? 0) !== startEpoch)
                                    return false;
                                if (prepared.snapshot.prepared.specDigest !== specDigest)
                                    return false;
                                const currentDigest = await workerSpecDigest(workspace, change).catch(() => undefined);
                                return currentDigest === specDigest;
                            },
                        };
                        try {
                            const shared = await hostPreparation.prepare(request, stop);
                            return shared.snapshot;
                        }
                        catch (error) {
                            if (aborted())
                                throw error;
                            if (preparedDirect !== undefined) {
                                if (await fallbackIsFresh(preparedDirect))
                                    return preparedDirect;
                                throw error;
                            }
                            if (directFailure !== undefined)
                                throw directFailure;
                            if (directPromise !== undefined) {
                                // A failed sibling stage aborts the snapshot stage; wait for its
                                // cleanup before retrying the existing preparation path once.
                                try {
                                    await directPromise;
                                }
                                catch {
                                    if (directFailure !== undefined)
                                        throw directFailure;
                                }
                                if (preparedDirect !== undefined) {
                                    if (await fallbackIsFresh(preparedDirect))
                                        return preparedDirect;
                                    throw error;
                                }
                                if (aborted())
                                    throw error;
                            }
                            return prepareInputsDirect(signature);
                        }
                    };
                    const selectedModeOf = (prepared) => prepared.reviewCwd === undefined ? 'live' : 'snapshot';
                    let current;
                    try {
                        current = await prepareInputs(captured);
                    }
                    catch (error) {
                        // A snapshot rejected before admission must not keep renewing its lease.
                        await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        if (aborted())
                            return undefined;
                        return settleStep(reviewRun, step.id, 'failed', {
                            at: journal.time(),
                            reason: error instanceof Error ? error.message : String(error),
                        });
                    }
                    if (aborted()) {
                        // A prepared checkout has not been admitted: release it and stop its
                        // renewing lease instead of leaking it to the stale sweep.
                        await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        return undefined;
                    }
                    // The authenticated run exposes the chosen input before the reviewer is
                    // admitted; a successful snapshot never carries a fallback cause.
                    const selectedMode = selectedModeOf(current.prepared);
                    await persistReviewMode(workspace, reviewRun.id, step.id, selectedMode, selectedMode === 'live' ? fallbackCategory : undefined);
                    // The preparation boundary: the frozen snapshot or guarded live
                    // input set is ready before the reviewer is admitted.
                    await persistReviewPhases(workspace, reviewRun.id, step.id, {
                        snapshotPreparedAt: journal.time(),
                    }, true);
                    // A queued entry re-checks the live source set when a slot frees; one
                    // re-preparation replaces the identity atomically before the start.
                    const reprepare = async (alreadyReprepared) => {
                        const assertIntegrationCurrent = async (prepared) => {
                            if (spec.phase !== 'integration')
                                return;
                            const readiness = await integrationReadinessOf(workspace, change);
                            if (!readiness.ready) {
                                throw new InputMutationError(`integration review for "${change}" is not ready: ${readiness.detail}; ${readiness.remedy}`);
                            }
                            const currentConflict = await currentConflictAt(workspace, change).catch(() => undefined);
                            const expectedConflict = prepared.resolutionRevision?.conflictAt ?? reviewConflictOfRun(reviewRun);
                            if (expectedConflict?.baseHead !== currentConflict?.baseHead ||
                                expectedConflict?.branchHead !== currentConflict?.branchHead) {
                                throw new InputMutationError(`integration review for "${change}" covers another conflict resolution; start a fresh integration review`);
                            }
                        };
                        await assertIntegrationCurrent(current.prepared);
                        const next = await workerReviewSignature(workspace, 'reviewed', changeDir);
                        const nextHash = signatureHash(next);
                        if (nextHash === capturedHash)
                            return { kind: 'unchanged' };
                        if (alreadyReprepared) {
                            throw new InputMutationError('reviewed inputs changed again while the review waited in the queue; a review re-prepares only once — finish the writes and start a fresh review');
                        }
                        const nextTask = task === undefined ? undefined : taskOf(workspace, change, task.id);
                        if (task !== undefined && nextTask === undefined) {
                            throw new InputMutationError(`task "${task.number === undefined ? task.id : `${task.number} ${task.text}`}" changed while the review was queued in change "${change}"; finish the writes and start a fresh review`);
                        }
                        if (nextTask !== undefined && !isTaskChecked(workspace, change, nextTask.id)) {
                            throw new InputMutationError(`task "${nextTask.number === undefined ? nextTask.id : `${nextTask.number} ${nextTask.text}`}" is no longer checked in change "${change}"; a queued review never starts for an unchecked task`);
                        }
                        if (current.prepared.reviewCwd !== undefined) {
                            await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        }
                        captured = next;
                        capturedHash = nextHash;
                        const refreshed = await workerSpecDigest(workspace, change);
                        if (refreshed === undefined) {
                            throw new Error(`the change artifacts for "${change}" became unreadable while the review waited`);
                        }
                        specDigest = refreshed;
                        startEpoch = mutationEpochs.get(workspace) ?? 0;
                        captured = next;
                        capturedHash = nextHash;
                        current = await prepareInputs(next);
                        await assertIntegrationCurrent(current.prepared);
                        // A replacement attempt publishes its own mode and cause; a safe
                        // snapshot clears the replaced attempt's live-fallback diagnostic.
                        const replacedMode = selectedModeOf(current.prepared);
                        await persistReviewMode(workspace, reviewRun.id, step.id, replacedMode, replacedMode === 'live' ? fallbackCategory : undefined);
                        // The replacement attempt prepared new inputs: its own preparation
                        // and activation facts replace the superseded attempt's.
                        await persistReviewPhases(workspace, reviewRun.id, step.id, { snapshotPreparedAt: journal.time() }, true);
                        return {
                            kind: 'replaced',
                            prepared: current.prepared,
                            digest: current.digest,
                            liveDigest: current.liveDigest,
                            ...(nextTask === undefined ? {} : { task: nextTask }),
                        };
                    };
                    // The scheduler settles from this run: a step that predates this
                    // attempt must not carry an older selection back over the durable one.
                    const settlementRun = {
                        ...reviewRun,
                        steps: reviewRun.steps.map((entry) => {
                            if (entry.reviewMode === undefined && entry.fallbackReason === undefined)
                                return entry;
                            const { reviewMode: _mode, fallbackReason: _reason, ...rest } = entry;
                            return rest;
                        }),
                    };
                    const request = {
                        run: settlementRun,
                        definition: reviewDefinition,
                        step,
                        reviewer: resolved.reviewer,
                        runner: reviewRunner,
                        context,
                        change,
                        ...(task === undefined ? {} : { task }),
                        prepared: current.prepared,
                        timeoutMs: reviewTimeoutMs(),
                        session: sessionId,
                        now: journal.time(),
                        ...(stop === undefined ? {} : { signal: stop }),
                        cancelled: aborted,
                    };
                    if (!reviewQueue.enabled) {
                        // Release A runs native reviews only through the engine queue; a
                        // disabled queue fails loud instead of starting an unmanaged child.
                        if (aborted())
                            return undefined;
                        const failure = await recordReviewFailure({
                            ...request,
                            error: 'the native review queue is disabled; Release A runs reviews only through reviewQueue — enable it in the workflows row config and re-run',
                            failureClass: 'config',
                            cancelled: aborted,
                        }).catch(() => undefined);
                        if (failure !== undefined)
                            retainTerminalReview(workspace, failure, step.id);
                        if (current.prepared.reviewCwd !== undefined) {
                            await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        }
                        return failure?.run ?? reviewRun;
                    }
                    if (aborted()) {
                        await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        return undefined;
                    }
                    // A winning writer may have settled this run while the input was
                    // prepared or the approval read waited: never enqueue a reviewer for
                    // a run that is no longer live.
                    const latest = await readAuthenticatedRun(workspace, reviewRun.id, auth).catch(() => undefined);
                    if (latest === undefined ||
                        latest.status === 'completed' ||
                        latest.status === 'cancelled' ||
                        latest.status === 'interrupted') {
                        if (current.prepared.reviewCwd !== undefined) {
                            await discardReviewSnapshot(workspace, unitKey, defaultGit).catch(() => undefined);
                        }
                        return undefined;
                    }
                    progressRunMutation(reviewRun.id, 'activating');
                    const admission = await reviewScheduler.enqueue({
                        workspace,
                        run: settlementRun,
                        request,
                        rule: reviewRule,
                        change,
                        ...(recordId === undefined ? {} : { taskId: recordId }),
                        phase: reviewPhase(spec.scope, spec.phase),
                        liveDigest: current.liveDigest,
                        digest: current.digest,
                        snapshotKey: unitKey,
                        reprepare,
                    });
                    // A live successor already covers this unit: this attempt is terminal,
                    // not a waiter, and writes no record.
                    if (admission.kind === 'duplicate' && admission.runId !== reviewRun.id) {
                        return settleDuplicateReviewAttempt(settlementRun, step.id, admission.runId, journal.time());
                    }
                    // The review is admitted (or a duplicate is already live): the step
                    // stays open and the background settlement writes the record.
                    return undefined;
                }
                finally {
                    reviewStarting.delete(reviewRun.id);
                    if (preparedUnits.get(reservation) === reviewRun.id)
                        preparedUnits.delete(reservation);
                }
            },
            readRecord: (step) => workerVerifyEvidence(step.evidence ?? { kind: 'declaration' }, {
                workspace,
                values: run.context,
            }),
            installedLegacy,
            enabledLegacy,
            auth,
            // The completion commit and its receipt go through the same lifecycle
            // guard as every other advance: a run interrupted by a disposal before
            // this write must not be revived as completed or receipted.
            completeRun: async (completedRun, digest) => {
                // A stop that landed during the advance must not commit completion or
                // its receipt; the run stays open for the next close.
                if (aborted())
                    return { run };
                const persisted = await persistRun(workspace, completedRun, auth, generation, sessionGenerationAtStart, run.updatedAt, aborted);
                if (persisted.status !== 'completed')
                    return { run: persisted };
                // The stop can land during the completion write: issue no receipt then.
                if (aborted())
                    return { run: persisted };
                try {
                    await issueCompletionReceipt(workspace, persisted.id, digest, auth, journal.time());
                    return { run: persisted };
                }
                catch (error) {
                    return {
                        run: persisted,
                        receiptError: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
                    };
                }
            },
            now: journal.time(),
        });
        // A confirmed non-zero exit is a fact the turn stop cannot undo: a stop
        // that lands after the result must not leave the stored run retryable, or
        // the next close would dispatch the same command again. A cancelled or
        // unknown result carries no confirmed exit and still persists nothing
        // (design D4/D5).
        const confirmedDispatchFailure = result.run.steps.some((step) => {
            const stored = run.steps.find((entry) => entry.id === step.id)?.evidence;
            const previousCallId = stored?.kind === 'tool' ? stored.callId : undefined;
            return (step.state === 'failed' &&
                step.evidence?.kind === 'tool' &&
                step.evidence.callId !== previousCallId &&
                step.evidence.exitCode !== undefined &&
                step.evidence.exitCode !== 0);
        });
        if (result.run !== run && (!aborted() || confirmedDispatchFailure)) {
            const coverageStep = coverageStepOf(definition);
            const reviewStep = definition.steps.find((step) => step.executor === 'review');
            const coverageRun = result.run.steps.find((step) => step.id === coverageStep?.id);
            if (coverageStep !== undefined &&
                reviewStep !== undefined &&
                coverageRun?.state === 'done' &&
                coverageRun.evidence?.kind === 'check' &&
                coverageRun.evidence.callId === 'task-review-coverage') {
                // Ordinary advancement uses the same coverage finalizer as background
                // completion: wait for any in-flight publication/rollback, then recheck
                // evidence and revision under the run lock before writing either state.
                await reviewScheduler.whenPublicationsSettled(workspace);
                let outcome;
                await withRunLock(workspace, run.id, async () => {
                    const fresh = await readAuthenticatedRun(workspace, run.id, auth).catch(() => undefined);
                    if (fresh === undefined)
                        return;
                    if (fresh.updatedAt !== run.updatedAt) {
                        outcome = fresh;
                        return;
                    }
                    if (fresh.status !== 'running' && fresh.status !== 'blocked') {
                        outcome = fresh;
                        return;
                    }
                    const change = typeof result.run.context.name === 'string' ? result.run.context.name : undefined;
                    const stopped = () => (!confirmedDispatchFailure && aborted()) ||
                        pluginDisposed ||
                        runGeneration(run.id) !== generation ||
                        sessionGeneration(run.session) !== sessionGenerationAtStart ||
                        endedRunIds.has(run.id) ||
                        disposalFenced.has(run.id) ||
                        endedSessionIds.has(run.session) ||
                        ownerTurnStopped(run.session) ||
                        reviewScheduler.publicationsBusy(workspace) ||
                        reviewScheduler.hasPendingRollback(workspace);
                    if (stopped() ||
                        change === undefined ||
                        !reviewedUnitCurrent(workspace, change, result.run.context) ||
                        !(await reviewPassEvidenceCurrent(workspace, result.run, reviewStep))) {
                        outcome = fresh;
                        return;
                    }
                    const check = await workerVerifyEvidence(coverageStep.evidence ?? { kind: 'declaration' }, {
                        workspace,
                        values: result.run.context,
                        runGit: defaultGit,
                    }).catch(() => undefined);
                    if (stopped() ||
                        check === undefined ||
                        !check.ok ||
                        check.evidence.kind !== 'check' ||
                        check.evidence.callId !== 'task-review-coverage') {
                        outcome = fresh;
                        return;
                    }
                    const finalized = await finalizeCoverageSettlement(workspace, result.run, definition, auth, {
                        expectedUpdatedAt: fresh.updatedAt,
                        guard: stopped,
                        checkActive: async () => {
                            const names = await activeChangeNames(workspace).catch(() => undefined);
                            return names?.has(change) === true;
                        },
                    }).catch(() => undefined);
                    outcome =
                        finalized ??
                            (await readAuthenticatedRun(workspace, run.id, auth).catch(() => undefined)) ??
                            fresh;
                });
                return (outcome ??
                    (await readAuthenticatedRun(workspace, run.id, auth).catch(() => undefined)) ??
                    run);
            }
            const stampedResult = stampReviewSettlement(result.run, definition, journal.time());
            return await persistRun(workspace, stampedResult, auth, generation, sessionGenerationAtStart, run.updatedAt, confirmedDispatchFailure ? undefined : aborted);
        }
        return result.run;
    };
    const boundedError = (error) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
    const startRunForUnlocked = async (workspace, sessionId, auth, definition, context = {}, dedupeKey, cancelled, preparedHistory, onDurable) => {
        const entryGeneration = sessionGeneration(sessionId);
        // A review start is exempt from the generic open-run limit: the number of due
        // units is bounded by the plan, not by the run history, so it reads no full
        // listing for that check. That listing is the expensive part of admission.
        if (!isReviewDefinition(definition)) {
            if (preparedHistory?.complete === false) {
                throw new Error('the run history could not be read completely, so no run was started; retry');
            }
            const runs = preparedHistory?.runs ?? (await listAuthenticatedRunsReporting(workspace, auth)).runs;
            if (atRunLimit(workspace, runs)) {
                throw new Error(`the run limit (${String(maxRuns)}) is reached; finish or cancel an open run first`);
            }
        }
        if (cancelled?.() === true) {
            throw new Error('the run start was stopped before it was persisted');
        }
        reserveStart(workspace);
        try {
            const reviewStep = definition.steps.find((step) => step.executor === 'review');
            const startContext = await withResolutionConflict(workspace, definition, context);
            if (cancelled?.() === true) {
                throw new Error('the run start was stopped before it was persisted');
            }
            const capturedReviewKey = reviewStep === undefined ? undefined : reviewKeyOfContext(reviewStep, startContext);
            const run = createRun({
                definition: { id: definition.id, name: definition.name, version: definition.version },
                trigger: definition.trigger.kind,
                session: sessionId,
                workspace,
                context: startContext,
                steps: definition.steps.map((step) => step.id),
                now: journal.time(),
                ...(dedupeKey === undefined ? {} : { dedupeKey }),
                ...(capturedReviewKey === undefined ? {} : { reviewKey: capturedReviewKey }),
                ...(reviewStep === undefined
                    ? {}
                    : {
                        reviewRule: reviewIdentityOf(definition, reviewStep),
                        reviewStore: reviewStoreOf(definition, reviewStep),
                    }),
            });
            creationCounter += 1;
            runCreationOrder.set(run.id, creationCounter);
            knownRunsById.set(run.id, run.session);
            // A start that raced a disposal is persisted interrupted: the disposal's
            // listing may have finished before this file appeared.
            const fenced = endedSessionIds.has(sessionId) || entryGeneration !== sessionGeneration(sessionId);
            const toWrite = fenced
                ? setRunStatus(run, 'interrupted', journal.time(), 'the session ended before the run started')
                : run;
            // The initial write and its disposal rollback share the per-run lock
            // with resume/cancel, so a cancellation always wins or is seen here.
            const committed = await withRunLock(workspace, run.id, async () => {
                if (cancelled?.() === true) {
                    throw new Error('the run start was stopped before it was persisted');
                }
                const published = await writeCommit(workspace, toWrite, auth, cancelled, () => onDurable?.(run.id));
                if (!published) {
                    throw new Error('the run start was stopped before it was persisted');
                }
                // A disposal can finish listing runs before this new file appeared.
                if (!fenced &&
                    (endedSessionIds.has(sessionId) || entryGeneration !== sessionGeneration(sessionId))) {
                    const interrupted = setRunStatus(toWrite, 'interrupted', journal.time(), 'the session ended during the start');
                    // The compensating interrupted write must land even though the
                    // cancellation predicate is already true after the disposal race.
                    const rollbackPublished = await writeCommit(workspace, interrupted, auth);
                    if (!rollbackPublished) {
                        throw new Error('the interrupted run could not be persisted');
                    }
                    return interrupted;
                }
                return toWrite;
            });
            void refreshPromptRuns(workspace);
            return committed;
        }
        finally {
            releaseStart(workspace);
        }
    };
    const startRunFor = async (workspace, sessionId, auth, definition, context = {}, dedupeKey) => {
        if (isReviewDefinition(definition)) {
            const release = await acquireAdmission(workspace);
            try {
                return await startRunForUnlocked(workspace, sessionId, auth, definition, context, dedupeKey);
            }
            finally {
                await release();
            }
        }
        for (let attempt = 0; attempt < 64; attempt += 1) {
            const snapshot = await stableRunsCached(workspace, auth).catch(() => undefined);
            if (snapshot === undefined || !snapshot.stable || snapshot.revision === undefined)
                continue;
            const preparedHistory = {
                runs: [...snapshot.runs],
                complete: true,
                revision: snapshot.revision,
            };
            const release = await acquireAdmission(workspace);
            try {
                const proof = await readRunStoreProof(workspace).catch(() => undefined);
                if (proof?.complete === true && proof.revision === preparedHistory.revision) {
                    return await startRunForUnlocked(workspace, sessionId, auth, definition, context, dedupeKey, undefined, preparedHistory);
                }
            }
            finally {
                await release();
            }
        }
        throw new Error('the run history could not be proved current, so no run was started; retry the command');
    };
    /** The bounded cause a review start reports while it waits for its owner turn. */
    const REVIEW_START_DEFERRED_REASON = 'the originating turn has no live cancellation state; the review stays due for the next owner event';
    /** The refusal a tool admission reports once its turn stopped while preparing. */
    const STOPPED_ADMISSION_REASON = 'workflows: the turn was stopped before its workflow admission, so no run was started for this call and the call was not run';
    const coveredIdsOf = (context) => Array.isArray(context.taskIds)
        ? context.taskIds.filter((entry) => typeof entry === 'string')
        : typeof context.taskId === 'string'
            ? [context.taskId]
            : [];
    /** A refreshed section crossed the 4096-byte context bound. */
    const SECTION_OVERFLOW_REASON = 'section-overflow';
    /**
     * Rebind one start selection to the current tasks plan: a section's checked
     * coverage, a per-task existence and checked state, or a whole-scope name.
     * An automatic start skips a now-empty unit; an explicit start keeps the
     * diagnostic instead of reviewing nothing.
     */
    const refreshReviewSelection = async (input) => {
        const spec = input.step.review;
        if (spec === undefined) {
            return { kind: 'ok', context: { ...input.selection }, ids: coveredIdsOf(input.selection) };
        }
        if (spec.scope !== 'task') {
            return {
                kind: 'ok',
                context: { ...input.selection, name: input.change },
                ids: [],
            };
        }
        let plan;
        try {
            plan = await readTasksPlan(input.workspace, input.change);
        }
        catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return input.explicit ? { kind: 'refused', reason } : { kind: 'skipped' };
        }
        const section = typeof input.selection.section === 'string' ? input.selection.section : undefined;
        if (section !== undefined && section !== '') {
            let resolved;
            try {
                resolved = resolveTaskSection(plan, section, input.change);
            }
            catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                return input.explicit ? { kind: 'refused', reason } : { kind: 'skipped' };
            }
            const ids = resolved.covered.map((task) => task.id);
            const context = {
                ...input.selection,
                name: input.change,
                taskId: sectionRecordId(resolved.key),
                section: resolved.key,
                sectionTitle: resolved.title,
                taskIds: ids,
            };
            if (!reviewContextWithinBound(context)) {
                const reason = `section "${resolved.key}" of change "${input.change}" is over the ${String(MAX_CONTEXT_BYTES)}-byte context limit; split the section or review tasks individually`;
                return input.explicit ? { kind: 'refused', reason } : { kind: 'overflow', ids };
            }
            return { kind: 'ok', context, ids };
        }
        const taskId = typeof input.selection.taskId === 'string' ? input.selection.taskId : undefined;
        if (taskId === undefined) {
            return { kind: 'ok', context: { ...input.selection, name: input.change }, ids: [] };
        }
        const task = findTaskOf(plan, taskId);
        const checked = numberedTasks(plan).some((entry) => entry.id === taskId && entry.checked);
        if (task === undefined || !checked) {
            const reason = task === undefined
                ? `task "${taskId}" was not found in change "${input.change}"; only checked tasks can be reviewed`
                : `task "${task.number} ${task.text}" is not checked in change "${input.change}"; only checked tasks can be reviewed`;
            return input.explicit ? { kind: 'refused', reason } : { kind: 'skipped' };
        }
        return {
            kind: 'ok',
            context: { ...input.selection, name: input.change, taskId },
            ids: [taskId],
        };
    };
    /** Every still-applicable trigger identity a run has accepted, with a resume's own key. */
    const acceptedTriggerKeys = (run, key) => {
        const keys = new Set(run.triggerKeys ?? []);
        if (key !== undefined && key !== run.dedupeKey)
            keys.add(key);
        return [...keys];
    };
    /**
     * The live run already covering the requested unit, and separately a live
     * partial overlap. A just-resumed run this host owns counts as covering before
     * its reviewer starts, so two racing starts share the one persisted run.
     */
    const liveReviewCoverage = async (input) => {
        const resumedHere = resumedReviewUnits.get(`${input.workspace}\u0000${input.definition.id}\u0000${input.reviewKey}`);
        const runs = input.runs;
        const live = runs.filter((run) => run.definition.id === input.definition.id &&
            run.context.name === input.change &&
            (run.status === 'running' || run.status === 'blocked') &&
            reviewStepPending(run, input.definition) &&
            (reviewLive(run) ||
                reviewStarting.has(run.id) ||
                reviewStepReserved(run, input.definition) ||
                (resumedHere === run.id && run.session === input.session)));
        const sameUnit = (run) => reviewKeyOfContext(input.step, run.context) === input.reviewKey;
        if (input.step.review?.scope !== 'task') {
            // A whole-scope admission reuses a live run only when it is bound to the
            // digest the current inputs produce; an older-digest run is not coverage.
            const requestedDigest = await currentWholeScopeDigest(input.workspace, input.step, input.change, reviewTimeoutMs()).catch(() => undefined);
            const enforceConflict = input.step.review?.phase === 'integration';
            const requestedConflict = enforceConflict
                ? await currentConflictAt(input.workspace, input.change).catch(() => undefined)
                : undefined;
            const conflictCovers = (run) => {
                if (!enforceConflict)
                    return true;
                const raw = run.context.resolutionConflict;
                const conflict = typeof raw === 'object' &&
                    raw !== null &&
                    !Array.isArray(raw) &&
                    typeof raw.baseHead === 'string' &&
                    typeof raw.branchHead === 'string'
                    ? {
                        baseHead: raw.baseHead,
                        branchHead: raw.branchHead,
                    }
                    : undefined;
                return (conflict?.baseHead === requestedConflict?.baseHead &&
                    conflict?.branchHead === requestedConflict?.branchHead);
            };
            const digestCovers = (run) => {
                if (requestedDigest === undefined)
                    return true;
                const ordinary = reviewScheduler?.digestFor(run.id);
                const scoped = reviewScheduler?.scopeDigestFor(run.id);
                return ((ordinary === undefined && scoped === undefined) ||
                    ordinary === requestedDigest ||
                    scoped === requestedDigest);
            };
            const complete = live.find((run) => sameUnit(run) && digestCovers(run) && conflictCovers(run));
            return complete === undefined ? {} : { complete };
        }
        const wanted = [...input.ids];
        const exact = (covered) => {
            const live = new Set(covered);
            const due = new Set(wanted);
            return live.size === due.size && wanted.every((id) => live.has(id));
        };
        const complete = live.find((run) => {
            if (wanted.length === 0)
                return sameUnit(run);
            const covered = coveredIdsOf(run.context);
            return input.section ? exact(covered) : wanted.every((id) => covered.includes(id));
        });
        if (complete !== undefined)
            return { complete };
        // A cross-shape live run of this definition is a winner only when it covers
        // every refreshed id; any intersection is a partial overlap. A foreign
        // definition's admission is not this unit's coverage: keep scanning the
        // same-definition persisted runs below instead of suppressing the overlap.
        const cross = wanted.length === 0
            ? undefined
            : reviewScheduler.liveCovering(input.workspace, input.change, wanted, input.definition.id);
        if (cross !== undefined) {
            const covered = coveredIdsOf(cross.context);
            const coversAll = input.section
                ? exact(covered)
                : wanted.length > 0 && wanted.every((id) => covered.includes(id));
            if (cross.definition.id === input.definition.id) {
                if (coversAll)
                    return { complete: cross };
                if (covered.some((id) => wanted.includes(id)))
                    return { partial: cross };
            }
            else if (!coversAll && covered.some((id) => wanted.includes(id))) {
                // A foreign definition's live review still blocks this unit's dispatch:
                // refuse before persisting a run the advance would only skip.
                return { partial: cross };
            }
        }
        const partial = live.find((run) => {
            if (wanted.length === 0)
                return false;
            const covered = coveredIdsOf(run.context);
            return covered.some((id) => wanted.includes(id));
        });
        return partial === undefined ? {} : { partial };
    };
    const overlapRefusal = (run, section) => `the live review run "${run.id}" overlaps the requested ${section ? 'section' : 'task'} but does not cover it completely; wait for it to settle, then start this review again`;
    /**
     * The shared start decision. `target` pins the explicit retry's own run; a
     * discovery match otherwise. A resume commits under the per-run lifecycle
     * lock after a fresh selection refresh and live-coverage check.
     */
    const startOrResumeReview = async (input) => {
        if (input.deferred !== undefined)
            return { kind: 'deferred', reason: input.deferred };
        const requestedAt = input.requestedAt ?? journal.time();
        // The shipped setup disables automatic review starts: a change event or a
        // turn close leaves the unit due and the close gate names the explicit start.
        // Admission follows the executor the run activates first, so a workflow that
        // collects evidence before reviewing still starts with autostart off; the
        // review guard applies when the run reaches its review step.
        const activated = input.activationStep ?? input.step;
        // A pinned target carries its own eligibility: its unconsumed explicit
        // request admits regardless of autostart, so a trigger's retry is not
        // skipped by the automatic-start default. An adoption target is admissible
        // only while it is interrupted with the host-ended reason and, when
        // automatic, only with autostart enabled.
        let admittedExplicit = input.explicit;
        if (input.targetId !== undefined) {
            const pinned = await readAuthenticatedRun(input.workspace, input.targetId, input.auth).catch(() => undefined);
            if (pinned === undefined) {
                if (input.adoption === true)
                    return { kind: 'skipped' };
            }
            else {
                admittedExplicit =
                    pinned.context.explicitReview === true && pinned.context.explicitReviewConsumed !== true;
                if (input.adoption === true && pinned.reason !== INTERRUPTED_REASON) {
                    return { kind: 'skipped' };
                }
            }
        }
        if (!reviewAdmissionAllows(activated, admittedExplicit, config.reviewAutostart)) {
            return { kind: 'skipped' };
        }
        if (input.definition.id === 'integration-review' &&
            input.step?.executor === 'review' &&
            input.step.review?.phase === 'integration' &&
            typeof input.context.name === 'string' &&
            CHANGE_NAME.test(input.context.name)) {
            const readiness = await integrationReadinessOf(input.workspace, input.context.name);
            if (!readiness.ready) {
                return {
                    kind: 'refused',
                    reason: `integration review for "${input.context.name}" is not ready: ${readiness.detail}; ${readiness.remedy}`,
                };
            }
        }
        const entryGeneration = sessionGeneration(input.sessionId);
        const stoppedNow = () => input.signal?.aborted === true ||
            input.cancelled?.() === true ||
            endedSessionIds.has(input.sessionId) ||
            entryGeneration !== sessionGeneration(input.sessionId);
        // The review step whose cycle this start reserves: the step being activated
        // first when it is the review, otherwise a later review step this run owns.
        const reservationStepId = input.step?.executor === 'review'
            ? input.step.id
            : input.activationStep?.executor === 'review'
                ? input.activationStep.id
                : undefined;
        /**
         * Stamp the winning reservation with the originating request time and the
         * admission time. A resumed run keeps its own earlier reservation facts;
         * a caller joining a live run never reaches this write.
         */
        const stampReviewReservation = async (run, alreadyLocked = false) => {
            const stepId = reservationStepId;
            if (stepId === undefined)
                return run;
            const admittedAt = journal.time();
            // A resume path already holds the run's lifecycle lock; taking it again
            // would wait on itself. The fresh path takes it here.
            const stamp = async () => {
                const current = await readAuthenticatedRun(input.workspace, run.id, input.auth);
                if (current === undefined)
                    return run;
                const phases = current.steps.find((step) => step.id === stepId)?.phases;
                if (phases?.requestedAt !== undefined && phases.admittedAt !== undefined)
                    return current;
                const stamped = stampReviewPhase(current, stepId, {
                    ...(phases?.requestedAt === undefined ? { requestedAt } : {}),
                    ...(phases?.admittedAt === undefined ? { admittedAt } : {}),
                });
                await writeCommit(input.workspace, stamped, input.auth).catch(() => false);
                return stamped;
            };
            return alreadyLocked ? stamp() : withRunLock(input.workspace, run.id, stamp);
        };
        /**
         * A stop that lands after the fresh run's rename must not leave a running
         * review on disk: withdraw the just-published run under its lock and release
         * the trigger identities it accepted.
         */
        const withdrawFreshRun = async (run) => {
            await withRunLock(input.workspace, run.id, async () => {
                const current = await readAuthenticatedRun(input.workspace, run.id, input.auth).catch(() => undefined);
                if (current === undefined)
                    return;
                if (current.status !== 'running' && current.status !== 'blocked')
                    return;
                const withdrawn = setRunStatus(current, 'cancelled', journal.time(), 'the user stopped the run before its review started');
                await writeCommit(input.workspace, withdrawn, input.auth).catch(() => undefined);
                forgetSettledTriggerKey(seen, withdrawn);
            }).catch(() => undefined);
        };
        /**
         * Whether a settled record already covers this automatic unit at its current
         * digest. A changed digest stays due; an explicit request stays the owner's
         * fresh round.
         */
        const settledAtCurrentDigest = async (context) => {
            // Only a review being activated first may be suppressed by its record; a
            // workflow collecting evidence before its review still starts.
            const activation = input.activationStep ?? input.step;
            if (activation?.executor !== 'review')
                return false;
            const reviewStep = input.step;
            if (input.explicit || reviewStep?.review === undefined)
                return false;
            const name = context.name;
            if (typeof name !== 'string' || !CHANGE_NAME.test(name))
                return false;
            const recordId = typeof context.taskId === 'string' ? context.taskId : undefined;
            const record = await readUnitReviewRecord(input.workspace, input.definition, reviewStep, name, recordId);
            if (record === undefined)
                return false;
            const verdict = record.verdict;
            const settled = verdict === 'PASS' ||
                verdict === 'FINDINGS' ||
                (verdict === 'ERROR' && record.failureClass === 'invalid-output');
            if (!settled)
                return false;
            if (reviewStep.review.phase === 'integration') {
                const merge = await readMergeState(input.workspace, name).catch(() => undefined);
                if (merge === undefined || !merge.ok)
                    return false;
                if (merge.state?.state === 'review-required') {
                    const conflict = merge.state.conflictAt;
                    const resolution = isRecord(record.resolutionRevision)
                        ? record.resolutionRevision
                        : undefined;
                    const identity = resolution !== undefined && isRecord(resolution.conflictAt)
                        ? resolution.conflictAt
                        : undefined;
                    if (conflict === undefined ||
                        identity === undefined ||
                        identity.baseHead !== conflict.baseHead ||
                        identity.branchHead !== conflict.branchHead ||
                        typeof resolution?.head !== 'string' ||
                        record.reviewedHead !== resolution.head) {
                        return false;
                    }
                }
                if (verdict === 'PASS' && typeof record.reviewedHead === 'string') {
                    const head = await resolveCommit(input.workspace, 'HEAD', defaultGit).catch(() => undefined);
                    if (head !== undefined && head !== record.reviewedHead) {
                        const clean = await verifyCleanIntegrationCoverage({
                            workspace: input.workspace,
                            change: name,
                            record,
                            branchHead: head,
                            runGit: defaultGit,
                            ...(input.signal === undefined ? {} : { signal: input.signal }),
                        }).catch(() => ({ ok: false }));
                        return clean.ok;
                    }
                }
            }
            // The record must cover exactly this unit: stale section coverage is a
            // different unit and stays due.
            if (reviewStep.review.scope === 'task') {
                const covered = coveredIdsOf(context);
                if (Array.isArray(record.taskIds) && record.taskIds.length > 0) {
                    const ids = record.taskIds.filter((id) => typeof id === 'string');
                    if (ids.length !== covered.length || !covered.every((id) => ids.includes(id)))
                        return false;
                }
                else if (recordId !== undefined && record.taskId !== recordId) {
                    return false;
                }
            }
            try {
                const plan = await readTasksPlan(input.workspace, name);
                const sectionKey = typeof context.section === 'string' && context.section !== ''
                    ? context.section
                    : undefined;
                const section = sectionKey === undefined
                    ? undefined
                    : resolveSectionReview(plan, {
                        key: sectionKey,
                        taskIds: coveredIdsOf(context),
                        recordId: typeof context.taskId === 'string'
                            ? context.taskId
                            : sectionRecordId(sectionKey),
                    }, name, false);
                const recordScope = typeof record.scopeDigest === 'string' ? record.scopeDigest : undefined;
                if (recordScope !== undefined) {
                    const specDigest = await workerSpecDigest(input.workspace, name);
                    if (specDigest === undefined)
                        return false;
                    const owned = reviewOwnedPaths(plan, sectionKey !== undefined
                        ? { sectionKey }
                        : recordId !== undefined
                            ? { taskId: recordId }
                            : {});
                    const scopeTree = await scopedReviewTree(input.workspace, join(input.workspace, 'openspec', 'changes', name), owned, defaultGit, input.signal ?? AbortSignal.timeout(60_000));
                    if (scopeTree === undefined)
                        return false;
                    const scopeDigest = preparedReviewDigest({
                        specDigest,
                        tree: scopeTree,
                        artifactDigest: specDigest,
                        ...(section === undefined ? {} : { section }),
                    }, reviewStep);
                    return scopeDigest === recordScope;
                }
                const digests = await currentReviewUnitDigests({
                    workspace: input.workspace,
                    change: name,
                    step: reviewStep,
                    ...(section === undefined ? {} : { section }),
                    runGit: defaultGit,
                    ...(input.signal === undefined ? {} : { signal: input.signal }),
                });
                return digests.includes(String(record.digest));
            }
            catch {
                return false;
            }
        };
        const createFresh = async (context) => {
            if (stoppedNow())
                return { kind: 'stopped' };
            // The owner's rule: a verdict that still binds the current reviewed digest
            // is final for an automatic start; only a changed digest makes the unit due.
            if (await settledAtCurrentDigest(context))
                return { kind: 'skipped' };
            try {
                const run = await input.create(context, stoppedNow);
                if (stoppedNow()) {
                    // The create's own write can win the race with the stop: withdraw it
                    // so the durable state matches the returned `stopped`.
                    await withdrawFreshRun(run);
                    return { kind: 'stopped' };
                }
                const admitted = await stampReviewReservation(run);
                if (stoppedNow()) {
                    await withdrawFreshRun(admitted);
                    return { kind: 'stopped' };
                }
                return {
                    kind: 'started',
                    run: admitted,
                    generation: runGeneration(admitted.id),
                    resumed: false,
                };
            }
            catch (error) {
                return { kind: 'failed', reason: boundedError(error) };
            }
        };
        const change = input.context.name;
        if (input.step === undefined ||
            input.step.review === undefined ||
            typeof change !== 'string' ||
            change === '') {
            return createFresh(input.context);
        }
        const step = input.step;
        const reviewKey = reviewKeyOfContext(step, input.context);
        if (reviewKey === undefined)
            return createFresh(input.context);
        const enforceConflict = step.review?.phase === 'integration';
        const conflictAt = enforceConflict
            ? await currentConflictAt(input.workspace, change).catch(() => undefined)
            : undefined;
        const recordId = typeof input.context.taskId === 'string' ? input.context.taskId : undefined;
        if (input.historyComplete === false) {
            return {
                kind: 'failed',
                reason: 'the run history could not be read completely, so no review was started; retry',
            };
        }
        const runs = [...input.runs];
        const publication = await publishedReviewState(input.workspace, input.definition, step, change, recordId);
        // A record that cannot be read now is not proof of an absent publisher:
        // defer both resume and fresh creation until it is readable again, so a
        // round that already published never starts a second reviewer.
        if (publication.unreadable)
            return { kind: 'skipped' };
        const publishedRunId = publication.runId;
        const candidate = resumeCandidateFor({
            runs,
            definition: input.definition,
            definitionVersion: input.definition.version,
            session: input.sessionId,
            step,
            reviewKey,
            ...(publishedRunId === undefined ? {} : { publishedRunId }),
            ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
            ...(enforceConflict ? { enforceConflict: true } : {}),
            ...(conflictAt === undefined ? {} : { conflictAt }),
        });
        const publishReconciled = async (reconciled, expectedUpdatedAt) => {
            const coverageStep = coverageStepOf(input.definition);
            const reviewStep = input.definition.steps.find((entry) => entry.executor === 'review');
            const review = reconciled.steps.find((entry) => entry.id === reviewStep?.id);
            const coverage = coverageStep === undefined
                ? undefined
                : reconciled.steps.find((entry) => entry.id === coverageStep.id);
            if (coverageStep !== undefined && review?.state === 'done' && coverage?.state === 'done') {
                const finalized = await finalizeCoverageSettlement(input.workspace, reconciled, input.definition, input.auth, {
                    expectedUpdatedAt,
                    guard: () => pluginDisposed ||
                        stoppedNow() ||
                        endedRunIds.has(reconciled.id) ||
                        disposalFenced.has(reconciled.id),
                    checkActive: async () => {
                        const names = await activeChangeNames(input.workspace).catch(() => undefined);
                        return names?.has(change) === true;
                    },
                }).catch(() => undefined);
                if (finalized !== undefined)
                    return finalized;
                if (stoppedNow() || pluginDisposed)
                    return undefined;
            }
            const published = await writeCommit(input.workspace, reconciled, input.auth, stoppedNow).catch(() => false);
            return published ? reconciled : undefined;
        };
        /** No candidate under admission: a live run created while we waited is the winner. */
        const createReviewed = async (context, ids) => {
            const coverage = await liveReviewCoverage({
                workspace: input.workspace,
                auth: input.auth,
                definition: input.definition,
                step,
                change,
                reviewKey: reviewKeyOfContext(step, context) ?? reviewKey,
                ids,
                section: context.section !== undefined,
                session: input.sessionId,
                runs,
            });
            if (coverage.complete !== undefined)
                return { kind: 'live', run: coverage.complete };
            if (coverage.partial !== undefined) {
                return {
                    kind: 'refused',
                    reason: overlapRefusal(coverage.partial, context.section !== undefined),
                };
            }
            return createFresh(context);
        };
        let decision;
        let publicationUnreadable = false;
        if (candidate === undefined) {
            // The publication may name an interrupted run that recovery interrupted
            // before the record appeared. Reconcile that run from its current
            // authoritative evidence instead of creating a second reviewer.
            if (publication.runId !== undefined) {
                const recoveredTarget = runs.find((entry) => entry.id === publication.runId &&
                    entry.status === 'interrupted' &&
                    entry.session === input.sessionId &&
                    entry.definition.id === input.definition.id &&
                    entry.context.name === change &&
                    reviewKeyOfContext(step, entry.context) === reviewKey);
                if (recoveredTarget !== undefined) {
                    await withRunLock(input.workspace, recoveredTarget.id, async () => {
                        if (stoppedNow()) {
                            decision = { kind: 'stopped' };
                            return;
                        }
                        const current = await readAuthenticatedRun(input.workspace, recoveredTarget.id, input.auth).catch(() => undefined);
                        if (current === undefined ||
                            current.status !== 'interrupted' ||
                            current.definition.id !== input.definition.id ||
                            current.session !== input.sessionId ||
                            current.context.name !== change ||
                            reviewKeyOfContext(step, current.context) !== reviewKey) {
                            return;
                        }
                        const reconciled = await reconcileRecoveredRun(input.workspace, current);
                        if (reconciled === undefined || reconciled === current)
                            return;
                        if (stoppedNow()) {
                            decision = { kind: 'stopped' };
                            return;
                        }
                        const published = await publishReconciled(reconciled, current.updatedAt);
                        if (published === undefined)
                            return;
                        const blocking = published.steps.find((entry) => entry.id === step.id)?.state === 'blocked';
                        if (!(input.explicit && blocking))
                            decision = { kind: 'live', run: published };
                    }).catch(() => undefined);
                    if (decision !== undefined)
                        return decision;
                }
            }
            // No resume candidate: refresh the selection under this admission before
            // the live-coverage decision and any creation, so a concurrent resume or
            // a checked-set change cannot create a second run for the same unit.
            const refreshed = await refreshReviewSelection({
                workspace: input.workspace,
                change,
                step,
                selection: input.context,
                explicit: input.explicit,
            });
            if (refreshed.kind === 'refused')
                return { kind: 'refused', reason: refreshed.reason };
            if (refreshed.kind === 'skipped')
                return { kind: 'skipped' };
            if (refreshed.kind === 'overflow')
                return { kind: 'overflow', ids: refreshed.ids };
            return createReviewed(refreshed.context, refreshed.ids);
        }
        await withRunLock(input.workspace, candidate.id, async () => {
            if (stoppedNow()) {
                decision = { kind: 'stopped' };
                return;
            }
            let current;
            try {
                current = await readAuthenticatedRun(input.workspace, candidate.id, input.auth);
            }
            catch {
                current = undefined;
            }
            if (current === undefined)
                return;
            // A pinned target must still satisfy its own eligibility under the lock:
            // another start may have resumed or consumed it between discovery and
            // this read. An explicit retry needs its unconsumed request; an adoption
            // target needs the host-ended interrupt and, when automatic, autostart.
            if (input.targetId !== undefined) {
                const explicitOk = current.context.explicitReview === true && current.context.explicitReviewConsumed !== true;
                const adoptable = input.adoption === true &&
                    current.reason === INTERRUPTED_REASON &&
                    (explicitOk || reviewAutostartAllows(false, config.reviewAutostart));
                if (input.adoption === true ? !adoptable : !explicitOk)
                    return;
            }
            const currentRecordId = typeof current.context.taskId === 'string' ? current.context.taskId : undefined;
            const publication = await publishedReviewState(input.workspace, input.definition, step, change, currentRecordId);
            // An unreadable record under the lock defers the whole start: the run
            // cannot be proven verdict-less while its publication is unreadable.
            if (publication.unreadable) {
                publicationUnreadable = true;
                return;
            }
            // The attempt's record was written under the store it recorded at start.
            // Reconcile that original store when the selected step's store moved, so
            // an already-published round is never resumed as verdict-less.
            let originalPublishedRunId;
            const originalStore = recordedReviewIdentity(current).store;
            if (originalStore !== undefined && originalStore !== reviewStoreOf(input.definition, step)) {
                const original = await publishedReviewState(input.workspace, input.definition, step, change, currentRecordId, originalStore).catch(() => ({
                    unreadable: true,
                }));
                if (original.unreadable) {
                    publicationUnreadable = true;
                    return;
                }
                originalPublishedRunId = original.runId;
            }
            const stillPublished = publication.runId ?? originalPublishedRunId;
            // Evidence published after recovery interrupted this run settles it from
            // the current record and coverage without another provider activation.
            if (current.status === 'interrupted' && stillPublished === current.id) {
                if (stoppedNow()) {
                    decision = { kind: 'stopped' };
                    return;
                }
                const reconciled = await reconcileRecoveredRun(input.workspace, current);
                if (reconciled !== undefined && reconciled !== current) {
                    if (stoppedNow()) {
                        decision = { kind: 'stopped' };
                        return;
                    }
                    const published = await publishReconciled(reconciled, current.updatedAt);
                    if (published === undefined)
                        return;
                    const blocking = published.steps.find((entry) => entry.id === step.id)?.state === 'blocked';
                    if (!(input.explicit && blocking)) {
                        decision = { kind: 'live', run: published };
                        return;
                    }
                }
            }
            // The authenticated read goes through the same predicate as discovery:
            // the captured key and the legacy definition-version guard still apply.
            const resumable = resumeCandidateMatches({
                run: current,
                definition: input.definition,
                definitionVersion: input.definition.version,
                session: input.sessionId,
                step,
                reviewKey,
                ...(stillPublished === undefined ? {} : { publishedRunId: stillPublished }),
                ...(enforceConflict ? { enforceConflict: true } : {}),
                ...(conflictAt === undefined ? {} : { conflictAt }),
            });
            if (!resumable)
                return;
            const refreshed = await refreshReviewSelection({
                workspace: input.workspace,
                change,
                step,
                selection: { ...current.context, ...input.context },
                explicit: input.explicit,
            });
            if (refreshed.kind !== 'ok') {
                decision =
                    refreshed.kind === 'skipped'
                        ? { kind: 'skipped' }
                        : refreshed.kind === 'overflow'
                            ? { kind: 'overflow', ids: refreshed.ids }
                            : { kind: 'refused', reason: refreshed.reason };
                return;
            }
            // The refreshed selection must still name the same unit key; a moved key
            // is a different unit and falls back to a fresh run.
            if (reviewKeyOfContext(step, refreshed.context) !== reviewKey)
                return;
            const coverage = await liveReviewCoverage({
                workspace: input.workspace,
                auth: input.auth,
                definition: input.definition,
                step,
                change,
                reviewKey,
                ids: refreshed.ids,
                section: refreshed.context.section !== undefined,
                session: input.sessionId,
                runs,
            });
            if (coverage.complete !== undefined) {
                decision = { kind: 'live', run: coverage.complete };
                return;
            }
            if (coverage.partial !== undefined) {
                decision = {
                    kind: 'refused',
                    reason: overlapRefusal(coverage.partial, current.context.section !== undefined),
                };
                return;
            }
            if (stoppedNow()) {
                decision = { kind: 'stopped' };
                return;
            }
            // An unconsumed explicit retry against a matching PASS settles from that
            // record with zero provider activations; only an older FINDINGS or
            // terminal ERROR falls through to the one-activation resume below. The
            // refreshed selection rebinds the run and its evidence context first.
            if (current.context.explicitReview === true &&
                current.context.explicitReviewConsumed !== true) {
                const reboundContext = { ...current.context, ...refreshed.context };
                const reboundRun = { ...current, context: reboundContext };
                const settledRound = step.review?.scope === 'task'
                    ? await readSettledReviewRound({
                        workspace: input.workspace,
                        definition: input.definition,
                        step,
                        change,
                        ...(currentRecordId === undefined ? {} : { recordId: currentRecordId }),
                        settlingRunId: current.id,
                        ...(refreshed.ids.length === 0 ? {} : { covered: refreshed.ids }),
                    })
                    : await readSettledReviewRound({
                        workspace: input.workspace,
                        definition: input.definition,
                        step,
                        change,
                        settlingRunId: current.id,
                        ...(step.review?.phase === 'integration'
                            ? await currentConflictAt(input.workspace, change).then((conflictAt) => conflictAt === undefined ? {} : { conflictAt })
                            : {}),
                        digests: async () => {
                            const specDigest = await workerSpecDigest(input.workspace, change);
                            if (specDigest === undefined)
                                return [];
                            const bindsWorktree = step.evidence?.kind === 'record' && step.evidence.digest === 'current-worktree';
                            const tree = bindsWorktree
                                ? await reviewInputTree(input.workspace, { dir: join(input.workspace, 'openspec', 'changes', change) }, defaultGit, AbortSignal.timeout(reviewTimeoutMs())).catch(() => undefined)
                                : undefined;
                            return [
                                reviewDigest({
                                    scope: 'whole',
                                    specDigest,
                                    ...(tree === undefined ? {} : { tree }),
                                }),
                            ];
                        },
                        scopeDigests: async () => {
                            const bindsWorktree = step.evidence?.kind === 'record' && step.evidence.digest === 'current-worktree';
                            if (!bindsWorktree)
                                return [];
                            const digest = await currentWholeScopeDigest(input.workspace, step, change, reviewTimeoutMs());
                            return digest === undefined ? [] : [digest];
                        },
                    });
                if (settledRound?.verdict === 'PASS') {
                    if (stoppedNow()) {
                        decision = { kind: 'stopped' };
                        return;
                    }
                    const settledRun = await settleStoredReviewRound({
                        run: reboundRun,
                        definition: input.definition,
                        step,
                        context: { workspace: input.workspace, values: reboundContext, runGit: defaultGit },
                        settled: settledRound,
                        now: journal.time(),
                    });
                    if (stoppedNow()) {
                        decision = { kind: 'stopped' };
                        return;
                    }
                    const accepted = settledRun.steps.find((entry) => entry.id === step.id)?.state === 'done';
                    if (accepted) {
                        const settled = consumeReviewRequest(settledRun);
                        const nextRun = setRunStatus(input.dedupeKey === undefined
                            ? settled
                            : { ...settled, triggerKeys: acceptedTriggerKeys(settled, input.dedupeKey) }, 'running', journal.time());
                        const prior = current;
                        const published = await writeCommit(input.workspace, nextRun, input.auth, stoppedNow);
                        if (stoppedNow()) {
                            // The forward rename may have completed before the stop: restore
                            // the prior interrupted state without the forward guard.
                            if (published) {
                                await writeCommit(input.workspace, interruptEndedRun(prior, true, journal.time()) ?? prior, input.auth).catch(() => undefined);
                            }
                            bumpRunGeneration(current.id);
                            decision = { kind: 'stopped' };
                            return;
                        }
                        bumpRunGeneration(current.id);
                        resumedRunIds.add(current.id);
                        resumedReviewUnits.set(`${input.workspace}\u0000${input.definition.id}\u0000${reviewKey}`, current.id);
                        decision = {
                            kind: 'started',
                            run: await stampReviewReservation(nextRun, true),
                            generation: runGeneration(current.id),
                            resumed: true,
                            resumedPrior: prior,
                            resumedMarker: `${input.workspace}\u0000${input.definition.id}\u0000${reviewKey}`,
                        };
                        return;
                    }
                    // The shortcut was rejected (for example a section PASS without every
                    // portable approval): fall through to the normal resume without
                    // attaching the record, so the request stays unconsumed and a
                    // reviewer starts with the refreshed coverage.
                }
            }
            const prior = current;
            try {
                const resumed = await resumeRun(input.workspace, current.id, input.auth, journal.time(), input.sessionId, false);
                if (stoppedNow()) {
                    // Nothing was written yet: the interrupted run stays resumable.
                    decision = { kind: 'stopped' };
                    return;
                }
                const accepted = acceptedTriggerKeys(current, input.dedupeKey);
                const rebound = {
                    ...resumed.run,
                    nextStep: step.id,
                    context: { ...current.context, ...refreshed.context },
                    ...(accepted.length === 0 ? {} : { triggerKeys: accepted }),
                };
                const published = await writeCommit(input.workspace, rebound, input.auth, stoppedNow);
                if (stoppedNow()) {
                    // A disposal landed during the write: keep the run resumable. If the
                    // forward rename already published, restore it without the guard.
                    if (published) {
                        await writeCommit(input.workspace, interruptEndedRun(prior, true, journal.time()) ?? prior, input.auth).catch(() => undefined);
                    }
                    bumpRunGeneration(current.id);
                    decision = { kind: 'stopped' };
                    return;
                }
                endedRunIds.delete(current.id);
                disposalFenced.delete(current.id);
                endedSessionIds.delete(input.sessionId);
                bumpRunGeneration(current.id);
                resumedRunIds.add(current.id);
                resumedReviewUnits.set(`${input.workspace}\u0000${input.definition.id}\u0000${reviewKey}`, current.id);
                decision = {
                    kind: 'started',
                    run: await stampReviewReservation(rebound, true),
                    generation: runGeneration(current.id),
                    resumed: true,
                    resumedPrior: prior,
                    resumedMarker: `${input.workspace}\u0000${input.definition.id}\u0000${reviewKey}`,
                };
            }
            catch {
                // The candidate moved or could not be read; fall through to the fresh path.
            }
        });
        if (decision !== undefined)
            return decision;
        // The publication could not be read under the lock: defer, never create.
        if (publicationUnreadable)
            return { kind: 'skipped' };
        // A load-time adoption binds to the scanned run: when it moved or could not
        // resume, the attempt ends without creating a fresh run.
        if (input.adoption === true)
            return { kind: 'skipped' };
        // The candidate moved while the lock waited: recheck the refreshed live
        // coverage, then create only when no live run covers or overlaps.
        const refreshed = await refreshReviewSelection({
            workspace: input.workspace,
            change,
            step,
            selection: input.context,
            explicit: input.explicit,
        });
        if (refreshed.kind === 'refused')
            return { kind: 'refused', reason: refreshed.reason };
        if (refreshed.kind === 'skipped')
            return { kind: 'skipped' };
        if (refreshed.kind === 'overflow')
            return { kind: 'overflow', ids: refreshed.ids };
        const refreshedKey = reviewKeyOfContext(step, refreshed.context);
        if (refreshedKey !== reviewKey)
            return createReviewed(refreshed.context, refreshed.ids);
        const coverage = await liveReviewCoverage({
            workspace: input.workspace,
            auth: input.auth,
            definition: input.definition,
            step,
            change,
            reviewKey,
            ids: refreshed.ids,
            section: refreshed.context.section !== undefined,
            session: input.sessionId,
            runs,
        });
        if (coverage.complete !== undefined)
            return { kind: 'live', run: coverage.complete };
        if (coverage.partial !== undefined) {
            return {
                kind: 'refused',
                reason: overlapRefusal(coverage.partial, refreshed.context.section !== undefined),
            };
        }
        return createFresh(refreshed.context);
    };
    /** The shared readiness and conflict coverage a direct resume of an integration review must pass. */
    const integrationResumeRefusal = async (workspace, prior) => {
        await loadDefinitions(workspace);
        const definitions = definitionsByWorkspace.get(workspace) ?? [];
        const definition = definitions.find((entry) => entry.id === prior.definition.id);
        const stepId = resumableStep(prior);
        if (definition === undefined || stepId === undefined)
            return undefined;
        const step = definition.steps.find((entry) => entry.id === stepId);
        if (definition.id !== 'integration-review' ||
            step?.executor !== 'review' ||
            step.review?.phase !== 'integration') {
            return undefined;
        }
        const change = prior.context.name;
        if (typeof change !== 'string' || !CHANGE_NAME.test(change)) {
            return 'the integration review run names no valid change';
        }
        const readiness = await integrationReadinessOf(workspace, change);
        if (!readiness.ready) {
            return `integration review for "${change}" is not ready: ${readiness.detail}; ${readiness.remedy}`;
        }
        const currentConflict = await currentConflictAt(workspace, change).catch(() => undefined);
        const recordedConflict = reviewConflictOfRun(prior);
        if (recordedConflict?.baseHead !== currentConflict?.baseHead ||
            recordedConflict?.branchHead !== currentConflict?.branchHead) {
            return `integration review for "${change}" covers another conflict resolution; start a fresh integration review`;
        }
        return undefined;
    };
    const seeding = new Map();
    /** Restore persisted trigger identities after a reload; one shared read per session. */
    const seedTriggerIdentities = (workspace, sessionId, stopped) => {
        const existing = seeding.get(sessionId);
        if (existing !== undefined)
            return existing;
        const promise = (async () => {
            if (stopped?.() === true)
                return;
            let auth = storedAuth;
            if (auth === undefined) {
                try {
                    auth = await ensureAuth();
                }
                catch {
                    auth = undefined;
                }
            }
            if (stopped?.() === true)
                return;
            if (auth === undefined)
                throw new Error('the host key is unavailable');
            const indexed = await loadIndexedRuns(workspace, auth, stopped);
            if (!indexed.complete)
                throw new Error('the run history could not be read completely');
            const runs = indexed.runs;
            if (stopped?.() === true)
                return;
            const map = seen.get(sessionId) ?? new Map();
            seen.set(sessionId, map);
            for (const run of runs) {
                if (run.session === sessionId && run.status !== 'cancelled' && run.status !== 'failed') {
                    const accepted = new Set(run.triggerKeys ?? []);
                    if (run.dedupeKey !== undefined)
                        accepted.add(run.dedupeKey);
                    for (const key of accepted)
                        map.set(key, run.updatedAt);
                }
            }
        })();
        seeding.set(sessionId, promise);
        void promise.catch(() => {
            seeding.delete(sessionId);
        });
        return promise;
    };
    /**
     * The required integration review on the agent archive path: once the task
     * list is complete, the archive needs its current PASS. The user-clicked
     * archive path never calls this, so the click stays the explicit override.
     */
    const integrationArchiveRefusal = async (workspace, change, definitions) => {
        const definition = definitions.find((entry) => entry.id === 'integration-review');
        if (definition === undefined)
            return undefined;
        const legacy = legacySignalState();
        if (resolveOwnership(definition, legacy.installed, legacy.enabled).ownership !== 'own') {
            return undefined;
        }
        const step = definition.steps.find((entry) => entry.executor === 'review');
        if (step?.evidence === undefined || step.evidence.kind !== 'record')
            return undefined;
        let markdown;
        try {
            markdown = await readTasksPlan(workspace, change);
        }
        catch {
            return undefined;
        }
        // The requirement begins when a non-empty plan is fully checked (design D7).
        const tasks = numberedTasks(markdown);
        if (tasks.length === 0 || tasks.some((task) => !task.checked))
            return undefined;
        const { verdict: _verdict, verdicts: _verdicts, ...rest } = step.evidence;
        let coverageOk = false;
        let coverageDetail;
        let coverageFailureReason;
        if (rest.rule === 'integration-review') {
            const coverage = await verifyIntegrationCoverage({
                workspace,
                change,
                runGit: defaultGit,
            });
            coverageOk = coverage.ok;
            coverageDetail = coverage.detail;
            coverageFailureReason = coverage.detail?.includes('is missing') ? 'missing-file' : undefined;
        }
        else {
            const check = await workerVerifyEvidence({ ...rest, verdict: 'PASS' }, { workspace, values: { name: change }, runGit: defaultGit });
            coverageOk = check.ok;
            coverageDetail = check.ok ? undefined : check.failure.detail;
            coverageFailureReason = check.ok ? undefined : check.failure.reason;
        }
        if (!coverageOk) {
            const state = coverageFailureReason === 'missing-file' ? 'missing' : 'stale or invalid';
            return `the archive of "${change}" is refused: the task list is complete and the current integration-review PASS is ${state} (${(coverageDetail ?? 'the evidence is not current').slice(0, 200)}); run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS, or use the archive button as the explicit override`;
        }
        const merge = await readMergeState(workspace, change);
        if (!merge.ok) {
            return `the archive of "${change}" is refused: ${merge.reason}`;
        }
        if (merge.state?.state === 'review-required') {
            const coverage = await conflictObligationStatus({ workspace, change }).catch(() => undefined);
            if (coverage?.covered !== true) {
                return `the archive of "${change}" is refused: the recorded merge conflict still has no current integration-review PASS covering its resolved revision; resolve the conflict and run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`;
            }
        }
        const readiness = await integrationReadinessOf(workspace, change);
        if (!readiness.ready) {
            return `the archive of "${change}" is refused: ${readiness.detail}; ${readiness.remedy}`;
        }
        return undefined;
    };
    const evaluatePreExecuteRules = async (exec, next) => {
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return await next();
            // Capture the session lifecycle before any await: a disposal during the
            // receipt/change reads must invalidate this call's gate.
            const sessionId = String(agent.session.id);
            const sessionGenerationAtEntry = sessionGeneration(sessionId);
            const eventRequestedAt = journal.time();
            // Capture the originating turn before any await: a later turn's
            // cancellation state must not decide this start. A reload clears the
            // maps, so a signal-less call binds the journaled open turn below.
            let entryTurn = turns.get(sessionId) ?? recoveredTurns.get(sessionId);
            const cancelled = () => exec.signal?.aborted === true ||
                sessionGeneration(sessionId) !== sessionGenerationAtEntry ||
                turnCancelled(sessionId, entryTurn);
            // Invocation order: a call that started before a checkpoint amendment
            // but returned after it must not count as a later remedy call.
            if (workspaceFor(services, agent.session) !== undefined) {
                pendingCallSeq.set(String(exec.callId), nextObservationSeq(String(agent.session.id)));
            }
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined)
                return await next();
            const preExecuteBaseline = implementationBaseline.get(sessionId);
            const preExecuteTurn = entryTurn ?? turns.get(sessionId);
            if (preExecuteBaseline?.pending !== undefined && preExecuteBaseline.turn === preExecuteTurn) {
                preExecuteBaseline.tainted = true;
            }
            if (exec.name === 'work_checkpoint' || WORKER_TOOL_NAMES.has(exec.name)) {
                const sequence = pendingCallSeq.get(String(exec.callId));
                if (sequence !== undefined && isRecord(exec.arguments)) {
                    void executionService
                        .recordHostObservation(workspace, sessionId, String(exec.callId), sequence, {
                        kind: exec.name === 'work_checkpoint' ? 'checkpoint' : 'worker_start',
                        arguments: exec.arguments,
                    })
                        .catch((error) => publishListenerError(workspace, error));
                }
            }
            let auth = storedAuth;
            const command = shellCommandOf(exec);
            const statusRead = isWorkflowsStatusCall(exec.name, exec.arguments);
            if (exec.name === 'work_checkpoint') {
                void executionService.recordSessionMilestone(workspace, sessionId, 'checkpoint', undefined, `checkpoint:${String(exec.callId)}`);
            }
            // Loaded definitions are synchronous; an in-flight cold load gets one
            // millisecond-scale wait, otherwise the protected command fails closed.
            const definitions = await definitionsForBounded(workspace);
            if (definitions === undefined) {
                return {
                    kind: 'deny',
                    reason: 'workflows definitions are still loading; retry the call',
                };
            }
            // A signal-less call after a reload cannot see its turn's stop unless
            // the journal names the open turn; with none and the owner executing,
            // the review start is left pending for the next owner event.
            let reviewStartPending;
            if (entryTurn === undefined &&
                exec.signal === undefined &&
                definitions.some((definition) => definition.steps.some((step) => step.executor === 'review'))) {
                // The comparison uses the turn captured before the definitions await
                // and the journal read: a stop plus a new turn in between must defer.
                const liveTurnAtEntry = entryTurn;
                entryTurn = await journalTurnOf(workspace, sessionId);
                if (turns.get(sessionId) !== liveTurnAtEntry || entryTurn === undefined) {
                    entryTurn = undefined;
                    reviewStartPending = REVIEW_START_DEFERRED_REASON;
                }
            }
            // Startup recovery and identity seeding stay in the background for
            // ordinary calls: only an event that can act or a command gate may wait.
            if (!statusRead)
                void recoverIfNeeded(workspace);
            const observed = {
                kind: 'tool.pre-execute',
                subject: exec.name,
                tool: exec.name,
                workspace,
                session: sessionId,
                ...(exec.callId === undefined ? {} : { callId: String(exec.callId) }),
                ...(entryTurn === undefined ? {} : { turn: entryTurn }),
                ...(command === undefined ? {} : { command }),
            };
            const previewMetrics = turnMetrics.get(sessionId);
            const previews = await Promise.all(definitions.map(async (definition) => {
                const applicability = definition.trigger.applicability === 'checkpoint-required'
                    ? checkpointRequired({
                        toolCalls: previewMetrics?.toolCalls ?? 0,
                        ...(previewMetrics?.lastTool === undefined
                            ? {}
                            : { lastTool: previewMetrics.lastTool }),
                        ...(previewMetrics?.lastAskOutcome === undefined
                            ? {}
                            : { lastAskOutcome: previewMetrics.lastAskOutcome }),
                        written: previewMetrics?.written ?? 0,
                        workers: previewMetrics?.workers ?? 0,
                    })
                    : undefined;
                return {
                    definition,
                    evaluation: await workerTriggerEvaluationFor(heavyTasks, workspace, definition, observed, {
                        ...(applicability === undefined ? {} : { applicability }),
                        dedupeKeys: [],
                        legacyFallback: true,
                    }),
                };
            }));
            const couldAct = previews.some(({ evaluation }) => evaluation.matched);
            if (cancelled()) {
                return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
            }
            if (!couldAct) {
                const triggerRows = previews.map(({ definition, evaluation }) => ({
                    id: `definition:${definition.id}`,
                    matched: evaluation.matched,
                    reason: evaluation.reason,
                    ...(evaluation.path === undefined ? {} : { path: evaluation.path }),
                    ...(evaluation.filter === undefined ? {} : { filter: evaluation.filter }),
                    ...(evaluation.detail === undefined ? {} : { detail: evaluation.detail }),
                }));
                void recordEngineEvaluation(workspace, sessionId, turns.get(sessionId), 'tools/pre-execute', exec.name, `pre-execute ${exec.name}`, triggerRows).catch((error) => publishListenerError(workspace, error));
            }
            else {
                if (auth === undefined) {
                    try {
                        auth = await ensureAuth();
                    }
                    catch {
                        auth = undefined;
                    }
                }
                const activeAuth = auth;
                // Startup recovery must finish before the dedupe seed and admission: a
                // crashed predecessor still reads `running` until recovery interrupts it,
                // and a matching command with a new trigger identity would create a
                // second run that the restart cleanup then supersedes.
                if (!statusRead)
                    await recoverIfNeeded(workspace);
                const trace = phaseTrace(sessionId);
                const seed = () => seedTriggerIdentities(workspace, sessionId, cancelled).catch(() => undefined);
                await (trace === undefined ? seed() : trace.measure('history-seeding', seed));
                // Prepare outside the shared hold: only an event that can start or resume
                // work needs the verified history, and that read happens before admission
                // so a slow one never blocks an independent admission. The in-process
                // snapshot keeps the common case free; its probe re-checks the store.
                // The completeness flag travels with the runs: a partial listing must
                // never stand in for an empty history at the intake decision.
                const prepareHistory = async () => {
                    if (activeAuth === undefined)
                        return { runs: [], complete: true };
                    const snapshot = await stableRunsCached(workspace, activeAuth, cancelled);
                    return {
                        runs: [...snapshot.runs],
                        complete: snapshot.stable && snapshot.revision !== undefined,
                        ...(snapshot.revision === undefined ? {} : { revision: snapshot.revision }),
                    };
                };
                let preparedHistory;
                let preparedRevision;
                {
                    const revisionBefore = runStoreRevision(workspace);
                    preparedHistory =
                        trace === undefined
                            ? await prepareHistory()
                            : await trace.measure('history-verification', prepareHistory);
                    const revisionAfter = runStoreRevision(workspace);
                    // A read that crossed a store write cannot prove one revision.
                    preparedRevision = preparedHistory.revision;
                    if (revisionBefore !== revisionAfter)
                        preparedHistory = undefined;
                }
                if (cancelled()) {
                    // The turn stopped during preparation: no run is started for it, and
                    // the gate stays closed so the stopped call runs no guarded work.
                    return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
                }
                if (preparedHistory?.complete !== true) {
                    return {
                        kind: 'deny',
                        reason: 'workflows: the run history could not be read completely, so no workflow admission was made; retry the call',
                    };
                }
                const firstWait = trace?.begin('shared-wait');
                let releaseAdmission = await acquireAdmission(workspace, {
                    session: sessionId,
                    ...(entryTurn === undefined ? {} : { turn: entryTurn }),
                    ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                });
                if (firstWait !== undefined)
                    trace?.end(firstWait);
                const revisionIsCurrent = async () => {
                    if (preparedRevision === undefined)
                        return true;
                    try {
                        const proof = await readRunStoreProof(workspace, cancelled);
                        return proof.complete && proof.revision === preparedRevision;
                    }
                    catch {
                        return false;
                    }
                };
                // A prepared listing authorizes a reservation only at the revision it was
                // read at: when another admission wrote meanwhile, release access and
                // refresh outside the hold before checking coverage again.
                for (let attempt = 0; attempt < 64 && preparedHistory !== undefined; attempt += 1) {
                    if (await revisionIsCurrent())
                        break;
                    await releaseAdmission();
                    if (cancelled())
                        return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
                    const revisionBefore = runStoreRevision(workspace);
                    const nextHistory = trace === undefined
                        ? await prepareHistory()
                        : await trace.measure('history-verification', prepareHistory);
                    const revisionAfter = runStoreRevision(workspace);
                    preparedHistory = revisionBefore === revisionAfter ? nextHistory : undefined;
                    preparedRevision = preparedHistory?.revision;
                    if (!preparedHistory?.complete) {
                        return {
                            kind: 'deny',
                            reason: 'workflows: the run history could not be read completely, so no workflow admission was made; retry the call',
                        };
                    }
                    const refreshedWait = trace?.begin('shared-wait');
                    releaseAdmission = await acquireAdmission(workspace, {
                        session: sessionId,
                        ...(entryTurn === undefined ? {} : { turn: entryTurn }),
                        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                    });
                    if (refreshedWait !== undefined)
                        trace?.end(refreshedWait);
                    if (cancelled()) {
                        await releaseAdmission();
                        return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
                    }
                }
                if (preparedHistory !== undefined && !(await revisionIsCurrent())) {
                    await releaseAdmission();
                    return {
                        kind: 'deny',
                        reason: 'workflows: the run history changed while it was being verified, so no workflow admission was made; retry the call',
                    };
                }
                if (cancelled()) {
                    await releaseAdmission();
                    return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
                }
                const sharedHold = trace?.begin('shared-hold');
                try {
                    let knownRunsCache = preparedHistory;
                    const knownRuns = async () => {
                        if (knownRunsCache !== undefined)
                            return knownRunsCache;
                        const loaded = activeAuth === undefined
                            ? { runs: [], complete: true }
                            : { runs: [], complete: false };
                        knownRunsCache = loaded;
                        return loaded;
                    };
                    const sessionSeen = seen.get(sessionId) ?? new Map();
                    seen.set(sessionId, sessionSeen);
                    const currentMetrics = turnMetrics.get(sessionId);
                    const triggerRows = [];
                    let startedThisEvent = 0;
                    let concurrentIntakeReason;
                    let capacityReason;
                    let keyUnavailableReason;
                    let historyIncompleteReason;
                    let intakeDecision;
                    for (const definition of definitions) {
                        const applicability = definition.trigger.applicability === 'checkpoint-required'
                            ? checkpointRequired({
                                toolCalls: currentMetrics?.toolCalls ?? 0,
                                ...(currentMetrics?.lastTool === undefined
                                    ? {}
                                    : { lastTool: currentMetrics.lastTool }),
                                ...(currentMetrics?.lastAskOutcome === undefined
                                    ? {}
                                    : { lastAskOutcome: currentMetrics.lastAskOutcome }),
                                written: currentMetrics?.written ?? 0,
                                workers: currentMetrics?.workers ?? 0,
                            })
                            : undefined;
                        const evaluation = await workerTriggerEvaluationFor(heavyTasks, workspace, definition, observed, {
                            ...(applicability === undefined ? {} : { applicability }),
                            dedupeKeys: [...sessionSeen.keys()],
                            legacyFallback: true,
                        });
                        const row = {
                            id: `definition:${definition.id}`,
                            matched: evaluation.matched,
                            reason: evaluation.reason,
                            ...(evaluation.path === undefined ? {} : { path: evaluation.path }),
                            ...(evaluation.filter === undefined ? {} : { filter: evaluation.filter }),
                            ...(evaluation.detail === undefined ? {} : { detail: evaluation.detail }),
                        };
                        const capture = evaluation.capture;
                        const createsIntake = definition.settings.gate === 'intake' && capture !== undefined;
                        if (!evaluation.matched && evaluation.reason !== 'dedupe') {
                            triggerRows.push(row);
                            continue;
                        }
                        if (definition.trigger.mode === 'shadow') {
                            if (!evaluation.matched) {
                                // A duplicate shadow event keeps the dedupe reason instead of
                                // being reported as a fresh would-fire.
                                triggerRows.push(row);
                                continue;
                            }
                            const key = obligationDedupeKey(definition.id, definition.trigger, observed, evaluation.capture);
                            if (key !== undefined)
                                sessionSeen.set(key, journal.time());
                            triggerRows.push({ ...row, reason: 'would-fire' });
                            continue;
                        }
                        const repeats = definition.trigger.repeat === true;
                        const dedupeKey = obligationDedupeKey(definition.id, definition.trigger, observed, evaluation.capture);
                        // A concurrent call that already reserved the key must not start a
                        // second run or invoke the intake gate again, unless the trigger
                        // repeats on every matching event.
                        if (!repeats && dedupeKey !== undefined && inFlightTriggers.has(dedupeKey)) {
                            triggerRows.push({
                                ...row,
                                matched: true,
                                reason: 'run-suppressed',
                                detail: 'a matching event is already being evaluated',
                            });
                            if (createsIntake) {
                                concurrentIntakeReason = `an intake evaluation for "${capture}" is already in progress; no second run was created`;
                            }
                            continue;
                        }
                        const reserve = !repeats && evaluation.matched && dedupeKey !== undefined;
                        if (reserve)
                            inFlightTriggers.add(dedupeKey);
                        try {
                            // An intake call is authorized only after the active trigger
                            // matched (or deduped to an existing intake); a shadow or filtered
                            // trigger never creates a run and must not invoke the intake gate.
                            if (createsIntake && (evaluation.matched || evaluation.reason === 'dedupe')) {
                                if (activeAuth === undefined) {
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-suppressed',
                                        detail: 'the host key is unavailable; no run was created',
                                    });
                                    keyUnavailableReason = `workflows: the host key is unavailable, so the intake run for "${capture}" was not created; the call was refused`;
                                    continue;
                                }
                                // An unreadable record cannot stand in for an absent run: the
                                // gate would start a second intake over a resumable one it could
                                // not see. Defer the admission instead of deciding on partial
                                // history; the next call retries the read.
                                const history = await knownRuns();
                                if (!history.complete) {
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-suppressed',
                                        detail: 'the run history could not be read completely; no intake run was created',
                                    });
                                    historyIncompleteReason = `workflows: the run history could not be read completely, so the intake run for "${capture}" was not created; retry the call`;
                                    continue;
                                }
                                let decision;
                                try {
                                    decision = await evaluateIntakeGate({
                                        name: capture,
                                        session: sessionId,
                                        workspace,
                                        callId: String(exec.callId),
                                        definition,
                                        runs: history.runs,
                                        receipts: await listReceipts(workspace, activeAuth),
                                        ownedCallIds: new Set(ownedCalls.list()),
                                        changeExists: await changeDirectoryExists(workspace, capture),
                                        startRun: async (entry, name) => {
                                            if (atRunLimit(workspace, (await knownRuns()).runs) ||
                                                liveSlotCount((await knownRuns()).runs) + startedThisEvent >= maxRuns) {
                                                throw new Error('workflows-run-limit');
                                            }
                                            const run = await startRunForUnlocked(workspace, sessionId, activeAuth, entry, { name }, dedupeKey, cancelled, history);
                                            startedThisEvent += 1;
                                            return { runId: run.id };
                                        },
                                        resumeRun: async (runId) => {
                                            const entryGeneration = sessionGenerationAtEntry;
                                            let refusal;
                                            const committed = await withRunLock(workspace, runId, async () => {
                                                try {
                                                    const prior = await readAuthenticatedRun(workspace, runId, activeAuth);
                                                    if (prior !== undefined) {
                                                        const denied = await integrationResumeRefusal(workspace, prior);
                                                        if (denied !== undefined) {
                                                            refusal = denied;
                                                            return undefined;
                                                        }
                                                    }
                                                    const result = await resumeRun(workspace, runId, activeAuth, Date.now(), sessionId, false);
                                                    return await commitResume(workspace, result, prior, sessionId, activeAuth, entryGeneration);
                                                }
                                                catch {
                                                    return undefined;
                                                }
                                            });
                                            if (committed === undefined) {
                                                throw new Error(refusal ?? 'the run could not be resumed; retry');
                                            }
                                            return { stepId: committed.stepId };
                                        },
                                    });
                                }
                                catch (error) {
                                    if (error instanceof Error && error.message === 'workflows-run-limit') {
                                        triggerRows.push({
                                            ...row,
                                            matched: true,
                                            reason: 'run-suppressed',
                                            detail: 'the run limit is reached; no intake run was created',
                                        });
                                        capacityReason = `workflows: the run limit (${String(maxRuns)}) is reached, so the intake run for "${capture}" was not created; the call was refused`;
                                        continue;
                                    }
                                    throw error;
                                }
                                // A later gated definition may not overwrite an earlier denial:
                                // every matching gate must authorize the command independently.
                                if (intakeDecision === undefined ||
                                    (intakeDecision.kind === 'allow' && decision.kind === 'deny')) {
                                    intakeDecision = decision;
                                }
                                if (decision.kind === 'deny' && decision.action === 'started') {
                                    if (dedupeKey !== undefined)
                                        sessionSeen.set(dedupeKey, journal.time());
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-created',
                                        ...(decision.runId === undefined ? {} : { runId: decision.runId }),
                                        detail: decision.reason,
                                    });
                                }
                                else if (decision.kind === 'deny') {
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-suppressed',
                                        ...(decision.runId === undefined ? {} : { runId: decision.runId }),
                                        detail: decision.reason,
                                    });
                                }
                                else {
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-suppressed',
                                        detail: decision.reason,
                                    });
                                }
                                continue;
                            }
                            if (!evaluation.matched) {
                                triggerRows.push(row);
                                continue;
                            }
                            // A non-intake active definition starts its own observational run.
                            if (activeAuth === undefined) {
                                triggerRows.push({
                                    ...row,
                                    matched: true,
                                    reason: 'run-suppressed',
                                    detail: 'the host key is unavailable; no run was created',
                                });
                                continue;
                            }
                            if (definition.settings.gate !== 'review' &&
                                (atRunLimit(workspace, (await knownRuns()).runs) ||
                                    liveSlotCount((await knownRuns()).runs) + startedThisEvent >= maxRuns)) {
                                triggerRows.push({
                                    ...row,
                                    matched: true,
                                    reason: 'run-suppressed',
                                    detail: 'the run limit is reached; no run was created',
                                });
                                continue;
                            }
                            try {
                                const context = capture === undefined ? {} : { name: capture };
                                const started = await startOrResumeReview({
                                    workspace,
                                    sessionId,
                                    auth: activeAuth,
                                    definition,
                                    step: definition.steps.find((step) => step.executor === 'review'),
                                    activationStep: definition.steps[0],
                                    context,
                                    explicit: false,
                                    requestedAt: eventRequestedAt,
                                    cancelled,
                                    runs: (await knownRuns()).runs,
                                    historyComplete: (await knownRuns()).complete,
                                    ...(reviewStartPending !== undefined &&
                                        definition.steps.some((step) => step.executor === 'review')
                                        ? { deferred: reviewStartPending }
                                        : {}),
                                    dedupeKey,
                                    create: async (selection, createCancelled) => startRunForUnlocked(workspace, sessionId, activeAuth, definition, selection, dedupeKey, createCancelled ?? cancelled, await knownRuns()),
                                });
                                if (started.kind === 'started' || started.kind === 'live') {
                                    if (started.kind === 'started' && !started.resumed)
                                        startedThisEvent += 1;
                                    if (!repeats && dedupeKey !== undefined) {
                                        sessionSeen.set(dedupeKey, journal.time());
                                    }
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-created',
                                        runId: started.run.id,
                                    });
                                }
                                else {
                                    if (started.kind === 'failed' && reserve && dedupeKey !== undefined) {
                                        sessionSeen.delete(dedupeKey);
                                    }
                                    triggerRows.push({
                                        ...row,
                                        matched: true,
                                        reason: 'run-suppressed',
                                        detail: started.kind === 'stopped'
                                            ? 'the turn was stopped'
                                            : started.kind === 'skipped'
                                                ? 'no eligible review unit for this change'
                                                : started.kind === 'overflow'
                                                    ? 'the section is over the context limit; review its tasks individually'
                                                    : started.reason,
                                    });
                                }
                            }
                            catch (error) {
                                if (reserve && dedupeKey !== undefined)
                                    sessionSeen.delete(dedupeKey);
                                triggerRows.push({
                                    ...row,
                                    matched: true,
                                    reason: 'run-suppressed',
                                    detail: boundedError(error),
                                });
                            }
                        }
                        finally {
                            if (reserve && dedupeKey !== undefined)
                                inFlightTriggers.delete(dedupeKey);
                        }
                    }
                    await recordEngineEvaluation(workspace, sessionId, turns.get(sessionId), 'tools/pre-execute', exec.name, `pre-execute ${exec.name}`, triggerRows);
                    if (intakeDecision?.kind === 'deny') {
                        return { kind: 'deny', reason: intakeDecision.reason };
                    }
                    if (historyIncompleteReason !== undefined) {
                        return { kind: 'deny', reason: historyIncompleteReason };
                    }
                    if (concurrentIntakeReason !== undefined) {
                        return { kind: 'deny', reason: concurrentIntakeReason };
                    }
                    if (keyUnavailableReason !== undefined) {
                        return { kind: 'deny', reason: keyUnavailableReason };
                    }
                    if (capacityReason !== undefined) {
                        return { kind: 'deny', reason: capacityReason };
                    }
                }
                finally {
                    if (sharedHold !== undefined)
                        trace?.end(sharedHold);
                    await releaseAdmission();
                }
            }
            let pendingManagedMerge;
            if (command !== undefined) {
                const declaredWorkdir = shellWorkdirOf(exec);
                const resolvedWorkdir = declaredWorkdir === undefined
                    ? normalize(workspace)
                    : normalize(isAbsolute(declaredWorkdir) ? declaredWorkdir : join(workspace, declaredWorkdir));
                const relativeWorkdir = relative(normalize(workspace), resolvedWorkdir);
                const inside = relativeWorkdir === '' ||
                    (!isAbsolute(relativeWorkdir) &&
                        relativeWorkdir !== '..' &&
                        !relativeWorkdir.startsWith(`..${sep}`) &&
                        !relativeWorkdir.startsWith('../') &&
                        !relativeWorkdir.startsWith('..\\'));
                const archive = parseArchiveCommand(command, workspace, inside ? resolvedWorkdir : undefined);
                // Any archive mention the ordinary parser could not read is refused,
                // even inside quoted text or a comment; a command that mentions no
                // archive still proceeds. A message/body value and a readable
                // non-archive OpenSpec subcommand are data, not an archive mention.
                if (archive === undefined && !isNonArchiveOpenSpecCommand(command)) {
                    const mention = rawArchiveAction(maskMessageArguments(command));
                    if (mention !== undefined) {
                        return {
                            kind: 'deny',
                            reason: mention === 'move'
                                ? 'the archive move could not be parsed safely; use openspec archive <name> or a plain move of openspec/changes/<name> into openspec/changes/archive/'
                                : 'the archive command could not be parsed safely; use openspec archive <name> with a valid change name',
                        };
                    }
                }
                if (archive?.kind === 'archive' && archive.form === 'openspec') {
                    if (/--store(?:=|\s)/iu.test(command)) {
                        return {
                            kind: 'deny',
                            reason: 'the archive command selects a different OpenSpec store; workflow evidence is read only for the session workspace store',
                        };
                    }
                    let cursor = resolvedWorkdir;
                    for (;;) {
                        const hasOpenSpec = await stat(join(cursor, 'openspec'))
                            .then((info) => info.isDirectory())
                            .catch(() => false);
                        if (hasOpenSpec) {
                            const foldPath = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
                            if (foldPath(normalize(cursor)) !== foldPath(normalize(workspace))) {
                                return {
                                    kind: 'deny',
                                    reason: `the archive command targets the nested OpenSpec project "${cursor}"; evidence is read only for the session workspace "${normalize(workspace)}"`,
                                };
                            }
                            break;
                        }
                        const parent = dirname(cursor);
                        if (parent === cursor || relative(workspace, parent).startsWith('..'))
                            break;
                        cursor = parent;
                    }
                }
                if (archive?.kind === 'archive') {
                    if (archive.multipleSources === true) {
                        return {
                            kind: 'deny',
                            reason: 'a multi-source archive move cannot be authorized as one obligation; archive each change separately',
                        };
                    }
                    if (!inside) {
                        return {
                            kind: 'deny',
                            reason: `the archive command runs in "${resolvedWorkdir}", outside the session workspace "${normalize(workspace)}"; its evidence cannot authorize this archive`,
                        };
                    }
                    const workerRefusal = protectedWorkerRefusal('archive');
                    if (workerRefusal !== undefined)
                        return { kind: 'deny', reason: workerRefusal };
                    const intakeRefusal = ownerIntakeCheck(workspace, sessionId, 'archive');
                    if (intakeRefusal !== undefined)
                        return { kind: 'deny', reason: intakeRefusal };
                    if (!statusRead)
                        await recoverIfNeeded(workspace);
                    if (observationsPending(workspace, sessionId)) {
                        return {
                            kind: 'deny',
                            reason: 'workflows is still applying the preceding tool observation; retry the call',
                        };
                    }
                    let archiveAuth = auth;
                    if (archiveAuth === undefined) {
                        try {
                            archiveAuth = await ensureAuth();
                        }
                        catch {
                            archiveAuth = undefined;
                        }
                    }
                    const releaseArchive = await acquireAdmission(workspace, {
                        session: sessionId,
                        ...(entryTurn === undefined ? {} : { turn: entryTurn }),
                        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
                    });
                    try {
                        if (cancelled()) {
                            return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
                        }
                        const decision = await decideArchiveAuthorization(workspace, archive.change, {
                            ...(archiveAuth === undefined ? {} : { auth: archiveAuth }),
                            definitions,
                        });
                        if (decision.kind === 'deny')
                            return { kind: 'deny', reason: decision.reason };
                        const integrationRefusal = await integrationArchiveRefusal(workspace, archive.change, definitions);
                        if (integrationRefusal !== undefined) {
                            return { kind: 'deny', reason: integrationRefusal };
                        }
                    }
                    finally {
                        await releaseArchive();
                    }
                    const preparedArchive = await protectedActions.prepareProtected({
                        workspace,
                        operation: 'archive',
                        session: sessionId,
                        turn: String(entryTurn ?? 0),
                        generation: sessionGenerationAtEntry,
                        callId: protectedActualCallId(workspace, exec, command),
                        operationFingerprint: protectedExecFingerprint(workspace, exec, command),
                        definitions: protectedDefinitionsState(workspace),
                        gate: () => ({ allow: true }),
                        recovery: async () => {
                            await loadDefinitions(workspace);
                        },
                    });
                    if (!preparedArchive.ok) {
                        return {
                            kind: 'deny',
                            reason: `the archive is refused: ${preparedArchive.status} ${preparedArchive.code}: ${preparedArchive.reason}`,
                        };
                    }
                    rememberPreparedProtected(protectedCallKey(workspace, exec, command), preparedArchive.prepared);
                }
                if (parseMergeCommand(command, { base: 'main' }) !== undefined) {
                    const workerRefusal = protectedWorkerRefusal('merge');
                    if (workerRefusal !== undefined)
                        return { kind: 'deny', reason: workerRefusal };
                    const intakeRefusal = ownerIntakeCheck(workspace, sessionId, 'merge');
                    if (intakeRefusal !== undefined)
                        return { kind: 'deny', reason: intakeRefusal };
                    if (observationsPending(workspace, sessionId)) {
                        return {
                            kind: 'deny',
                            reason: 'workflows is still applying the preceding tool observation; retry the call',
                        };
                    }
                }
                const managedMerge = await managedMergeDecision(resolvedWorkdir, command);
                if (managedMerge.kind === 'deny') {
                    return { kind: 'deny', reason: managedMerge.reason };
                }
                if (managedMerge.kind === 'base-update' || managedMerge.kind === 'change-merge') {
                    if (!inside) {
                        return {
                            kind: 'deny',
                            reason: `the managed merge command runs in "${resolvedWorkdir}", outside the session workspace "${normalize(workspace)}"`,
                        };
                    }
                    if (workflowsMergeGateService === undefined) {
                        return {
                            kind: 'deny',
                            reason: 'the managed merge gate service is unavailable; no merge was executed',
                        };
                    }
                    if (managedMerge.kind === 'change-merge') {
                        const authorized = await workflowsMergeGateService.authorize({
                            workspace: managedMerge.changeWorkspace,
                            change: managedMerge.change,
                            branch: managedMerge.branch,
                            base: managedMerge.base,
                        });
                        if (!authorized.ok)
                            return { kind: 'deny', reason: authorized.reason };
                    }
                }
                pendingManagedMerge = managedMerge;
            }
            // The goal must not complete while an involved change's checked task
            // has no portable PASS; another session's change never decides this goal.
            const completionGoalEpoch = (() => {
                try {
                    const continuity = optionalService('goalContinuityStatus');
                    const rawEpoch = continuity?.epochFor?.(agent);
                    if (isRecord(rawEpoch) &&
                        typeof rawEpoch.goalId === 'string' &&
                        typeof rawEpoch.objectiveDigest === 'string' &&
                        typeof rawEpoch.materialCounter === 'number') {
                        return `${rawEpoch.goalId}:${String(rawEpoch.materialCounter)}:${rawEpoch.objectiveDigest}`;
                    }
                }
                catch {
                    // Absence of a goal epoch leaves the session-linked execution guard active.
                }
                return undefined;
            })();
            if (exec.name === 'update_goal') {
                if (isRecord(exec.arguments) && exec.arguments.action === 'complete') {
                    const workerRefusal = protectedWorkerRefusal('goal completion');
                    if (workerRefusal !== undefined)
                        return { kind: 'deny', reason: workerRefusal };
                    const intakeRefusal = ownerIntakeCheck(workspace, sessionId, 'goal completion');
                    if (intakeRefusal !== undefined)
                        return { kind: 'deny', reason: intakeRefusal };
                }
                await awaitObservations(workspace, sessionId);
            }
            const goalRefusal = await goalCompletionRefusal({
                workspace,
                definitions,
                involved: async () => {
                    const snapshot = await involvedChangesOf(workspace, sessionId, turns.get(sessionId));
                    return snapshot.complete ? snapshot.changes : undefined;
                },
                managedCompletion: async () => {
                    const turn = entryTurn ?? turns.get(sessionId) ?? recoveredTurns.get(sessionId) ?? 0;
                    return executionService.completionRefusal({
                        workspace,
                        sessionId,
                        turn,
                        checkpointId: checkpointIdFor(sessionId, turn),
                        callId: String(exec.callId ?? ''),
                        outcome: 'done',
                        arguments: isRecord(exec.arguments) ? exec.arguments : {},
                        legacyAutomation: config.checkpoint
                            ?.automation === true,
                        ...(completionGoalEpoch === undefined ? {} : { goalEpoch: completionGoalEpoch }),
                    });
                },
                exec: {
                    name: exec.name,
                    ...(exec.arguments === undefined ? {} : { arguments: exec.arguments }),
                },
            });
            if (goalRefusal !== undefined)
                return { kind: 'deny', reason: goalRefusal };
            const writeDecision = authorizationWriteDecision({
                workspace,
                exec: { name: exec.name, arguments: exec.arguments },
                ownedCallIds: new Set(ownedCalls.list()),
                callId: String(exec.callId),
            });
            if (writeDecision?.kind === 'deny')
                return { kind: 'deny', reason: writeDecision.reason };
            if (exec.name === 'update_goal' &&
                isRecord(exec.arguments) &&
                exec.arguments.action === 'complete') {
                const preparedGoal = await protectedActions.prepareProtected({
                    workspace,
                    operation: 'goal-completion',
                    session: sessionId,
                    turn: String(entryTurn ?? 0),
                    generation: sessionGenerationAtEntry,
                    callId: protectedActualCallId(workspace, exec, command),
                    operationFingerprint: protectedExecFingerprint(workspace, exec, command),
                    definitions: protectedDefinitionsState(workspace),
                    gate: () => ({ allow: true }),
                    recovery: async () => {
                        await loadDefinitions(workspace);
                    },
                });
                if (!preparedGoal.ok) {
                    return {
                        kind: 'deny',
                        reason: `the goal completion is refused: ${preparedGoal.status} ${preparedGoal.code}: ${preparedGoal.reason}`,
                    };
                }
                rememberPreparedProtected(protectedCallKey(workspace, exec, command), preparedGoal.prepared);
            }
            if (pendingManagedMerge !== undefined) {
                const callKey = managedMergeCallKey(workspace, exec.callId);
                if (callKey !== undefined) {
                    managedMergeDecisions.set(callKey, {
                        key: managedMergeDecisionKey(pendingManagedMerge),
                    });
                }
                if (command !== undefined) {
                    const workdir = managedMergeWorkdir(workspace, exec);
                    const head = await resolveCommit(workdir, 'HEAD', defaultGit).catch(() => undefined);
                    preparedManagedMerges.set(managedMergeCommandKey(workspace, sessionId, sessionGenerationAtEntry, workdir, command), { decision: pendingManagedMerge, head, workdir });
                }
            }
            return await next();
        }
        catch (error) {
            return {
                kind: 'deny',
                reason: `workflows: the pre-execute gate failed internally (${boundedError(error)}); the call was not run`,
            };
        }
    };
    const preExecutePrepared = new PreparedDecisionCache();
    const preExecuteDecisionRevision = (generation, revision, storeRevision) => ({ generation, revision: `${revision}\u0000${storeRevision}` });
    const preExecutePreparing = new Set();
    const protectedConfirming = new Set();
    const preparedHostStates = new Set();
    const preparingHostStates = new Set();
    const hostStateKey = (workspace, sessionId) => `${workspaceStoreKey(workspace)}\u0000${sessionId}`;
    const preExecuteStateRevision = (workspace, sessionId) => {
        const calls = sessionToolCalls.get(sessionId) ?? [];
        const metrics = turnMetrics.get(sessionId);
        const workspaceKey = workspaceStoreKey(workspace);
        const ownerKey = observationKey(workspace, sessionId);
        return [
            sessionGeneration(sessionId),
            externalActivityEpochs.get(sessionId) ?? 0,
            workspaceExternalActivityEpochs.get(workspaceKey) ?? 0,
            mutationEpochs.get(workspace) ?? 0,
            turns.get(sessionId) ?? -1,
            turnSteps.get(sessionId) ?? -1,
            calls.length,
            calls.at(-1)?.seq ?? 0,
            metrics?.turn ?? -1,
            metrics?.toolCalls ?? 0,
            metrics?.written ?? 0,
            metrics?.workers ?? 0,
            metrics?.lastWriteAt ?? 0,
            metrics?.lastCheckAt ?? 0,
            definitionLoadRevisions.get(workspace) ?? -1,
            definitionsRegistry.revision,
            definitionLoadFailed.get(workspace) === true ? 1 : 0,
            definitionsReady(workspace) === undefined ? 0 : 1,
            sessionShellResults.get(sessionId)?.length ?? 0,
            pendingObservations.get(ownerKey)?.size ?? 0,
            involvedChangesBySession.get(`${workspace}\u0000${sessionId}`)?.size ?? 0,
            ownerIntakeRevision(workspace, sessionId),
        ].join('|');
    };
    const preExecuteStoreRevision = (workspace) => String(runStoreRevision(workspace));
    const protectedInputFingerprint = async (workspace) => {
        const gitDigest = await workerWorktreeDigest(workspace).catch(() => undefined);
        const hash = createHash('sha256');
        const walk = async (directory, prefix) => {
            const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
            for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
                const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
                const fullPath = join(directory, entry.name);
                if (entry.isDirectory()) {
                    await walk(fullPath, relativePath);
                }
                else if (entry.isFile()) {
                    hash.update(relativePath).update('\u0000');
                    hash.update(await readFile(fullPath).catch(() => Buffer.alloc(0))).update('\u0000');
                }
            }
        };
        await walk(join(workspace, 'openspec', 'changes'), 'openspec/changes');
        await walk(join(workspace, '.dsh', 'workflows', 'records'), '.dsh/workflows/records');
        await walk(join(workspace, '.dsh', 'workflows', 'notes'), '.dsh/workflows/notes');
        await walk(join(workspace, '.dsh', 'workflows', 'receipts'), '.dsh/workflows/receipts');
        await walk(join(workspace, '.dsh', 'workflows', 'runs'), '.dsh/workflows/runs');
        const evidenceDigest = hash.digest('hex');
        // Git digest excludes engine-owned evidence/notes, so always bind both.
        return gitDigest === undefined
            ? `fs:${evidenceDigest}`
            : `git:${gitDigest}:fs:${evidenceDigest}`;
    };
    const protectedStoreRevision = (workspace) => String(runStoreRevision(workspace));
    const protectedDefinitionsState = (workspace) => {
        const loaded = definitionsReady(workspace);
        const revision = `defs:${String(definitionLoadRevisions.get(workspace) ?? 0)}:${definitionsRegistry.revision}`;
        if (loaded !== undefined) {
            return { state: loaded.length === 0 ? 'empty' : 'ready', revision };
        }
        if (definitionLoadFailed.get(workspace) === true) {
            return { state: 'failed', revision, error: 'the workflow definitions could not be loaded' };
        }
        return { state: 'loading', revision };
    };
    const protectedObservationDigest = async (workspace) => {
        const hash = createHash('sha256');
        const walk = async (directory, prefix) => {
            const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
            for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
                const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
                const fullPath = join(directory, entry.name);
                if (entry.isDirectory()) {
                    await walk(fullPath, relativePath);
                }
                else if (entry.isFile()) {
                    hash.update(relativePath).update('\u0000');
                    hash.update(await readFile(fullPath).catch(() => Buffer.alloc(0))).update('\u0000');
                }
            }
        };
        await walk(join(workspace, 'openspec', 'changes'), 'openspec/changes');
        await walk(join(workspace, '.dsh', 'workflows', 'records'), '.dsh/workflows/records');
        await walk(join(workspace, '.dsh', 'workflows', 'notes'), '.dsh/workflows/notes');
        await walk(join(workspace, '.dsh', 'workflows', 'receipts'), '.dsh/workflows/receipts');
        await walk(join(workspace, '.dsh', 'workflows', 'runs'), '.dsh/workflows/runs');
        return hash.digest('hex');
    };
    const protectedObservationFor = async (workspace) => {
        try {
            const changeRevision = await protectedObservationDigest(workspace);
            const head = (await resolveCommit(workspace, 'HEAD', defaultGit).catch(() => undefined)) ??
                `nogit:${workspaceStoreKey(workspace)}`;
            const refs = { HEAD: head };
            const inputDigest = `fs:${changeRevision}:${head}:${Object.entries(refs)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([ref, sha]) => `${ref}=${sha}`)
                .join(',')}`;
            return {
                storeRevision: protectedStoreRevision(workspace),
                changeRevision,
                evidenceRevision: changeRevision,
                ownerFrontier: 0,
                evaluatedThrough: 0,
                head,
                inputDigest,
                refs,
            };
        }
        catch {
            return undefined;
        }
    };
    const protectedActions = new ProtectedActionCoordinator({
        observe: protectedObservationFor,
        storeRevision: protectedStoreRevision,
        auth: async () => storedAuth ?? (await ensureAuth()),
        workerHealth: () => workerEntryConfigured && heavyTasks.health() === 'degraded' ? 'degraded' : 'ready',
    });
    const preparedProtectedByCall = new Map();
    const protectedExecFingerprint = (workspace, exec, command) => protectedExecFingerprintOf(workspaceStoreKey(workspace), exec, command);
    const protectedCallKey = (workspace, exec, command) => `${workspaceStoreKey(workspace)}\u0000${String(exec.agent?.session.id ?? '')}\u0000${protectedExecFingerprint(workspace, exec, command)}`;
    const protectedActualCallId = (workspace, exec, command) => {
        const raw = exec.callId;
        return raw === undefined || String(raw) === ''
            ? `call:${protectedExecFingerprint(workspace, exec, command).slice(0, 24)}`
            : `call:${String(raw)}`;
    };
    const revokePreparedProtected = (match, reason) => {
        for (const [key, prepared] of [...preparedProtectedByCall]) {
            if (match.workspace !== undefined &&
                workspaceStoreKey(prepared.workspace) !== workspaceStoreKey(match.workspace)) {
                continue;
            }
            if (match.session !== undefined && prepared.binding.session !== match.session)
                continue;
            preparedProtectedByCall.delete(key);
            void protectedActions.abandonPrepared(prepared, reason).catch(() => undefined);
        }
    };
    const rememberPreparedProtected = (key, prepared) => {
        const previous = preparedProtectedByCall.get(key);
        if (previous !== undefined) {
            void protectedActions
                .abandonPrepared(previous, 'the prepared authorization was replaced')
                .catch(() => undefined);
        }
        if (preparedProtectedByCall.size >= 256) {
            const oldest = preparedProtectedByCall.keys().next().value;
            if (oldest !== undefined) {
                const stale = preparedProtectedByCall.get(oldest);
                preparedProtectedByCall.delete(oldest);
                if (stale !== undefined) {
                    void protectedActions
                        .abandonPrepared(stale, 'the prepared authorization was evicted')
                        .catch(() => undefined);
                }
            }
        }
        preparedProtectedByCall.set(key, prepared);
    };
    ctx.effect(() => () => {
        revokePreparedProtected({}, 'the workflows host was disposed');
        protectedActions.dispose();
    });
    const mutationProtectedOperation = (action) => {
        if (action === 'adopt')
            return 'workflows-adopt';
        if (action === 'note')
            return 'workflows-note';
        if (action === 'evidence')
            return 'workflows-evidence';
        if (action.startsWith('execution_') || action.startsWith('integration_')) {
            return 'workflows-execution';
        }
        return 'workflows-update';
    };
    const preExecuteOperationKey = (workspace, sessionId, exec, command) => preExecuteOperationKeyOf(workspaceStoreKey(workspace), sessionId, exec.name, exec, command, shellWorkdirOf(exec));
    const applyPreExecuteSideEffects = (exec, workspace, sessionId, entryTurn) => {
        pendingCallSeq.set(String(exec.callId), nextObservationSeq(sessionId));
        const preExecuteBaseline = implementationBaseline.get(sessionId);
        const preExecuteTurn = entryTurn ?? turns.get(sessionId);
        if (preExecuteBaseline?.pending !== undefined && preExecuteBaseline.turn === preExecuteTurn) {
            preExecuteBaseline.tainted = true;
        }
        if (exec.name === 'work_checkpoint' || WORKER_TOOL_NAMES.has(exec.name)) {
            const sequence = pendingCallSeq.get(String(exec.callId));
            if (sequence !== undefined && isRecord(exec.arguments)) {
                void executionService
                    .recordHostObservation(workspace, sessionId, String(exec.callId), sequence, {
                    kind: exec.name === 'work_checkpoint' ? 'checkpoint' : 'worker_start',
                    arguments: exec.arguments,
                })
                    .catch((error) => publishListenerError(workspace, error));
            }
        }
        if (exec.name === 'work_checkpoint') {
            void executionService.recordSessionMilestone(workspace, sessionId, 'checkpoint', undefined, `checkpoint:${String(exec.callId)}`);
        }
    };
    const prepareHostState = (workspace, sessionId) => {
        const key = hostStateKey(workspace, sessionId);
        if (preparedHostStates.has(key) || preparingHostStates.has(key) || pluginDisposed)
            return;
        preparingHostStates.add(key);
        backgroundTask(workspace, 'host-state', async () => {
            try {
                await ensureAuth().catch(() => undefined);
                await loadDefinitions(workspace);
                await recoverIfNeeded(workspace).catch(() => undefined);
                if (pluginDisposed)
                    return;
                await seedTriggerIdentities(workspace, sessionId).catch(() => undefined);
                const auth = storedAuth;
                if (auth !== undefined) {
                    await stableRunsCached(workspace, auth).catch(() => undefined);
                }
                if (storedAuth !== undefined &&
                    definitionsReady(workspace) !== undefined &&
                    recoveriesSettled.has(workspace)) {
                    preparedHostStates.add(key);
                }
            }
            finally {
                preparingHostStates.delete(key);
            }
        });
    };
    const workflowsMutationActions = new Set([
        'start',
        'resume',
        'cancel',
        'adopt',
        'note',
        'evidence',
        'execution_begin',
        'execution_stop',
        'integration_enqueue',
        'integration_verify',
        'integration_integrate',
    ]);
    const schedulePreExecuteEvaluation = (exec, workspace, sessionId, operationKey, requestedGeneration, protectedInputs) => {
        if (preExecutePreparing.has(operationKey) || pluginDisposed)
            return;
        preExecutePreparing.add(operationKey);
        backgroundTask(workspace, 'pre-execute', async () => {
            try {
                await ensureAuth().catch(() => undefined);
                await ownerIntakeFor(workspace)
                    .intake.start()
                    .catch(() => undefined);
                await loadDefinitions(workspace);
                await recoverIfNeeded(workspace).catch(() => undefined);
                if (pluginDisposed || sessionGeneration(sessionId) !== requestedGeneration)
                    return;
                for (let attempt = 0; attempt < 3000; attempt += 1) {
                    if (pluginDisposed || sessionGeneration(sessionId) !== requestedGeneration)
                        return;
                    if (!observationsPending(workspace, sessionId)) {
                        break;
                    }
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                let revision = preExecuteStateRevision(workspace, sessionId);
                let storeRevision = '';
                let inputDigest;
                let result;
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    revision = preExecuteStateRevision(workspace, sessionId);
                    inputDigest = protectedInputs ? await protectedInputFingerprint(workspace) : undefined;
                    if (protectedInputs && inputDigest === undefined)
                        return;
                    result = await evaluatePreExecuteRules(exec, async () => ({ kind: 'continue' }));
                    if (pluginDisposed || sessionGeneration(sessionId) !== requestedGeneration)
                        return;
                    if (preExecuteStateRevision(workspace, sessionId) !== revision)
                        return;
                    storeRevision = preExecuteStoreRevision(workspace);
                    if (!protectedInputs)
                        break;
                    const after = await protectedInputFingerprint(workspace);
                    if (after === inputDigest)
                        break;
                    // Another process changed protected inputs while rules were evaluated;
                    // retry evaluation against the new state, never bind a stale ALLOW.
                    if (attempt === 2)
                        return;
                }
                const decision = isRecord(result) && result.kind === 'deny'
                    ? {
                        kind: 'deny',
                        reason: typeof result.reason === 'string'
                            ? result.reason
                            : 'workflows refused the call; retry the call',
                    }
                    : { kind: 'continue' };
                preExecutePrepared.publish(operationKey, preExecuteDecisionRevision(requestedGeneration, revision, storeRevision), {
                    ...(inputDigest === undefined ? {} : { inputDigest }),
                    decision,
                });
                submitRuntimeEvent(workspace, 'gate/requested', { tool: exec.name, verdict: decision.kind === 'continue' ? 'ALLOW' : 'DENY' }, { sessionId });
            }
            finally {
                preExecutePreparing.delete(operationKey);
            }
        });
    };
    /**
     * Confirm a prepared protected decision against the live workspace digest in
     * the background. The handler never awaits Git or filesystem reads for a
     * protected input fingerprint; until this confirmation lands it fails closed.
     */
    const scheduleProtectedConfirmation = (exec, workspace, sessionId, operationKey, requestedGeneration, expected) => {
        if (protectedConfirming.has(operationKey) || pluginDisposed)
            return;
        protectedConfirming.add(operationKey);
        backgroundTask(workspace, 'pre-execute-confirm', async () => {
            try {
                const decisionRevision = preExecuteDecisionRevision(requestedGeneration, expected.revision, expected.storeRevision);
                const currentLookup = preExecutePrepared.lookup(operationKey, decisionRevision);
                const current = currentLookup.status === 'ready' ? currentLookup.value : undefined;
                if (current === undefined ||
                    current.confirmed === true ||
                    current.decision.kind !== 'continue' ||
                    current.inputDigest !== expected.inputDigest) {
                    return;
                }
                const liveDigest = await protectedInputFingerprint(workspace);
                if (pluginDisposed || sessionGeneration(sessionId) !== requestedGeneration)
                    return;
                if (preExecuteStateRevision(workspace, sessionId) !== expected.revision ||
                    preExecuteStoreRevision(workspace) !== expected.storeRevision) {
                    preExecutePrepared.delete(operationKey);
                    schedulePreExecuteEvaluation(exec, workspace, sessionId, operationKey, requestedGeneration, true);
                    return;
                }
                const latestLookup = preExecutePrepared.lookup(operationKey, decisionRevision);
                const latest = latestLookup.status === 'ready' ? latestLookup.value : undefined;
                if (latest === undefined ||
                    latest.inputDigest !== expected.inputDigest ||
                    latest.decision.kind !== 'continue') {
                    return;
                }
                if (liveDigest === undefined || liveDigest !== expected.inputDigest) {
                    preExecutePrepared.delete(operationKey);
                    schedulePreExecuteEvaluation(exec, workspace, sessionId, operationKey, requestedGeneration, true);
                    return;
                }
                preExecutePrepared.publish(operationKey, decisionRevision, { ...latest, confirmed: true });
            }
            finally {
                protectedConfirming.delete(operationKey);
            }
        });
    };
    const protectedOperationOfExec = (exec, workspace) => {
        const command = shellCommandOf(exec);
        if (command !== undefined) {
            const archive = parseArchiveCommand(command, workspace);
            if (archive?.kind === 'archive')
                return 'archive';
            if (archive === undefined && rawArchiveAction(maskMessageArguments(command)) !== undefined) {
                return 'archive';
            }
            const shape = parseMergeCommand(command, { base: 'main' });
            if (shape !== undefined && shape.kind !== 'merge-control')
                return 'merge';
        }
        if (exec.name === 'update_goal' &&
            isRecord(exec.arguments) &&
            exec.arguments.action === 'complete') {
            return 'goal completion';
        }
        if (exec.name === 'workflows' &&
            isRecord(exec.arguments) &&
            typeof exec.arguments.action === 'string' &&
            workflowsMutationActions.has(exec.arguments.action)) {
            return 'workflows mutation';
        }
        return undefined;
    };
    listenEngine(() => measuredOn('tools/pre-execute', async (exec, next) => {
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return await next();
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined)
                return await next();
            const sessionId = String(agent.session.id);
            const sessionGenerationAtEntry = sessionGeneration(sessionId);
            const entryTurn = turns.get(sessionId) ?? recoveredTurns.get(sessionId);
            const cancelled = () => exec.signal?.aborted === true ||
                sessionGeneration(sessionId) !== sessionGenerationAtEntry ||
                turnCancelled(sessionId, entryTurn);
            if (cancelled())
                return { kind: 'deny', reason: STOPPED_ADMISSION_REASON };
            const protectedOperation = protectedOperationOfExec(exec, workspace);
            if (protectedOperation !== undefined) {
                const workerRefusal = protectedWorkerRefusal(protectedOperation);
                if (workerRefusal !== undefined)
                    return { kind: 'deny', reason: workerRefusal };
            }
            const command = shellCommandOf(exec);
            const statusRead = isWorkflowsStatusCall(exec.name, exec.arguments);
            const writeDecision = authorizationWriteDecision({
                workspace,
                exec: { name: exec.name, arguments: exec.arguments },
                ownedCallIds: new Set(ownedCalls.list()),
                callId: String(exec.callId),
            });
            if (writeDecision?.kind === 'deny')
                return { kind: 'deny', reason: writeDecision.reason };
            if (ownedCalls.has(String(exec.callId))) {
                // A host-dispatched run step is already authorized by its admitted run;
                // its own command must not be re-gated as a fresh model trigger.
                applyPreExecuteSideEffects(exec, workspace, sessionId, entryTurn);
                return await next();
            }
            const definitions = definitionsReady(workspace);
            if (definitions === undefined) {
                backgroundTask(workspace, 'definitions', async () => {
                    await loadDefinitions(workspace);
                });
                // Any tool can be a configured tool.pre-execute trigger, so a cold
                // catalog must not silently skip rule evaluation. Fail closed and
                // prepare the catalog in the background; the caller retries immediately.
                return {
                    kind: 'deny',
                    reason: 'workflows state is being prepared; retry the call',
                };
            }
            const observed = {
                kind: 'tool.pre-execute',
                subject: exec.name,
                tool: exec.name,
                workspace,
                session: sessionId,
                ...(exec.callId === undefined ? {} : { callId: String(exec.callId) }),
                ...(entryTurn === undefined ? {} : { turn: entryTurn }),
                ...(command === undefined ? {} : { command }),
            };
            const previewMetrics = turnMetrics.get(sessionId);
            const previews = definitions?.map((definition) => {
                const applicability = definition.trigger.applicability === 'checkpoint-required'
                    ? checkpointRequired({
                        toolCalls: previewMetrics?.toolCalls ?? 0,
                        ...(previewMetrics?.lastTool === undefined
                            ? {}
                            : { lastTool: previewMetrics.lastTool }),
                        ...(previewMetrics?.lastAskOutcome === undefined
                            ? {}
                            : { lastAskOutcome: previewMetrics.lastAskOutcome }),
                        written: previewMetrics?.written ?? 0,
                        workers: previewMetrics?.workers ?? 0,
                    })
                    : undefined;
                return {
                    definition,
                    evaluation: evaluateDefinitionTrigger(definition, observed, {
                        ...(applicability === undefined ? {} : { applicability }),
                        isDuplicate: () => false,
                    }),
                };
            }) ?? [];
            const couldAct = previews.some(({ evaluation }) => evaluation.matched);
            const declaredWorkdir = shellWorkdirOf(exec);
            const resolvedWorkdir = declaredWorkdir === undefined
                ? normalize(workspace)
                : normalize(isAbsolute(declaredWorkdir) ? declaredWorkdir : join(workspace, declaredWorkdir));
            const relativeWorkdir = relative(normalize(workspace), resolvedWorkdir);
            const inside = relativeWorkdir === '' ||
                (!isAbsolute(relativeWorkdir) &&
                    relativeWorkdir !== '..' &&
                    !relativeWorkdir.startsWith(`..${sep}`) &&
                    !relativeWorkdir.startsWith('../') &&
                    !relativeWorkdir.startsWith('..\\'));
            let archiveProtected = false;
            let mergeProtected = false;
            if (command !== undefined) {
                const archive = parseArchiveCommand(command, workspace, inside ? resolvedWorkdir : undefined);
                if (archive === undefined && !isNonArchiveOpenSpecCommand(command)) {
                    if (rawArchiveAction(maskMessageArguments(command)) !== undefined)
                        archiveProtected = true;
                }
                if (archive?.kind === 'archive')
                    archiveProtected = true;
                const shape = parseMergeCommand(command, { base: 'main' });
                if (shape !== undefined && shape.kind !== 'merge-control')
                    mergeProtected = true;
            }
            const goalComplete = exec.name === 'update_goal' &&
                isRecord(exec.arguments) &&
                exec.arguments.action === 'complete';
            const workflowsMutation = exec.name === 'workflows' &&
                isRecord(exec.arguments) &&
                typeof exec.arguments.action === 'string' &&
                workflowsMutationActions.has(exec.arguments.action);
            const protectedCall = couldAct ||
                archiveProtected ||
                mergeProtected ||
                goalComplete ||
                workflowsMutation ||
                (definitions === undefined && command !== undefined);
            submitRuntimeEvent(workspace, 'tool/requested', { tool: exec.name, protected: protectedCall }, {
                sessionId,
                ...(exec.callId === undefined
                    ? {}
                    : { stepId: `call:${String(exec.callId).slice(0, 200)}` }),
            });
            if (couldAct ||
                archiveProtected ||
                mergeProtected ||
                goalComplete ||
                (definitions === undefined && command !== undefined)) {
                const operationKey = preExecuteOperationKey(workspace, sessionId, exec, command);
                const protectedInputs = archiveProtected || mergeProtected || goalComplete;
                const revision = preExecuteStateRevision(workspace, sessionId);
                const storeRevision = preExecuteStoreRevision(workspace);
                const cachedLookup = handlerLatency.measure('gate.lookup', () => preExecutePrepared.lookup(operationKey, preExecuteDecisionRevision(sessionGenerationAtEntry, revision, storeRevision)));
                const cached = cachedLookup.status === 'ready' ? cachedLookup.value : undefined;
                if (cached !== undefined) {
                    if (cached.decision.kind === 'deny') {
                        preExecutePrepared.delete(operationKey);
                        return { kind: 'deny', reason: cached.decision.reason };
                    }
                    if (protectedInputs && cached.confirmed !== true) {
                        scheduleProtectedConfirmation(exec, workspace, sessionId, operationKey, sessionGenerationAtEntry, {
                            revision,
                            storeRevision,
                            ...(cached.inputDigest === undefined ? {} : { inputDigest: cached.inputDigest }),
                        });
                        return {
                            kind: 'deny',
                            reason: 'workflows state is being prepared; retry the call',
                        };
                    }
                    preExecutePrepared.delete(operationKey);
                    applyPreExecuteSideEffects(exec, workspace, sessionId, entryTurn);
                    return await next();
                }
                if (cachedLookup.status === 'stale')
                    preExecutePrepared.delete(operationKey);
                schedulePreExecuteEvaluation(exec, workspace, sessionId, operationKey, sessionGenerationAtEntry, protectedInputs);
                return {
                    kind: 'deny',
                    reason: 'workflows state is being prepared; retry the call',
                };
            }
            if (workflowsMutation) {
                const key = hostStateKey(workspace, sessionId);
                if (!preparedHostStates.has(key) ||
                    storedAuth === undefined ||
                    definitionsReady(workspace) === undefined ||
                    !recoveriesSettled.has(workspace)) {
                    prepareHostState(workspace, sessionId);
                    return {
                        kind: 'deny',
                        reason: 'workflows state is being prepared; retry the call',
                    };
                }
            }
            if (!couldAct && !statusRead && definitions !== undefined) {
                const triggerRows = previews.map(({ definition, evaluation }) => ({
                    id: `definition:${definition.id}`,
                    matched: evaluation.matched,
                    reason: evaluation.reason,
                    ...(evaluation.path === undefined ? {} : { path: evaluation.path }),
                    ...(evaluation.filter === undefined ? {} : { filter: evaluation.filter }),
                    ...(evaluation.detail === undefined ? {} : { detail: evaluation.detail }),
                }));
                backgroundTask(workspace, 'pre-execute-record', async () => {
                    await recordEngineEvaluation(workspace, sessionId, turns.get(sessionId), 'tools/pre-execute', exec.name, `pre-execute ${exec.name}`, triggerRows);
                });
            }
            applyPreExecuteSideEffects(exec, workspace, sessionId, entryTurn);
            if (!statusRead &&
                (storedAuth === undefined ||
                    definitionsReady(workspace) === undefined ||
                    !recoveriesSettled.has(workspace))) {
                prepareHostState(workspace, sessionId);
            }
            return await next();
        }
        catch (error) {
            return {
                kind: 'deny',
                reason: `workflows: the pre-execute gate failed internally (${boundedError(error)}); the call was not run`,
            };
        }
    }));
    const executeManagedMergeNow = async (exec, expectedKey, next, expectedBinding) => {
        try {
            const agent = exec.agent;
            if (agent === undefined) {
                return managedMergeFailure('workflows: the managed merge has no live agent');
            }
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined) {
                return managedMergeFailure('workflows: the managed merge has no live workspace');
            }
            const command = shellCommandOf(exec);
            if (command === undefined) {
                return managedMergeFailure('workflows: the managed merge has no shell command');
            }
            const mergeSessionId = String(agent.session.id);
            const mergeGeneration = sessionGeneration(mergeSessionId);
            const mergeTurn = turns.get(mergeSessionId) ?? recoveredTurns.get(mergeSessionId);
            const mergeStopped = () => pluginDisposed ||
                exec.signal?.aborted === true ||
                sessionGeneration(mergeSessionId) !== mergeGeneration ||
                turnCancelled(mergeSessionId, mergeTurn) ||
                (mergeTurn !== undefined &&
                    stoppedTurnKeys.has(`${mergeSessionId}\u0000${String(mergeTurn)}`));
            if (mergeStopped()) {
                return managedMergeFailure('workflows: the call was stopped before execution');
            }
            const declaredWorkdir = shellWorkdirOf(exec);
            const workdir = declaredWorkdir === undefined
                ? normalize(workspace)
                : normalize(isAbsolute(declaredWorkdir) ? declaredWorkdir : join(workspace, declaredWorkdir));
            const relWorkdir = relative(normalize(workspace), workdir);
            const inside = relWorkdir === '' ||
                (!isAbsolute(relWorkdir) &&
                    relWorkdir !== '..' &&
                    !relWorkdir.startsWith(`..${sep}`) &&
                    !relWorkdir.startsWith('../') &&
                    !relWorkdir.startsWith('..\\'));
            if (expectedBinding !== undefined) {
                const liveSessionId = String(agent.session.id);
                if (liveSessionId !== expectedBinding.sessionId ||
                    sessionGeneration(liveSessionId) !== expectedBinding.generation ||
                    normalize(workdir) !== normalize(expectedBinding.workdir)) {
                    return managedMergeFailure('the managed merge owner or checkout changed before execution; no merge was executed');
                }
            }
            const workerRefusal = protectedWorkerRefusal('merge');
            if (workerRefusal !== undefined)
                return managedMergeFailure(workerRefusal);
            const intakeRefusal = ownerIntakeCheck(workspace, String(agent.session.id), 'merge');
            if (intakeRefusal !== undefined)
                return managedMergeFailure(intakeRefusal);
            const managed = await managedMergeDecision(workdir, command);
            if (expectedKey !== undefined && managedMergeDecisionKey(managed) !== expectedKey) {
                return managedMergeFailure('the managed change merge classification changed before execution; no merge was executed');
            }
            const liveHead = await resolveCommit(workdir, 'HEAD', defaultGit).catch(() => undefined);
            if (expectedBinding !== undefined &&
                (expectedBinding.head === undefined || liveHead !== expectedBinding.head)) {
                return managedMergeFailure('the managed merge checkout head changed before execution; no merge was executed');
            }
            if (managed.kind === 'deny')
                return managedMergeFailure(managed.reason);
            if (managed.kind === 'ignore' || managed.kind === 'lane-assembly') {
                if (!inside) {
                    return managedMergeFailure(`the managed merge runs in "${workdir}", outside the session workspace "${normalize(workspace)}"`);
                }
                if (mergeStopped()) {
                    return managedMergeFailure('workflows: the call was stopped before execution');
                }
                return (await next());
            }
            if (!inside) {
                return managedMergeFailure(`the managed merge runs in "${workdir}", outside the session workspace "${normalize(workspace)}"`);
            }
            if (workflowsMergeGateService === undefined) {
                return managedMergeFailure('the managed merge gate service is unavailable; no merge was executed');
            }
            if (managed.kind === 'base-update') {
                const branchHead = await resolveCommit(workspace, managed.branch, defaultGit);
                const head = await resolveCommit(workspace, 'HEAD', defaultGit);
                const checkoutRef = await symbolicHeadRef(workspace);
                const expectedRef = expectedBranchRef(managed.branch);
                if (branchHead === undefined || head !== branchHead || checkoutRef !== expectedRef) {
                    return managedMergeFailure(`the checkout is not at the change branch "${managed.branch}"; the managed base update runs nothing`);
                }
                const mergeGate = workflowsMergeGateService;
                const actorSession = String(agent.session.id);
                const protectedBase = await protectedActions.runProtected({
                    workspace,
                    operation: 'managed-merge',
                    session: actorSession,
                    turn: String(turns.get(actorSession) ?? 0),
                    generation: sessionGeneration(actorSession),
                    callId: `base-update:${String(exec.callId ?? managed.change)}`,
                    operationFingerprint: protectedExecFingerprint(workspace, exec, command),
                    definitions: protectedDefinitionsState(workspace),
                    recovery: async () => {
                        await loadDefinitions(workspace);
                    },
                    gate: async () => {
                        if (mergeStopped()) {
                            return {
                                allow: false,
                                reason: 'the managed base update was stopped before execution',
                            };
                        }
                        const workerRefusal = protectedWorkerRefusal('merge');
                        if (workerRefusal !== undefined) {
                            return {
                                allow: false,
                                reason: workerRefusal,
                                status: 'PENDING',
                                code: 'worker-degraded',
                                retryable: true,
                            };
                        }
                        const intakeRefusal = ownerIntakeCheck(workspace, actorSession, 'merge');
                        if (intakeRefusal !== undefined) {
                            return { allow: false, reason: intakeRefusal };
                        }
                        const [liveBranch, liveHeadNow, liveCheckout] = await Promise.all([
                            resolveCommit(workspace, managed.branch, defaultGit).catch(() => undefined),
                            resolveCommit(workspace, 'HEAD', defaultGit).catch(() => undefined),
                            symbolicHeadRef(workspace),
                        ]);
                        if (liveBranch !== branchHead || liveHeadNow !== head || liveCheckout !== expectedRef) {
                            return {
                                allow: false,
                                reason: 'the checkout moved before the protected base update; retry',
                                status: 'PENDING',
                                code: 'decision-stale',
                                retryable: true,
                            };
                        }
                        return { allow: true };
                    },
                    run: async () => {
                        if (mergeStopped())
                            throw new Error('the call was stopped before execution');
                        const [liveBranch, liveHeadNow, liveCheckout] = await Promise.all([
                            resolveCommit(workspace, managed.branch, defaultGit).catch(() => undefined),
                            resolveCommit(workspace, 'HEAD', defaultGit).catch(() => undefined),
                            symbolicHeadRef(workspace),
                        ]);
                        if (liveBranch !== branchHead || liveHeadNow !== head || liveCheckout !== expectedRef) {
                            throw new Error('the checkout moved before the managed base update; no merge was executed');
                        }
                        if (mergeStopped())
                            throw new Error('the call was stopped before execution');
                        return await mergeGate.baseUpdate({
                            workspace,
                            change: managed.change,
                            branch: managed.branch,
                            base: managed.base,
                            signal: exec.signal,
                        });
                    },
                });
                if (!protectedBase.ok) {
                    return managedMergeFailure(`the managed base update is refused: ${protectedBase.status} ${protectedBase.code}: ${protectedBase.reason}`);
                }
                const result = protectedBase.value;
                if (!result.ok) {
                    return managedMergeFailure(`the managed base update is refused: ${result.reason}`);
                }
                const text = result.transition === 'no-op'
                    ? `managed base update: no-op at ${result.head}`
                    : `managed base update: merged at ${result.head}`;
                void executionService.recordWorkspaceMilestone(workspace, 'integration_transition', undefined, `base-update:${managed.change}:${result.head}`);
                return {
                    isError: false,
                    value: { text },
                    content: [{ type: 'text', text }],
                };
            }
            const pinnedBranch = await resolveCommit(workspace, managed.branch, defaultGit);
            const pinnedBase = await resolveCommit(workdir, managed.base, defaultGit);
            if (pinnedBranch === undefined || pinnedBase === undefined) {
                return managedMergeFailure('the source branch or target base cannot be resolved; the managed merge runs nothing');
            }
            const currentBase = await resolveCommit(workdir, 'HEAD', defaultGit);
            const targetRef = expectedBranchRef(managed.base);
            const targetCheckout = await symbolicHeadRef(workdir);
            if (currentBase !== pinnedBase || targetCheckout !== targetRef) {
                return managedMergeFailure('the target checkout head does not match the checked base pair; recheck the live pair and retry');
            }
            const authorized = await workflowsMergeGateService.authorize({
                workspace: managed.changeWorkspace,
                change: managed.change,
                branch: managed.branch,
                base: managed.base,
            });
            if (!authorized.ok)
                return managedMergeFailure(authorized.reason);
            const [finalBranch, finalBase] = await Promise.all([
                resolveCommit(workspace, managed.branch, defaultGit),
                resolveCommit(workdir, managed.base, defaultGit),
            ]);
            if (finalBranch !== pinnedBranch || finalBase !== pinnedBase) {
                return managedMergeFailure('the branch or base moved during authorization; recheck the live pair and retry');
            }
            const mergeActorSession = String(agent.session.id);
            const protectedMerge = await protectedActions.runProtected({
                workspace,
                operation: 'managed-merge',
                session: mergeActorSession,
                turn: String(turns.get(mergeActorSession) ?? 0),
                generation: sessionGeneration(mergeActorSession),
                callId: `merge:${String(exec.callId ?? managed.change)}`,
                operationFingerprint: protectedExecFingerprint(workspace, exec, command),
                definitions: protectedDefinitionsState(workspace),
                recovery: async () => {
                    await loadDefinitions(workspace);
                },
                gate: async () => {
                    if (mergeStopped()) {
                        return { allow: false, reason: 'the managed merge was stopped before execution' };
                    }
                    const workerRefusal = protectedWorkerRefusal('merge');
                    if (workerRefusal !== undefined) {
                        return {
                            allow: false,
                            reason: workerRefusal,
                            status: 'PENDING',
                            code: 'worker-degraded',
                            retryable: true,
                        };
                    }
                    const intakeRefusal = ownerIntakeCheck(workspace, mergeActorSession, 'merge');
                    if (intakeRefusal !== undefined)
                        return { allow: false, reason: intakeRefusal };
                    return { allow: true };
                },
                run: async () => {
                    if (mergeStopped())
                        throw new Error('the call was stopped before execution');
                    const [liveBranch, liveBase, liveHeadNow, liveCheckout] = await Promise.all([
                        resolveCommit(workspace, managed.branch, defaultGit).catch(() => undefined),
                        resolveCommit(workdir, managed.base, defaultGit).catch(() => undefined),
                        resolveCommit(workdir, 'HEAD', defaultGit).catch(() => undefined),
                        symbolicHeadRef(workdir),
                    ]);
                    if (liveBranch !== pinnedBranch ||
                        liveBase !== pinnedBase ||
                        liveHeadNow !== pinnedBase ||
                        liveCheckout !== targetRef) {
                        throw new Error('the source branch, target branch or checkout head moved before the protected merge; no merge was executed');
                    }
                    if (mergeStopped())
                        throw new Error('the call was stopped before execution');
                    await defaultGit(['merge', '--no-ff', '--no-edit', pinnedBranch], workdir, exec.signal);
                },
            });
            if (!protectedMerge.ok) {
                return managedMergeFailure(`the managed merge is refused: ${protectedMerge.status} ${protectedMerge.code}: ${protectedMerge.reason}`);
            }
            const mergedHead = await resolveCommit(workdir, 'HEAD', defaultGit);
            const text = `managed merge: ${managed.branch} (${pinnedBranch}) into ${managed.base} at ${mergedHead ?? 'unknown'}`;
            void executionService.recordWorkspaceMilestone(workspace, 'integration_transition', undefined, `merge:${managed.change}:${String(mergedHead ?? '')}`);
            return {
                isError: false,
                value: { text },
                content: [{ type: 'text', text }],
            };
        }
        catch (error) {
            return managedMergeFailure(`workflows: the managed merge wrapper failed internally (${boundedError(error)}); no merge was executed`);
        }
    };
    listenEngine(() => measuredOn('tools/execute', (exec, next) => {
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return next();
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined)
                return next();
            const command = shellCommandOf(exec);
            // Consume the one-time protected authorization only at the actual side
            // effect: archive and goal completion run `next()` under the same lease
            // fence and fresh signed store revalidation, never from the prepared
            // decision alone.
            let protectedExecOperation;
            if (command !== undefined) {
                const archive = parseArchiveCommand(command, workspace);
                if (archive?.kind === 'archive' ||
                    (archive === undefined && rawArchiveAction(maskMessageArguments(command)) !== undefined)) {
                    protectedExecOperation = 'archive';
                }
            }
            if (protectedExecOperation === undefined &&
                exec.name === 'update_goal' &&
                isRecord(exec.arguments) &&
                exec.arguments.action === 'complete') {
                protectedExecOperation = 'goal-completion';
            }
            if (protectedExecOperation !== undefined) {
                const protectedSessionId = String(agent.session.id);
                const protectedGeneration = sessionGeneration(protectedSessionId);
                const protectedTurn = turns.get(protectedSessionId) ?? recoveredTurns.get(protectedSessionId);
                const protectedStopped = () => pluginDisposed ||
                    exec.signal?.aborted === true ||
                    sessionGeneration(protectedSessionId) !== protectedGeneration ||
                    turnCancelled(protectedSessionId, protectedTurn) ||
                    (protectedTurn !== undefined &&
                        stoppedTurnKeys.has(`${protectedSessionId}\u0000${String(protectedTurn)}`));
                const label = protectedExecOperation === 'archive' ? 'archive' : 'goal completion';
                if (protectedStopped()) {
                    return Promise.resolve(managedMergeFailure('workflows: the call was stopped before execution'));
                }
                const protectedKey = protectedCallKey(workspace, exec, command);
                const prepared = preparedProtectedByCall.get(protectedKey);
                preparedProtectedByCall.delete(protectedKey);
                if (prepared === undefined) {
                    return Promise.resolve(managedMergeFailure('workflows state is being prepared; retry the call (PENDING defer-unavailable)'));
                }
                return runInBackground(workspace, 'protected-execute', async () => {
                    if (protectedStopped()) {
                        await protectedActions
                            .abandonPrepared(prepared, 'the call was stopped before execution')
                            .catch(() => undefined);
                        return managedMergeFailure('workflows: the call was stopped before execution');
                    }
                    if (prepared.binding.operation !== protectedExecOperation ||
                        prepared.binding.generation !== protectedGeneration ||
                        prepared.binding.turn !== String(protectedTurn ?? 0)) {
                        await protectedActions
                            .abandonPrepared(prepared, 'the protected authorization is stale')
                            .catch(() => undefined);
                        return managedMergeFailure('workflows state is being prepared; retry the call (PENDING defer-unavailable)');
                    }
                    let activePrepared = prepared;
                    const actualCallId = protectedActualCallId(workspace, exec, command);
                    if (prepared.binding.callId !== actualCallId) {
                        await protectedActions
                            .abandonPrepared(prepared, 'the protected authorization was rebound to the retried call')
                            .catch(() => undefined);
                        const rebound = await protectedActions.prepareProtected({
                            workspace,
                            operation: protectedExecOperation,
                            session: protectedSessionId,
                            turn: String(protectedTurn ?? 0),
                            generation: protectedGeneration,
                            callId: actualCallId,
                            operationFingerprint: prepared.binding.operationFingerprint,
                            definitions: protectedDefinitionsState(workspace),
                            gate: () => ({ allow: true }),
                            recovery: async () => {
                                await loadDefinitions(workspace);
                            },
                        });
                        if (!rebound.ok) {
                            return managedMergeFailure(`the ${label} is refused: ${rebound.status} ${rebound.code}: ${rebound.reason}`);
                        }
                        activePrepared = rebound.prepared;
                    }
                    if (protectedStopped()) {
                        await protectedActions
                            .abandonPrepared(activePrepared, 'the call was stopped before execution')
                            .catch(() => undefined);
                        return managedMergeFailure('workflows: the call was stopped before execution');
                    }
                    const outcome = await protectedActions.executeProtected(activePrepared, () => {
                        if (protectedStopped()) {
                            throw new Error('the call was stopped before execution');
                        }
                        return next();
                    });
                    if (!outcome.ok) {
                        return managedMergeFailure(`the ${label} is refused: ${outcome.status} ${outcome.code}${outcome.retryable ? ' (retryable)' : ''}: ${outcome.reason}`);
                    }
                    return outcome.value;
                }).catch((error) => managedMergeFailure(`workflows: the protected ${protectedExecOperation} wrapper failed internally (${boundedError(error)}); the call was not run`));
            }
            if (command === undefined)
                return next();
            const shape = parseMergeCommand(command, { base: 'main' });
            if (shape === undefined || shape.kind === 'merge-control')
                return next();
            const sessionId = String(agent.session.id);
            const generation = sessionGeneration(sessionId);
            const workdir = managedMergeWorkdir(workspace, exec);
            const key = managedMergeCommandKey(workspace, sessionId, generation, workdir, command);
            const prepared = preparedManagedMerges.get(key);
            if (prepared === undefined) {
                if (!managedMergePreparing.has(key)) {
                    managedMergePreparing.add(key);
                    backgroundTask(workspace, 'managed-merge-prepare', async () => {
                        try {
                            const decision = await managedMergeDecision(workdir, command).catch((error) => ({
                                kind: 'deny',
                                reason: `the managed merge cannot be classified: ${boundedError(error)}`,
                            }));
                            const head = await resolveCommit(workdir, 'HEAD', defaultGit).catch(() => undefined);
                            if (pluginDisposed || sessionGeneration(sessionId) !== generation)
                                return;
                            if (preparedManagedMerges.size >= 128) {
                                const oldest = preparedManagedMerges.keys().next().value;
                                if (oldest !== undefined)
                                    preparedManagedMerges.delete(oldest);
                            }
                            preparedManagedMerges.set(key, { decision, head, workdir });
                        }
                        finally {
                            managedMergePreparing.delete(key);
                        }
                    });
                }
                return Promise.resolve(managedMergeFailure('workflows: the managed merge decision is being prepared; retry the call'));
            }
            preparedManagedMerges.delete(key);
            return runInBackground(workspace, 'managed-merge', () => executeManagedMergeNow(exec, managedMergeDecisionKey(prepared.decision), next, {
                sessionId,
                generation,
                head: prepared.head,
                workdir: prepared.workdir,
            })).catch((error) => managedMergeFailure(`workflows: the managed merge wrapper failed internally (${boundedError(error)}); no merge was executed`));
        }
        catch (error) {
            return Promise.resolve(managedMergeFailure(`workflows: the managed merge wrapper failed internally (${boundedError(error)}); no merge was executed`));
        }
    }));
    // Direct Change Lead writes are admitted through the shared repository
    // writing reservation before execution and released when the call settles.
    listenEngine(() => measuredOn('tools/execute', (exec, next) => {
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return next();
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined)
                return next();
            const sessionId = String(agent.session.id);
            const writePaths = new Set();
            const intent = recognizeFileWrite({ name: exec.name, arguments: exec.arguments });
            if (intent !== undefined) {
                if (intent.conflict) {
                    return Promise.resolve(managedMergeFailure('workflows: the Change Lead write call names conflicting path targets; nothing was written'));
                }
                for (const path of intent.paths) {
                    const relativePath = workspaceRelativePath(workspace, path);
                    if (relativePath === undefined || relativePath === '') {
                        return Promise.resolve(managedMergeFailure(`workflows: the Change Lead write target "${path}" escapes its canonical workspace; nothing was written`));
                    }
                    writePaths.add(relativePath);
                }
            }
            const shell = shellWritePaths(workspace, {
                name: exec.name,
                arguments: exec.arguments,
            });
            for (const path of shell.paths)
                writePaths.add(path);
            if (writePaths.size === 0 && !shell.escaped)
                return next();
            if (!executionService.enabled)
                return next();
            const generation = sessionGeneration(sessionId);
            const callId = String(exec.callId ?? `${sessionId}:change-lead-write`);
            const paths = [...writePaths].sort();
            const proofKey = [
                workspaceStoreKey(workspace),
                sessionId,
                String(generation),
                callId,
                exec.name,
                paths.join(','),
                shell.escaped ? 'escaped' : '',
            ].join('\u0000');
            const proof = changeLeadProofs.get(proofKey);
            if (proof === undefined) {
                prepareChangeLeadProof(workspace, sessionId, generation, proofKey);
                return Promise.resolve(managedMergeFailure('workflows: the Change Lead write guard is being prepared; retry the call'));
            }
            changeLeadProofs.delete(proofKey);
            if (proof.status === 'unavailable') {
                return Promise.resolve(managedMergeFailure(`workflows: the Change Lead assignment cannot be verified (${proof.reason}); nothing was written`));
            }
            return runInBackground(workspace, 'change-lead-write', async () => {
                try {
                    let state;
                    try {
                        state = await executionService.snapshotState(workspace);
                    }
                    catch (error) {
                        return managedMergeFailure(`workflows: the Change Lead assignment cannot be verified (${boundedError(error)}); nothing was written`);
                    }
                    if (sessionGeneration(sessionId) !== generation) {
                        return managedMergeFailure('workflows: the session changed before the Change Lead write; nothing was written');
                    }
                    const assignment = Object.values(state.changeLeads ?? {}).find((entry) => entry.state === 'active' && entry.leadSessionId === sessionId);
                    if (assignment === undefined)
                        return await next();
                    if (shell.escaped) {
                        return managedMergeFailure('workflows: the Change Lead shell write target escapes its canonical workspace; nothing was written');
                    }
                    const fold = (value) => {
                        const normalized = normalize(resolve(value))
                            .replaceAll('\\', '/')
                            .replace(/\/+$/u, '');
                        return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
                    };
                    if (fold(workspace) !== fold(assignment.canonicalWorkspace)) {
                        return managedMergeFailure('workflows: a Change Lead may write only inside its canonical change workspace; nothing was written');
                    }
                    const admitted = await executionService.admitChangeLeadWrite(workspace, {
                        change: assignment.change,
                        leadSessionId: sessionId,
                        callId,
                        paths,
                    });
                    if (!admitted.ok)
                        return managedMergeFailure(admitted.reason);
                    try {
                        return await next();
                    }
                    finally {
                        await executionService
                            .releaseChangeLeadWrite(workspace, {
                            change: assignment.change,
                            leadSessionId: sessionId,
                            callId,
                        })
                            .catch(() => undefined);
                    }
                }
                catch (error) {
                    return managedMergeFailure(`workflows: the Change Lead write admission failed internally (${boundedError(error)}); the call was not run`);
                }
            });
        }
        catch (error) {
            return Promise.resolve(managedMergeFailure(`workflows: the Change Lead write admission failed internally (${boundedError(error)}); the call was not run`));
        }
    }));
    const sendMessageLaneGuards = new Map();
    const sendMessageLaneGuardPreparing = new Set();
    const sendMessageLaneGuardKey = (workspace, sessionId, generation, exec) => {
        const name = isRecord(exec.arguments) && typeof exec.arguments.agent === 'string'
            ? exec.arguments.agent
            : '';
        return `${workspaceStoreKey(workspace)}\u0000${sessionId}\u0000${String(generation)}\u0000${exec.name}\u0000${name}`;
    };
    /**
     * The send_message cold-resume lookup in the background: a settled tagged
     * writer's root must not be reopened while another live worker owns it, and
     * a resume reacquires its root before the message is sent.
     */
    const evaluateSendMessageLaneGuard = async (exec, agent, guardWorkspace, requestedGeneration) => {
        const allow = (resumeKey) => ({
            kind: 'continue',
            ...(resumeKey === undefined ? {} : { resumeKey }),
        });
        const deny = (reason) => ({ kind: 'deny', reason });
        const name = isRecord(exec.arguments) ? exec.arguments.agent : undefined;
        let target;
        const subagents = optionalService('subagents');
        if (subagents !== undefined && typeof name === 'string' && name !== '') {
            try {
                target = String(await subagents.resolveName(agent, name, AbortSignal.timeout(1_000)));
            }
            catch {
                // An unresolved name cannot resume either; the tool itself reports it.
                target = undefined;
            }
        }
        if (pluginDisposed || sessionGeneration(String(agent.session.id)) !== requestedGeneration) {
            return deny('workflows state is being prepared; retry the call');
        }
        const senderSession = String(agent.session.id);
        if (target !== undefined && laneRootChildren.has(laneChildKey(senderSession, target))) {
            return allow();
        }
        let root;
        let unreadable = false;
        let resumedChange;
        let resumedLane;
        // The durable record is the authority: this session's own record first, then
        // the sender's active reservation, and only then another session's record
        // for the same handle (ambiguous or unreadable records refuse the resume).
        let guardSession = senderSession;
        if (target !== undefined) {
            const storeRoot = await laneRootStoreRoot(guardWorkspace);
            const own = await retiredRootOf(storeRoot, target, guardSession);
            if (own.status === 'root') {
                root = own.root;
                resumedChange = own.change;
                resumedLane = own.lane;
            }
            else if (own.status === 'unreadable') {
                unreadable = true;
            }
            else if ((await laneRootOfChild(storeRoot, target, guardSession)) !== undefined) {
                return allow();
            }
            else {
                const lookup = await retiredRootOfChild(storeRoot, target);
                if (lookup.status === 'record') {
                    root = lookup.root;
                    guardSession = lookup.session;
                    resumedChange = lookup.change;
                    resumedLane = lookup.lane;
                }
                else if (lookup.status === 'unreadable' || lookup.status === 'ambiguous') {
                    unreadable = true;
                }
            }
        }
        if (unreadable) {
            return deny("lane root guard: the settled writer's checkout record is unreadable, so a cold resume cannot be verified; nothing was sent.");
        }
        // A live child may have bound its reservation before a reload cleared the
        // map; without a retired record, that durable entry proves liveness.
        if (root === undefined &&
            target !== undefined &&
            (await laneRootOfChild(guardWorkspace, target, guardSession)) !== undefined) {
            return allow();
        }
        if (root === undefined)
            return allow();
        const held = [...laneRootChildren].some(([key, entry]) => key !== laneChildKey(guardSession, String(target)) && entry.root === root);
        if (held) {
            return deny('lane root guard: send_message would cold-resume a settled tagged writer whose worktree root another live worker now holds, so two writers would share one checkout. Nothing was sent; message the live worker or wait for its exit.');
        }
        // A resume must hold its root too: reacquire it under this call and bind the
        // reservation to the resumed child on its scoped start.
        const callId = String(exec.callId);
        const sessionId = guardSession;
        try {
            const reserved = await reserveLaneRootWhenFree(guardWorkspace, {
                root,
                callId,
                laneKey: resumedLane ?? name,
                session: sessionId,
                ...(resumedChange === undefined ? {} : { change: resumedChange }),
                ...(resumedLane === undefined ? {} : { lane: resumedLane }),
            }, { store: root });
            if (!reserved.ok) {
                return deny(`lane root guard: the resumed writer's worktree root ${reserved.reason}; nothing was sent.`);
            }
            const resumeKey = `${sessionId}\u0000${target}`;
            pendingLaneResumes.set(resumeKey, {
                callId,
                session: sessionId,
                requestedBy: senderSession,
                root,
                ...(reserved.store === undefined ? {} : { store: reserved.store }),
                ...(resumedChange === undefined ? {} : { change: resumedChange }),
                ...(resumedLane === undefined ? {} : { lane: resumedLane }),
            });
            if (resumedChange !== undefined && resumedLane !== undefined) {
                await recordLaneDispatch(guardWorkspace, resumedChange, resumedLane, callId).catch(() => undefined);
            }
            return allow(resumeKey);
        }
        catch {
            return deny('lane root guard: the resumed writer needs its worktree root reserved, but the reservation could not be committed; nothing was sent.');
        }
    };
    const prepareSendMessageLaneGuard = (exec, agent, workspace, sessionId, requestedGeneration, key) => {
        if (sendMessageLaneGuardPreparing.has(key) || pluginDisposed)
            return;
        sendMessageLaneGuardPreparing.add(key);
        backgroundTask(workspace, 'send-message-lane-guard', async () => {
            try {
                const outcome = await evaluateSendMessageLaneGuard(exec, agent, workspace, requestedGeneration).catch((error) => {
                    if (error instanceof LaneRootStoreError) {
                        return {
                            kind: 'deny',
                            reason: `lane root guard: the root reservation could not be verified or committed (${error.message}); the write start was not launched.`,
                        };
                    }
                    // Preserve the legacy operational fail-open for unclassified errors.
                    return { kind: 'continue' };
                });
                if (pluginDisposed ||
                    sessionGeneration(sessionId) !== requestedGeneration ||
                    outcome.reason?.includes('workflows state is being prepared') === true) {
                    return;
                }
                if (sendMessageLaneGuards.size >= 512) {
                    const oldest = sendMessageLaneGuards.keys().next().value;
                    if (oldest !== undefined)
                        sendMessageLaneGuards.delete(oldest);
                }
                sendMessageLaneGuards.set(key, outcome);
            }
            finally {
                sendMessageLaneGuardPreparing.delete(key);
            }
        });
    };
    const workerLaneGuards = new Map();
    const workerLaneGuardPreparing = new Set();
    const workerLaneGuardRevalidating = new Set();
    const workerLaneStartTargets = new Map();
    const workerLaneStartTargetPreparing = new Set();
    const canonicalLanePath = async (value) => {
        try {
            return canonicalLaneRoot(await realpath(value));
        }
        catch {
            return undefined;
        }
    };
    const storeWorkerLaneGuard = (key, outcome) => {
        if (workerLaneGuards.size >= 512) {
            const oldest = workerLaneGuards.keys().next().value;
            if (oldest !== undefined)
                workerLaneGuards.delete(oldest);
        }
        workerLaneGuards.set(key, outcome);
    };
    const laneArgsIdentity = (exec, turn, checkpointRoot) => {
        let args = '';
        try {
            args = JSON.stringify(exec.arguments ?? null) ?? '';
        }
        catch {
            args = String(exec.callId ?? exec.name);
        }
        return createHash('sha256')
            .update(`${exec.name}\u0000${String(turn ?? '')}\u0000${checkpointRoot}\u0000${args}`)
            .digest('hex');
    };
    /**
     * Resolve the tagged lane start in the background: execution-service reads,
     * plan-file reads and checkpoint scans never run inside the handler.
     */
    const prepareWorkerLaneTarget = (workspace, session, turn, args, checkpointRoot, requestedGeneration, key, identity, callId, effectiveCwd) => {
        if (workerLaneStartTargetPreparing.has(key) || pluginDisposed)
            return;
        workerLaneStartTargetPreparing.add(key);
        backgroundTask(workspace, 'worker-lane-target', async () => {
            try {
                let outcome;
                try {
                    outcome = {
                        identity,
                        target: await laneStartTarget(workspace, session, turn, args, checkpointRoot),
                    };
                }
                catch (error) {
                    outcome =
                        error instanceof LaneRootStoreError
                            ? {
                                identity,
                                target: undefined,
                                denyReason: `lane root guard: the root reservation could not be verified or committed (${error.message}); the write start was not launched.`,
                            }
                            : { identity, target: undefined };
                }
                if (pluginDisposed || sessionGeneration(session) !== requestedGeneration)
                    return;
                if (workerLaneStartTargets.size >= 512) {
                    const oldest = workerLaneStartTargets.keys().next().value;
                    if (oldest !== undefined)
                        workerLaneStartTargets.delete(oldest);
                }
                workerLaneStartTargets.set(key, outcome);
                // A write lane reserves its verified root without waiting for the retry.
                const target = outcome.target;
                if (target !== undefined &&
                    target.mode === 'write' &&
                    target.cwd !== undefined &&
                    sessionGeneration(session) === requestedGeneration) {
                    prepareWorkerLaneRoot(workspace, session, requestedGeneration, key, target, callId, effectiveCwd, target.cwd, workerLaneGuardIdentityKey(effectiveCwd, target.cwd, target));
                }
            }
            finally {
                workerLaneStartTargetPreparing.delete(key);
            }
        });
    };
    const rememberPendingLaneStart = (session, callId, target, root, store) => {
        // Read the current queue at insertion time: concurrent starts on
        // different roots must not overwrite each other.
        const current = pendingLaneStarts.get(session) ?? [];
        pendingLaneStarts.set(session, [
            ...current.filter((entry) => entry.callId !== callId),
            {
                ...target,
                callId,
                ...(root === undefined ? {} : { root }),
                ...(store === undefined ? {} : { store }),
            },
        ]);
    };
    const forgetPendingLaneStart = (session, callId) => {
        const current = pendingLaneStarts.get(session) ?? [];
        const left = current.filter((entry) => entry.callId !== callId);
        if (left.length === 0)
            pendingLaneStarts.delete(session);
        else
            pendingLaneStarts.set(session, left);
    };
    /**
     * Verify the write lane's sibling checkout and reserve its canonical root in
     * the background. The handler only consumes the prepared outcome; Git and
     * lane-store waits stay off the handler.
     */
    const prepareWorkerLaneRoot = (workspace, session, requestedGeneration, key, target, callId, effectiveCwd, cwd, identityKey) => {
        if (workerLaneGuardPreparing.has(key) || pluginDisposed)
            return;
        workerLaneGuardPreparing.add(key);
        backgroundTask(workspace, 'worker-lane-root', async () => {
            try {
                let outcome;
                try {
                    const effectiveCwdReal = await canonicalLanePath(effectiveCwd);
                    if (effectiveCwdReal === undefined) {
                        outcome = {
                            identityKey,
                            kind: 'deny',
                            reason: `lane root guard: lane "${target.laneKey}" runs in write mode but the lead session checkout could not be resolved; the write start was not launched.`,
                        };
                    }
                    else {
                        const checked = await linkedWorktreeRoot(effectiveCwd, cwd);
                        if ('reason' in checked) {
                            outcome = {
                                identityKey,
                                kind: 'deny',
                                reason: `lane root guard: lane "${target.laneKey}" runs in write mode but ${checked.reason}; a write lane needs its own linked worktree of this repository. Nothing was started.`,
                            };
                        }
                        else {
                            try {
                                if (cancelledLaneStarts.has(`${session}\u0000${callId}`)) {
                                    outcome = {
                                        identityKey,
                                        kind: 'deny',
                                        verifiedRoot: checked.root,
                                        reason: 'lane root guard: the lane start was cancelled before dispatch. Nothing was started.',
                                    };
                                }
                                else {
                                    // Reserve in the verified worker checkout's repository store: a nested
                                    // repository's worktree must not be reserved in the lead's store.
                                    const reserved = await reserveLaneRoot(workspace, {
                                        root: checked.root,
                                        callId,
                                        laneKey: target.laneKey,
                                        session,
                                        ...(target.change === '' ? {} : { change: target.change }),
                                        lane: target.planTag ?? target.laneKey,
                                    }, { store: checked.root });
                                    if (cancelledLaneStarts.has(`${session}\u0000${callId}`)) {
                                        if (reserved.ok) {
                                            await releaseLaneRoot(workspace, callId, session, reserved.store).catch(() => undefined);
                                        }
                                        forgetPendingLaneStart(session, callId);
                                        outcome = {
                                            identityKey,
                                            kind: 'deny',
                                            verifiedRoot: checked.root,
                                            reason: 'lane root guard: the lane start was cancelled before dispatch. Nothing was started.',
                                        };
                                    }
                                    else if (!reserved.ok) {
                                        forgetPendingLaneStart(session, callId);
                                        outcome = {
                                            identityKey,
                                            kind: 'deny',
                                            verifiedRoot: checked.root,
                                            reason: `lane root guard: lane "${target.laneKey}" cannot start in that root: ${reserved.reason}. Nothing was started.`,
                                        };
                                    }
                                    else {
                                        rememberPendingLaneStart(session, callId, target, checked.root, reserved.store);
                                        outcome = {
                                            identityKey,
                                            kind: 'continue',
                                            effectiveCwdReal,
                                            verifiedRoot: checked.root,
                                            verifiedStore: reserved.store,
                                        };
                                    }
                                }
                            }
                            catch (error) {
                                forgetPendingLaneStart(session, callId);
                                const detail = error instanceof LaneRootStoreError ? error.message : String(error);
                                outcome = {
                                    identityKey,
                                    kind: 'deny',
                                    verifiedRoot: checked.root,
                                    reason: `lane root guard: the root reservation could not be verified or committed (${detail}); the write start was not launched.`,
                                };
                            }
                        }
                    }
                }
                catch (error) {
                    outcome =
                        error instanceof LaneRootStoreError
                            ? {
                                identityKey,
                                kind: 'deny',
                                reason: `lane root guard: the root reservation could not be verified or committed (${error.message}); the write start was not launched.`,
                            }
                            : {
                                identityKey,
                                kind: 'deny',
                                reason: `lane root guard: the write lane checkout could not be verified (${error instanceof Error ? error.message : String(error)}); the write start was not launched.`,
                            };
                }
                if (pluginDisposed || sessionGeneration(session) !== requestedGeneration)
                    return;
                storeWorkerLaneGuard(key, outcome);
            }
            finally {
                workerLaneGuardPreparing.delete(key);
            }
        });
    };
    /**
     * Recheck a prepared allow against the live canonical paths in the
     * background: a junction/symlink retarget between preparation and retry must
     * never reuse the earlier allow.
     */
    const revalidateWorkerLaneGuard = (workspace, session, requestedGeneration, key, target, callId, effectiveCwd, cwd, identityKey, prepared) => {
        if (workerLaneGuardRevalidating.has(key) || pluginDisposed)
            return;
        workerLaneGuardRevalidating.add(key);
        backgroundTask(workspace, 'worker-lane-recheck', async () => {
            try {
                const retryEffectiveReal = await canonicalLanePath(effectiveCwd);
                const retryTargetReal = await canonicalLanePath(resolve(effectiveCwd, cwd));
                if (pluginDisposed || sessionGeneration(session) !== requestedGeneration)
                    return;
                if (retryEffectiveReal !== undefined &&
                    retryEffectiveReal === prepared.effectiveCwdReal &&
                    retryTargetReal !== undefined &&
                    retryTargetReal === prepared.verifiedRoot) {
                    const pending = (pendingLaneStarts.get(session) ?? []).find((entry) => entry.callId === callId);
                    if (pending !== undefined &&
                        pending.root === prepared.verifiedRoot &&
                        pending.store === prepared.verifiedStore &&
                        pending.laneKey === target.laneKey &&
                        pending.fingerprint === target.fingerprint &&
                        pending.mode === target.mode &&
                        pending.change === target.change &&
                        pending.planTag === target.planTag &&
                        pending.cwd === target.cwd) {
                        storeWorkerLaneGuard(key, { ...prepared, revalidated: true });
                        return;
                    }
                }
                forgetPendingLaneStart(session, callId);
                prepareWorkerLaneRoot(workspace, session, requestedGeneration, key, target, callId, effectiveCwd, cwd, identityKey);
            }
            finally {
                workerLaneGuardRevalidating.delete(key);
            }
        });
    };
    // The lane write-root guard: a tagged write lane must name its own sibling
    // checkout, and the first pending start reserves that canonical root. The
    // reservation record is the one goal-continuity reads too, so the same call
    // is accepted by both installed guards.
    listenEngine(() => measuredOn('tools/pre-execute', async (exec, next) => {
        try {
            const agent = exec.agent;
            if (agent === undefined)
                return await next();
            const activeWorkspace = workspaceFor(services, agent.session);
            if (activeWorkspace === undefined)
                return await next();
            // A send_message to a settled tagged writer cold-resumes it in its old
            // checkout; the lookup runs in the background and the handler consumes
            // the prepared outcome without awaiting the lane store.
            if (exec.name === 'send_message' && isRecord(exec.arguments)) {
                const sessionId = String(agent.session.id);
                const generation = sessionGeneration(sessionId);
                const key = sendMessageLaneGuardKey(activeWorkspace, sessionId, generation, exec);
                const prepared = sendMessageLaneGuards.get(key);
                if (prepared !== undefined) {
                    sendMessageLaneGuards.delete(key);
                    if (prepared.resumeKey !== undefined) {
                        const resumed = pendingLaneResumes.get(prepared.resumeKey);
                        if (resumed !== undefined) {
                            pendingLaneResumes.set(prepared.resumeKey, {
                                ...resumed,
                                requestedCallId: String(exec.callId),
                            });
                        }
                    }
                    if (prepared.kind === 'deny') {
                        return {
                            kind: 'deny',
                            reason: prepared.reason ?? 'lane root guard refused the call; nothing was sent.',
                        };
                    }
                    return await next();
                }
                prepareSendMessageLaneGuard(exec, agent, activeWorkspace, sessionId, generation, key);
                return {
                    kind: 'deny',
                    reason: 'workflows state is being prepared; retry the call',
                };
            }
            if (!WORKER_TOOL_NAMES.has(exec.name))
                return await next();
            if (typeof exec.arguments !== 'object' || exec.arguments === null)
                return await next();
            const tags = startTagsOf(exec.arguments);
            // Two tags assign nothing; deny before a writer can reach the lead root.
            if (tags.length > 1) {
                return {
                    kind: 'deny',
                    reason: 'lane root guard: a worker start may carry exactly one lane tag; keep exactly one tag so a write lane gets its own sibling checkout. Nothing was started.',
                };
            }
            if (tags.length === 0)
                return await next();
            const workspace = workspaceFor(services, agent.session);
            if (workspace === undefined)
                return await next();
            const session = String(agent.session.id);
            const effectiveCwd = sessionCwd(services, agent.session);
            const sessionTurn = turns.get(session);
            const checkpointRoot = agent.session.header.cwd ?? workspace;
            const callId = String(exec.callId);
            const generation = sessionGeneration(session);
            const key = `${workspaceStoreKey(workspace)}\u0000${session}\u0000${String(generation)}\u0000${exec.name}\u0000${callId}`;
            const identity = laneArgsIdentity(exec, sessionTurn, checkpointRoot);
            const preparedTarget = workerLaneStartTargets.get(key);
            if (preparedTarget === undefined || preparedTarget.identity !== identity) {
                if (preparedTarget !== undefined)
                    workerLaneStartTargets.delete(key);
                prepareWorkerLaneTarget(workspace, session, sessionTurn, exec.arguments, checkpointRoot, generation, key, identity, callId, effectiveCwd);
                return {
                    kind: 'deny',
                    reason: 'workflows state is being prepared; retry the call',
                };
            }
            workerLaneStartTargets.delete(key);
            if (preparedTarget.denyReason !== undefined) {
                return { kind: 'deny', reason: preparedTarget.denyReason };
            }
            const target = preparedTarget.target;
            if (target === undefined)
                return await next();
            if (target.mode !== 'write') {
                rememberPendingLaneStart(session, callId, target);
                return await next();
            }
            if (target.cwd === undefined) {
                return {
                    kind: 'deny',
                    reason: `lane root guard: lane "${target.laneKey}" runs in write mode and needs a cwd that resolves to its own sibling checkout; the lead root stays reserved for read lanes. Nothing was started.`,
                };
            }
            const identityKey = workerLaneGuardIdentityKey(effectiveCwd, target.cwd, target);
            const prepared = workerLaneGuards.get(key);
            if (prepared !== undefined) {
                workerLaneGuards.delete(key);
                if (prepared.identityKey === identityKey) {
                    if (prepared.kind === 'deny') {
                        return {
                            kind: 'deny',
                            reason: prepared.reason ?? 'lane root guard refused the call; nothing was sent.',
                        };
                    }
                    if (prepared.revalidated === true) {
                        const pending = (pendingLaneStarts.get(session) ?? []).find((entry) => entry.callId === callId);
                        if (pending !== undefined &&
                            pending.root === prepared.verifiedRoot &&
                            pending.store === prepared.verifiedStore &&
                            pending.laneKey === target.laneKey &&
                            pending.fingerprint === target.fingerprint &&
                            pending.mode === target.mode &&
                            pending.change === target.change &&
                            pending.planTag === target.planTag &&
                            pending.cwd === target.cwd) {
                            return await next();
                        }
                    }
                    else if (prepared.verifiedRoot !== undefined &&
                        prepared.effectiveCwdReal !== undefined) {
                        // Re-resolve the canonical paths in the background at retry: a
                        // junction/symlink retarget leaves the argument string unchanged
                        // while the actual checkout moves, so only the canonical root
                        // may authorize launch.
                        revalidateWorkerLaneGuard(workspace, session, generation, key, target, callId, effectiveCwd, target.cwd, identityKey, prepared);
                        return {
                            kind: 'deny',
                            reason: 'workflows state is being prepared; retry the call',
                        };
                    }
                }
                // The prepared allow is bound to a verified root and exact destination:
                // a replay with another cwd/lane identity or a retargeted canonical root
                // is discarded, never allowed; a missing verified root fails closed too.
                forgetPendingLaneStart(session, callId);
            }
            prepareWorkerLaneRoot(workspace, session, generation, key, target, callId, effectiveCwd, target.cwd, identityKey);
            return {
                kind: 'deny',
                reason: 'workflows state is being prepared; retry the call',
            };
        }
        catch (error) {
            if (error instanceof LaneRootStoreError) {
                return {
                    kind: 'deny',
                    reason: `lane root guard: the root reservation could not be verified or committed (${error.message}); the write start was not launched.`,
                };
            }
            return await next();
        }
    }));
    /**
     * The active changes a session is involved in at one close: its tracked
     * writes, the persisted involvement, and the changes its observed writes
     * name. A persisted involvement outlives the change's archive, so an archived
     * change is not involved. `complete` is false when the record or the active
     * set could not be read, so a fail-closed caller can retry instead of reading
     * it as no involvement while the close gates keep the known changes.
     */
    const involvedChangesOf = async (workspace, session, turn) => {
        const tracked = new Set(involvedChangesBySession.get(`${workspace}\0${session}`) ?? []);
        for (const change of attributedChangeNames(workspace, sessionToolCalls.get(session) ?? [], turn)) {
            tracked.add(change);
        }
        const stored = await readInvolvementResult(workspace, session);
        const active = await activeChangeNamesResult(workspace);
        const snapshot = involvementSnapshot([...tracked], stored, active);
        if (active !== undefined)
            return snapshot;
        // The active list is unreadable: keep a name only while its own change
        // directory still exists, so an archived name from a stale record cannot
        // demand work from the close gates. The snapshot stays incomplete, so the
        // goal guard still refuses it.
        const known = new Set();
        for (const change of snapshot.changes) {
            try {
                await stat(join(workspace, 'openspec', 'changes', change));
                known.add(change);
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    known.add(change);
            }
        }
        return { changes: known, complete: false };
    };
    /**
     * The engine-owned gate refusals for one turn close. Both gates are owned by
     * the engine; only the checkpoint and verification definitions keep a legacy
     * source.
     */
    const ownedGateRefusal = async (workspace, session, turn, agent) => {
        const calls = sessionToolCalls.get(session) ?? [];
        const metrics = turnMetrics.get(session);
        const changes = (await involvedChangesOf(workspace, session, turn)).changes;
        if (changes.size === 0)
            return undefined;
        // An owned gate acts only when the tracked report certifies its replayed
        // cases; an uncertified gate refuses the close instead of passing silently.
        const texts = [];
        const parity = readParityReport();
        for (const group of ['task-progress', 'lane-assignment']) {
            const issue = retiredGateIssue(parity.report, parity.error, shippedParityReportPath(), group);
            if (issue !== undefined)
                texts.push(`rule "${group}": ${issue}`);
        }
        if (texts.length > 0)
            return texts.join('\n');
        // A shell edit leaves no write observation; compare the implementation state
        // the turn started from with the state at this close.
        const baseline = baselineFingerprintOf(session, turn);
        const baselineFingerprint = baseline.fingerprint;
        const currentFingerprint = baseline.uncertain || baselineFingerprint === undefined
            ? undefined
            : await implementationFingerprint(workspace, defaultGit);
        const implementationChanged = baseline.uncertain ||
            (currentFingerprint !== undefined && currentFingerprint !== baselineFingerprint);
        const codeChanged = implementationChanged ||
            codeChangedThisTurn(calls, workspace, turn) ||
            (metrics?.turn === turn && metrics.lastWriteAt !== undefined);
        // The task-review evidence and the note are read from the workflow stores.
        for (const change of [...changes].sort()) {
            // The tick that completed this change's task may already be evicted from
            // the bounded observation buffer; the host retained its ids this turn.
            const retainedTicks = metrics !== undefined && metrics.turn === turn ? metrics.ticked.get(change) : undefined;
            try {
                const decision = await evaluateOwnedProgressGate({
                    workspace,
                    change,
                    calls,
                    turn,
                    codeChanged,
                    ...(retainedTicks === undefined ? {} : { retainedTicks: [...retainedTicks] }),
                });
                if (decision.decision === 'refuse' && decision.steer !== undefined) {
                    texts.push(decision.steer);
                }
                const decisions = new Map();
                await pruneLaneDecisions(workspace, change, decisions, { session });
                const laneText = await ownedLaneRefusal(workspace, session, change, turn, calls, codeChanged, retainedTicks, agent);
                if (laneText !== undefined)
                    texts.push(laneText);
            }
            catch (error) {
                // A gate that cannot evaluate its evidence fails open like the legacy
                // gate: the failure is visible, and the turn is not trapped.
                publishListenerError(workspace, error);
            }
        }
        return texts.length === 0 ? undefined : texts.join('\n');
    };
    const evaluateTurnCloseRules = async (payload, steer, expectedGeneration) => {
        try {
            if (payload.agent.session.header.origin === 'subagent')
                return;
            const liveSessionId = String(payload.agent.session.id);
            if (expectedGeneration !== sessionGeneration(liveSessionId) || pluginDisposed)
                return;
            // A user stop wins over every gate: nothing is dispatched or submitted
            // after it, and an already submitted message is revoked from the inbox
            // when the turn's signal aborts (design D11). A host without the signal
            // keeps the pre-existing behavior.
            const stopSignal = payload.signal;
            const stopKey = `${String(payload.agent.session.id)}\u0000${String(payload.turn)}`;
            const stopSessionId = String(payload.agent.session.id);
            const stopWorkspace = workspaceFor(services, payload.agent.session);
            const stopManagedForTurn = () => {
                if (stopWorkspace !== undefined)
                    stopManagedExecution(stopWorkspace, stopSessionId);
            };
            const markTurnStopped = () => {
                markStopped(stopKey);
                stopManagedForTurn();
            };
            if (stopSignal?.aborted === true)
                markTurnStopped();
            else
                stopSignal?.addEventListener('abort', markTurnStopped, { once: true });
            // A function, not a narrowed property read: an abort can land during any
            // await of this listener.
            const stopped = () => pluginDisposed ||
                stopSignal?.aborted === true ||
                turnCancelled(liveSessionId, payload.turn) ||
                expectedGeneration !== sessionGeneration(liveSessionId);
            if (stopped()) {
                if (stopWorkspace !== undefined && executionService.enabled) {
                    await executionService
                        .stopSession(stopWorkspace, stopSessionId, 'owner_stop')
                        .catch(() => undefined);
                }
                return;
            }
            // Capture the session lifecycle before any await: a disposal and
            // recreation during the queue/auth/store waits must abandon this close.
            const sessionGenerationAtEntry = expectedGeneration;
            if (sessionGenerationAtEntry !== sessionGeneration(String(payload.agent.session.id)))
                return;
            const turnRequestedAt = journal.time();
            const workspace = workspaceFor(services, payload.agent.session);
            if (workspace === undefined)
                return;
            // The journal record that creates an observational run is queued before
            // this listener; settle it so a run created by this stop is advanced now.
            await ensureAuth();
            const auth = storedAuth;
            const ownerIntakeHandle = ownerIntakeFor(workspace);
            void ownerIntakeHandle.intake.start().catch(() => undefined);
            if (ownerIntakeHandle.storage.ownershipBusy) {
                void refreshOwnerIntakeReadOnly(workspace).catch(() => undefined);
            }
            if (stopped())
                return;
            const intakeRefusal = ownerIntakeCheck(workspace, liveSessionId, 'close');
            if (intakeRefusal !== undefined) {
                // Suppress repeated owner-intake close messages per turn without
                // spending the review budget or skipping other close obligations.
                const bound = definitionsRegistry.installed('task-review')?.definition.settings.maxBlocks ?? 3;
                const delivery = reviewDeliveryFor(ownerIntakeCloseRefusals, liveSessionId, payload.turn, bound);
                if (delivery.remaining() > 0) {
                    steer(intakeRefusal);
                    delivery.spend();
                    return;
                }
            }
            if (auth === undefined) {
                const bound = definitionsRegistry.installed('task-review')?.definition.settings.maxBlocks ?? 3;
                const delivery = reviewDeliveryFor(ownerIntakeCloseRefusals, liveSessionId, payload.turn, bound);
                if (delivery.remaining() > 0) {
                    steer('the close is refused: the workflows host key is unavailable, so owner intake cannot be verified; retry the close after the host key is available');
                    delivery.spend();
                }
                return;
            }
            const definitions = await definitionsFor(workspace);
            const snapshot = await stableRunsCached(workspace, auth);
            if (sessionGenerationAtEntry !== sessionGeneration(String(payload.agent.session.id))) {
                // The session ended while this close awaited its queue or store; the
                // new agent owns the next close, not this stale one.
                await refreshPromptRuns(workspace);
                return;
            }
            if (stopped()) {
                // The user stopped the turn during the wait: persist nothing, start
                // nothing, and let the next turn own the obligation.
                await refreshPromptRuns(workspace);
                return;
            }
            if (!snapshot.stable) {
                // Never dispatch or persist from a listing a cancel/dispose can race.
                // Fail open like an internal error; the next stop retries the read.
                await refreshPromptRuns(workspace);
                return;
            }
            // The snapshot array is shared with the cache: copy before settling it.
            const runs = [...snapshot.runs];
            const runGenerationsAtRead = snapshot.generations;
            const sessionGenerationAtRead = sessionGenerationAtEntry;
            const sessionId = String(payload.agent.session.id);
            // The turn-start implementation baseline runs in the background; settle it
            // here so a shell-only code edit is still visible to the close gates.
            const pendingBaseline = implementationBaseline.get(sessionId);
            if (pendingBaseline?.turn === payload.turn && pendingBaseline.pending !== undefined) {
                await pendingBaseline.pending.catch(() => undefined);
            }
            if (stopped()) {
                await refreshPromptRuns(workspace);
                return;
            }
            // A recovered task review whose coverage became complete after startup
            // still owes its completion; the close reclaims it across sessions.
            const reclaimed = await reclaimRecoveredRuns(workspace, sessionId, auth, definitions, runs, stopped);
            for (const [id, settled] of reclaimed) {
                const index = runs.findIndex((entry) => entry.id === id);
                if (index !== -1)
                    runs.splice(index, 1, settled);
            }
            // A later code write invalidates a completed verification for the same
            // turn; reopen the run so a fresh check is required before the close.
            const verifyWriteAt = turnMetrics.get(sessionId)?.turn === payload.turn
                ? turnMetrics.get(sessionId)?.lastWriteAt
                : undefined;
            if (verifyWriteAt !== undefined) {
                const bufferCheckAt = (sessionShellResults.get(sessionId) ?? [])
                    .filter((result) => result.foreground &&
                    result.ok !== false &&
                    result.exitCode === 0 &&
                    result.aborted !== true &&
                    result.signal === undefined &&
                    result.timedOut !== true &&
                    result.sandboxDenied !== true &&
                    verifySettings.commands.some((configured) => commandMatches(configured, result.command)) &&
                    (result.cwd === undefined || sameCheckDirectory(result.cwd, workspace)))
                    .map((result) => result.at)
                    .sort((left, right) => right - left)[0];
                const metricsCheckAt = turnMetrics.get(sessionId)?.lastCheckAt;
                const checkTimes = [bufferCheckAt, metricsCheckAt].filter((entry) => entry !== undefined);
                const lastCheckAt = checkTimes.length === 0 ? undefined : Math.max(...checkTimes);
                const completedVerify = runs.find((run) => run.definition.id === 'verify' &&
                    run.session === sessionId &&
                    run.status === 'completed' &&
                    Number(run.dedupeKey?.split('\u0000').at(-1)) === payload.turn);
                if (completedVerify !== undefined &&
                    (lastCheckAt === undefined || verifyWriteAt > lastCheckAt)) {
                    const reopened = {
                        ...completedVerify,
                        status: 'running',
                        updatedAt: journal.time(),
                        steps: completedVerify.steps.map((step) => ({
                            ...Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'evidence' && key !== 'reason')),
                            state: 'open',
                            steers: 0,
                        })),
                    };
                    const persisted = await persistRun(workspace, reopened, auth, runGenerationsAtRead.get(completedVerify.id), sessionGenerationAtRead, completedVerify.updatedAt, stopped);
                    runs.splice(runs.indexOf(completedVerify), 1, persisted);
                }
            }
            const eligible = runs.filter((run) => run.session === sessionId &&
                (run.status === 'running' ||
                    run.status === 'blocked' ||
                    // A terminal task-review run still owns its change's completion
                    // coverage, so the close cannot skip it after exhaustion.
                    (run.definition.id === 'task-review' && run.status === 'failed')));
            const ownerId = mainStepOwners.get(sessionId);
            const owner = ownerId === undefined ? undefined : eligible.find((run) => run.id === ownerId);
            if (ownerId !== undefined && owner === undefined)
                mainStepOwners.delete(sessionId);
            const ordered = owner === undefined ? eligible : [owner, ...eligible.filter((run) => run.id !== owner.id)];
            const legacy = legacySignalState();
            const workflowOwnsCheckpoint = !legacy.enabled.has('goal-continuity/work_checkpoint');
            const checkpointObservations = (session) => (sessionToolCalls.get(session) ?? []).map((call) => ({
                toolName: call.name,
                arguments: call.arguments,
                ok: call.ok,
                ...(call.at === undefined ? {} : { at: call.at }),
                ...(call.detail === undefined ? {} : { detail: call.detail }),
                ...(call.seq === undefined ? {} : { seq: call.seq }),
                ...(call.callId === undefined ? {} : { callId: call.callId }),
            }));
            const checkpointFreshness = (session, turn) => {
                const calls = (sessionToolCalls.get(session) ?? []).filter((call) => call.name === 'work_checkpoint' && call.ok && call.turn === turn);
                const last = calls.at(-1);
                const steps = turnSteps.get(session) ?? 0;
                return {
                    fresh: last !== undefined && steps - (last.step ?? 0) < checkpointApplicability.stepInterval,
                    ...(last?.at === undefined ? {} : { checkpointAt: last.at }),
                };
            };
            const workerToolVisible = (agent) => {
                try {
                    const tools = ctx.get('tools');
                    return ['subagent', 'subagent_fork', 'spawn_teammate', 'workflow'].some((name) => tools?.get?.(name, agent) !== undefined);
                }
                catch {
                    return true;
                }
            };
            const replyEvidence = (() => {
                let continuity;
                try {
                    continuity = ctx.get('goalContinuityStatus');
                }
                catch {
                    continuity = undefined;
                }
                let events;
                try {
                    events = payload.agent.session.snapshotEvents();
                }
                catch {
                    return { replies: [] };
                }
                if (!Array.isArray(events))
                    return { replies: [] };
                const checkpointCalls = new Set();
                const askCalls = new Set();
                // The question ids from the sent ask, so a reply that skips a sibling
                // still proves the full question set the close must cover.
                const askQuestionIdsByCall = new Map();
                /** Asks whose timed result is still pending; a later reply settles one. */
                const pendingAskCalls = new Set();
                const replies = [];
                /** The last successful checkpoint in each turn: its call and optional digest. */
                const lastCheckpointByTurn = new Map();
                let turn = 0;
                let checkpointOrder;
                let lastDirectMessageSeq;
                /** The plan named by the last successful checkpoint call in this scan. */
                let lastPlan;
                const checkpointPlanCalls = new Map();
                /** The text blocks of one message content array. */
                const textOf = (content) => Array.isArray(content)
                    ? content
                        .map((block) => typeof block === 'object' &&
                        block !== null &&
                        block.type === 'text' &&
                        typeof block.text === 'string'
                        ? block.text
                        : '')
                        .join('')
                    : '';
                /** The question ids one answer batch names; a non-JSON text names none. */
                const answerIdsOf = (text) => {
                    try {
                        const value = JSON.parse(text);
                        if (typeof value !== 'object' ||
                            value === null ||
                            !Array.isArray(value.answers)) {
                            return undefined;
                        }
                        return (value.answers ?? [])
                            .map((entry) => typeof entry === 'object' && entry !== null
                            ? entry.id
                            : undefined)
                            .filter((entry) => typeof entry === 'string');
                    }
                    catch {
                        return undefined;
                    }
                };
                /** The questions one answer batch actually answered (a skip has no choice). */
                const selectedIdsOf = (text) => {
                    try {
                        const value = JSON.parse(text);
                        if (!isRecord(value) || !Array.isArray(value.answers)) {
                            return undefined;
                        }
                        return value.answers
                            .filter((entry) => isRecord(entry) &&
                            typeof entry.id === 'string' &&
                            ((Array.isArray(entry.selected) && entry.selected.length > 0) ||
                                (typeof entry.custom === 'string' && entry.custom.trim() !== '')))
                            .map((entry) => entry.id);
                    }
                    catch {
                        return undefined;
                    }
                };
                /** One answer batch parsed the way the goal host hashes it. */
                const answerDigestOfText = (text) => {
                    try {
                        const value = JSON.parse(text);
                        if (!isRecord(value) || !Array.isArray(value.answers)) {
                            return undefined;
                        }
                        const answers = [];
                        for (const raw of value.answers) {
                            if (!isRecord(raw) || typeof raw.id !== 'string')
                                return undefined;
                            const selected = Array.isArray(raw.selected)
                                ? raw.selected.filter((entry) => typeof entry === 'string')
                                : [];
                            answers.push({
                                id: raw.id,
                                selected,
                                custom: typeof raw.custom === 'string' ? raw.custom : '',
                            });
                        }
                        return createHash('sha256')
                            .update(JSON.stringify([...answers]
                            .map((answer) => ({
                            id: answer.id,
                            selected: [...answer.selected],
                            custom: answer.custom,
                        }))
                            .sort((left, right) => left.id.localeCompare(right.id))))
                            .digest('hex')
                            .slice(0, 32);
                    }
                    catch {
                        return undefined;
                    }
                };
                /** The question ids one sent `ask_user_question` arguments value names. */
                const askedIdsOf = (raw) => {
                    try {
                        const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
                        if (typeof value !== 'object' ||
                            value === null ||
                            !Array.isArray(value.questions)) {
                            return undefined;
                        }
                        return (value.questions ?? [])
                            .map((entry) => typeof entry === 'object' && entry !== null
                            ? entry.id
                            : undefined)
                            .filter((entry) => typeof entry === 'string');
                    }
                    catch {
                        return undefined;
                    }
                };
                // The goal-creation boundary limits which questions belong to this goal;
                // checkpoint and direct-message order spans the whole session, so a goal
                // created after a revocation cannot hide it from the close.
                let start = 0;
                for (let index = 0; index < events.length; index += 1) {
                    const event = events[index];
                    if (event?.type === 'goal/change' && event.data?.operation === 'create') {
                        start = index + 1;
                    }
                }
                for (let index = 0; index < events.length; index += 1) {
                    const event = events[index];
                    if (event?.type === 'turn/start') {
                        if (typeof event.data?.turn === 'number')
                            turn = event.data.turn;
                        continue;
                    }
                    if (event?.type === 'tool/call') {
                        if (event.data?.name === 'work_checkpoint') {
                            const callId = String(event.data.callId);
                            checkpointCalls.add(callId);
                            try {
                                const raw = typeof event.data.arguments === 'string'
                                    ? JSON.parse(event.data.arguments)
                                    : event.data.arguments;
                                if (isRecord(raw)) {
                                    const outcome = typeof raw.outcome === 'string' ? raw.outcome : undefined;
                                    const bottleneck = isRecord(raw.bottleneck) ? raw.bottleneck : undefined;
                                    const action = bottleneck !== undefined && typeof bottleneck.action === 'string'
                                        ? bottleneck.action
                                        : undefined;
                                    const id = bottleneck !== undefined && typeof bottleneck.id === 'string'
                                        ? bottleneck.id
                                        : undefined;
                                    if (action !== undefined || id !== undefined || outcome === 'done') {
                                        checkpointPlanCalls.set(callId, {
                                            ...(action === undefined ? {} : { action }),
                                            ...(id === undefined ? {} : { id }),
                                            ...(outcome === undefined ? {} : { outcome }),
                                        });
                                    }
                                }
                            }
                            catch {
                                // An unreadable plan names no live dependency.
                            }
                        }
                        else if (event.data?.name === 'ask_user_question' && index >= start) {
                            const callId = String(event.data.callId);
                            askCalls.add(callId);
                            const asked = askedIdsOf(event.data?.arguments);
                            if (asked !== undefined && asked.length > 0) {
                                askQuestionIdsByCall.set(callId, asked);
                            }
                        }
                        continue;
                    }
                    if (event?.type === 'tool/result') {
                        const callId = String(event.data?.message?.toolCallId);
                        if (event.data?.message?.isError !== true && checkpointCalls.has(callId)) {
                            checkpointOrder = index;
                            const plan = checkpointPlanCalls.get(callId);
                            // A done plan has no live dependency; it must not inherit the
                            // previous plan's user_decision bottleneck.
                            lastPlan = plan?.outcome === 'done' ? undefined : (plan ?? lastPlan);
                            const digest = /Decision digest ([a-f0-9]{64})/u.exec(textOf(event.data?.message?.content))?.[1];
                            // Replace the whole entry: a later call without a digest must not
                            // inherit the previous call's digest.
                            lastCheckpointByTurn.set(turn, {
                                callId,
                                ...(digest === undefined ? {} : { digest }),
                                order: index,
                            });
                            continue;
                        }
                        if (index < start)
                            continue;
                        if (event.data?.message?.isError === true || !askCalls.has(callId))
                            continue;
                        const contentText = textOf(event.data?.message?.content);
                        const answered = answerIdsOf(contentText);
                        if (answered !== undefined) {
                            pendingAskCalls.delete(callId);
                            const answerDigest = answerDigestOfText(contentText);
                            replies.push({
                                askCallId: callId,
                                order: index,
                                seq: typeof event.seq === 'number'
                                    ? event.seq
                                    : index,
                                questionIds: askQuestionIdsByCall.get(callId) ?? answered,
                                answeredIds: selectedIdsOf(contentText) ?? [],
                                ...(answerDigest === undefined ? {} : { answerDigest }),
                                turn,
                            });
                        }
                        else if (/pending/iu.test(contentText)) {
                            pendingAskCalls.add(callId);
                        }
                        continue;
                    }
                    if (event?.type !== 'user/message')
                        continue;
                    const source = event.data?.source;
                    // A direct user message after the checkpoint revokes an answered
                    // decision; the close needs its event order to check that.
                    if (source?.kind === 'user') {
                        lastDirectMessageSeq = index;
                        continue;
                    }
                    if (index < start)
                        continue;
                    if (source?.kind !== 'user-question-reply' || source.callId === undefined)
                        continue;
                    pendingAskCalls.delete(source.callId);
                    // The reply carries its own answer batch: its question ids prove
                    // which questions it actually answered.
                    const replyText = typeof event.data?.text === 'string' ? event.data.text : textOf(event.data?.content);
                    const replyDigest = answerDigestOfText(replyText);
                    replies.push({
                        askCallId: source.callId,
                        order: index,
                        seq: typeof event.seq === 'number'
                            ? event.seq
                            : index,
                        questionIds: askQuestionIdsByCall.get(source.callId) ?? answerIdsOf(replyText) ?? [],
                        answeredIds: selectedIdsOf(replyText) ?? [],
                        ...(replyDigest === undefined ? {} : { answerDigest: replyDigest }),
                        turn,
                    });
                }
                /**
                 * The answered (ask, question) keys one saved turn checkpoint records,
                 * bound to the call the journal observed writing that turn's checkpoint
                 * and to its event order so an earlier write cannot settle a later answer.
                 */
                const savedAnswersByTurn = new Map();
                const savedAnswerKeys = (checkpointTurn) => {
                    if (savedAnswersByTurn.has(checkpointTurn)) {
                        return savedAnswersByTurn.get(checkpointTurn);
                    }
                    let saved;
                    try {
                        const record = readCheckpointRecord(workspace, `.dsh/work-checkpoints/${sessionHash(String(payload.agent.session.id))}/${String(checkpointTurn)}.json`);
                        const expected = lastCheckpointByTurn.get(checkpointTurn);
                        // The saved record must be the one the journal authenticated: the
                        // call id alone lets an edited record drop a selection and still pass.
                        if (record !== undefined &&
                            expected !== undefined &&
                            record.callId === expected.callId &&
                            expected.digest !== undefined &&
                            record.digest === expected.digest &&
                            checkpointRecordDigest(record) === expected.digest &&
                            Array.isArray(record.decisions)) {
                            const answers = new Map();
                            if (Array.isArray(record.decisionKeys)) {
                                const decisionKeys = record.decisionKeys;
                                for (const [position, entry] of record.decisions.entries()) {
                                    if (!isRecord(entry) || entry.kind !== 'answered')
                                        continue;
                                    if (typeof entry.askCallId !== 'string' || typeof entry.id !== 'string') {
                                        continue;
                                    }
                                    const key = decisionKeys[position];
                                    if (isRecord(key) &&
                                        typeof key.id === 'string' &&
                                        typeof key.askCallId === 'string' &&
                                        typeof key.answerSeq === 'number' &&
                                        Number.isSafeInteger(key.answerSeq) &&
                                        typeof key.answerDigest === 'string' &&
                                        /^[a-f0-9]{32}$/u.test(key.answerDigest)) {
                                        answers.set(`${key.askCallId}\u0000${key.id}`, {
                                            answerSeq: key.answerSeq,
                                            answerDigest: key.answerDigest,
                                        });
                                    }
                                }
                            }
                            if (answers.size > 0)
                                saved = { answers, order: expected.order };
                        }
                    }
                    catch {
                        saved = undefined;
                    }
                    savedAnswersByTurn.set(checkpointTurn, saved);
                    return saved;
                };
                /**
                 * Whether any verified amendment between the answer and this close
                 * recorded the reply: the answer turn's own checkpoint, a later turn's
                 * accepted amendment, or the durable acceptance the goal host keeps
                 * beside a replaced turn file.
                 */
                let reaskLinks;
                /** The reply's call and the confirmed re-asks linked to it, transitively. */
                const linkedCalls = (callId) => {
                    if (reaskLinks === undefined) {
                        let links = [];
                        try {
                            const raw = continuity?.reaskLinksFor?.(payload.agent);
                            if (Array.isArray(raw)) {
                                links = raw.filter((entry) => isRecord(entry) &&
                                    typeof entry.priorAskCallId === 'string' &&
                                    typeof entry.askCallId === 'string');
                            }
                        }
                        catch {
                            links = [];
                        }
                        reaskLinks = links;
                    }
                    const calls = [callId];
                    for (let pass = 0; pass < 8; pass += 1) {
                        let added = false;
                        for (const link of reaskLinks) {
                            if (calls.includes(link.priorAskCallId) && !calls.includes(link.askCallId)) {
                                calls.push(link.askCallId);
                                added = true;
                            }
                        }
                        if (!added)
                            break;
                    }
                    return calls;
                };
                const alreadySettled = (reply) => {
                    if (reply.turn === 0 || reply.turn === payload.turn)
                        return false;
                    if (reply.questionIds.length === 0)
                        return false;
                    // An unreadable acceptance journal is not an absent one: historical
                    // checkpoint receipts cannot close the question either.
                    try {
                        if (continuity?.amendmentJournalStateFor?.(payload.agent) === 'unreadable') {
                            return false;
                        }
                    }
                    catch {
                        return false;
                    }
                    const identity = (value) => createHash('sha256').update(value).digest('hex').slice(0, 32);
                    if (reply.questionIds.every((id) => {
                        try {
                            return linkedCalls(reply.askCallId).some((call) => continuity?.amendmentCoversFor?.(payload.agent, call, id) === true);
                        }
                        catch {
                            return false;
                        }
                    })) {
                        return true;
                    }
                    if (reply.answerDigest === undefined)
                        return false;
                    const answerSeq = reply.seq;
                    const answerDigest = reply.answerDigest;
                    for (let turn = reply.turn; turn <= payload.turn; turn += 1) {
                        const saved = savedAnswerKeys(turn);
                        // An earlier checkpoint cannot settle a later answer event.
                        if (saved === undefined || saved.order <= reply.order)
                            continue;
                        const calls = linkedCalls(reply.askCallId);
                        if (reply.questionIds.every((id) => calls.some((call) => {
                            const pair = saved.answers.get(`${identity(call)}\u0000${identity(id)}`);
                            return (pair !== undefined &&
                                pair.answerSeq === answerSeq &&
                                pair.answerDigest === answerDigest);
                        }))) {
                            return true;
                        }
                    }
                    return false;
                };
                return {
                    ...(checkpointOrder === undefined ? {} : { checkpointOrder }),
                    ...(lastDirectMessageSeq === undefined ? {} : { lastDirectMessageSeq }),
                    // Unfiltered answer events, so the close can order a revocation
                    // against the answer a receipt accepted.
                    answerOrders: replies.map((reply) => ({
                        askCallId: reply.askCallId,
                        order: reply.order,
                        ...(reply.seq === undefined ? {} : { seq: reply.seq }),
                        questionIds: reply.questionIds,
                    })),
                    ...(pendingAskCalls.size === 0
                        ? {}
                        : (() => {
                            // Only a pending ask the supervisor still holds blocks the
                            // close; an active assumed decision releases its questions.
                            const held = [...pendingAskCalls].filter((callId) => {
                                try {
                                    const raw = continuity?.heldQuestionIdsFor?.(payload.agent, callId);
                                    if (!Array.isArray(raw))
                                        return true;
                                    return raw.length > 0;
                                }
                                catch {
                                    return true;
                                }
                            });
                            return held.length === 0 ? {} : { pendingAsks: held };
                        })()),
                    replies: replies
                        .map((reply) => {
                        // The supervisor's own per-question hold is the authority: a
                        // released answer (revoked or epoch-invalid) is not demanded.
                        try {
                            const raw = continuity?.heldQuestionIdsFor?.(payload.agent, reply.askCallId);
                            if (Array.isArray(raw)) {
                                const held = raw.filter((id) => typeof id === 'string');
                                return {
                                    ...reply,
                                    questionIds: reply.questionIds.filter((id) => held.includes(id)),
                                };
                            }
                        }
                        catch {
                            // Fall through to the close's own best-effort revocation rule.
                        }
                        // A direct message revokes only the answered questions; skipped
                        // siblings stay required, and a revoked answered question stays
                        // only while the last plan still names it.
                        if (lastDirectMessageSeq === undefined || lastDirectMessageSeq <= reply.order) {
                            return reply;
                        }
                        const plan = lastPlan?.action === 'user_decision' ? lastPlan : undefined;
                        const keptAnswered = plan === undefined
                            ? []
                            : plan.id === reply.askCallId
                                ? reply.answeredIds
                                : reply.answeredIds.filter((id) => plan.id === id);
                        const skipped = reply.questionIds.filter((id) => !reply.answeredIds.includes(id));
                        return {
                            ...reply,
                            questionIds: [...new Set([...skipped, ...keptAnswered])],
                        };
                    })
                        .filter((reply) => reply.questionIds.length > 0)
                        .filter((reply) => !alreadySettled(reply))
                        .map(({ askCallId, order, questionIds }) => ({ askCallId, order, questionIds })),
                };
            })();
            const goalContinuity = optionalService('goalContinuityStatus');
            const effectiveDefaultOnPending = goalContinuity?.defaultOnPending === true;
            const isGoalEpoch = (value) => {
                if (typeof value !== 'object' || value === null)
                    return false;
                const epoch = value;
                return (typeof epoch.goalId === 'string' &&
                    typeof epoch.objectiveDigest === 'string' &&
                    typeof epoch.materialCounter === 'number');
            };
            const goalEpoch = (() => {
                try {
                    return goalContinuity?.epochFor?.(payload.agent);
                }
                catch {
                    return undefined;
                }
            })();
            const isReaskLinks = (value) => Array.isArray(value) &&
                value.every((entry) => typeof entry === 'object' &&
                    entry !== null &&
                    typeof entry.priorAskCallId === 'string' &&
                    typeof entry.askCallId === 'string');
            const reaskLinks = (() => {
                try {
                    return goalContinuity?.reaskLinksFor?.(payload.agent);
                }
                catch {
                    return undefined;
                }
            })();
            const checkpointOptions = async (turn) => {
                const managed = await executionService
                    .checkpointContext(workspace, sessionId, journal.time())
                    .catch(() => undefined);
                return {
                    ...checkpointFreshness(sessionId, turn),
                    workerVisible: workerToolVisible(payload.agent),
                    enforceParallel: checkpointApplicability.enforceParallel,
                    assignments: [
                        ...(laneAssignments.get(sessionId) ?? new Map()).values(),
                    ].flatMap((lanes) => [...lanes.values()]),
                    questionReplies: replyEvidence.replies,
                    ...(replyEvidence.answerOrders === undefined
                        ? {}
                        : { answerOrders: replyEvidence.answerOrders }),
                    ...(replyEvidence.pendingAsks === undefined
                        ? {}
                        : { pendingAsks: replyEvidence.pendingAsks }),
                    ...(replyEvidence.checkpointOrder === undefined
                        ? {}
                        : { checkpointOrder: replyEvidence.checkpointOrder }),
                    ...(replyEvidence.lastDirectMessageSeq === undefined
                        ? {}
                        : { lastDirectMessageSeq: replyEvidence.lastDirectMessageSeq }),
                    defaultOnPending: effectiveDefaultOnPending,
                    ...(typeof goalContinuity?.amendmentJournalStateFor === 'function'
                        ? {
                            amendmentJournalState: (() => {
                                try {
                                    const state = goalContinuity.amendmentJournalStateFor?.(payload.agent);
                                    return state === 'ok' || state === 'missing' ? state : 'unreadable';
                                }
                                catch {
                                    return 'unreadable';
                                }
                            })(),
                        }
                        : {}),
                    ...(typeof goalContinuity?.assumptionActiveFor === 'function'
                        ? {
                            assumptionActive: (askCallId, askCallIdKey, legacy) => {
                                try {
                                    return (goalContinuity.assumptionActiveFor?.(payload.agent, askCallId, askCallIdKey, legacy) === true);
                                }
                                catch {
                                    return false;
                                }
                            },
                        }
                        : {}),
                    ...(isGoalEpoch(goalEpoch) ? { epoch: goalEpoch } : {}),
                    ...(isReaskLinks(reaskLinks) ? { reaskLinks } : {}),
                    ...(managed === undefined ? {} : { managed }),
                };
            };
            const checkpointTurnOf = (path) => {
                const name = path.replaceAll('\\', '/').split('/').at(-1) ?? '';
                const turn = Number(name.replace(/\.json$/u, ''));
                return Number.isSafeInteger(turn) ? turn : undefined;
            };
            let refusedThisClose = false;
            // One per-turn delivery budget across every review-refusal steer site. A
            // review refusal that reaches the bound stops holding the turn but never
            // settles the run; the first site that actually submits fixes the cap.
            const reviewDelivery = (maxBlocks) => reviewDeliveryFor(reviewRefusals, sessionId, payload.turn, maxBlocks);
            // The engine dispatches every due lane unit itself: a code fix leaves
            // tasks.md unchanged, so no fs.change creates a run and a due unit must
            // not wait for a tick. Each start uses the trigger's own start path with
            // a synthetic turn event, so neither the trigger's dedupe key nor its
            // per-turn suppression blocks or consumes the start.
            let dispatchFailure;
            /** Lane units this close skipped (autostart off); they refuse as due. */
            const skippedDueUnits = new Set();
            /** The exact active change names from this close's listing, when readable. */
            let closeActiveNames;
            const dueUnitKey = (change, unit) => unit.section !== undefined
                ? `${change}\u0000section:${unit.section.key}`
                : `${change}\u0000task:${String(unit.missing[0]?.id ?? '')}`;
            const resumeGenerationOverrides = new Map();
            const dispatchStarting = new Set();
            const dispatchDueUnits = async () => {
                try {
                    if (stopped())
                        return;
                    // The close must start from the exact obligations a restart restored.
                    await ensureDueLoaded(workspace);
                    // Serialize the final live-coverage decision and the start commit with
                    // the tool and pre-execute starts, so two callers cannot persist two
                    // runs for one unit. Prepare history outside the hold and prove it
                    // current inside; a store move refreshes outside before dispatch.
                    let prepared = await stableRunsCached(workspace, auth, stopped);
                    let releaseAdmission = async () => undefined;
                    let fresh = false;
                    for (let attempt = 0; attempt < 64; attempt += 1) {
                        releaseAdmission = await acquireAdmission(workspace, {
                            session: sessionId,
                            turn: payload.turn,
                            ...(stopSignal === undefined ? {} : { signal: stopSignal }),
                        });
                        if (stopped()) {
                            await releaseAdmission();
                            return;
                        }
                        const expected = prepared.revision;
                        let current = false;
                        if (prepared.stable && expected !== undefined) {
                            try {
                                const proof = await readRunStoreProof(workspace, stopped);
                                current = proof.complete && proof.revision === expected;
                            }
                            catch {
                                current = false;
                            }
                        }
                        if (current) {
                            fresh = true;
                            break;
                        }
                        await releaseAdmission();
                        if (stopped())
                            return;
                        prepared = await stableRunsCached(workspace, auth, stopped);
                    }
                    if (!fresh) {
                        await releaseAdmission();
                        throw new Error('the run history changed while it was being verified, so no review was started; retry');
                    }
                    runs.splice(0, runs.length, ...prepared.runs);
                    try {
                        // The close re-evaluates every involved change's task lanes: replace
                        // their due rows first so a lane settled since the last close does
                        // not linger in the panel as `due, not started`.
                        const closeChanges = [
                            ...(await involvedChangesOf(workspace, sessionId, payload.turn)).changes,
                        ].sort();
                        // Read every plan first: the cached rows must be updated synchronously
                        // afterwards, so a verdict that retires a row during these reads is
                        // never overwritten by a stale copy.
                        const planStates = new Map();
                        for (const change of closeChanges) {
                            const plan = await readWorkspaceFile(workspace, `openspec/changes/${change}/tasks.md`, 4 * 1024 * 1024).catch(() => undefined);
                            // An unreadable plan is unknown, not empty: keep the row. A
                            // confirmed absence means the list no longer exists, so the
                            // completion-triggered integration row is retired.
                            if (plan === undefined) {
                                const presence = await workspaceFilePresence(workspace, `openspec/changes/${change}/tasks.md`).catch(() => 'unreadable');
                                planStates.set(change, presence === 'absent' ? 'reopened' : 'unknown');
                                continue;
                            }
                            const tasks = numberedTasks(plan.text);
                            planStates.set(change, tasks.length === 0 || tasks.some((task) => !task.checked) ? 'reopened' : 'complete');
                        }
                        // Prune rows for changes that no longer exist by exact active names
                        // from one listing: a case-only rename must retire the old name, and
                        // a failed listing must keep every row.
                        const activeNames = await readdir(join(workspace, 'openspec', 'changes')).catch(() => undefined);
                        const active = activeNames === undefined
                            ? undefined
                            : new Set(activeNames.filter((name) => CHANGE_NAME.test(name) && name !== 'archive'));
                        closeActiveNames = active;
                        // An evaluation must not re-record a row for a name the listing no
                        // longer has: a case-only rename retires the old name for good.
                        const dispatchChanges = active === undefined
                            ? closeChanges
                            : closeChanges.filter((change) => active.has(change));
                        // Re-read after the awaits, then apply only synchronous filters.
                        let due = dueReviewsByWorkspace.get(workspace) ?? [];
                        // Only a completion-triggered integration unit is retired when the
                        // task list reopens; an independently triggered integration review
                        // (for example on a proposal edit) keeps its own row and marker.
                        const completionTriggered = (id) => {
                            const definition = definitions.find((entry) => entry.id === id);
                            if (definition === undefined)
                                return false;
                            const step = definition.steps.find((entry) => entry.executor === 'review');
                            // Only the built-in integration definition is completion-triggered;
                            // a custom turn-close integration review keeps its own condition.
                            return (definition.id === 'integration-review' &&
                                definition.settings.gate === 'review' &&
                                step?.review?.phase === 'integration' &&
                                definition.trigger.kind === 'turn.stopping');
                        };
                        for (const change of closeChanges) {
                            // An integration row is due only while the change's task list is
                            // complete; a reopened or absent list retires it, and a failed
                            // read keeps every row until the next evaluation succeeds.
                            if (planStates.get(change) === 'complete')
                                continue;
                            if (planStates.get(change) === 'unknown')
                                continue;
                            due = due.filter((row) => !(row.change === change && completionTriggered(row.definition)));
                            // A skip recorded earlier in this turn no longer applies once
                            // the list is reopened: retire only the completion obligation,
                            // never the still-due spec marker.
                            for (const key of [...skippedWholeScope]) {
                                const parts = key.split('\u0000');
                                if (parts.length !== 5 ||
                                    parts[0] !== workspace ||
                                    parts[1] !== sessionId ||
                                    parts[3] !== change) {
                                    continue;
                                }
                                const definitionId = parts[4];
                                if (definitionId === undefined)
                                    continue;
                                if (completionTriggered(definitionId))
                                    skippedWholeScope.delete(key);
                            }
                        }
                        // A complete plan owes the completion-triggered integration unit
                        // even before its readiness settles: the due row names the
                        // explicit start whose refusal carries the current remedy.
                        const completionDue = [];
                        for (const change of dispatchChanges) {
                            if (planStates.get(change) !== 'complete')
                                continue;
                            for (const definition of definitions) {
                                if (!completionTriggered(definition.id))
                                    continue;
                                const step = definition.steps.find((entry) => entry.executor === 'review');
                                if (step === undefined)
                                    continue;
                                const settled = await settledWholeScopeOf(workspace, definition, step, change, reviewTimeoutMs()).catch(() => undefined);
                                if (settled?.verdict === 'PASS')
                                    continue;
                                const digest = await currentWholeScopeDigest(workspace, step, change, reviewTimeoutMs()).catch(() => undefined);
                                const conflictAt = await currentConflictAt(workspace, change).catch(() => undefined);
                                completionDue.push({
                                    change,
                                    definition,
                                    ...(digest === undefined ? {} : { digest }),
                                    ...(conflictAt === undefined ? {} : { conflictAt }),
                                });
                            }
                        }
                        if (active !== undefined)
                            due = due.filter((row) => active.has(row.change));
                        dueReviewsByWorkspace.set(workspace, due);
                        persistDueReviews(workspace);
                        for (const row of completionDue) {
                            recordDueReview(workspace, {
                                session: sessionId,
                                change: row.change,
                                definition: row.definition.id,
                                unit: 'integration',
                                title: row.definition.name,
                                ...(row.digest === undefined ? {} : { digest: row.digest }),
                                ...(row.conflictAt === undefined ? {} : { conflictAt: row.conflictAt }),
                                command: reviewStartCommand(row.change, row.definition.id),
                            });
                        }
                        const taskReview = definitions.find((entry) => entry.id === 'task-review');
                        if (taskReview === undefined)
                            return;
                        const taskReviewStep = taskReview.steps.find((entry) => entry.executor === 'review');
                        if (taskReviewStep === undefined)
                            return;
                        const settledUnitOf = taskUnitSettlementOf(workspace, taskReview, taskReviewStep);
                        const taskIdsOf = (values) => Array.isArray(values.taskIds)
                            ? values.taskIds.filter((id) => typeof id === 'string')
                            : typeof values.taskId === 'string'
                                ? [values.taskId]
                                : [];
                        // Only an admitted reviewer (or this host's just-resumed run) covers a
                        // unit: a stored running/blocked run with no executor and an
                        // interrupted run never suppress the unit's start.
                        const liveRuns = (change) => runs.filter((run) => {
                            if (run.definition.id !== 'task-review')
                                return false;
                            if (run.context.name !== change)
                                return false;
                            if (run.status !== 'running' && run.status !== 'blocked')
                                return false;
                            if (!reviewStepPending(run, taskReview))
                                return false;
                            if (reviewLive(run) || reviewStarting.has(run.id))
                                return true;
                            const key = reviewKeyOfContext(taskReviewStep, run.context);
                            return (key !== undefined &&
                                // Only the owner's close may treat its resumed run as covered:
                                // another session's close must not dispatch that run.
                                run.session === sessionId &&
                                resumedReviewUnits.get(`${workspace}\u0000${run.definition.id}\u0000${key}`) ===
                                    run.id);
                        });
                        const dispatched = [];
                        const event = {
                            kind: 'turn.stopping',
                            subject: 'turn-close',
                            session: sessionId,
                            turn: payload.turn,
                        };
                        const recordStarted = (started) => {
                            dispatched.push(started.run);
                            dispatchStarting.add(started.run.id);
                            reviewStarting.set(started.run.id, started.run);
                            if (started.resumed) {
                                resumeGenerationOverrides.set(started.run.id, started.generation);
                            }
                        };
                        const createRunFor = (definition) => async (context, cancelled) => {
                            const outcome = await startDefinitionRun(workspace, definition, event, false, context, cancelled);
                            if (!outcome.ok || outcome.runId === undefined) {
                                throw new Error(outcome.reason ?? 'the review run was not started');
                            }
                            const created = await readAuthenticatedRun(workspace, outcome.runId, auth);
                            if (created === undefined) {
                                throw new Error(`run "${outcome.runId}" could not be authenticated after it started`);
                            }
                            return created;
                        };
                        const dispatchOutcome = async (started) => {
                            if (started.kind === 'started') {
                                recordStarted(started);
                                return 'started';
                            }
                            if (started.kind === 'live')
                                return 'covered';
                            if (started.kind === 'skipped')
                                return 'skipped';
                            if (started.kind === 'stopped')
                                return 'stopped';
                            if (started.kind === 'overflow')
                                return 'overflow';
                            if (started.kind === 'refused' || started.kind === 'failed') {
                                dispatchFailure ??= started.reason;
                                return 'failed';
                            }
                            return 'covered';
                        };
                        /**
                         * The rows one uncovered lane unit reports: its label matches the
                         * live row's (section title or resolved task text) and its command
                         * names the section or task selector the close gate's steer uses. An
                         * oversized section dispatches per task, so its due row names that task.
                         */
                        const dueRowsOf = (change, unit, sectionRun) => {
                            const row = {
                                session: sessionId,
                                change,
                                definition: taskReview.id,
                                unit: 'tasks',
                                sessions: [sessionId],
                                // A new or expanded obligation is observed now; an unchanged
                                // one keeps its first observation in `retainDueReview`.
                                since: new Date(journal.time()).toISOString(),
                            };
                            // An oversized section — or one whose explicit command cannot fit
                            // while its automatic run can — dispatches per task: one due row
                            // per missing task with its own selector, never the rejected
                            // section command or only the first task.
                            if (unit.section !== undefined &&
                                (!sectionRun || !sectionCommandFits(change, unit))) {
                                return unit.missing.map((task) => ({
                                    ...row,
                                    unitKey: `task:${task.id}`,
                                    label: `${task.number} ${task.text}`,
                                    title: taskReview.name,
                                    covered: [task.id],
                                    command: reviewStartCommand(change, taskReview.id, `task: ${JSON.stringify(task.id)}`),
                                }));
                            }
                            const section = sectionRun ? unit.section : undefined;
                            const task = section === undefined ? unit.missing[0] : undefined;
                            if (task === undefined && unit.section === undefined)
                                return [];
                            return [
                                {
                                    ...row,
                                    ...(section === undefined
                                        ? { unitKey: `task:${String(task?.id)}` }
                                        : { unitKey: `section:${sectionRecordId(section.key)}` }),
                                    ...(section !== undefined
                                        ? { label: section.title }
                                        : task !== undefined
                                            ? { label: `${task.number} ${task.text}` }
                                            : {}),
                                    title: taskReview.name,
                                    covered: section === undefined
                                        ? task === undefined
                                            ? []
                                            : [task.id]
                                        : unit.covered.map((entry) => entry.id),
                                    command: reviewStartCommand(change, taskReview.id, section === undefined
                                        ? `task: ${JSON.stringify(String(task?.id))}`
                                        : `section: ${JSON.stringify(sectionSelector(section.key))}`),
                                },
                            ];
                        };
                        for (const change of dispatchChanges) {
                            // Task identity hashes only the text, so a sibling section of this
                            // change that shares the text must not start a second run. Coverage
                            // is per change: two changes with the same task text review apart.
                            const startedCovered = new Set();
                            if (stopped())
                                return;
                            // An unconsumed explicit retry is resumed before an older verdict
                            // suppresses its unit: a matching PASS settles it with zero
                            // activations, an older FINDINGS or terminal ERROR resumes it once.
                            // Discovery is newest-first and applies the same key/version check
                            // as the authenticated read; a section or a whole-scope round uses
                            // one call per stable unit key.
                            const explicitRuns = runs
                                .filter((run) => run.status === 'interrupted' &&
                                run.session === sessionId &&
                                run.context.name === change &&
                                run.context.explicitReview === true &&
                                run.context.explicitReviewConsumed !== true)
                                .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
                            const handledExplicitKeys = new Set();
                            for (const explicit of explicitRuns) {
                                if (stopped())
                                    return;
                                const definition = definitions.find((entry) => entry.id === explicit.definition.id);
                                const reviewStep = definition?.steps.find((step) => step.executor === 'review');
                                if (definition === undefined || reviewStep === undefined)
                                    continue;
                                const key = reviewKeyOfContext(reviewStep, explicit.context);
                                if (key === undefined)
                                    continue;
                                const handledKey = `${definition.id}:${key}`;
                                if (handledExplicitKeys.has(handledKey))
                                    continue;
                                // The full matcher runs before the unit is marked handled: a
                                // newest interrupted run with a stale key or definition version
                                // must not displace an older eligible explicit retry.
                                const recordId = typeof explicit.context.taskId === 'string' ? explicit.context.taskId : undefined;
                                const publishedRunId = await publishedReviewRunId(workspace, definition, reviewStep, change, recordId);
                                const matched = resumeCandidateFor({
                                    runs: explicitRuns,
                                    definition,
                                    definitionVersion: definition.version,
                                    session: sessionId,
                                    step: reviewStep,
                                    reviewKey: key,
                                    ...(publishedRunId === undefined ? {} : { publishedRunId }),
                                    targetId: explicit.id,
                                    ...(reviewStep.review?.phase === 'integration'
                                        ? {
                                            enforceConflict: true,
                                            ...(await currentConflictAt(workspace, change).then((conflictAt) => conflictAt === undefined ? {} : { conflictAt })),
                                        }
                                        : {}),
                                });
                                if (matched === undefined)
                                    continue;
                                handledExplicitKeys.add(handledKey);
                                const started = await startOrResumeReview({
                                    workspace,
                                    sessionId,
                                    auth,
                                    definition,
                                    step: reviewStep,
                                    context: explicit.context,
                                    explicit: true,
                                    requestedAt: turnRequestedAt,
                                    targetId: explicit.id,
                                    signal: stopSignal,
                                    runs,
                                    historyComplete: true,
                                    create: createRunFor(definition),
                                });
                                const outcome = await dispatchOutcome(started);
                                if (outcome === 'stopped')
                                    return;
                                if (started.kind === 'started' || started.kind === 'live') {
                                    // Populate from the returned run's refreshed coverage: a moved
                                    // task must not suppress its new section on this same close.
                                    for (const id of coveredIdsOf(started.run.context))
                                        startedCovered.add(id);
                                }
                            }
                            const evaluated = await reviewUnits(workspace, change, settledUnitOf);
                            if (evaluated === undefined) {
                                // A failed evaluation keeps the previous rows: the panel and
                                // the close refusal still name the known obligations.
                                continue;
                            }
                            const units = evaluated;
                            const dueRows = [];
                            for (const unit of units) {
                                if (stopped())
                                    return;
                                // A unit its own stored verdict settles starts no reviewer; the
                                // close surface names it instead.
                                if (unit.settled !== undefined)
                                    continue;
                                if (unit.covered.some((task) => startedCovered.has(task.id)))
                                    continue;
                                // A normal section identity dispatches one run over every checked
                                // task, so it is covered only by a single run naming all of them —
                                // the same predicate the close uses. The oversized fallback and
                                // per-task units dispatch the missing tasks alone; their union
                                // over those ids is coverage.
                                const openLiveRuns = liveRuns(change);
                                const liveIds = new Set(openLiveRuns.flatMap((run) => taskIdsOf(run.context)));
                                const identity = sectionUnitIdentity(change, unit);
                                const covered = identity !== undefined
                                    ? openLiveRuns.some((run) => {
                                        const ids = new Set(taskIdsOf(run.context));
                                        const wanted = new Set(unit.covered.map((task) => task.id));
                                        // A section is covered only at its current checked set:
                                        // a run of A and B never covers the shrunk section [A].
                                        return ids.size === wanted.size && [...wanted].every((id) => ids.has(id));
                                    })
                                    : unit.missing.every((task) => liveIds.has(task.id));
                                if (covered)
                                    continue;
                                dueRows.push(...dueRowsOf(change, unit, identity !== undefined));
                                const contexts = identity === undefined
                                    ? unit.missing.map((task) => ({ name: change, taskId: task.id }))
                                    : [identity];
                                // A section that grew over the context limit while the start
                                // waited falls back to the refreshed section's missing tasks,
                                // including one checked during the wait.
                                const refreshedMissingOf = async (sectionKey, fallback) => {
                                    if (sectionKey === undefined)
                                        return fallback;
                                    const refreshed = await reviewUnits(workspace, change, settledUnitOf);
                                    return (refreshed?.find((entry) => entry.section?.key === sectionKey)?.missing ??
                                        fallback);
                                };
                                const recordStartedCoverage = (result) => {
                                    if (result.kind !== 'started' && result.kind !== 'live')
                                        return;
                                    for (const id of taskIdsOf(result.run.context))
                                        startedCovered.add(id);
                                };
                                for (const context of contexts) {
                                    if (stopped())
                                        return;
                                    const outcome = await startOrResumeReview({
                                        workspace,
                                        sessionId,
                                        auth,
                                        definition: taskReview,
                                        step: taskReviewStep,
                                        context,
                                        explicit: false,
                                        requestedAt: turnRequestedAt,
                                        signal: stopSignal,
                                        runs,
                                        historyComplete: true,
                                        create: createRunFor(taskReview),
                                    });
                                    const handled = await dispatchOutcome(outcome);
                                    if (handled === 'stopped')
                                        return;
                                    if (handled === 'skipped') {
                                        // A section whose explicit command cannot fit is refused
                                        // per task, so its skip must cover those task keys.
                                        if (unit.section !== undefined &&
                                            (identity === undefined || !sectionCommandFits(change, unit))) {
                                            for (const task of unit.missing) {
                                                skippedDueUnits.add(`${change}\u0000task:${task.id}`);
                                            }
                                        }
                                        else {
                                            skippedDueUnits.add(dueUnitKey(change, unit));
                                        }
                                    }
                                    recordStartedCoverage(outcome);
                                    if (handled === 'overflow') {
                                        // Review the refreshed missing tasks individually, never a
                                        // task the refreshed plan dropped.
                                        for (const task of await refreshedMissingOf(unit.section?.key, unit.missing)) {
                                            const sub = await startOrResumeReview({
                                                workspace,
                                                sessionId,
                                                auth,
                                                definition: taskReview,
                                                step: taskReviewStep,
                                                context: { name: change, taskId: task.id },
                                                explicit: false,
                                                requestedAt: turnRequestedAt,
                                                signal: stopSignal,
                                                runs,
                                                historyComplete: true,
                                                create: createRunFor(taskReview),
                                            });
                                            const subHandled = await dispatchOutcome(sub);
                                            if (subHandled === 'stopped')
                                                return;
                                            if (subHandled === 'skipped') {
                                                skippedDueUnits.add(`${change}\u0000task:${task.id}`);
                                            }
                                            recordStartedCoverage(sub);
                                        }
                                        break;
                                    }
                                }
                            }
                            // Reconcile this change's task rows from the completed
                            // evaluation: the result replaces them, an empty result clears
                            // them, and a still-due unit keeps its observation and sessions.
                            dueReviewsByWorkspace.set(workspace, reconcileDueReviews(dueReviewsByWorkspace.get(workspace) ?? [], change, taskReview.id, 'tasks', dueRows, new Date(journal.time()).toISOString()));
                            persistDueReviews(workspace);
                        }
                        if (dispatched.length === 0 || stopped())
                            return;
                        // The gate's own decision and steer read the same run list; the new
                        // units must be advanced by this close, not only by the next one. A
                        // resumed or settled-from-record run replaces its stale snapshot entry.
                        for (const run of dispatched) {
                            const index = runs.findIndex((entry) => entry.id === run.id);
                            if (index === -1)
                                runs.push(run);
                            else
                                runs.splice(index, 1, run);
                            ordered.push(run);
                        }
                    }
                    finally {
                        await releaseAdmission();
                    }
                }
                catch (error) {
                    // A failed dispatch must not leave an admission hint behind.
                    for (const id of dispatchStarting)
                        reviewStarting.delete(id);
                    dispatchStarting.clear();
                    throw error;
                }
            };
            await dispatchDueUnits();
            if (stopped()) {
                for (const id of dispatchStarting)
                    reviewStarting.delete(id);
                dispatchStarting.clear();
                await refreshPromptRuns(workspace);
                return;
            }
            // The owner's first live event after a reload may be this close: adopt a
            // stranded host-ended review here, after ordinary same-unit starts had
            // their precedence in the dispatch above.
            void adoptInterruptedReviews(workspace, sessionId, payload.agent, payload.turn, turnRequestedAt, stopSignal).catch((error) => publishListenerError(workspace, error));
            // Advance every run first: an owned tool step (the review start) must
            // dispatch for every newly checked task before one close is refused.
            const advanced = new Map();
            const advancedGenerations = new Map();
            const definitionOf = new Map();
            // A review run bound to an archived change is neither advanced nor
            // gated: its artifacts are gone, so an advance would rewrite its history
            // with a failed attempt and the gate would refuse every close. A missing
            // change keeps both, so its failure stays visible.
            const activeChanges = await activeChangeNames(workspace);
            const archivedChanges = await archivedChangeNames(workspace);
            const archivedReviewRun = (run, definition) => definition.steps.some((step) => step.executor === 'review') &&
                typeof run.context.name === 'string' &&
                !activeChanges.has(run.context.name) &&
                archivedChanges.has(run.context.name);
            // A fresh run's admission hint lives until its advance hands off to the
            // scheduler (or the run is skipped): clearing it earlier lets a
            // concurrent start see a persisted run with neither marker nor executor.
            const dispatchMarkerDone = (runId) => {
                if (!dispatchStarting.delete(runId))
                    return;
                reviewStarting.delete(runId);
            };
            try {
                for (const run of ordered) {
                    // A stop after the dispatch must not start or persist another advance.
                    if (stopped())
                        break;
                    const definition = definitions.find((entry) => entry.id === run.definition.id);
                    if (definition === undefined) {
                        dispatchMarkerDone(run.id);
                        continue;
                    }
                    const generation = resumeGenerationOverrides.get(run.id) ??
                        runGenerationsAtRead.get(run.id) ??
                        runGeneration(run.id);
                    if (archivedReviewRun(run, definition)) {
                        // The review can never run for an archived change: settle an
                        // unresolved run cancelled once so it stops holding the close (and a
                        // maxRuns slot), and leave a terminal run's history untouched.
                        const unresolved = run.status === 'running' || run.status === 'blocked';
                        const settled = unresolved
                            ? {
                                ...run,
                                status: 'cancelled',
                                updatedAt: journal.time(),
                                reason: 'the change was archived; the review no longer runs',
                            }
                            : run;
                        if (settled !== run) {
                            await persistRun(workspace, settled, auth, generation, sessionGenerationAtRead, run.updatedAt, stopped);
                        }
                        advanced.set(run.id, settled);
                        advancedGenerations.set(run.id, generation);
                        definitionOf.set(run.id, definition);
                        dispatchMarkerDone(run.id);
                        continue;
                    }
                    // A retro run must not complete on the record alone: while the host
                    // checkpoint remedy/age rule fails, keep the run open and steer.
                    if (workflowOwnsCheckpoint &&
                        definition.id === 'retro' &&
                        typeof run.context.checkpoint === 'string' &&
                        checkpointTurnOf(run.context.checkpoint) === payload.turn) {
                        const DEBUG_ISSUE = checkpointGateIssue(workspace, run.context.checkpoint, checkpointObservations(sessionId), checkpointApplicability.bottleneckAge, await checkpointOptions(payload.turn));
                        if (DEBUG_ISSUE !== undefined) {
                            advanced.set(run.id, run);
                            advancedGenerations.set(run.id, generation);
                            definitionOf.set(run.id, definition);
                            dispatchMarkerDone(run.id);
                            continue;
                        }
                    }
                    // A terminal task-review run is not advanced again; the gate below
                    // still evaluates its change's completion coverage.
                    if (run.definition.id === 'task-review' && run.status === 'failed') {
                        advanced.set(run.id, run);
                        advancedGenerations.set(run.id, generation);
                        definitionOf.set(run.id, definition);
                        dispatchMarkerDone(run.id);
                        continue;
                    }
                    const runCancelled = () => stopped() ||
                        runGeneration(run.id) !== generation ||
                        endedRunIds.has(run.id) ||
                        disposalFenced.has(run.id) ||
                        endedSessionIds.has(run.session);
                    const current = await advanceRun(workspace, run, definition, payload.agent, auth, legacy.installed, legacy.enabled, payload.turn, generation, sessionGenerationAtRead, stopSignal, runCancelled);
                    advanced.set(run.id, current);
                    advancedGenerations.set(run.id, generation);
                    definitionOf.set(run.id, definition);
                    dispatchMarkerDone(run.id);
                    // A superseded run no longer suppresses a restored identical event;
                    // this pass always visits every run, unlike the gate loop that breaks
                    // at the first refusal.
                    if (current.status === 'cancelled' && (current.reason ?? '').includes('superseded')) {
                        const sessionSeen = seen.get(current.session);
                        const released = new Set(current.triggerKeys ?? []);
                        if (current.dedupeKey !== undefined)
                            released.add(current.dedupeKey);
                        for (const key of released)
                            sessionSeen?.delete(key);
                        // Invalidate the cached checked-task baseline for this change too:
                        // a restore may land before the deletion event flushes.
                        if (typeof current.context.name === 'string') {
                            checkedTasksSeen.set(`${current.session}\u0000${current.context.name}`, new Set());
                        }
                    }
                }
            }
            finally {
                // A stop, an exception, or a skipped advance leaves no hint behind.
                for (const id of dispatchStarting)
                    reviewStarting.delete(id);
                dispatchStarting.clear();
            }
            // A review run is owed only by a session that created or modified its
            // change. The change watcher can only name the session active at
            // delivery time, so a foreign change's run must never hold this close
            // (spec: "Session-scoped review triggers", "Foreign session not steered").
            const involved = (await involvedChangesOf(workspace, sessionId, payload.turn)).changes;
            for (const run of ordered) {
                if (stopped())
                    break;
                const current = advanced.get(run.id);
                const definition = definitionOf.get(run.id);
                if (current === undefined || definition === undefined)
                    continue;
                // The same archived review run is skipped here as well: the advance
                // above kept its stored state, and the close owes it nothing.
                if (archivedReviewRun(current, definition))
                    continue;
                // A watcher observation can only name the session active at delivery
                // time, so it never holds this close before the first attributed
                // write; the owning session's own start does, by trigger provenance.
                const watcherOnly = current.trigger === 'fs.change' || current.session !== sessionId;
                if (definition.steps.some((step) => step.executor === 'review') &&
                    typeof current.context.name === 'string' &&
                    !involved.has(current.context.name) &&
                    watcherOnly) {
                    if (owner !== undefined && run.id === owner.id)
                        mainStepOwners.delete(sessionId);
                    continue;
                }
                // A prior turn's retro obligation is obsolete: work_checkpoint only
                // writes the current turn's record, so supersede it (keeping its
                // violation history) instead of demanding the old record forever.
                if (current.definition.id === 'retro' &&
                    (current.status === 'running' || current.status === 'blocked') &&
                    typeof current.context.checkpoint === 'string' &&
                    checkpointTurnOf(current.context.checkpoint) !== payload.turn) {
                    const superseded = {
                        ...current,
                        status: 'cancelled',
                        updatedAt: journal.time(),
                    };
                    await persistRun(workspace, superseded, auth, advancedGenerations.get(current.id), sessionGenerationAtRead, current.updatedAt, stopped);
                    ordered.splice(ordered.indexOf(run), 1, superseded);
                    continue;
                }
                const sessionCalls = sessionToolCalls.get(sessionId) ?? [];
                const observations = sessionCalls.map((call) => ({
                    toolName: call.name,
                    arguments: call.arguments,
                    ok: call.ok,
                    ...(call.at === undefined ? {} : { at: call.at }),
                    ...(call.detail === undefined ? {} : { detail: call.detail }),
                    ...(call.seq === undefined ? {} : { seq: call.seq }),
                }));
                // The pending task-review runs this close may point at instead of
                // asking for a new start.
                // Pending reviews come from every live session's runs, not only this
                // session's, and only while their review step is still unsettled.
                // The advanced states from this close's first pass decide whether a
                // review is still pending; the pre-advance list would present a just
                // settled ERROR as pending.
                const currentRuns = runs.map((entry) => advanced.get(entry.id) ?? entry);
                const currentRunsById = new Map(currentRuns.map((entry) => [entry.id, entry]));
                // A pending step is live only while the executor holds it, its
                // admission is in flight, or it waits on a live covering review; a
                // blocked run with no executor is not coverage and must not make the
                // waiting close.
                const reviewOpenRuns = pendingReviewRuns(currentRuns, definitions).filter((entry) => {
                    if (reviewLive(entry))
                        return true;
                    const run = currentRunsById.get(entry.id);
                    return (run !== undefined && reviewLivenessOf(workspace, run, definitions)?.state === 'waiting');
                });
                // A run containing an owned review step is gated by its due units:
                // while every due unit has a live review the close waits instead of
                // refusing, and no refusal budget ever releases it (design D3/D9).
                const reviewStep = definition.steps.find((step) => step.executor === 'review');
                const reviewOwned = reviewStep !== undefined &&
                    resolveOwnership(definition, legacy.installed, legacy.enabled).steps.some((entry) => entry.id === reviewStep.id && entry.ownership === 'own');
                // A live successor of the same whole-scope unit covers it, but this run
                // is never its own successor: a settled step still held by the
                // scheduler's teardown is not a reason to wait. An in-flight admission
                // before the scheduler holds it counts as coverage too.
                const liveUnitRun = reviewStep === undefined || reviewStep.review?.scope === 'task'
                    ? undefined
                    : reviewScheduler?.liveUnit({
                        workspace,
                        rule: reviewIdentityOf(definition, reviewStep),
                        change: String(current.context.name),
                        phase: reviewPhase(reviewStep.review?.scope ?? 'whole', reviewStep.review?.phase),
                    });
                const siblingUnitRunId = reviewStep === undefined
                    ? undefined
                    : ((liveUnitRun?.id === current.id ? undefined : liveUnitRun?.id) ??
                        startingReviewUnitId(workspace, definition, reviewStep, String(current.context.name), definitions, current.id));
                // The whole-scope identity is the digest, not the run id: a live run bound
                // to an older digest cannot cover the current obligation.
                const closeExpectedDigest = reviewOwned && reviewStep !== undefined && typeof current.context.name === 'string'
                    ? await currentWholeScopeDigest(workspace, reviewStep, String(current.context.name), reviewTimeoutMs()).catch(() => undefined)
                    : undefined;
                const closeLiveDigest = reviewScheduler?.digestFor(current.id);
                const closeLiveScopeDigest = reviewScheduler?.scopeDigestFor(current.id);
                const review = reviewOwned && reviewStep !== undefined && typeof current.context.name === 'string'
                    ? await reviewCloseStatus(workspace, current.context.name, definition, reviewStep, current, reviewOpenRuns, reviewScheduler?.liveRunById(current.id) !== undefined, closeLiveDigest, closeLiveScopeDigest, closeExpectedDigest, dispatchFailure, siblingUnitRunId, siblingUnitRunId === undefined
                        ? undefined
                        : reviewScheduler?.digestFor(siblingUnitRunId), siblingUnitRunId === undefined
                        ? undefined
                        : reviewScheduler?.scopeDigestFor(siblingUnitRunId), reviewTimeoutMs())
                    : undefined;
                // A whole-scope unit with no live review is due with no run: report it
                // with the explicit start, the same remedy the gate refusal names.
                if (review !== undefined &&
                    review.uncovered.length > 0 &&
                    review.live.length === 0 &&
                    reviewStep !== undefined &&
                    reviewStep.review?.scope !== 'task' &&
                    typeof current.context.name === 'string') {
                    const dueChange = current.context.name;
                    const scopeDigest = await currentWholeScopeDigest(workspace, reviewStep, dueChange, reviewTimeoutMs()).catch(() => undefined);
                    const conflictAt = reviewStep.review?.phase === 'integration'
                        ? await currentConflictAt(workspace, dueChange).catch(() => undefined)
                        : undefined;
                    recordDueReview(workspace, {
                        session: current.session,
                        change: dueChange,
                        // The model-startable retry definition is what the refusal names.
                        definition: retryReviewDefinitionId(definition),
                        unit: reviewStep.review?.phase === 'integration' ? 'integration' : 'spec',
                        title: definitions.find((entry) => entry.id === retryReviewDefinitionId(definition))?.name ??
                            definition.name,
                        ...(scopeDigest === undefined ? {} : { digest: scopeDigest }),
                        ...(conflictAt === undefined ? {} : { conflictAt }),
                        command: reviewStartCommand(dueChange, retryReviewDefinitionId(definition)),
                    });
                }
                const completion = definition.id === 'task-review' && typeof current.context.name === 'string'
                    ? taskReviewCompletion(workspace, current.context.name, { openRuns: reviewOpenRuns })
                    : undefined;
                // While unchecked tasks remain the completion coverage is deferred, so
                // the review step's own steer names the selected unit instead.
                const unitIssue = completion === undefined &&
                    definition.id === 'task-review' &&
                    isOpenRun(current) &&
                    typeof current.context.name === 'string'
                    ? await reviewRunSteer(workspace, current.context.name, current.context, {
                        openRuns: reviewOpenRuns,
                        ...(reviewStep === undefined
                            ? {}
                            : { settledOf: taskUnitSettlementOf(workspace, definition, reviewStep) }),
                    }).then((text) => text === undefined ? undefined : { ok: false, text: `rule "task-review": ${text}` })
                    : undefined;
                const checkpointIssue = definition.id === 'retro' && typeof current.context.checkpoint === 'string'
                    ? checkpointGateIssue(workspace, current.context.checkpoint, observations, checkpointApplicability.bottleneckAge, await checkpointOptions(payload.turn))
                    : undefined;
                const closeContext = {
                    workspace,
                    values: current.context,
                    ...(definition.id === 'verify'
                        ? {
                            checkCommands: verifySettings.commands,
                            ...(turnMetrics.get(sessionId)?.lastWriteAt === undefined
                                ? {}
                                : {
                                    lastWriteAt: turnMetrics.get(sessionId)?.lastWriteAt,
                                    ...(turnMetrics.get(sessionId)?.lastWritePath === undefined
                                        ? {}
                                        : { lastWritePath: turnMetrics.get(sessionId)?.lastWritePath }),
                                    ...(turnMetrics.get(sessionId)?.lastCheckAt === undefined
                                        ? {}
                                        : { lastCheckAt: turnMetrics.get(sessionId)?.lastCheckAt }),
                                }),
                        }
                        : {}),
                };
                const outcome = evaluateTurnClose({
                    run: current,
                    definition,
                    agent: {
                        steer: (text) => steer(text),
                    },
                    evidenceContext: closeContext,
                    turn: payload.turn,
                    maxBlocks: definition.settings.maxBlocks,
                    delivery: reviewDelivery(definition.settings.maxBlocks),
                    installedLegacy: legacy.installed,
                    enabledLegacy: legacy.enabled,
                    provisionalReviews: await provisionalReviewSteps(current, definition, closeContext),
                    ...(review === undefined ? {} : { review }),
                    ...(completion === undefined && unitIssue === undefined
                        ? {}
                        : { completion: completion ?? unitIssue }),
                    ...(checkpointIssue === undefined ? {} : { checkpointIssue }),
                    onError: (error) => publishListenerError(workspace, error),
                });
                if (outcome.run !== current && !stopped()) {
                    // A completed-soft settlement is final: fence its queued or late
                    // reviewer before persisting so no verdict can publish over it.
                    if (isSoftSettled(outcome.run)) {
                        reviewScheduler.fence(run.id);
                        // A fence is final now: drop the cached and retained PASS at the
                        // fence itself, not only when the settlement callback arrives.
                        durableReviews.discard(run.id);
                        // A published terminal ERROR stays observable through the fence.
                        settledReviewsByWorkspace.set(workspace, discardSettledReview(settledReviewsByWorkspace.get(workspace) ?? [], run.id));
                    }
                    await persistRun(workspace, outcome.run, auth, advancedGenerations.get(run.id), sessionGenerationAtRead, current.updatedAt, stopped);
                }
                // Keep the session's main-step owner until its step settles; a
                // second run may take over only after that.
                if (outcome.kind !== 'allow') {
                    mainStepOwners.set(sessionId, run.id);
                    // A review refusal past the per-turn delivery bound keeps the run
                    // open without holding the turn: submit nothing and keep evaluating
                    // the remaining runs and the post-loop obligations.
                    if (outcome.kind === 'refuse' && !outcome.hold)
                        continue;
                    refusedThisClose = true;
                    break;
                }
                if (owner !== undefined && run.id === owner.id) {
                    mainStepOwners.delete(sessionId);
                }
            }
            // A settled whole-scope non-PASS verdict refuses the close even when this
            // session owns no review run for it: the unit is still due, and no
            // reviewer starts until the reviewed digest or coverage moves or a fresh
            // round is explicitly requested.
            if (!refusedThisClose && !stopped()) {
                const ownedReviewStep = (definition, step) => resolveOwnership(definition, legacy.installed, legacy.enabled).steps.some((entry) => entry.id === step.id && entry.ownership === 'own');
                for (const definition of definitions) {
                    const settledStep = wholeScopeReviewStepOf(definition);
                    if (settledStep === undefined || !ownedReviewStep(definition, settledStep))
                        continue;
                    const delivery = reviewDelivery(definition.settings.maxBlocks);
                    for (const name of [...involved].sort()) {
                        // Past the per-turn review delivery bound the verdict still keeps
                        // the unit due and the run open, but no further message is sent.
                        if (delivery.remaining() <= 0)
                            break;
                        if (!CHANGE_NAME.test(name) || archivedChanges.has(name))
                            continue;
                        const liveUnit = reviewScheduler?.liveUnit({
                            workspace,
                            rule: reviewIdentityOf(definition, settledStep),
                            change: name,
                            phase: reviewPhase('whole', settledStep.review?.phase),
                        });
                        // A live run covers this change only at the digest it is bound to:
                        // its ordinary digest or its scoped worktree digest. An older-digest
                        // run leaves the current obligation uncovered; a run with neither
                        // digest keeps the liveness fallback.
                        // The shared-thread lookup deliberately ignores the rule; coverage
                        // must not: the live run has to be this definition's own attempt or
                        // one that writes the same shared record store.
                        const liveOwnsDefinition = liveUnit === undefined ||
                            (() => {
                                if (liveUnit.definition.id === definition.id)
                                    return true;
                                const liveDefinition = definitions.find((entry) => entry.id === liveUnit.definition.id);
                                if (liveDefinition === undefined)
                                    return false;
                                const liveStep = liveDefinition.steps.find((entry) => entry.executor === 'review');
                                if (liveStep === undefined)
                                    return false;
                                return (reviewStoreOf(liveDefinition, liveStep) === reviewStoreOf(definition, settledStep));
                            })();
                        const liveDigest = liveUnit === undefined ? undefined : reviewScheduler?.digestFor(liveUnit.id);
                        const liveScopeDigest = liveUnit === undefined ? undefined : reviewScheduler?.scopeDigestFor(liveUnit.id);
                        const currentDigest = liveUnit === undefined
                            ? undefined
                            : await currentWholeScopeDigest(workspace, settledStep, name, reviewTimeoutMs()).catch(() => undefined);
                        const liveCoversDigest = liveUnit !== undefined &&
                            liveOwnsDefinition &&
                            (currentDigest === undefined ||
                                (liveDigest === undefined && liveScopeDigest === undefined) ||
                                liveDigest === currentDigest ||
                                liveScopeDigest === currentDigest);
                        const requiredConflict = settledStep.review?.phase === 'integration'
                            ? await currentConflictAt(workspace, name).catch(() => undefined)
                            : undefined;
                        const liveCoversConflict = settledStep.review?.phase !== 'integration' || liveUnit === undefined
                            ? true
                            : (() => {
                                const conflict = reviewConflictOfRun(liveUnit);
                                return (conflict?.baseHead === requiredConflict?.baseHead &&
                                    conflict?.branchHead === requiredConflict?.branchHead);
                            })();
                        // An explicit retry preparing its snapshot is a live admission
                        // even before the scheduler holds it: the close waits, not refuses.
                        if ((liveCoversDigest && liveCoversConflict) ||
                            startingReviewUnitId(workspace, definition, settledStep, name, definitions) !==
                                undefined) {
                            continue;
                        }
                        const settled = await settledWholeScopeOf(workspace, definition, settledStep, name, reviewTimeoutMs());
                        if (settled === undefined) {
                            // No current record: steer only a whole-scope unit this turn's
                            // trigger evaluation actually skipped (autostart off), never a
                            // retained panel row and never a failed start, which keeps its
                            // own bounded refusal below.
                            if (!skippedWholeScope.has(skippedWholeScopeKey(workspace, sessionId, payload.turn, name, definition.id)) ||
                                dispatchFailure !== undefined) {
                                continue;
                            }
                            steer(`the close is refused: the ${definition.id} review for "${name}" is due and has not started; start it with ${reviewStartCommand(name, definition.id)}`);
                            delivery.spend();
                            refusedThisClose = true;
                            break;
                        }
                        if (settled.verdict === 'PASS')
                            continue;
                        steer(`the close is refused: ${settledWholeScopeText(definition, name, settled)}`);
                        delivery.spend();
                        refusedThisClose = true;
                        break;
                    }
                    if (refusedThisClose)
                        break;
                }
                // A settled lane unit refuses too: its start is suppressed, so no
                // local review run exists to surface the verdict through. A unit an
                // explicit retry already covers stays a silent waiting close.
                const taskSettlement = definitions.find((entry) => entry.id === 'task-review');
                const taskSettlementStep = taskSettlement?.steps.find((entry) => entry.executor === 'review');
                if (!refusedThisClose &&
                    taskSettlement !== undefined &&
                    taskSettlementStep !== undefined &&
                    ownedReviewStep(taskSettlement, taskSettlementStep)) {
                    const settledUnitOf = taskUnitSettlementOf(workspace, taskSettlement, taskSettlementStep);
                    const rule = reviewerBinding(workspace)?.taskRule;
                    const currentRuns = runs.map((entry) => advanced.get(entry.id) ?? entry);
                    const delivery = reviewDelivery(taskSettlement.settings.maxBlocks);
                    const taskOpenRuns = currentRuns
                        .filter((entry) => entry.definition.id === 'task-review' &&
                        (reviewLive(entry) ||
                            reviewLivenessOf(workspace, entry, definitions)?.state === 'waiting'))
                        .map((entry) => ({
                        id: entry.id,
                        change: String(entry.context.name ?? ''),
                        context: entry.context,
                    }));
                    for (const name of [...involved].sort()) {
                        if (delivery.remaining() <= 0)
                            break;
                        if (!CHANGE_NAME.test(name) || archivedChanges.has(name))
                            continue;
                        // A name the listing no longer holds is retired, not refused.
                        if (closeActiveNames !== undefined && !closeActiveNames.has(name))
                            continue;
                        const evaluated = await reviewUnits(workspace, name, settledUnitOf);
                        if (evaluated === undefined) {
                            const cached = (dueReviewsByWorkspace.get(workspace) ?? []).filter((row) => row.change === name && row.unit === 'tasks');
                            if (cached.length === 0)
                                continue;
                            const labels = cached
                                .slice(0, 3)
                                .map((row) => row.label ?? row.unitKey ?? row.definition)
                                .join('; ');
                            steer(`the close is refused: the task-review lanes of "${name}" could not be re-evaluated; ${String(cached.length)} due unit(s) remain: ${labels.slice(0, 200)}`);
                            delivery.spend();
                            refusedThisClose = true;
                            break;
                        }
                        const units = evaluated;
                        // A live or waiting run is a waiting close instead. An unsettled
                        // unit refuses only when this close skipped its automatic start
                        // (autostart off); a failed start keeps its own refusal. An
                        // oversized section has no section identity: refuse per task.
                        let dueUnit;
                        for (const entry of units) {
                            const identity = sectionUnitIdentity(name, entry);
                            // The refusal offers a section command only when the explicit
                            // start accepts it; otherwise it expands to the per-task rows.
                            const offered = entry.section !== undefined &&
                                identity !== undefined &&
                                sectionCommandFits(name, entry);
                            if (entry.section !== undefined && !offered) {
                                for (const task of entry.missing) {
                                    if (!skippedDueUnits.has(`${name}\u0000task:${task.id}`))
                                        continue;
                                    const taskUnit = { covered: entry.covered, missing: [task] };
                                    if (liveUnitRuns(name, taskUnit, taskOpenRuns, false).length > 0)
                                        continue;
                                    // The expanded task carries its own settlement, so its
                                    // refusal names the verdict, digest, record, and retry.
                                    const settlement = await settledUnitOf(name, taskUnit);
                                    dueUnit =
                                        settlement === undefined ? taskUnit : { ...taskUnit, settled: settlement };
                                    break;
                                }
                                if (dueUnit !== undefined)
                                    break;
                                continue;
                            }
                            if (entry.settled === undefined && !skippedDueUnits.has(dueUnitKey(name, entry))) {
                                continue;
                            }
                            if (liveUnitRuns(name, entry, taskOpenRuns, identity !== undefined).length === 0) {
                                dueUnit = entry;
                                break;
                            }
                        }
                        if (dueUnit === undefined)
                            continue;
                        steer(`the close is refused: rule "${rule ?? 'task-review'}": ${reviewUnitText(name, dueUnit, { ...(rule === undefined ? {} : { rule }) })}`);
                        delivery.spend();
                        refusedThisClose = true;
                        break;
                    }
                }
            }
            // A due unit whose start failed is refused, never released: the next
            // close retries it and the failure names the cause. It shares the
            // per-turn review delivery bound and holds the close only when steered.
            if (!refusedThisClose && !stopped() && dispatchFailure !== undefined) {
                const delivery = reviewDelivery(definitions.find((entry) => entry.id === 'task-review')?.settings.maxBlocks ?? 3);
                if (delivery.remaining() > 0) {
                    steer(`the close is refused: the review run for a due unit could not start: ${dispatchFailure.slice(0, 200)}; the next close retries it`);
                    delivery.spend();
                    refusedThisClose = true;
                }
            }
            // A completed retro run must not hide a checkpoint that went stale
            // later in the same turn: re-check the current-turn record on every
            // close and steer when the obligation reappears.
            if (!refusedThisClose && workflowOwnsCheckpoint && !stopped()) {
                const candidate = runs.find((run) => run.definition.id === 'retro' &&
                    typeof run.context.checkpoint === 'string' &&
                    checkpointTurnOf(run.context.checkpoint) === payload.turn &&
                    run.session === sessionId);
                // Use the post-advance state; a retrospective run cancelled by this
                // close (or ended by a disposal) must not be revived by this cleanup.
                const currentRetro = candidate === undefined ? undefined : (advanced.get(candidate.id) ?? candidate);
                if (currentRetro !== undefined &&
                    currentRetro.status !== 'cancelled' &&
                    currentRetro.status !== 'interrupted' &&
                    currentRetro.status !== 'failed' &&
                    typeof currentRetro.context.checkpoint === 'string') {
                    const issue = checkpointGateIssue(workspace, currentRetro.context.checkpoint, checkpointObservations(sessionId), checkpointApplicability.bottleneckAge, await checkpointOptions(payload.turn));
                    const blocks = currentRetro.turnBlocksTurn === payload.turn ? (currentRetro.turnBlocks ?? 0) : 0;
                    const limit = definitions.find((entry) => entry.id === 'retro')?.settings.maxBlocks ?? 3;
                    const alreadyUnchecked = (currentRetro.violations ?? []).some((violation) => violation.reason?.includes('checkpoint freshness refused') === true);
                    if (issue !== undefined && !alreadyUnchecked && blocks < limit) {
                        await persistRun(workspace, {
                            ...incrementTurnBlocks(currentRetro, journal.time()),
                            turnBlocksTurn: payload.turn,
                        }, auth, runGenerationsAtRead.get(currentRetro.id), sessionGenerationAtRead, currentRetro.updatedAt, stopped);
                        steer(issue.text);
                        refusedThisClose = true;
                    }
                    else if (issue !== undefined && blocks === limit) {
                        const violated = addViolation(currentRetro, `checkpoint freshness refused ${String(limit)} time(s); the close is allowed once as a VIOLATION`, { at: journal.time() });
                        await persistRun(workspace, { ...violated, turnBlocksTurn: payload.turn, turnBlocks: limit + 1 }, auth, runGenerationsAtRead.get(currentRetro.id), sessionGenerationAtRead, currentRetro.updatedAt, stopped);
                        steer(`Work checkpoint UNCHECKED: ${issue.text} This is not a pass.`);
                    }
                }
            }
            // The engine-owned work-progress and lane gates share this listener and
            // the turn-close delivery bound: past it they submit nothing and the
            // obligation stays due for the next turn, which starts a fresh budget.
            if (!refusedThisClose && !stopped()) {
                const delivery = reviewDelivery(definitions.find((entry) => entry.id === 'task-review')?.settings.maxBlocks ?? 3);
                if (delivery.remaining() > 0) {
                    const ownedText = await ownedGateRefusal(workspace, sessionId, payload.turn, payload.agent);
                    if (ownedText !== undefined) {
                        steer(ownedText);
                        delivery.spend();
                        refusedThisClose = true;
                    }
                }
            }
            await refreshPromptRuns(workspace);
        }
        catch (error) {
            publishListenerError(workspaceFor(services, payload.agent.session), error);
        }
    };
    const preparedTurnCloses = new PreparedDecisionCache();
    const preparingTurnCloses = new Set();
    const closeRequestGenerations = new Map();
    const closeExternalRevision = (workspace, sessionId, turn) => {
        const workspaceKey = workspaceStoreKey(workspace);
        return turnCloseRevision({
            sessionGeneration: sessionGeneration(sessionId),
            externalActivityEpoch: externalActivityEpochs.get(sessionId) ?? 0,
            workspaceActivityEpoch: workspaceExternalActivityEpochs.get(workspaceKey) ?? 0,
            turn,
            currentTurn: turns.get(sessionId) ?? -1,
            definitionsRevision: definitionsRegistry.revision,
            definitionsFailed: definitionLoadFailed.get(workspace) === true,
        });
    };
    const deliverTurnCloseSteers = (agent, stopSignal, texts) => {
        if (texts.length === 0)
            return;
        const gateMessages = new Set();
        const revoke = () => {
            for (const id of gateMessages) {
                try {
                    agent.inbox.remove(id);
                }
                catch {
                    // A disposed agent owns no inbox any more.
                }
            }
            gateMessages.clear();
        };
        stopSignal?.addEventListener('abort', revoke, { once: true });
        for (const text of texts) {
            if (stopSignal?.aborted === true || pluginDisposed)
                break;
            const message = {
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text }],
                source: { kind: 'workflows-gate' },
            };
            agent.steer(message);
            gateMessages.add(message.id);
        }
        if (stopSignal?.aborted === true || pluginDisposed)
            revoke();
    };
    listenEngine(() => measuredOn('agent/turn-stopping', (payload) => {
        try {
            if (payload.agent.session.header.origin === 'subagent')
                return;
            const stopSignal = payload.signal;
            const sessionId = String(payload.agent.session.id);
            const turn = payload.turn;
            const stopKey = `${sessionId}\u0000${String(turn)}`;
            const workspace = workspaceFor(services, payload.agent.session);
            const markTurnStopped = () => {
                markStopped(stopKey);
                if (workspace !== undefined)
                    stopManagedExecution(workspace, sessionId);
            };
            if (stopSignal?.aborted === true)
                markTurnStopped();
            else {
                stopSignal?.addEventListener('abort', markTurnStopped, { once: true });
            }
            if (stopSignal?.aborted === true) {
                if (workspace !== undefined) {
                    const generation = sessionGeneration(sessionId);
                    const baseKey = `${workspaceStoreKey(workspace)}\u0000${sessionId}\u0000${String(turn)}\u0000${String(generation)}`;
                    if (preparingTurnCloses.has(baseKey)) {
                        return {
                            reason: 'workflows state is being prepared; retry close',
                        };
                    }
                }
                return;
            }
            if (workspace === undefined)
                return;
            const generation = sessionGeneration(sessionId);
            const requestKey = `${workspaceStoreKey(workspace)}\u0000${sessionId}\u0000${String(turn)}`;
            const requestGeneration = closeRequestGenerations.get(requestKey);
            if (requestGeneration !== undefined && requestGeneration !== generation) {
                // A retried close from an older session lifetime must not prepare or
                // advance the recreated session's runs.
                closeRequestGenerations.delete(requestKey);
                return;
            }
            closeRequestGenerations.set(requestKey, generation);
            if (closeRequestGenerations.size > 1024) {
                const oldest = closeRequestGenerations.keys().next().value;
                if (oldest !== undefined)
                    closeRequestGenerations.delete(oldest);
            }
            const baseKey = `${workspaceStoreKey(workspace)}\u0000${sessionId}\u0000${String(turn)}\u0000${String(generation)}`;
            const externalRevision = closeExternalRevision(workspace, sessionId, turn);
            const closeRecord = recordQueues.get(sessionId);
            submitRuntimeEvent(workspace, 'turn/stopping', { turn, generation }, { sessionId, turnId: String(turn) });
            const closeRevision = { generation, revision: externalRevision };
            const preparedEntry = preparedTurnCloses.lookup(baseKey, closeRevision);
            if (preparedEntry.status === 'ready' && preparedEntry.value !== undefined) {
                const prepared = {
                    externalRevision,
                    steers: preparedEntry.value,
                };
                preparedTurnCloses.delete(baseKey);
                const steers = preparedCloseSteers(prepared, {
                    externalRevision,
                    cancelled: turnCancelled(sessionId, turn),
                    currentGeneration: generation === sessionGeneration(sessionId),
                    disposed: pluginDisposed,
                });
                if (steers !== undefined) {
                    deliverTurnCloseSteers(payload.agent, stopSignal, steers);
                    return;
                }
            }
            if (preparedTurnCloses.begin(baseKey, closeRevision)) {
                preparingTurnCloses.add(baseKey);
                backgroundTask(workspace, 'turn-close', async () => {
                    try {
                        const stopped = () => pluginDisposed ||
                            stopSignal?.aborted === true ||
                            turnCancelled(sessionId, turn) ||
                            generation !== sessionGeneration(sessionId);
                        if (stopped())
                            return;
                        // The observer's close record can create the integration run this
                        // evaluation must advance. This is the background evaluation, never
                        // a handler, so waiting for the preceding record cannot delay DSH;
                        // the record itself never waits for this evaluation.
                        if (closeRecord !== undefined) {
                            await closeRecord.catch(() => undefined);
                            if (stopped())
                                return;
                        }
                        const collected = [];
                        await evaluateTurnCloseRules(payload, (text) => {
                            if (!stopped())
                                collected.push(text);
                        }, generation);
                        const finalExternal = closeExternalRevision(workspace, sessionId, turn);
                        if (stopped() || finalExternal !== externalRevision)
                            return;
                        preparedTurnCloses.publish(baseKey, { generation, revision: finalExternal }, collected);
                    }
                    finally {
                        preparingTurnCloses.delete(baseKey);
                        preparedTurnCloses.finish(baseKey);
                    }
                });
            }
            // Never silently allow a close while its decision is unresolved; the
            // synthetic step is fenced out of external activity so this pending
            // steer cannot invalidate the prepared decision it is waiting for.
            deliverTurnCloseSteers(payload.agent, stopSignal, [PENDING_CLOSE_STEER]);
        }
        catch (error) {
            publishListenerError(workspaceFor(services, payload.agent.session), error);
        }
    }));
    const normalizedTaskText = (text) => text.replace(/\s+/gu, ' ').trim();
    /** Whether a checked task already has the marker-bound portable PASS approval. */
    const taskPassApproved = (workspace, change, taskId) => {
        const binding = reviewerBinding(workspace);
        if (binding?.invalid !== undefined)
            return false;
        const rule = binding?.taskRule ?? 'task-review';
        const record = readPortableApproval(workspace, change, taskId);
        if (record === undefined)
            return false;
        if (record.rule !== rule ||
            record.change !== change ||
            record.taskId !== taskId ||
            record.verdict !== 'PASS') {
            return false;
        }
        const target = record.target ?? {};
        if (!bindingAcceptsProvider(binding, target.provider))
            return false;
        if (binding?.model !== undefined && target.model !== binding.model)
            return false;
        return true;
    };
    /**
     * Resolve a model start's explicit selector to the run context: the change
     * name, and for a task-scoped review exactly one checked task or one section.
     * A definition without a review step refuses the selection.
     */
    const reviewStartContext = async (workspace, definition, selection) => {
        if (selection.change === undefined) {
            throw new Error('a review start needs the change it reviews');
        }
        const change = selection.change;
        if (!CHANGE_NAME.test(change))
            throw new Error(`"${change}" is not a change name`);
        if (selection.task !== undefined && selection.section !== undefined) {
            throw new Error('a review start accepts a task or a section, not both');
        }
        const step = definition.steps.find((entry) => entry.executor === 'review');
        if (step === undefined) {
            throw new Error(`definition "${definition.id}" is not a review`);
        }
        const context = { name: change };
        if (selection.task === undefined && selection.section === undefined) {
            if (step.review?.scope !== 'task')
                return context;
            // Preserve the legacy next-checked-task selection: the first checked task
            // that still lacks its portable PASS, in plan order.
            const checked = numberedTasks(await readTasksPlan(workspace, change)).filter((task) => task.checked);
            if (checked.length === 0) {
                throw new Error(`change "${change}" has no checked task; tick the completed task in tasks.md, then start its review`);
            }
            const next = checked.find((task) => !taskPassApproved(workspace, change, task.id));
            if (next === undefined) {
                throw new Error(`every checked task of change "${change}" already has a PASS; pass a task or section to re-review, or archive the change`);
            }
            context.taskId = next.id;
            return context;
        }
        if (step.review?.scope !== 'task') {
            throw new Error(`definition "${definition.id}" reviews the whole scope; omit task and section`);
        }
        if (selection.task !== undefined) {
            const tasks = numberedTasks(await readTasksPlan(workspace, change));
            const checked = tasks.filter((task) => task.checked);
            if (checked.length === 0) {
                throw new Error(`change "${change}" has no checked task; tick the completed task in tasks.md, then start its review`);
            }
            const needle = normalizedTaskText(selection.task);
            const task = tasks.find((entry) => entry.id === selection.task ||
                normalizedTaskText(entry.text) === needle ||
                normalizedTaskText(`${entry.number} ${entry.text}`) === needle);
            if (task === undefined) {
                throw new Error(`task "${selection.task}" was not found in change "${change}"; allowed checked tasks: ${checked.map((entry) => `${entry.number} ${entry.text}`).join('; ')}`);
            }
            if (!task.checked) {
                throw new Error(`task "${task.number} ${task.text}" is not checked in change "${change}"; only checked tasks can be reviewed`);
            }
            context.taskId = task.id;
            return context;
        }
        const section = resolveTaskSection(await readTasksPlan(workspace, change), selection.section ?? '', change);
        const identity = {
            name: change,
            taskId: sectionRecordId(section.key),
            section: section.key,
            sectionTitle: section.title,
            taskIds: section.covered.map((entry) => entry.id),
        };
        if (!reviewContextWithinBound({ ...identity, explicitReview: true })) {
            throw new Error(`section "${section.key}" of change "${change}" is over the ${String(MAX_CONTEXT_BYTES)}-byte context limit; split the section or review tasks individually`);
        }
        return identity;
    };
    const toolHostFor = (agent, workspace, auth, definitions, sessionGenerationAtEntry, entryTurn, entrySignal) => {
        const questions = questionsFor(agent);
        const entrySessionId = String(agent.session.id);
        const entryStopped = () => entrySignal?.aborted === true ||
            sessionGeneration(entrySessionId) !== sessionGenerationAtEntry ||
            turnCancelled(entrySessionId, entryTurn);
        return {
            workspace,
            session: entrySessionId,
            definitions,
            auth,
            maxRuns,
            enqueueWorkflowsMutation: (mutation) => enqueueWorkflowsMutation(mutation),
            mutationStopped: entryStopped,
            execution: executionService,
            executionCaller: {
                sessionId: String(agent.session.id),
                workspace,
                repositoryId: workspace,
                ...(entryTurn === undefined ? {} : { originTurn: entryTurn }),
            },
            orchestration: {
                enqueueIntegrationBatches: async (input) => await executionService.enqueueIntegrationBatches(workspace, {
                    targetBaseRef: input.base,
                    ownerSessionId: String(agent.session.id),
                    ...(input.changes === undefined ? {} : { changes: input.changes }),
                }),
                integrationQueueStatus: async (input) => await executionService.integrationQueueStatus(workspace, {
                    ...input,
                    ownerSessionId: String(agent.session.id),
                }),
                verifyIntegrationBatch: async (input) => {
                    const ownerSessionId = String(agent.session.id);
                    const leads = await executionService.listChangeLeads(workspace);
                    const workspaces = new Set([workspace]);
                    for (const lead of leads) {
                        if (lead.rootSessionId === ownerSessionId)
                            workspaces.add(lead.canonicalWorkspace);
                    }
                    const queue = await executionService.integrationQueueStatus(workspace, {
                        batchId: input.batchId,
                        ownerSessionId,
                    });
                    if (queue.ok && queue.batch !== undefined) {
                        for (const candidate of queue.batch.candidates)
                            workspaces.add(candidate.workspace);
                    }
                    const liveEntries = new Map();
                    for (const ws of workspaces) {
                        const { live } = await reviewFeedFacts(ws);
                        for (const entry of live)
                            liveEntries.set(`${entry.runId}:${String(entry.change)}`, entry);
                    }
                    return await executionService.verifyQueuedIntegrationBatch(workspace, {
                        batchId: input.batchId,
                        ownerSessionId,
                        live: [...liveEntries.values()],
                    });
                },
                integrateChange: async (input) => {
                    const ownerSessionId = String(agent.session.id);
                    const workerRefusal = protectedWorkerRefusal('integration merge');
                    if (workerRefusal !== undefined) {
                        return {
                            ok: false,
                            code: 'WORKER_DEGRADED',
                            reason: workerRefusal,
                            returnedToLead: true,
                            failedChange: input.change,
                        };
                    }
                    const ownerIntakeFailure = (block) => ({
                        ok: false,
                        code: block.decision.reason === 'owner_intake_pending'
                            ? 'OWNER_INTAKE_PENDING'
                            : block.decision.reason === 'owner_intake_unresolved'
                                ? 'OWNER_INTAKE_UNRESOLVED'
                                : 'OWNER_INTAKE_UNAVAILABLE',
                        reason: block.reason,
                        returnedToLead: true,
                        failedChange: input.change,
                    });
                    const initialOwnerIntake = ownerIntakeBlock(workspace, ownerSessionId, 'integration merge');
                    if (initialOwnerIntake !== undefined)
                        return ownerIntakeFailure(initialOwnerIntake);
                    if (workflowsMergeGateService === undefined) {
                        return {
                            ok: false,
                            code: 'MERGE_GATE_UNAVAILABLE',
                            reason: 'the Workflows merge gate service is unavailable; no merge was executed',
                            returnedToLead: true,
                            failedChange: input.change,
                        };
                    }
                    const gate = workflowsMergeGateService;
                    return await executionService.integrateQueuedChange(workspace, {
                        change: input.change,
                        base: input.base,
                        ownerSessionId,
                        ...(input.batchId === undefined ? {} : { batchId: input.batchId }),
                        authorize: async (request) => {
                            const workerRefusal = protectedWorkerRefusal('integration merge');
                            if (workerRefusal !== undefined) {
                                return { ok: false, reason: workerRefusal };
                            }
                            const liveOwnerIntake = ownerIntakeBlock(workspace, ownerSessionId, 'integration merge');
                            if (liveOwnerIntake !== undefined) {
                                return { ok: false, reason: liveOwnerIntake.reason };
                            }
                            return await gate.authorize(request);
                        },
                    });
                },
            },
            ...(questions === undefined ? {} : { questions }),
            now: () => journal.time(),
            sessionExecuting: (session) => services.agents.get(session)?.status === 'running',
            reviewLiveness: (run) => reviewLivenessOf(workspace, run, definitions),
            evidenceContext: (run, step) => {
                const sessionId = String(agent.session.id);
                const state = run.steps.find((entry) => entry.id === step.id);
                const calls = sessionToolCalls.get(sessionId) ?? [];
                const metrics = turnMetrics.get(sessionId);
                const lastWrite = lastCodeWriteAt(calls, workspace) ?? metrics?.lastWriteAt;
                return {
                    toolCalls: calls,
                    shellResults: sessionShellResults.get(sessionId) ?? [],
                    checkCommands: verifySettings.commands,
                    runGit: defaultGit,
                    ...(lastWrite === undefined ? {} : { lastWriteAt: lastWrite }),
                    ...(metrics?.lastWritePath === undefined ? {} : { lastWritePath: metrics.lastWritePath }),
                    ...(metrics?.lastCheckAt === undefined ? {} : { lastCheckAt: metrics.lastCheckAt }),
                    ...(state?.requestedAt === undefined ? {} : { stepStartedAt: state.requestedAt }),
                    ...(typeof state?.evidence?.answer === 'string'
                        ? { answers: [{ answer: state.evidence.answer }] }
                        : {}),
                };
            },
            listRuns: async () => {
                await recoverIfNeeded(workspace);
                return listAuthenticatedRuns(workspace, auth);
            },
            readRun: async (runId) => {
                await recoverIfNeeded(workspace);
                return readAuthenticatedRun(workspace, runId, auth);
            },
            // The observational status read: no recovery, no advancement, no write.
            readRunForStatus: async (runId) => readAuthenticatedRun(workspace, runId, auth),
            integrationState: async (run) => {
                if (run.definition.id !== 'integration-review')
                    return undefined;
                const change = typeof run.context.name === 'string' ? run.context.name : undefined;
                if (change === undefined || !CHANGE_NAME.test(change))
                    return undefined;
                const merge = await readMergeState(workspace, change).catch(() => undefined);
                const conversion = mergeStateStatusOf(merge);
                return conversion.detail === undefined
                    ? conversion.state
                    : `${conversion.state} (${conversion.detail}; ${conversion.remedy ?? 'repair the workspace merge state and retry'})`;
            },
            dueReviewStarts: async () => {
                const sessionId = String(agent.session.id);
                // The feed read seeds this session's due rows from its persisted
                // involvement and reconciles them, exactly as the review panel does.
                const feed = await liveReviewsIn(workspace, [sessionId]);
                const rows = (dueReviewsByWorkspace.get(workspace) ?? []).filter((row) => (row.sessions ?? [row.session]).includes(sessionId));
                const starts = [];
                for (const row of rows) {
                    // A settled unit is history; a live or waiting one is selected only to
                    // be reported, never to start a second reviewer.
                    if (uncoveredDueReviews([row], [], feed.settled).length === 0)
                        continue;
                    if (row.unit === 'integration') {
                        const readiness = await integrationReadinessOf(workspace, row.change);
                        if (!readiness.ready)
                            continue;
                    }
                    let selector = {};
                    if (row.unit === 'tasks') {
                        const key = row.unitKey ?? '';
                        selector = key.startsWith('section:')
                            ? { section: `id:${key.slice('section:'.length)}` }
                            : key.startsWith('task:')
                                ? { task: key.slice('task:'.length) }
                                : undefined;
                        if (selector === undefined)
                            continue;
                    }
                    starts.push({
                        definition: row.definition,
                        change: row.change,
                        unit: row.unit === 'tasks' ? (row.label ?? row.unitKey ?? row.unit) : row.unit,
                        selection: { change: row.change, ...selector },
                        ...(uncoveredDueReviews([row], feed.live, []).length === 0 ? { live: true } : {}),
                    });
                }
                const phaseOf = (definitionId) => {
                    const step = definitions
                        .find((entry) => entry.id === definitionId)
                        ?.steps.find((entry) => entry.executor === 'review');
                    return reviewPhase(step?.review?.scope ?? 'whole', step?.review?.phase);
                };
                // Whole-scope units first by phase and change, then task units by change
                // and unit, so the report is deterministic.
                const keyOf = (unit) => unit.selection.task === undefined && unit.selection.section === undefined
                    ? `0\u0000${phaseOf(unit.definition)}\u0000${unit.change}`
                    : `1\u0000${unit.change}\u0000${unit.unit}`;
                return starts.sort((left, right) => keyOf(left).localeCompare(keyOf(right)));
            },
            startRun: async (definition, at, selection, admission) => {
                const sessionId = String(agent.session.id);
                const mutationScope = { workspace, session: sessionId };
                const linkRun = (runId) => {
                    if (admission?.requestId === undefined)
                        return;
                    linkMutationRun(mutationScope, admission.requestId, runId);
                };
                const revalidateReusedRun = async (candidate) => await withRunLock(workspace, candidate.id, async () => {
                    const current = await readAuthenticatedRun(workspace, candidate.id, auth);
                    if (current === undefined) {
                        throw new Error(`run "${candidate.id}" is no longer readable`);
                    }
                    // Bind the request before releasing the run lock so a later
                    // cancellation reaches this still-submitted start.
                    linkRun(current.id);
                    return current;
                });
                const restoreResumedRun = async (resumedRun, generation, prior, marker) => {
                    if (prior === undefined)
                        return;
                    await withRunLock(workspace, resumedRun.id, async () => {
                        if (runGeneration(resumedRun.id) !== generation)
                            return;
                        const current = await readAuthenticatedRun(workspace, resumedRun.id, auth).catch(() => undefined);
                        if (current === undefined)
                            return;
                        if (current.status !== 'running' && current.status !== 'blocked')
                            return;
                        const replacement = interruptEndedRun(prior, true, journal.time()) ?? prior;
                        await writeCommit(workspace, replacement, auth);
                        bumpRunGeneration(resumedRun.id);
                        resumedRunIds.delete(resumedRun.id);
                        if (marker !== undefined && resumedReviewUnits.get(marker) === resumedRun.id) {
                            resumedReviewUnits.delete(marker);
                        }
                    }).catch(() => undefined);
                };
                const stoppedStartError = () => new Error('the run start was stopped before it was committed');
                const reviewStep = definition.steps.find((step) => step.executor === 'review');
                // A signal-less model start may outlive its turn's in-memory binding
                // (a reload clears the maps): bind the journaled open turn before
                // admission, so a stop recorded during the wait is still seen. With no
                // turn to bind and the owner executing, the review is left pending.
                let startTurn = entryTurn;
                let pending;
                if (reviewStep !== undefined && startTurn === undefined && entrySignal === undefined) {
                    // The comparison turn is the one captured at tool entry, before the
                    // tool helper's first await; a later turn that appears while the
                    // journal is read must defer this call.
                    const liveTurnAtEntry = entryTurn;
                    startTurn = await journalTurnOf(workspace, sessionId);
                    if (turns.get(sessionId) !== liveTurnAtEntry || startTurn === undefined) {
                        startTurn = undefined;
                        pending = REVIEW_START_DEFERRED_REASON;
                    }
                }
                // The turn and session lifecycle were captured at tool entry: a later
                // turn, or a disposal followed by a recreated agent, must not decide
                // this call's cancellation state.
                const cancelled = () => admission?.signal?.aborted === true ||
                    entryStopped() ||
                    turnCancelled(sessionId, startTurn);
                await recoverIfNeeded(workspace);
                if (cancelled())
                    throw stoppedStartError();
                let context = {};
                if (reviewStep === undefined) {
                    if (selection !== undefined &&
                        (selection.change !== undefined ||
                            selection.task !== undefined ||
                            selection.section !== undefined)) {
                        throw new Error(`definition "${definition.id}" has no review step; omit change, task, and section`);
                    }
                }
                else {
                    if (selection?.change === undefined) {
                        throw new Error(`definition "${definition.id}" is a review and needs the change it reviews; pass change and optionally task or section`);
                    }
                    // The shared readiness gates an explicit integration start exactly as
                    // it gates automatic admission.
                    if (definition.id === 'integration-review' &&
                        reviewStep.review?.phase === 'integration') {
                        const readiness = await integrationReadinessOf(workspace, selection.change);
                        if (cancelled())
                            throw stoppedStartError();
                        if (!readiness.ready) {
                            throw new Error(`integration review for "${selection.change}" is not ready: ${readiness.detail}; ${readiness.remedy}`);
                        }
                    }
                    context = {
                        ...(await reviewStartContext(workspace, definition, selection)),
                        explicitReview: true,
                    };
                    if (cancelled())
                        throw stoppedStartError();
                    // The selection helper bounds the request before the explicit flag:
                    // check the complete signed context that will be created, including
                    // the consumed flag a publication appends.
                    if (!reviewContextWithinBound({ ...context, explicitReview: true })) {
                        const label = typeof context.section === 'string'
                            ? `section "${context.section}"`
                            : `task "${String(context.taskId ?? '')}"`;
                        throw new Error(`${label} of change "${String(context.name)}" is over the ${String(MAX_CONTEXT_BYTES)}-byte context limit; split the section or review tasks individually`);
                    }
                }
                if (typeof context.name === 'string') {
                    await rememberInvolvement(workspace, sessionId, context.name);
                    if (cancelled())
                        throw stoppedStartError();
                }
                // Reuse a live run that already covers the selected unit: a repeated
                // model start must not create a second open run for the same task. A
                // live covering run is never advanced through this caller.
                let run;
                let dispatchNow = false;
                // Whether an existing run already covered the unit: the batch form
                // reports that unit live instead of started.
                let reused = false;
                // A review start reads the run history before the shared hold, so a slow
                // read of a large store never blocks an independent admission. The hold
                // keeps the freshness check, the selection refresh, the coverage decision
                // and the single reservation; a revision that moved meanwhile refreshes
                // the listing outside the hold first.
                let preparedHistory;
                const stoppedReview = () => new Error('the review start was stopped by the user');
                const incompleteHistory = () => new Error('the run history could not be read completely, so no review was started; retry the start');
                const prepareHistory = async () => {
                    const snapshot = await stableRunsCached(workspace, auth, cancelled);
                    return {
                        runs: [...snapshot.runs],
                        complete: snapshot.stable && snapshot.revision !== undefined,
                        ...(snapshot.revision === undefined ? {} : { revision: snapshot.revision }),
                    };
                };
                const prepareCompleteHistory = async () => {
                    let last = { runs: [], complete: false };
                    for (let attempt = 0; attempt < 64; attempt += 1) {
                        if (cancelled())
                            throw stoppedReview();
                        last = await prepareHistory();
                        if (last.complete)
                            return last;
                    }
                    return last;
                };
                const reviewWait = reviewStep === undefined
                    ? undefined
                    : {
                        session: sessionId,
                        ...(startTurn === undefined ? {} : { turn: startTurn }),
                        ...(entrySignal === undefined ? {} : { signal: entrySignal }),
                    };
                preparedHistory = await prepareCompleteHistory();
                if (cancelled())
                    throw stoppedReview();
                if (!preparedHistory.complete)
                    throw incompleteHistory();
                let release = await acquireAdmission(workspace, reviewWait);
                if (cancelled()) {
                    // A turn that stopped while the queue waited starts nothing.
                    await release();
                    throw stoppedReview();
                }
                const revisionIsCurrent = async () => {
                    const expected = preparedHistory?.revision;
                    if (expected === undefined)
                        return true;
                    try {
                        const proof = await readRunStoreProof(workspace, cancelled);
                        return proof.complete && proof.revision === expected;
                    }
                    catch {
                        return false;
                    }
                };
                let revisionVerified = false;
                for (let attempt = 0; attempt < 64; attempt += 1) {
                    if (await revisionIsCurrent()) {
                        revisionVerified = true;
                        break;
                    }
                    await release();
                    if (cancelled())
                        throw stoppedReview();
                    preparedHistory = await prepareCompleteHistory();
                    if (cancelled())
                        throw stoppedReview();
                    if (!preparedHistory.complete)
                        throw incompleteHistory();
                    release = await acquireAdmission(workspace, reviewWait);
                    if (cancelled()) {
                        await release();
                        throw stoppedReview();
                    }
                }
                if (!revisionVerified) {
                    // D3: the store kept moving across refreshes, so read it once
                    // authoritatively while the shared hold is held.
                    if (cancelled()) {
                        await release();
                        throw stoppedReview();
                    }
                    const listing = await listAuthenticatedRunsReporting(workspace, auth, {
                        stopped: cancelled,
                    }).catch(() => undefined);
                    if (cancelled()) {
                        await release();
                        throw stoppedReview();
                    }
                    if (listing === undefined || !listing.complete) {
                        await release();
                        throw incompleteHistory();
                    }
                    preparedHistory = {
                        runs: [...listing.runs],
                        complete: true,
                        ...(listing.revision === undefined ? {} : { revision: listing.revision }),
                    };
                }
                try {
                    if (reviewStep === undefined) {
                        run = await startRunForUnlocked(workspace, sessionId, auth, definition, context, undefined, cancelled, preparedHistory, linkRun);
                        dispatchNow = true;
                    }
                    else {
                        // The checked set can move while admission waits. Refresh the plan
                        // under the lock before the coverage decision, so a run covering only
                        // the old set is a partial overlap, never full coverage.
                        const refreshed = await refreshReviewSelection({
                            workspace,
                            change: String(context.name),
                            step: reviewStep,
                            selection: context,
                            explicit: true,
                        });
                        if (cancelled())
                            throw stoppedReview();
                        if (refreshed.kind === 'refused')
                            throw new Error(refreshed.reason);
                        if (refreshed.kind === 'skipped') {
                            throw new Error('the review selection has no eligible checked unit');
                        }
                        if (refreshed.kind === 'overflow') {
                            throw new Error(`section "${String(context.section)}" of change "${String(context.name)}" is over the ${String(MAX_CONTEXT_BYTES)}-byte context limit; split the section or review tasks individually`);
                        }
                        context = refreshed.context;
                        // Coverage, not the context's synthetic section id, decides a
                        // duplicate: a section run covers each task it lists, and a task
                        // run is covered by a section run that names it.
                        const idsOf = (values) => Array.isArray(values.taskIds)
                            ? values.taskIds.filter((entry) => typeof entry === 'string')
                            : typeof values.taskId === 'string'
                                ? [values.taskId]
                                : [];
                        const wanted = idsOf(context);
                        if (preparedHistory === undefined)
                            throw incompleteHistory();
                        const history = preparedHistory.runs;
                        const reviewKey = reviewKeyOfContext(reviewStep, context);
                        const coverage = reviewKey === undefined
                            ? {}
                            : await liveReviewCoverage({
                                workspace,
                                auth,
                                definition,
                                step: reviewStep,
                                change: String(context.name),
                                reviewKey,
                                ids: wanted,
                                section: context.section !== undefined,
                                session: sessionId,
                                runs: history,
                            });
                        if (cancelled())
                            throw stoppedReview();
                        const complete = coverage.complete;
                        if (complete !== undefined) {
                            run = await revalidateReusedRun(complete);
                            if (cancelled())
                                throw stoppedReview();
                            reused = true;
                            // A run this host resumed elsewhere (the watcher) but never
                            // dispatched is claimed here: the marker covers it, and this start
                            // is the dispatch it was waiting for.
                            if ((run.status === 'running' || run.status === 'blocked') &&
                                pending === undefined &&
                                !reviewLive(run) &&
                                !reviewStarting.has(run.id) &&
                                !reviewStepReserved(run, definition) &&
                                !cancelled()) {
                                dispatchNow = true;
                            }
                        }
                        else {
                            const partial = coverage.partial;
                            if (partial !== undefined) {
                                throw new Error(overlapRefusal(partial, context.section !== undefined));
                            }
                            const started = await startOrResumeReview({
                                workspace,
                                sessionId,
                                auth,
                                definition,
                                step: reviewStep,
                                context,
                                explicit: true,
                                requestedAt: at,
                                cancelled,
                                ...(admission?.signal === undefined ? {} : { signal: admission.signal }),
                                ...(pending === undefined ? {} : { deferred: pending }),
                                runs: history,
                                historyComplete: true,
                                create: (selection, createCancelled) => startRunForUnlocked(workspace, sessionId, auth, definition, selection, undefined, createCancelled ?? cancelled, preparedHistory, linkRun),
                            });
                            if (started.kind === 'started') {
                                if (started.resumed) {
                                    const restore = async () => {
                                        await restoreResumedRun(started.run, started.generation, started.resumedPrior, started.resumedMarker);
                                    };
                                    if (cancelled()) {
                                        await restore();
                                        throw stoppedReview();
                                    }
                                    try {
                                        run = await revalidateReusedRun(started.run);
                                    }
                                    catch (error) {
                                        if (cancelled())
                                            await restore();
                                        throw error;
                                    }
                                    if (cancelled()) {
                                        await restore();
                                        throw stoppedReview();
                                    }
                                    dispatchNow = run.status === 'running' || run.status === 'blocked';
                                }
                                else {
                                    run = started.run;
                                    dispatchNow = true;
                                }
                            }
                            else if (started.kind === 'live') {
                                run = await revalidateReusedRun(started.run);
                                if (cancelled())
                                    throw stoppedReview();
                                reused = true;
                            }
                            else if (started.kind === 'stopped') {
                                throw new Error('the review start was stopped by the user');
                            }
                            else if (started.kind === 'deferred') {
                                throw new Error(started.reason);
                            }
                            else if (started.kind === 'overflow') {
                                throw new Error(`section "${String(context.section)}" of change "${String(context.name)}" is over the ${String(MAX_CONTEXT_BYTES)}-byte context limit; split the section or review tasks individually`);
                            }
                            else if (started.kind === 'refused' || started.kind === 'failed') {
                                throw new Error(started.reason);
                            }
                            else {
                                throw new Error(`the review start for "${String(context.name)}" has no eligible checked unit`);
                            }
                        }
                    }
                    linkRun(run.id);
                    // Hold the admission from the moment the run is actionable: the
                    // workspace lock is released next, so a concurrent start sees this
                    // run (fresh or resumed) before its reviewer is admitted.
                    if (dispatchNow && reviewStep !== undefined)
                        reviewStarting.set(run.id, run);
                }
                finally {
                    await release();
                }
                if (!dispatchNow) {
                    // A reused PASS already carried by this run can settle its pending
                    // coverage step from current portable evidence, with no new turn.
                    if (reviewStep !== undefined && typeof run.context.name === 'string') {
                        void advanceEligibleCompletion(workspace, run.context.name);
                    }
                    return { run, firstStep: definition.steps[0]?.id ?? 'end', reused };
                }
                const admitsReview = reviewStep !== undefined;
                // The run is already durably admitted. Review input preparation and
                // reviewer activation are background work; returning here keeps the
                // workflows tool and the host event loop independent of snapshot/Git
                // duration. The run id/first step remain the synchronous contract.
                const legacyState = legacySignalState();
                void runInBackground(workspace, 'advance-run', () => advanceRun(workspace, run, definition, agent, auth, legacyState.installed, legacyState.enabled, startTurn ?? 1, undefined, undefined, entrySignal, cancelled))
                    .catch(() => undefined)
                    .finally(() => {
                    if (admitsReview)
                        reviewStarting.delete(run.id);
                });
                return { run, firstStep: definition.steps[0]?.id ?? 'end', reused };
            },
            resumeRun: async (runId, _at, admission) => {
                const sessionId = String(agent.session.id);
                const stopped = () => admission?.signal?.aborted === true || entryStopped();
                await recoverIfNeeded(workspace);
                if (stopped())
                    throw new Error('the run resume was stopped before it was committed');
                const entryGeneration = sessionGenerationAtEntry;
                let refusal;
                // The transition is read, validated and committed inside the lock; a
                // disposal that lands while it waits makes the commit fail.
                const committed = await withRunLock(workspace, runId, async () => {
                    if (stopped())
                        return undefined;
                    try {
                        const prior = await readAuthenticatedRun(workspace, runId, auth);
                        if (stopped())
                            return undefined;
                        if (prior !== undefined) {
                            const denied = await integrationResumeRefusal(workspace, prior);
                            if (stopped())
                                return undefined;
                            if (denied !== undefined) {
                                refusal = denied;
                                return undefined;
                            }
                        }
                        const resumed = await resumeRun(workspace, runId, auth, Date.now(), sessionId, false);
                        if (stopped())
                            return undefined;
                        const result = await commitResume(workspace, resumed, prior, sessionId, auth, entryGeneration, stopped);
                        if (result !== undefined && admission?.requestId !== undefined) {
                            linkMutationRun({ workspace, session: sessionId }, admission.requestId, result.run.id);
                        }
                        return result;
                    }
                    catch {
                        return undefined;
                    }
                });
                if (committed === undefined) {
                    if (stopped())
                        throw new Error('the run resume was stopped before it was committed');
                    throw new Error(refusal ?? 'the run could not be resumed; retry');
                }
                void refreshPromptRuns(workspace);
                return { run: committed.run, stepId: committed.stepId };
            },
            cancelRun: async (runId, _at, admission) => {
                const stopped = () => admission?.signal?.aborted === true || entryStopped();
                if (stopped())
                    throw new Error('the run cancel was stopped before it was committed');
                await recoverIfNeeded(workspace);
                if (stopped())
                    throw new Error('the run cancel was stopped before it was committed');
                // The transition is read, validated and committed inside the lock; a
                // delayed disposal either goes first (and the cancel reads it) or sees
                // the terminal cancellation and skips.
                const committed = await withRunLock(workspace, runId, async () => {
                    if (stopped())
                        return undefined;
                    try {
                        const cancelledRun = await cancelRun(workspace, runId, auth, Date.now(), undefined, false);
                        if (stopped())
                            return undefined;
                        const published = await writeCommit(workspace, cancelledRun, auth, stopped);
                        if (!published)
                            return undefined;
                        bumpRunGeneration(runId);
                        forgetSettledTriggerKey(seen, cancelledRun);
                        return cancelledRun;
                    }
                    catch {
                        return undefined;
                    }
                });
                if (committed === undefined) {
                    if (stopped())
                        throw new Error('the run cancel was stopped before it was committed');
                    throw new Error('the run could not be cancelled; retry');
                }
                cancelRunMutations(runId, 'the run was cancelled');
                void refreshPromptRuns(workspace);
                return committed;
            },
            note: async (input) => {
                const session = String(agent.session.id);
                const written = await executeNote(workspace, session, input);
                return written.text;
            },
        };
    };
    // The model-facing tool is optional; a host without a tool registry keeps the
    // gates and the recorder.
    const toolsService = optionalService('tools');
    if (toolsService?.register !== undefined) {
        ctx.effect(() => toolsService.register({
            name: 'workflows',
            description: 'List, start, resume, inspect, evidence-check, cancel a stored workflow run, record a progress note, request adoption of an existing change after a direct user confirmation, begin, inspect, or stop a continuous execution, or enqueue, inspect, verify, and integrate root-owned Change Lead batches. It never accepts a script or definition, never installs a definition, never starts an adoption without the host asking the user, and never writes an approval.',
            parameters: {
                type: 'object',
                properties: {
                    action: {
                        type: 'string',
                        enum: [
                            'list',
                            'start',
                            'resume',
                            'status',
                            'evidence',
                            'cancel',
                            'adopt',
                            'note',
                            'execution_begin',
                            'execution_status',
                            'execution_stop',
                            'integration_enqueue',
                            'integration_status',
                            'integration_verify',
                            'integration_integrate',
                        ],
                        description: 'The bounded action to run.',
                    },
                    requestId: {
                        type: 'string',
                        description: 'The start, resume, and cancel actions only: idempotency identity for a retry; omitted allocates a fresh one.',
                    },
                    all: {
                        type: 'boolean',
                        description: 'The start action only: start every due review unit of this workspace in one call and report each outcome; omit definitionId, change, task, and section.',
                    },
                    definitionId: { type: 'string', description: 'A stored definition id.' },
                    runId: { type: 'string', description: 'A workflow run id.' },
                    stepId: { type: 'string', description: 'A step id of the run.' },
                    change: {
                        type: 'string',
                        description: 'The change a review start reviews, the change to adopt after the user confirms, or the change a note belongs to.',
                    },
                    task: {
                        type: 'string',
                        description: 'The note action\u2019s unchecked task text or 16-character task id, or a task-scoped review start\u2019s explicit checked task id or text.',
                    },
                    section: {
                        type: 'string',
                        description: 'A task-scoped review start only: the tasks.md level-2 heading number (1, 1.x) or its normalized title; mutually exclusive with task.',
                    },
                    status: {
                        type: 'string',
                        enum: ['in-progress', 'blocked'],
                        description: 'The note action only: the explicit state of the unchecked task.',
                    },
                    reason: {
                        type: 'string',
                        description: 'The note action only: why the task spans turns or is blocked, recorded with the worktree digest.',
                    },
                    scope: {
                        type: 'object',
                        properties: {
                            kind: { type: 'string', enum: ['changes', 'active_changes', 'task'] },
                            changes: { type: 'array', items: { type: 'string' } },
                            description: { type: 'string' },
                            paths: { type: 'array', items: { type: 'string' } },
                        },
                        required: ['kind'],
                        additionalProperties: false,
                        description: 'execution_begin only: the scope to reconcile with the complete authenticated owner outcome.',
                    },
                    completion: {
                        type: 'string',
                        enum: ['implement', 'archive', 'integrate'],
                        description: 'execution_begin only: the requested completion boundary.',
                    },
                    parallel: {
                        type: 'boolean',
                        description: 'execution_begin only: false restricts delegation further; true never relaxes an owner restriction.',
                    },
                    executionId: {
                        type: 'string',
                        description: 'execution_status and execution_stop only: the execution identity.',
                    },
                    changes: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'integration_enqueue only: prepared change names to freeze; omitted enqueues every prepared change on the target base.',
                    },
                    base: {
                        type: 'string',
                        description: 'integration_enqueue and integration_integrate: the target base Git ref or commit.',
                    },
                    batchId: {
                        type: 'string',
                        description: 'integration_status, integration_verify, and integration_integrate: one recorded batch identity.',
                    },
                    offset: {
                        type: 'integer',
                        minimum: 0,
                        description: 'execution_status only: bounded change-portfolio pagination offset for discovering remaining entries.',
                    },
                    evidence: {
                        type: 'object',
                        properties: {
                            kind: { type: 'string' },
                            ref: { type: 'string' },
                        },
                        required: ['kind', 'ref'],
                        additionalProperties: false,
                        description: 'The evidence the host verifier must check; a text claim is refused.',
                    },
                },
                required: ['action'],
                additionalProperties: false,
            },
            output: {
                schema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                },
                render: (_args, value) => [
                    { type: 'text', text: String(value.text ?? '') },
                ],
            },
            execute: async (args, exec) => {
                const requestedAt = journal.time();
                const agent = exec.agent;
                if (agent === undefined)
                    throw new Error('workflows: the tool needs a live session');
                // Capture the session lifecycle and turn before any await: a
                // disposal or a later turn must invalidate this call, and a stop
                // followed by a new turn must never activate a reviewer.
                const sessionIdAtEntry = String(agent.session.id);
                const sessionGenerationAtEntry = sessionGeneration(sessionIdAtEntry);
                // The observed or journal-recovered turn wins over the metrics
                // placeholder: an unrelated signal-less tool result can leave a 0
                // there, and a stop recorded for the real turn must be visible.
                const observedTurn = turns.get(sessionIdAtEntry) ?? recoveredTurns.get(sessionIdAtEntry);
                const metricTurn = turnMetrics.get(sessionIdAtEntry)?.turn;
                const entryTurn = observedTurn ??
                    (metricTurn === undefined || metricTurn === 0 ? undefined : metricTurn);
                const workspace = workspaceFor(services, agent.session);
                if (workspace === undefined)
                    throw new Error('workflows: the session workspace is unavailable');
                await ensureAuth();
                const auth = storedAuth;
                if (auth === undefined)
                    throw new Error('workflows: the host key is unavailable');
                const definitions = await definitionsFor(workspace);
                const action = isRecord(args) && typeof args.action === 'string' ? args.action : undefined;
                const toolHandler = action === 'status'
                    ? 'workflows.status'
                    : action !== undefined && workflowsMutationActions.has(action)
                        ? 'workflows.mutation'
                        : undefined;
                const host = toolHostFor(agent, workspace, auth, definitions, sessionGenerationAtEntry, entryTurn, exec.signal);
                if (toolHandler === 'workflows.mutation') {
                    const workerRefusal = protectedWorkerRefusal('workflows mutation');
                    if (workerRefusal !== undefined) {
                        return {
                            text: JSON.stringify({
                                ok: false,
                                status: 'PENDING',
                                code: 'WORKER_DEGRADED',
                                retryable: true,
                                reason: workerRefusal,
                            }),
                        };
                    }
                }
                if (toolHandler === undefined) {
                    return { text: await executeWorkflowsTool(args, host, requestedAt) };
                }
                if (toolHandler === 'workflows.mutation' &&
                    action !== undefined &&
                    action !== 'start' &&
                    action !== 'resume' &&
                    action !== 'cancel') {
                    const operation = mutationProtectedOperation(action);
                    const fingerprint = createHash('sha256')
                        .update(JSON.stringify([workspaceStoreKey(workspace), sessionIdAtEntry, action, args]))
                        .digest('hex');
                    return {
                        text: await handlerLatency.measureAsync(toolHandler, async () => {
                            const outcome = await protectedActions.runProtected({
                                workspace,
                                operation,
                                session: sessionIdAtEntry,
                                turn: String(entryTurn ?? 0),
                                generation: sessionGenerationAtEntry,
                                callId: `workflows:${action}:${fingerprint.slice(0, 24)}`,
                                operationFingerprint: fingerprint,
                                definitions: protectedDefinitionsState(workspace),
                                recovery: async () => {
                                    await loadDefinitions(workspace);
                                },
                                gate: () => {
                                    if (pluginDisposed ||
                                        exec.signal?.aborted === true ||
                                        sessionGeneration(sessionIdAtEntry) !== sessionGenerationAtEntry ||
                                        turnCancelled(sessionIdAtEntry, entryTurn) ||
                                        (entryTurn !== undefined &&
                                            stoppedTurnKeys.has(`${sessionIdAtEntry}\u0000${String(entryTurn)}`))) {
                                        return {
                                            allow: false,
                                            reason: 'the workflow mutation was stopped before execution',
                                        };
                                    }
                                    const workerRefusal = protectedWorkerRefusal('workflows mutation');
                                    if (workerRefusal !== undefined) {
                                        return {
                                            allow: false,
                                            reason: workerRefusal,
                                            status: 'PENDING',
                                            code: 'worker-degraded',
                                            retryable: true,
                                        };
                                    }
                                    const intakeBlock = ownerIntakeBlock(workspace, sessionIdAtEntry, action === 'integration_integrate'
                                        ? 'integration merge'
                                        : 'workflows mutation');
                                    if (intakeBlock !== undefined) {
                                        const intakeCode = intakeBlock.decision.reason === 'owner_intake_pending'
                                            ? 'OWNER_INTAKE_PENDING'
                                            : intakeBlock.decision.reason === 'owner_intake_unresolved'
                                                ? 'OWNER_INTAKE_UNRESOLVED'
                                                : 'OWNER_INTAKE_UNAVAILABLE';
                                        return {
                                            allow: false,
                                            reason: `${intakeCode}: ${intakeBlock.reason}`,
                                            status: intakeBlock.decision.reason === 'owner_intake_pending'
                                                ? 'PENDING'
                                                : 'DENY',
                                            code: 'decision-denied',
                                            retryable: intakeBlock.decision.retryable,
                                        };
                                    }
                                    return { allow: true };
                                },
                                run: async () => {
                                    if (pluginDisposed ||
                                        exec.signal?.aborted === true ||
                                        sessionGeneration(sessionIdAtEntry) !== sessionGenerationAtEntry ||
                                        turnCancelled(sessionIdAtEntry, entryTurn) ||
                                        (entryTurn !== undefined &&
                                            stoppedTurnKeys.has(`${sessionIdAtEntry}\u0000${String(entryTurn)}`))) {
                                        throw new Error('the workflow mutation was stopped before execution');
                                    }
                                    return await executeWorkflowsTool(args, host, requestedAt);
                                },
                            });
                            if (!outcome.ok) {
                                return JSON.stringify({
                                    ok: false,
                                    status: outcome.status,
                                    code: outcome.code,
                                    retryable: outcome.retryable,
                                    reason: outcome.reason,
                                });
                            }
                            return outcome.value;
                        }),
                    };
                }
                return {
                    text: await handlerLatency.measureAsync(toolHandler, () => executeWorkflowsTool(args, host, requestedAt)),
                };
            },
        }));
    }
    /**
     * The outstanding review units of one workspace, one compact line per unit.
     * Every due lane of every change is listed, so a delivered status with many
     * lanes never drops one to the truncation budget.
     */
    const reviewUnitLines = async (workspace, runs, definitions, session) => {
        const openRuns = pendingReviewRuns(runs, definitions).filter((entry) => entry.session === session || entry.state === 'open' || reviewLive(entry));
        const changes = [
            ...new Set([...(await activeChangeNames(workspace)), ...openRuns.map((run) => run.change)]),
        ].sort();
        const lines = [];
        for (const name of changes) {
            const units = (await reviewUnits(workspace, name)) ?? [];
            for (const unit of units)
                lines.push(reviewUnitSummary(name, unit, { openRuns }));
        }
        return lines;
    };
    // The user-started `/workflows` command.
    const commandsService = optionalService('commands');
    if (commandsService?.register !== undefined) {
        ctx.effect(() => commandsService.register({
            definitionId: '@dsh-studio/plugin-workflows/workflows',
            name: 'workflows',
            description: 'Open the Workflows view, run/resume a workflow, install a definition after confirmation, adopt an existing change, inspect the integration queue, or print a bounded status.',
            // A command without an input descriptor counts as complete in the
            // composer, so Tab/Enter would run it before the user types arguments.
            input: {
                hint: 'run <definitionId> | resume <runId> | install <path> | adopt <name> | integration [status] | status',
            },
            handler: async (invocation) => {
                try {
                    const workspace = workspaceFor(services, invocation.agent.session);
                    if (workspace === undefined) {
                        return { kind: 'error', text: 'the session workspace is unavailable' };
                    }
                    await ensureAuth();
                    const auth = storedAuth;
                    if (auth === undefined) {
                        return { kind: 'error', text: 'the workflows host key is unavailable' };
                    }
                    const definitions = await definitionsFor(workspace);
                    const sessionId = String(invocation.agent.session.id);
                    // DSH passes the exact text after the command name as rawInput;
                    // arguments/text stay for older callers and tests.
                    const input = typeof invocation.rawInput === 'string'
                        ? invocation.rawInput
                        : typeof invocation.arguments === 'string'
                            ? invocation.arguments
                            : typeof invocation.text === 'string'
                                ? invocation.text
                                : '';
                    // An idle driver starts a turn from steer; request the pending
                    // main step so the turn-close gate can advance the run.
                    const steerPending = async (agent, runId) => {
                        const run = await readAuthenticatedRun(workspace, runId, auth);
                        if (run === undefined)
                            return;
                        const definition = definitions.find((entry) => entry.id === run.definition.id);
                        if (definition === undefined)
                            return;
                        const step = definition.steps.find((entry) => entry.id === pendingStep(run));
                        if (step === undefined)
                            return;
                        // A deferred step is never steered; only its legacy gate steers.
                        const state = legacySignalState();
                        const resolved = resolveOwnership(definition, state.installed, state.enabled).steps.find((entry) => entry.id === step.id);
                        if (resolved?.ownership !== 'own')
                            return;
                        // The host dispatches a tool, subagent, or human step at the
                        // turn close; steering the model would ask it to forge evidence.
                        if (step.executor !== 'main')
                            return;
                        // An explicit user run or resume gets a fresh bounded budget.
                        const budgeted = {
                            ...run,
                            steps: run.steps.map((entry) => entry.id === step.id ? { ...entry, steers: 0 } : entry),
                        };
                        const steered = requestMainStep({
                            run: budgeted,
                            definition,
                            step,
                            agent: {
                                steer: (text) => agent.steer({
                                    id: randomUUID(),
                                    role: 'user',
                                    content: [{ type: 'text', text }],
                                    source: { kind: 'workflows-gate' },
                                }),
                            },
                            evidenceContext: { workspace, values: run.context },
                            turn: turns.get(String(agent.session.id)) ?? 0,
                            maxAttempts: definition.settings.maxBlocks,
                            now: journal.time(),
                        });
                        if (!steered.steered) {
                            throw new Error(`the pending step "${step.id}" could not be steered: ${steered.reason}`);
                        }
                        // A command steer writes the same guarded store: a disposal
                        // during it must not revive the run.
                        await persistRun(workspace, steered.run, auth, runGeneration(run.id), sessionGeneration(String(agent.session.id)), run.updatedAt);
                    };
                    const questions = questionsFor(invocation.agent);
                    const host = {
                        workspace,
                        session: sessionId,
                        ...(questions === undefined ? {} : { questions }),
                        openView: () => 'The Workflows tab is the session entry point and the Workflow design card is the editor entry point; a Host command result cannot open a client view.',
                        run: async (definitionId) => {
                            await recoverIfNeeded(workspace);
                            const definition = definitions.find((entry) => entry.id === definitionId);
                            if (definition === undefined)
                                throw new Error(`no definition "${definitionId}"`);
                            const run = await startRunFor(workspace, sessionId, auth, definition);
                            await steerPending(invocation.agent, run.id);
                            return { runId: run.id, firstStep: definition.steps[0]?.id ?? 'end' };
                        },
                        resume: async (runId) => {
                            await recoverIfNeeded(workspace);
                            const entryGeneration = sessionGeneration(sessionId);
                            let refusal;
                            const committed = await withRunLock(workspace, runId, async () => {
                                try {
                                    const prior = await readAuthenticatedRun(workspace, runId, auth);
                                    if (prior !== undefined) {
                                        const denied = await integrationResumeRefusal(workspace, prior);
                                        if (denied !== undefined) {
                                            refusal = denied;
                                            return undefined;
                                        }
                                    }
                                    const result = await resumeRun(workspace, runId, auth, Date.now(), sessionId, false);
                                    return await commitResume(workspace, result, prior, sessionId, auth, entryGeneration);
                                }
                                catch {
                                    return undefined;
                                }
                            });
                            if (committed === undefined)
                                throw new Error(refusal ?? 'the run could not be resumed; retry');
                            void refreshPromptRuns(workspace);
                            await steerPending(invocation.agent, runId);
                            return { stepId: committed.stepId };
                        },
                        install: async (path) => {
                            const installed = await installDefinition(workspace, path, auth);
                            // The next command must see the definition without a restart.
                            definitionLoads.delete(workspace);
                            definitionsByWorkspace.delete(workspace);
                            return { id: installed.definition.id };
                        },
                        adopt: async (name) => {
                            const adopted = await adoptChange({
                                workspace,
                                change: name,
                                auth,
                                ...(questions === undefined ? {} : { questions }),
                                now: journal.time(),
                                verify: (targetWorkspace, change) => workerVerifyAdoptionFor(heavyTasks, targetWorkspace, change, true),
                            });
                            return adopted.ok ? { ok: true } : { ok: false, reason: adopted.reason };
                        },
                        status: async () => {
                            await recoverIfNeeded(workspace);
                            const runs = await listAuthenticatedRuns(workspace, auth);
                            const open = runs.filter((run) => run.status === 'running' || run.status === 'blocked');
                            const units = await reviewUnitLines(workspace, runs, definitions, String(invocation.agent.session.id));
                            const integrationLines = [];
                            if (definitions.some((entry) => entry.id === 'integration-review')) {
                                const statusService = ctx.get('workflowsReviewStatus');
                                for (const name of [...(await activeChangeNames(workspace))].sort()) {
                                    if (statusService === undefined)
                                        break;
                                    const status = await statusService.integrationStatus(workspace, name);
                                    integrationLines.push(`- ${name}: ${status.state}${status.readiness.ready ? '' : ` (${status.readiness.state}: ${status.readiness.detail}; ${status.readiness.remedy})`}`);
                                }
                            }
                            return [
                                `definitions: ${String(definitions.length)}; open runs: ${String(open.length)}; receipts: ${String((await listReceipts(workspace, auth)).length)}`,
                                ...(units.length === 0 ? [] : ['review units:', ...units]),
                                ...(integrationLines.length === 0
                                    ? []
                                    : ['integration merge state:', ...integrationLines]),
                            ].join('\n');
                        },
                        integrationQueueStatus: async () => {
                            const status = await executionService.integrationQueueStatus(workspace);
                            if (!status.ok)
                                return `integration queue unavailable: ${status.reason}`;
                            if (status.batches.length === 0)
                                return 'integration queue: empty';
                            return [
                                `integration queue: ${String(status.batches.length)} batch(es)`,
                                ...status.batches.slice(0, 20).map((batch) => {
                                    const changes = batch.candidates.map((entry) => entry.change).join(', ');
                                    return `- ${batch.batchId} [${batch.status}] changes: ${changes}; base ${batch.targetBaseHead.slice(0, 12)}; revision ${batch.frozenRevision.slice(0, 12)}; gate requests ${String(batch.gateRequests)}${batch.failure === undefined ? '' : `; failed: ${batch.failure.reason}`}`;
                                }),
                            ]
                                .join('\n')
                                .slice(0, 1200);
                        },
                    };
                    const result = await runWorkflowCommand(input, host);
                    return { kind: result.kind === 'error' ? 'error' : 'success', text: result.text };
                }
                catch (error) {
                    return { kind: 'error', text: boundedError(error) };
                }
            },
        }));
    }
    // The bounded active-run system-prompt context.
    registerActiveRunsContext(ctx, activePromptRuns, preparedPromptText);
    // The read-only API is optional at runtime but present on the Web host that
    // also carries the Client view; a host without Fetch keeps recording only.
    // The routes resolve the same OpenSpec workspace the host uses, so a nested
    // session directory still reads the run, note, and definition store it writes.
    const resolvedDirectory = {
        get: (session) => {
            const workspace = workspaceFor(services, session);
            if (workspace === undefined)
                throw new Error('the session workspace is unavailable');
            return workspace;
        },
    };
    registerWorkflowRoutes(ctx, {
        agents: services.agents,
        workingDirectory: resolvedDirectory,
        journal,
        healthFor,
        lastEventAtFor: (session) => sessionEventAt.get(session),
        triggers: [],
        triggersFor: () => definitionsRegistry.triggers(),
        installedDefinitionsFor: () => definitionsRegistry.definitions(),
        definitionsFor: (workspace) => definitionsByWorkspace.get(workspace) ?? [],
        definitionEntriesFor: (workspace) => listEditorDefinitions(workspace),
        definitionDocumentFor: (workspace, id) => readEditorDefinitionDocument(workspace, id),
        receiptsFor: async (workspace) => {
            const auth = storedAuth;
            return auth === undefined ? [] : listReceipts(workspace, auth);
        },
        mutationReceiptFor: (scope, requestId) => mutationQueue.receipt(scope, requestId),
        mutationReceiptsFor: (scope) => mutationQueue.list(scope),
        readAuthenticatedRun: authenticatedRunLookup,
        executionStatusFor: (workspace) => executionService.projection(workspace),
        reviewFeedFor: (workspace, sessions, authenticatedRun) => liveReviewsIn(workspace, sessions, authenticatedRun ?? authenticatedRunLookup, {
            includeExpired: true,
        }),
        cancelReviewFor: async (workspace, session, runId) => {
            const feed = await liveReviewsIn(workspace, [session]);
            if (!feed.live.some((entry) => entry.runId === runId && entry.session === session))
                return false;
            reviewScheduler.fence(runId);
            // A fenced run must not leave its earlier PASS readable before the discard
            // callback arrives: mirror the soft-completion cleanup at the fence.
            durableReviews.discard(runId);
            const retained = settledReviewsByWorkspace.get(workspace) ?? [];
            const kept = discardSettledReview(retained, runId);
            if (kept.length !== retained.length)
                settledReviewsByWorkspace.set(workspace, kept);
            return true;
        },
    });
    // The Design mode's write API shares the read API's carrier and host key, so a
    // saved definition is approved exactly as a `/workflows install` would be.
    registerEditorRoutes(ctx, {
        agents: services.agents,
        workingDirectory: resolvedDirectory,
        auth: async () => (storedAuth === undefined ? ensureAuth() : storedAuth),
    });
}
