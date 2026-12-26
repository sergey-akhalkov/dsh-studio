import { isAbsolute, resolve } from 'node:path';
import { normalizeStateFile, publishSelection } from './git.js';
import { formatSelection, readSelection } from './selection.js';
export const name = '@dsh-studio/plugin-selection-sync';
/** The manager supplies change events; the profile supplies its directory and identity. */
export const inject = ['pluginManager', 'profileContext'];
function resolveConfig(config, actualProfile) {
    const repository = config.repository?.trim();
    const profile = config.profile?.trim() || 'desktop';
    if (repository === undefined || repository === '' || actualProfile !== profile)
        return undefined;
    if (!isAbsolute(repository)) {
        console.error(`dsh-studio-selection-sync: repository must be an absolute path, got "${repository}"`);
        return undefined;
    }
    try {
        return {
            repository: resolve(repository),
            remote: config.remote?.trim() || 'origin',
            branch: config.branch?.trim() || 'main',
            stateFile: normalizeStateFile(config.stateFile, profile),
            profile,
        };
    }
    catch (error) {
        console.error(`dsh-studio-selection-sync: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * Watch plugin-manager changes in the desktop profile and push its saved
 * enablement to the configured Git branch. The plugin is inert until a
 * machine-local `repository` is configured, and never runs for the `dev`
 * profile that mirrors the desktop patch.
 * @param ctx - Host context carrying the plugin manager and profile facts.
 * @param config - row configuration from the profile.
 */
export function apply(ctx, config = {}) {
    const profile = ctx.get('profileContext');
    if (profile === undefined)
        return;
    const options = resolveConfig(config, profile.name);
    if (options === undefined)
        return;
    let stopped = false;
    let timer;
    let active = false;
    let dirty = false;
    let abort;
    const synchronize = async () => {
        abort = new AbortController();
        try {
            const content = formatSelection(readSelection(profile.dir, options.profile));
            const result = await publishSelection({
                repository: options.repository,
                remote: options.remote,
                branch: options.branch,
                stateFile: options.stateFile,
                profile: options.profile,
                content,
                signal: abort.signal,
            });
            if (result.status === 'pushed' && !stopped) {
                console.info(`dsh-studio-selection-sync: pushed ${result.commit.slice(0, 12)} to ${options.remote}/${options.branch}`);
            }
        }
        catch (error) {
            if (!stopped)
                console.error(`dsh-studio-selection-sync: sync failed: ${messageOf(error)}`);
        }
        finally {
            abort = undefined;
        }
    };
    const drain = async () => {
        if (stopped || active)
            return;
        active = true;
        try {
            while (dirty && !stopped) {
                dirty = false;
                await synchronize();
            }
        }
        finally {
            active = false;
        }
    };
    const trigger = (delayMs = 250) => {
        if (stopped)
            return;
        dirty = true;
        if (active)
            return;
        if (timer !== undefined)
            clearTimeout(timer);
        timer = setTimeout(() => {
            timer = undefined;
            void drain();
        }, delayMs);
    };
    const onChanged = () => trigger();
    const listen = ctx;
    const unsubscribe = listen.on('plugin-manager/changed', onChanged);
    ctx.effect(() => () => {
        stopped = true;
        if (timer !== undefined)
            clearTimeout(timer);
        unsubscribe();
        abort?.abort();
    });
    trigger(0);
}
