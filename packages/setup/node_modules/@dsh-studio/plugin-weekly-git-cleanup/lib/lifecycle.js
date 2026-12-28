import { homedir } from 'node:os';
import { attachLifecycle, } from './schedule.js';
import { bindingFilePath, defaultStateRoot, scopeIdFor } from './state.js';
/** Companion-row module identity, distinct from the worker row that owns the Config schema. */
export const name = '@dsh-studio/plugin-weekly-git-cleanup/lifecycle';
export const inject = ['schedule'];
function isRootLifecycleContext(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const candidate = value;
    return typeof candidate.on === 'function' && typeof candidate.effect === 'function';
}
export function rootLifecycleContext(ctx) {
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
export function bindingFileFor(ctx) {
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
export function applyLifecycleOwner(ctx) {
    const schedule = ctx.get('schedule');
    if (schedule === undefined) {
        console.error('[@dsh-studio/plugin-weekly-git-cleanup] the schedule service is unavailable; lifecycle owner is inert');
        return;
    }
    const bindingFile = bindingFileFor(ctx);
    const loader = ctx.get('loader');
    attachLifecycle(rootLifecycleContext(ctx), { schedule, bindingFile, log: (message) => console.error(`[${name}] ${message}`) }, loader);
}
export function apply(ctx) {
    applyLifecycleOwner(ctx);
}
