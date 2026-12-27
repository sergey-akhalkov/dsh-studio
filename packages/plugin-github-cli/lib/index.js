import { dirname } from 'node:path';
import { GhAuthService } from './auth.js';
import { resolveGhConfig } from './config.js';
import { GhExecutor, } from './executor.js';
import { HelpCatalog } from './help.js';
import { defaultProcessPathBook } from './path.js';
import { GhResolver } from './resolver.js';
import { GhRunPolicy } from './run-policy.js';
import { defaultCacheDir, GhRuntimeManager } from './runtime.js';
import { createSkillProvider } from './skill.js';
import { GhStatusService } from './status.js';
import { createGhTools } from './tools.js';
/**
 * GitHub CLI plugin: wires the managed runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */
export const name = '@dsh-studio/plugin-github-cli';
export const inject = ['tools', 'skills'];
function serviceOf(ctx, name) {
    const get = ctx.get;
    return typeof get === 'function' ? get.call(ctx, name) : undefined;
}
export function apply(ctx, configInput = {}, options = {}) {
    const config = resolveGhConfig(configInput);
    const log = (message) => {
        const logger = ctx.logger;
        if (typeof logger?.warn === 'function')
            logger.warn(message);
    };
    const manager = options.manager ??
        new GhRuntimeManager({
            cacheDir: config.cacheDir ?? defaultCacheDir(),
            ...(options.platform === undefined ? {} : { platform: options.platform }),
            ...(options.arch === undefined ? {} : { arch: options.arch }),
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            ...(options.probe === undefined ? {} : { probe: options.probe }),
            ...(options.now === undefined ? {} : { now: options.now }),
            ...(options.random === undefined ? {} : { random: options.random }),
            ...(options.removeDirectory === undefined
                ? {}
                : { removeDirectory: options.removeDirectory }),
            ...(options.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: options.lockTimeoutMs }),
            ...(options.lockStaleMs === undefined ? {} : { lockStaleMs: options.lockStaleMs }),
            ...(options.lockRetryMs === undefined ? {} : { lockRetryMs: options.lockRetryMs }),
            log,
        });
    const resolver = options.resolver ??
        new GhResolver({
            manager,
            ...(config.executable === undefined ? {} : { configuredExecutable: config.executable }),
            ...(options.platform === undefined ? {} : { platform: options.platform }),
            ...(options.probeVersion === undefined ? {} : { probeVersion: options.probeVersion }),
            ...(options.pathValue === undefined ? {} : { pathValue: options.pathValue }),
        });
    const lifecycle = new AbortController();
    const executor = new GhExecutor({
        config,
        lifecycleSignal: lifecycle.signal,
        subprocess: () => serviceOf(ctx, 'subprocess'),
        sandboxPolicy: () => serviceOf(ctx, 'sandboxPolicy'),
        sandbox: () => serviceOf(ctx, 'sandbox'),
        workingDirectory: () => serviceOf(ctx, 'workingDirectory'),
        ...(options.now === undefined ? {} : { now: options.now }),
    });
    const help = new HelpCatalog({
        runHelp: (exec, executable, args, runOptions) => executor.execute(exec, executable, args, {
            ...runOptions,
            allowProcessFallbackCwd: true,
        }),
        defaultLimit: config.maxOutputBytes,
        maxLimit: config.maxOutputBytes,
        timeoutMs: Math.min(config.timeoutMs, 60_000),
    });
    const auth = new GhAuthService((exec, executable, args, runOptions) => executor.execute(exec, executable, args, { ...runOptions, allowProcessFallbackCwd: true }));
    const status = new GhStatusService({
        resolver,
        auth,
        platform: options.platform ?? process.platform,
        refreshHours: config.refreshHours,
        ...(options.now === undefined ? {} : { now: options.now }),
    });
    const policy = new GhRunPolicy(resolver, help, config);
    const pathBook = options.pathBook ?? defaultProcessPathBook;
    const owner = Symbol('dsh-studio-github-cli');
    const applyPath = (executable) => {
        help.clear();
        if (config.pathMode === 'process' &&
            config.executable === undefined &&
            executable !== undefined)
            pathBook.update(owner, dirname(executable));
        else
            pathBook.remove(owner);
    };
    manager.setOnChange(applyPath);
    applyPath(manager.current);
    const disposers = [];
    const track = (disposer) => {
        if (typeof disposer === 'function')
            disposers.push(disposer);
    };
    track(ctx.skills.registerProvider(() => createSkillProvider()));
    for (const tool of createGhTools({ config, resolver, status, help, executor, policy }))
        track(ctx.tools.register(tool));
    track(ctx.on('tools/pre-execute', (exec, next) => policy.preExecute(exec, next)));
    track(ctx.tools.guard((exec) => policy.guard(exec)));
    let disposed = false;
    ctx.effect(() => {
        if (config.executable === undefined) {
            manager.startAuto({
                autoInstall: config.autoInstall,
                autoUpdate: config.autoUpdate,
                refreshHours: config.refreshHours,
            });
        }
        else {
            void manager.validate();
        }
        return async () => {
            if (disposed)
                return;
            disposed = true;
            for (let index = disposers.length - 1; index >= 0; index--) {
                try {
                    disposers[index]?.();
                }
                catch {
                    // A scope-owned disposer may already have run during plugin unload.
                }
            }
            lifecycle.abort(new Error('github-cli plugin disposed'));
            manager.setOnChange(undefined);
            pathBook.remove(owner);
            help.clear();
            await manager.dispose();
        };
    });
}
