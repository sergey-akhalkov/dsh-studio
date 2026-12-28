import { dirname } from 'node:path';
import { TodAuthService } from './auth.js';
import { credentialSettingsOf, normalizeServerOrigin, resolveTodConfig, unwrapTodConfig, } from './config.js';
import { migrateLegacyTodToken, optionalHostService, readStoredTodToken, todCredentialServiceOf, } from './credentials.js';
import { TodExecutor, } from './executor.js';
import { OneDevForgeProvider, TOD_COMMAND_RULE, todOutputPullRequestUrls } from './forge.js';
import { HelpCatalog } from './help.js';
import { defaultProcessPathBook } from './path.js';
import { TodResolver } from './resolver.js';
import { TodRunPolicy } from './run-policy.js';
import { defaultCacheDir, TodRuntimeManager } from './runtime.js';
import { createSkillProvider } from './skill.js';
import { TodStatusService } from './status.js';
import { createTodTokenRoute } from './token-route.js';
import { createTodTools } from './tools.js';
/**
 * OneDev CLI plugin: wires the managed tod runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */
export const name = '@dsh-studio/plugin-onedev-cli';
export const inject = ['tools', 'skills'];
export { Config } from './config.js';
function serviceOf(ctx, name) {
    const get = ctx.get;
    return typeof get === 'function' ? get.call(ctx, name) : undefined;
}
export function apply(ctx, configInput = {}, options = {}) {
    const rawConfig = configInput;
    const config = resolveTodConfig(unwrapTodConfig(rawConfig));
    let migrationRunner;
    const credentials = async () => {
        const settings = credentialSettingsOf(unwrapTodConfig(rawConfig));
        if (settings.accessToken !== undefined)
            void migrationRunner?.();
        const store = todCredentialServiceOf(ctx);
        if (store === undefined)
            return settings;
        let stored;
        try {
            stored = await readStoredTodToken(store);
        }
        catch {
            throw new Error('OneDev token storage is unavailable: the DSH credentials store could not be read.');
        }
        if (stored === undefined)
            return settings;
        return { ...settings, accessToken: stored, accessTokenSource: 'dsh-credentials' };
    };
    const log = (message) => {
        const logger = ctx.logger;
        if (typeof logger?.warn === 'function')
            logger.warn(message);
    };
    const manager = options.manager ??
        new TodRuntimeManager({
            cacheDir: config.cacheDir ?? defaultCacheDir(),
            ...(options.platform === undefined ? {} : { platform: options.platform }),
            ...(options.arch === undefined ? {} : { arch: options.arch }),
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            ...(options.probe === undefined ? {} : { probe: options.probe }),
            credentials,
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
        new TodResolver({
            manager,
            ...(config.executable === undefined ? {} : { configuredExecutable: config.executable }),
            ...(options.platform === undefined ? {} : { platform: options.platform }),
            ...(options.probeVersion === undefined ? {} : { probeVersion: options.probeVersion }),
            credentials,
            ...(options.pathValue === undefined ? {} : { pathValue: options.pathValue }),
        });
    const lifecycle = new AbortController();
    const executor = new TodExecutor({
        config,
        lifecycleSignal: lifecycle.signal,
        subprocess: () => serviceOf(ctx, 'subprocess'),
        credentials,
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
    const auth = new TodAuthService((exec, executable, args, runOptions) => executor.execute(exec, executable, args, { ...runOptions, allowProcessFallbackCwd: true }), { settings: credentials });
    const status = new TodStatusService({
        resolver,
        auth,
        platform: options.platform ?? process.platform,
        refreshHours: config.refreshHours,
        ...(options.now === undefined ? {} : { now: options.now }),
    });
    const policy = new TodRunPolicy(resolver, help, config);
    const pathBook = options.pathBook ?? defaultProcessPathBook;
    const owner = Symbol('dsh-studio-onedev-cli');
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
    for (const tool of createTodTools({
        config,
        resolver,
        status,
        help,
        executor,
        policy,
        onCommand: (exec, argv, output) => {
            const session = exec.agent?.session;
            if (session === undefined)
                return;
            const urls = todOutputPullRequestUrls(argv, output);
            if (urls.length === 0)
                return;
            const forgeSession = optionalHostService(ctx, 'forgeSession');
            if (forgeSession === undefined)
                return;
            for (const url of urls) {
                try {
                    forgeSession.track(session, url);
                }
                catch (error) {
                    log(`OneDev CLI: could not bind pull request ${url}: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        },
    }))
        track(ctx.tools.register(tool));
    track(ctx.on('tools/pre-execute', (exec, next) => policy.preExecute(exec, next)));
    track(ctx.tools.guard((exec) => policy.guard(exec)));
    const inject = ctx.inject;
    const registerTokenRoute = (scope, webServer) => {
        scope.effect(() => webServer.register(createTodTokenRoute(() => todCredentialServiceOf(scope))));
    };
    const webServer = optionalHostService(ctx, 'webServer');
    if (webServer !== undefined) {
        registerTokenRoute(ctx, webServer);
    }
    else if (typeof inject === 'function') {
        inject.call(ctx, ['webServer'], (scope) => {
            const late = optionalHostService(scope, 'webServer');
            if (late !== undefined)
                registerTokenRoute(scope, late);
        });
    }
    if (typeof inject === 'function') {
        inject.call(ctx, ['forge'], (scope) => {
            const forge = optionalHostService(scope, 'forge');
            if (forge === undefined)
                return;
            let registration;
            let registeredOrigin;
            let generation = 0;
            let disposed = false;
            const syncForge = async () => {
                const current = ++generation;
                let settings;
                try {
                    settings = await credentials();
                }
                catch (error) {
                    log(`OneDev Forge: credentials could not be read: ${error instanceof Error ? error.message : String(error)}`);
                    return;
                }
                if (disposed || current !== generation)
                    return;
                const origin = settings.serverUrl === undefined ? undefined : normalizeServerOrigin(settings.serverUrl);
                if (origin === registeredOrigin)
                    return;
                if (origin === undefined) {
                    const previous = registration;
                    registration = undefined;
                    registeredOrigin = undefined;
                    if (previous !== undefined) {
                        try {
                            await previous();
                        }
                        catch {
                            // The scope may already have disposed the registration.
                        }
                    }
                    return;
                }
                const host = new URL(origin).host.toLowerCase();
                const provider = new OneDevForgeProvider({ origin, host, credentials, log });
                try {
                    if (registration === undefined)
                        registration = forge.register(provider);
                    else
                        registration.replace(provider);
                    registeredOrigin = origin;
                }
                catch (error) {
                    log(`OneDev Forge: provider registration failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            };
            scope.effect(() => {
                void syncForge();
                const on = scope.on;
                const off = typeof on === 'function'
                    ? on.call(scope, 'loader/volatile-update', () => {
                        void syncForge();
                    })
                    : undefined;
                return async () => {
                    disposed = true;
                    off?.();
                    const previous = registration;
                    registration = undefined;
                    registeredOrigin = undefined;
                    if (previous !== undefined) {
                        try {
                            await previous();
                        }
                        catch {
                            // The scope owns the registration and may have disposed it first.
                        }
                    }
                };
            });
        });
        inject.call(ctx, ['forgeSession'], (scope) => {
            const forgeSession = optionalHostService(scope, 'forgeSession');
            if (forgeSession !== undefined)
                forgeSession.registerCommands(TOD_COMMAND_RULE);
        });
    }
    let migrationPromise;
    const ensureMigration = () => {
        if (lifecycle.signal.aborted)
            return Promise.resolve(false);
        const legacyToken = credentialSettingsOf(unwrapTodConfig(rawConfig)).accessToken;
        if (legacyToken === undefined)
            return Promise.resolve(false);
        if (migrationPromise !== undefined)
            return migrationPromise;
        const store = todCredentialServiceOf(ctx);
        if (store === undefined)
            return Promise.resolve(false);
        const editor = optionalHostService(ctx, 'configEditor');
        const entry = ctx.fiber?.entry;
        migrationPromise = migrateLegacyTodToken({
            store,
            ...(editor === undefined ? {} : { editor }),
            ...(entry === undefined ? {} : { entry }),
            legacyToken,
            log,
            cancelled: () => lifecycle.signal.aborted,
        })
            .catch(() => {
            log('OneDev CLI: legacy token migration failed without exposing its value.');
            return false;
        })
            .finally(() => {
            migrationPromise = undefined;
        });
        return migrationPromise;
    };
    migrationRunner = ensureMigration;
    if (credentialSettingsOf(unwrapTodConfig(rawConfig)).accessToken !== undefined) {
        void ensureMigration();
    }
    if (typeof inject === 'function') {
        for (const service of ['credentials', 'configEditor']) {
            inject.call(ctx, [service], (scope) => {
                scope.effect(() => {
                    void ensureMigration();
                    return () => { };
                });
            });
        }
    }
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
            lifecycle.abort(new Error('onedev-cli plugin disposed'));
            manager.setOnChange(undefined);
            pathBook.remove(owner);
            help.clear();
            await manager.dispose();
        };
    });
}
