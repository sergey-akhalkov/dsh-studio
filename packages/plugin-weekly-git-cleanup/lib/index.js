import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.js';
import { applyLifecycleOwner, bindingFileFor, rootLifecycleContext } from './lifecycle.js';
import { renderPrompt } from './prompt.js';
import { attachLifecycle, classifyDisposal, reconcile, teardown, } from './schedule.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-weekly-git-cleanup';
export { Config } from './config.js';
/** Schedule owns the task; sessionController supplies the first Session's creation provider. */
export const inject = ['schedule', 'sessionController'];
const PROMPT_URL = new URL('../assets/weekly-cleanup.md', import.meta.url);
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function logError(message) {
    console.error(`[${name}] ${message}`);
}
/**
 * Bootstrap row: ensure the one weekly Automation task exists, keep its
 * packaged prompt current, pause on row disable, and join the lifecycle owner.
 * The companion lifecycle row is an always-active group row (an empty entry
 * list), so it runs while this opt-in row is disabled but stays out of the
 * Plugins page that lists non-group Loader entries.
 */
export function apply(ctx, rawConfig = {}) {
    if (Array.isArray(rawConfig)) {
        applyLifecycleOwner(ctx);
        return;
    }
    const schedule = ctx.get('schedule');
    if (schedule === undefined) {
        console.error(`[${name}] the schedule service is unavailable; no task was changed`);
        return;
    }
    const initialOptions = resolveConfig(rawConfig);
    const template = readFileSync(fileURLToPath(PROMPT_URL), 'utf8');
    const promptFor = (options) => renderPrompt(template, options.workspaceRegistryFile, options.forceWorktreeDays);
    const bindingFile = bindingFileFor(ctx);
    const log = logError;
    const entry = ctx.fiber.entry;
    const loader = ctx.get('loader');
    attachLifecycle(rootLifecycleContext(ctx), { schedule, bindingFile, log }, loader);
    let activation = Promise.resolve();
    const enqueueReconcile = (options) => {
        activation = activation.then(async () => {
            try {
                await reconcile({
                    schedule,
                    bindingFile,
                    prompt: promptFor(options),
                    options,
                    log,
                });
            }
            catch (error) {
                log(`reconciliation failed: ${errorText(error)}`);
            }
        });
    };
    ctx.effect(() => {
        enqueueReconcile(initialOptions);
        const on = ctx.on;
        const off = typeof on === 'function'
            ? on.call(ctx, 'loader/volatile-update', () => {
                try {
                    enqueueReconcile(resolveConfig(rawConfig));
                }
                catch (error) {
                    log(`config update ignored: ${errorText(error)}`);
                }
            })
            : undefined;
        return async () => {
            off?.();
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
