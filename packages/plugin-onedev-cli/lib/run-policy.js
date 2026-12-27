import { HARD_CAPTURE_BYTES, MAX_TIMEOUT_MS } from './config.js';
import { assessCommand, hardBlockForArgv, } from './policy.js';
import { TodError } from './types.js';
const RUN_KEYS = new Set(['argv', 'cwd', 'timeoutMs', 'maxOutputBytes']);
/** Validate model-facing tod_run parameters and bounded overrides. */
export function parseTodRunArgs(raw, config) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        throw new TodError('tod_run arguments must be an object', 'TOD_INVALID_ARGUMENT');
    const record = raw;
    for (const key of Object.keys(record))
        if (!RUN_KEYS.has(key))
            throw new TodError(`tod_run received unknown option "${key}"`, 'TOD_INVALID_ARGUMENT');
    if (!Array.isArray(record.argv) || record.argv.length === 0)
        throw new TodError('tod_run requires a non-empty argv string array', 'TOD_INVALID_ARGUMENT');
    const argv = record.argv.map((value) => {
        if (typeof value !== 'string')
            throw new TodError('tod_run argv must contain only strings', 'TOD_INVALID_ARGUMENT');
        if (value.includes('\0'))
            throw new TodError('tod_run argv must not contain NUL bytes', 'TOD_INVALID_ARGUMENT');
        return value;
    });
    if (argv[0]?.length === 0)
        throw new TodError('tod_run command name must not be empty', 'TOD_INVALID_ARGUMENT');
    const result = { argv };
    if (record.cwd !== undefined) {
        if (typeof record.cwd !== 'string' || record.cwd.length === 0 || record.cwd.includes('\0'))
            throw new TodError('tod_run cwd must be a non-empty path without NUL bytes', 'TOD_INVALID_ARGUMENT');
        result.cwd = record.cwd;
    }
    for (const [name, maximum] of [
        ['timeoutMs', MAX_TIMEOUT_MS],
        ['maxOutputBytes', HARD_CAPTURE_BYTES],
    ]) {
        const value = record[name];
        if (value === undefined)
            continue;
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maximum)
            throw new TodError(`tod_run ${name} must be a positive integer no greater than ${maximum}`, 'TOD_INVALID_ARGUMENT');
        result[name] = value;
    }
    void config;
    return result;
}
function blockedDecision(block) {
    return {
        kind: 'deny',
        reason: block.reason,
        info: { name: 'TodError', code: 'TOD_BLOCKED' },
    };
}
function writeDenial(assessment) {
    return {
        kind: 'deny',
        reason: `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
        info: { name: 'TodError', code: 'TOD_BLOCKED' },
    };
}
/**
 * Wires tod_run's policy into DSH's policy pipeline. Pre-execute asks for
 * mutations/unclassified operations under `ask`; the monotonic guard repeats
 * hard blocks and fails closed if policy verification did not run.
 */
export class TodRunPolicy {
    #resolver;
    #help;
    #config;
    #assessments = new WeakMap();
    constructor(resolver, help, config) {
        this.#resolver = resolver;
        this.#help = help;
        this.#config = config;
    }
    /** Select the executable and classify one validated tod_run call. */
    async assess(exec, parsed) {
        const executable = await this.#resolver.select();
        const first = parsed.argv[0];
        const bare = first.startsWith('-');
        const builtins = bare ? new Set() : await this.#help.builtins(exec, executable);
        return { executable, assessment: assessCommand(parsed.argv, builtins) };
    }
    async preExecute(exec, next) {
        if (exec.name !== 'tod_run')
            return next();
        let parsed;
        try {
            parsed = parseTodRunArgs(exec.arguments, this.#config);
        }
        catch {
            return next();
        }
        const { assessment } = await this.assess(exec, parsed);
        this.#assessments.set(exec, assessment);
        if (assessment.block !== undefined)
            return blockedDecision(assessment.block);
        if (this.#config.writePolicy === 'deny' && assessment.kind !== 'read')
            return writeDenial(assessment);
        const decision = await next();
        if (decision.kind !== 'allow')
            return decision;
        if (this.#config.writePolicy === 'ask' && assessment.kind !== 'read') {
            return {
                kind: 'ask',
                reason: `tod_run requests a ${assessment.kind} OneDev CLI operation; writePolicy is "ask".`,
                displayReason: { en: 'Allow this OneDev CLI operation?' },
            };
        }
        return decision;
    }
    /** Monotonic guard: block hard exclusions, deny-policy writes, and unverified calls. */
    guard(exec) {
        if (exec.name !== 'tod_run')
            return undefined;
        let parsed;
        try {
            parsed = parseTodRunArgs(exec.arguments, this.#config);
        }
        catch {
            return undefined;
        }
        const staticBlock = hardBlockForArgv(parsed.argv);
        if (staticBlock !== undefined)
            return { reason: staticBlock.reason, info: { name: 'TodError', code: 'TOD_BLOCKED' } };
        const assessment = this.#assessments.get(exec);
        if (assessment === undefined)
            return {
                reason: 'OneDev CLI policy could not verify this tod_run call; refusing to execute it.',
                info: { name: 'TodError', code: 'TOD_BLOCKED' },
            };
        if (assessment.block !== undefined)
            return { reason: assessment.block.reason, info: { name: 'TodError', code: 'TOD_BLOCKED' } };
        if (this.#config.writePolicy === 'deny' && assessment.kind !== 'read')
            return {
                reason: `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
                info: { name: 'TodError', code: 'TOD_BLOCKED' },
            };
        return undefined;
    }
}
