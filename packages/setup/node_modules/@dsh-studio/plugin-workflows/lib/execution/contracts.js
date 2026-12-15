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
/** Validate and resolve the continuousExecution config block; fail loud on bad values. */
export function resolveContinuousExecutionConfig(value) {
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
    return {
        ok: true,
        config: { enabled, maxWriteLanes, assessmentIntervalSeconds },
    };
}
/** Stable execution identity from the authorized record and root session. */
export function executionIdFor(authorization) {
    return `exec-${authorization.authorizationId}`;
}
