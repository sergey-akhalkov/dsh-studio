/**
 * Shared contracts for the continuous execution scheduler. The Host and all
 * execution modules import only this file for cross-module shapes; the
 * composite TypeScript project includes it through `src/host`.
 */
export const CONTINUOUS_EXECUTION_DEFAULTS = {
    enabled: false,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
};
export const ASSESSMENT_INTERVAL_LIMITS = { min: 1, max: 900 };
export const HOST_EXECUTION_QUALIFICATION = Object.freeze({
    unattendedExecution: false,
    reasons: Object.freeze([
        'no running DSH Host process was launched or observed: the pinned SubagentRuntime cannot be imported in this workspace and the official agent-loop testkit is absent',
        'real SubagentRuntime activation, cwd, successor lifecycle and authorized lead return remain unverified',
        'unconfined shell, run_code and delegated write channels cannot claim pre-write enforcement',
    ]),
});
export const SESSION_REVIEW_DEFAULTS = {
    enabled: true,
    activeIntervalMinutes: 30,
};
/** Positive integer minutes; one day keeps the boundary explicit and bounded. */
export const SESSION_REVIEW_INTERVAL_LIMITS = { min: 1, max: 1440 };
/** Validate and resolve the sessionReview config block; fail loud on bad values. */
export function resolveSessionReviewConfig(value) {
    if (value === undefined) {
        return { ok: true, config: { ...SESSION_REVIEW_DEFAULTS } };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return {
            ok: false,
            issue: {
                field: 'sessionReview',
                message: 'workflows sessionReview must be an object',
            },
        };
    }
    const record = value;
    for (const key of Object.keys(record)) {
        if (key !== 'enabled' && key !== 'activeIntervalMinutes') {
            return {
                ok: false,
                issue: {
                    field: `sessionReview.${key}`,
                    message: `workflows sessionReview has unknown field "${key}"`,
                },
            };
        }
    }
    for (const field of ['enabled', 'activeIntervalMinutes']) {
        if (Object.hasOwn(record, field) && record[field] === null) {
            return {
                ok: false,
                issue: {
                    field: `sessionReview.${field}`,
                    message: `workflows sessionReview.${field} must not be null`,
                },
            };
        }
    }
    const enabled = record.enabled ?? SESSION_REVIEW_DEFAULTS.enabled;
    if (typeof enabled !== 'boolean') {
        return {
            ok: false,
            issue: {
                field: 'sessionReview.enabled',
                message: 'workflows sessionReview.enabled must be a boolean',
            },
        };
    }
    const activeIntervalMinutes = record.activeIntervalMinutes ?? SESSION_REVIEW_DEFAULTS.activeIntervalMinutes;
    if (typeof activeIntervalMinutes !== 'number' ||
        !Number.isSafeInteger(activeIntervalMinutes) ||
        activeIntervalMinutes < SESSION_REVIEW_INTERVAL_LIMITS.min ||
        activeIntervalMinutes > SESSION_REVIEW_INTERVAL_LIMITS.max) {
        return {
            ok: false,
            issue: {
                field: 'sessionReview.activeIntervalMinutes',
                message: `workflows sessionReview.activeIntervalMinutes must be an integer from ${String(SESSION_REVIEW_INTERVAL_LIMITS.min)} through ${String(SESSION_REVIEW_INTERVAL_LIMITS.max)}`,
            },
        };
    }
    return { ok: true, config: { enabled, activeIntervalMinutes } };
}
function foldedWorkspace(value) {
    const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '');
    return process.platform === 'win32' ? unified.toLowerCase() : unified;
}
const ROOT_ONLY_CHANGE_LEAD_OPERATIONS = new Set([
    'integration_merge',
    'merge_authorize',
    'owner_approval',
    'scope_expand',
]);
/**
 * Host-side authority check for delegated lead operations. Authority comes only
 * from the persisted assignment record and its current generation; a claimed
 * role name, prompt or self-report never grants it.
 */
export function authorizeChangeLeadOperation(assignment, request) {
    if (ROOT_ONLY_CHANGE_LEAD_OPERATIONS.has(request.operation)) {
        return {
            allowed: false,
            code: 'ROOT_ONLY',
            reason: `operation "${request.operation}" remains root-only and cannot be delegated to a Change Lead`,
        };
    }
    if (request.claimedRole === 'worker' || request.claimedRole === 'reviewer') {
        return {
            allowed: false,
            code: 'SELF_GRANTED_AUTHORITY',
            reason: `a ${request.claimedRole} cannot claim Change Lead authority`,
        };
    }
    if (assignment === undefined) {
        return {
            allowed: false,
            code: 'SELF_GRANTED_AUTHORITY',
            reason: 'no authenticated Change Lead assignment exists for this operation',
        };
    }
    if (assignment.change !== request.change) {
        return {
            allowed: false,
            code: 'FOREIGN_CHANGE',
            reason: `assignment "${assignment.assignmentId}" belongs to change "${assignment.change}", not "${request.change}"`,
        };
    }
    if (request.generation !== assignment.generation) {
        return {
            allowed: false,
            code: 'STALE_GENERATION',
            reason: `Change Lead generation ${String(request.generation)} is stale; current generation is ${String(assignment.generation)}`,
        };
    }
    if (request.workspace !== undefined &&
        foldedWorkspace(request.workspace) !== foldedWorkspace(assignment.canonicalWorkspace)) {
        return {
            allowed: false,
            code: 'FOREIGN_WORKSPACE',
            reason: `operation ran in a foreign workspace; change "${assignment.change}" is owned in its canonical workspace`,
        };
    }
    if (assignment.state !== 'active') {
        return {
            allowed: false,
            code: 'INACTIVE_ASSIGNMENT',
            reason: `Change Lead assignment "${assignment.assignmentId}" is ${assignment.state}, not active`,
        };
    }
    return {
        allowed: true,
        assignmentId: assignment.assignmentId,
        change: assignment.change,
        generation: assignment.generation,
    };
}
/** Fail closed on runtime evidence before advertising managed nested delegation. */
export function evaluateChangeLeadCapability(input) {
    const maxDepth = typeof input.maxDepth === 'number' && Number.isSafeInteger(input.maxDepth)
        ? input.maxDepth
        : null;
    const maxActiveSubagents = typeof input.maxActiveSubagents === 'number' && Number.isSafeInteger(input.maxActiveSubagents)
        ? input.maxActiveSubagents
        : null;
    const missing = [];
    if (!input.runtimeAvailable)
        missing.push('runtime_unavailable');
    if (input.supportsNestedDelegation === false || maxDepth === null || maxDepth < 2) {
        missing.push('nested_delegation_unsupported');
    }
    if (maxActiveSubagents === null || maxActiveSubagents < 2) {
        missing.push('shared_active_child_limit_insufficient');
    }
    if (input.supportsCancellation !== true)
        missing.push('cancellation_unverified');
    const hierarchical = input.runtimeAvailable &&
        input.supportsNestedDelegation !== false &&
        maxDepth !== null &&
        maxDepth >= 2 &&
        maxActiveSubagents !== null &&
        maxActiveSubagents >= 2;
    const safeContinuation = input.supportsSafeContinuation === true;
    if (!safeContinuation)
        missing.push('safe_continuation_unsupported');
    const managed = hierarchical && input.supportsCancellation === true && safeContinuation;
    return {
        hierarchical,
        managed,
        fallback: managed ? 'managed' : 'manual',
        maxDepth,
        maxActiveSubagents,
        missing,
        ...(missing.length === 0
            ? {}
            : {
                reason: `managed nested Change Lead execution is unavailable (${missing.join(', ')}); preserve obligations on the supported manual path`,
            }),
    };
}
export const EMPTY_EXECUTION_REGISTRY = {
    version: 1,
    generation: 0,
    executions: {},
    authorizations: {},
    lanes: {},
    assignments: {},
    triggers: {},
    assessments: {},
    bottlenecks: {},
    waits: {},
    stopped: {},
};
export const EMPTY_SESSION_REVIEW_REGISTRY = {
    sessions: {},
    reviews: {},
    history: {},
    redFlags: {},
    findings: {},
    actions: {},
    bottlenecks: {},
    ownerDecisions: {},
};
/** Validate and resolve the continuousExecution config block; fail loud on bad values. */
export function resolveContinuousExecutionConfig(value, qualification = HOST_EXECUTION_QUALIFICATION) {
    if (value === undefined) {
        return {
            ok: true,
            config: { ...CONTINUOUS_EXECUTION_DEFAULTS },
        };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return {
            ok: false,
            issue: {
                field: 'continuousExecution',
                message: 'workflows continuousExecution must be an object',
            },
        };
    }
    const record = value;
    for (const key of Object.keys(record)) {
        if (key !== 'enabled' && key !== 'maxWriteLanes' && key !== 'assessmentIntervalSeconds') {
            return {
                ok: false,
                issue: {
                    field: `continuousExecution.${key}`,
                    message: `workflows continuousExecution has unknown field "${key}"`,
                },
            };
        }
    }
    const enabled = record.enabled ?? CONTINUOUS_EXECUTION_DEFAULTS.enabled;
    if (typeof enabled !== 'boolean') {
        return {
            ok: false,
            issue: {
                field: 'continuousExecution.enabled',
                message: 'workflows continuousExecution.enabled must be a boolean',
            },
        };
    }
    const maxWriteLanes = record.maxWriteLanes ?? CONTINUOUS_EXECUTION_DEFAULTS.maxWriteLanes;
    if (typeof maxWriteLanes !== 'number' ||
        !Number.isSafeInteger(maxWriteLanes) ||
        maxWriteLanes < 1) {
        return {
            ok: false,
            issue: {
                field: 'continuousExecution.maxWriteLanes',
                message: 'workflows continuousExecution.maxWriteLanes must be a positive integer',
            },
        };
    }
    const assessmentIntervalSeconds = record.assessmentIntervalSeconds ?? CONTINUOUS_EXECUTION_DEFAULTS.assessmentIntervalSeconds;
    if (typeof assessmentIntervalSeconds !== 'number' ||
        !Number.isSafeInteger(assessmentIntervalSeconds) ||
        assessmentIntervalSeconds < ASSESSMENT_INTERVAL_LIMITS.min ||
        assessmentIntervalSeconds > ASSESSMENT_INTERVAL_LIMITS.max) {
        return {
            ok: false,
            issue: {
                field: 'continuousExecution.assessmentIntervalSeconds',
                message: 'workflows continuousExecution.assessmentIntervalSeconds must be an integer from 1 through 900',
            },
        };
    }
    if (enabled && !qualification.unattendedExecution) {
        return {
            ok: false,
            issue: {
                field: 'continuousExecution.enabled',
                message: 'workflows continuousExecution.enabled is forbidden until isolated Host qualification proves unattended execution capabilities',
            },
        };
    }
    return {
        ok: true,
        config: { enabled, maxWriteLanes, assessmentIntervalSeconds },
    };
}
/** Stable execution identity from the authorized record and root session. */
export function executionIdFor(authorization) {
    return `exec-${authorization.authorizationId}`;
}
