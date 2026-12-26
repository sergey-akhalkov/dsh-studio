import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.js';
import { renderPrompt } from './prompt.js';
import { attachLifecycle, classifyDisposal, reconcile, teardown, } from './schedule.js';
import { bindingFilePath, defaultStateRoot, scopeIdFor } from './state.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-weekly-git-cleanup';
/** Schedule owns the task; sessionController supplies the first Session's creation provider. */
export const inject = ['schedule', 'sessionController'];
const PROMPT_URL = new URL('../assets/weekly-cleanup.md', import.meta.url);
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function logError(message) {
    console.error(`[${name}] ${message}`);
}
function isRootLifecycleContext(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const candidate = value;
    return typeof candidate.on === 'function' && typeof candidate.effect === 'function';
}
function rootLifecycleContext(ctx) {
    const candidate = ctx;
    const symbolic = candidate[Symbol.for('cordis.root')];
    if (isRootLifecycleContext(symbolic))
        return symbolic;
    try {
        if (isRootLifecycleContext(candidate.root))
            return candidate.root;
    }
    catch {
        // Cordis 4.2+ rejects the legacy root property read.
    }
    return undefined;
}
function roleOf(raw) {
    if (raw.role === undefined || raw.role === 'bootstrap')
        return 'bootstrap';
    if (raw.role === 'lifecycle')
        return 'lifecycle';
    throw new Error('weekly-git-cleanup: "role" must be "bootstrap" or "lifecycle"');
}
function bindingFileFor(ctx) {
    const profile = ctx.get('profileContext');
    const env = process.env;
    const home = homedir();
    const scope = scopeIdFor({
        ...(typeof profile?.dir === 'string' ? { profileDir: profile.dir } : {}),
        env,
        home,
    });
    return bindingFilePath(defaultStateRoot(env, home), scope);
}
/** Always-active companion: owns Loader observation, grace timers, and pending removals. */
function applyLifecycleOwner(ctx) {
    const schedule = ctx.get('schedule');
    if (schedule === undefined) {
        console.error(`[${name}] the schedule service is unavailable; lifecycle owner is inert`);
        return;
    }
    const bindingFile = bindingFileFor(ctx);
    const loader = ctx.get('loader');
    attachLifecycle(rootLifecycleContext(ctx), { schedule, bindingFile, log: logError }, loader);
}
/**
 * Bootstrap row: ensure the one weekly Automation task exists, keep its
 * packaged prompt current, pause on row disable, and join the lifecycle owner.
 * The companion lifecycle row runs even while this opt-in row is disabled.
 */
export function apply(ctx, rawConfig = {}) {
    if (roleOf(rawConfig) === 'lifecycle') {
        applyLifecycleOwner(ctx);
        return;
    }
    const schedule = ctx.get('schedule');
    if (schedule === undefined) {
        console.error(`[${name}] the schedule service is unavailable; no task was changed`);
        return;
    }
    const options = resolveConfig(rawConfig);
    const template = readFileSync(fileURLToPath(PROMPT_URL), 'utf8');
    const prompt = renderPrompt(template, options.workspaceRegistryFile);
    const bindingFile = bindingFileFor(ctx);
    const log = logError;
    const entry = ctx.fiber.entry;
    const loader = ctx.get('loader');
    attachLifecycle(rootLifecycleContext(ctx), { schedule, bindingFile, log }, loader);
    let activation = Promise.resolve();
    ctx.effect(() => {
        activation = reconcile({ schedule, bindingFile, prompt, options, log }).then(() => undefined, (error) => {
            log(`reconciliation failed: ${errorText(error)}`);
        });
        return async () => {
            await activation;
            const kind = classifyDisposal(entry);
            if (kind !== 'row-disabled' && kind !== 'bundle-removed')
                return;
            try {
                await teardown({ kind, schedule, bindingFile, log });
            }
            catch (error) {
                log(`lifecycle teardown failed: ${errorText(error)}`);
            }
        };
    });
}
