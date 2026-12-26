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
/**
 * Ensure the one weekly Automation task exists, keep its packaged prompt
 * current, and couple pause/delete cleanup to live plugin disable/removal.
 */
export function apply(ctx, rawConfig = {}) {
    const schedule = ctx.get('schedule');
    if (schedule === undefined) {
        console.error(`[${name}] the schedule service is unavailable; no task was changed`);
        return;
    }
    const options = resolveConfig(rawConfig);
    const template = readFileSync(fileURLToPath(PROMPT_URL), 'utf8');
    const prompt = renderPrompt(template, options.workspaceRegistryFile);
    const profile = ctx.get('profileContext');
    const env = process.env;
    const home = homedir();
    const scope = scopeIdFor({
        ...(typeof profile?.dir === 'string' ? { profileDir: profile.dir } : {}),
        env,
        home,
    });
    const bindingFile = bindingFilePath(defaultStateRoot(env, home), scope);
    const log = (message) => {
        console.error(`[${name}] ${message}`);
    };
    const entry = ctx.fiber.entry;
    attachLifecycle(rootLifecycleContext(ctx), entry, { schedule, bindingFile, log });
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
