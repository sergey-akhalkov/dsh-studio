import { homedir } from 'node:os';
import { join } from 'node:path';
import { COMMAND_DEFINITION_ID, COMMAND_USAGE, commandHandler } from './commands.js';
import { resolveConfig, validateBindingChanges, validateBindingItems, } from './config.js';
import { OpenspecIssuesEngine } from './engine.js';
import { HostSessionDriver } from './host-sessions.js';
import { acquireOwner } from './ownership.js';
import { GitHubAdapter } from './provider-github.js';
import { fetchTransport } from './provider-http.js';
import { OneDevAdapter, OneDevHttpBackend } from './provider-onedev.js';
import { Reconciler } from './reconciler.js';
import { StateStore } from './store.js';
export { Config } from './config.js';
export const name = '@dsh-studio/plugin-openspec-issues';
export const inject = [];
const OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
    ],
};
function log(message) {
    console.error(`[${name}] ${message}`);
}
function registeredWorkspaceIds(get) {
    const registry = get('workspaceRegistry');
    if (registry === undefined || typeof registry.list !== 'function')
        return undefined;
    try {
        const listed = registry.list();
        if (!Array.isArray(listed))
            return undefined;
        const ids = new Set();
        for (const entry of listed) {
            if (typeof entry !== 'object' || entry === null)
                continue;
            const id = entry.id;
            if (typeof id === 'string' && id.trim() !== '')
                ids.add(id);
        }
        return ids;
    }
    catch {
        return undefined;
    }
}
export async function apply(ctx, rawConfig = {}) {
    let config;
    try {
        config = resolveConfig(rawConfig);
    }
    catch (error) {
        log(error instanceof Error ? error.message : 'invalid configuration');
        return;
    }
    if (config.bindings.length === 0)
        return;
    const root = config.stateDir ?? join(homedir(), '.dsh', 'openspec-issues', config.coordinatorId ?? 'default');
    let lease;
    try {
        lease = await acquireOwner(root, { ownerId: config.coordinatorId ?? 'openspec-issues' });
    }
    catch (error) {
        log(error instanceof Error ? error.message : 'ownership could not be acquired');
        return;
    }
    let handedOff = false;
    try {
        const store = new StateStore(join(root, 'state.json'));
        const host = ctx;
        const get = (service) => {
            try {
                return host.get?.(service);
            }
            catch {
                return undefined;
            }
        };
        const tokenFor = async (ref) => {
            const credentials = get('credentials');
            const record = await credentials?.readRecord(ref);
            if (record?.kind !== 'api-key' || typeof record.key !== 'string' || record.key === '') {
                throw new Error('bot credential is unavailable');
            }
            return record.key;
        };
        const state = store.read();
        const ownedBindingIds = new Set(Object.values(state.items).map((item) => item.bindingId));
        const savedBindings = [];
        const savedActors = new Map();
        for (const [id, bindingState] of Object.entries(state.bindings)) {
            if (bindingState.identity !== undefined)
                savedBindings.push(bindingState.identity);
            if (bindingState.actor !== undefined)
                savedActors.set(id, bindingState.actor);
        }
        const immutableProblems = new Set([
            ...validateBindingChanges({ bindings: savedBindings }, config, ownedBindingIds),
            ...validateBindingItems(Object.values(state.items), config),
        ]);
        if (immutableProblems.size > 0) {
            for (const problem of immutableProblems)
                log(problem);
            return;
        }
        const registered = registeredWorkspaceIds(get);
        if (registered === undefined) {
            log('workspace registry is unavailable; no binding scans');
            return;
        }
        const workspaceBindings = [];
        for (const binding of config.bindings) {
            if (registered.has(binding.workspaceId)) {
                workspaceBindings.push(binding);
            }
            else {
                log(`binding "${binding.id}" names unregistered workspace "${binding.workspaceId}"`);
            }
        }
        if (workspaceBindings.length === 0)
            return;
        const bindingAdapters = new Map();
        const rejectedBindings = new Set();
        for (const binding of workspaceBindings) {
            try {
                bindingAdapters.set(binding.id, binding.provider === 'github'
                    ? new GitHubAdapter({
                        transport: fetchTransport(),
                        getToken: () => tokenFor(binding.credentialRef),
                        server: binding.server,
                        assertOwnerCurrent: () => lease.assertCurrent(),
                    })
                    : new OneDevAdapter(new OneDevHttpBackend({
                        transport: fetchTransport(),
                        getToken: () => tokenFor(binding.credentialRef),
                        server: binding.server,
                        assertOwnerCurrent: () => lease.assertCurrent(),
                    })));
            }
            catch (error) {
                rejectedBindings.add(binding.id);
                log(`binding "${binding.id}" provider configuration is invalid: ${error instanceof Error ? error.message : 'error'}`);
            }
        }
        for (const id of rejectedBindings) {
            if (ownedBindingIds.has(id)) {
                log(`binding "${id}" still owns work and its provider configuration is invalid`);
                return;
            }
        }
        const configuredBindings = workspaceBindings.filter((binding) => !rejectedBindings.has(binding.id));
        if (configuredBindings.length === 0)
            return;
        const verifiedActors = new Map();
        const failedActors = new Set();
        for (const binding of configuredBindings) {
            try {
                const actor = await bindingAdapters.get(binding.id)?.getActor();
                if (typeof actor !== 'string' || actor.trim() === '')
                    throw new Error('actor is empty');
                verifiedActors.set(binding.id, actor);
            }
            catch (error) {
                failedActors.add(binding.id);
                log(`binding "${binding.id}" bot actor could not be verified: ${error instanceof Error ? error.message : 'error'}`);
            }
        }
        for (const id of failedActors) {
            bindingAdapters.delete(id);
            if (ownedBindingIds.has(id)) {
                log(`binding "${id}" still owns work and its bot actor could not be verified`);
                return;
            }
        }
        const activeBindings = configuredBindings.filter((binding) => !failedActors.has(binding.id));
        if (activeBindings.length === 0)
            return;
        const activeConfig = { ...config, bindings: activeBindings };
        const actorProblems = validateBindingChanges({ bindings: savedBindings }, activeConfig, ownedBindingIds, { previous: savedActors, current: verifiedActors });
        if (actorProblems.length > 0) {
            for (const problem of actorProblems)
                log(problem);
            return;
        }
        store.update((draft) => {
            for (const binding of activeBindings) {
                const previous = draft.bindings[binding.id] ?? {};
                draft.bindings[binding.id] = {
                    ...previous,
                    identity: {
                        id: binding.id,
                        provider: binding.provider,
                        server: binding.server,
                        scope: binding.scope,
                        nodeId: binding.nodeId,
                        workspaceId: binding.workspaceId,
                        targetBranch: binding.targetBranch,
                        agentPreset: binding.agentPreset,
                    },
                    actor: verifiedActors.get(binding.id),
                };
            }
        });
        const sessions = new HostSessionDriver(get, () => lease.assertCurrent());
        const engine = new OpenspecIssuesEngine({
            store,
            bindingAdapters,
            bindings: activeBindings,
            sessions,
            coordinatorId: config.coordinatorId ?? 'openspec-issues',
            maxActiveItems: config.maxActiveItems,
            assertOwnerCurrent: () => lease.assertCurrent(),
        });
        const reconciler = new Reconciler({
            config: activeConfig,
            bindingAdapters,
            engine,
            store,
            assertOwnerCurrent: () => lease.assertCurrent(),
        });
        const dispose = [];
        const logError = (message) => log(message);
        const whenService = (service, setup) => {
            if (typeof host.inject === 'function') {
                try {
                    host.inject([service], setup);
                }
                catch (error) {
                    logError(`failed to wait for ${service}: ${error instanceof Error ? error.message : 'error'}`);
                }
                return;
            }
            if (get(service) !== undefined)
                setup(host);
        };
        const useEffect = (owner, run) => {
            if (typeof owner.effect === 'function')
                owner.effect(run, 'openspec-issues registration');
            else {
                const release = run();
                dispose.push(release);
            }
        };
        whenService('tools', (owner) => {
            const tools = owner.get('tools');
            if (tools === undefined || typeof tools.register !== 'function')
                return;
            useEffect(owner, () => tools.register({
                name: 'openspec_issues_publish',
                description: 'Publish the current tracker work item result as summary, answer, question, pull request, phase-ready report, or parked attention. Tracker-visible writes only; never merges, releases or approves.',
                parameters: {
                    type: 'object',
                    properties: {
                        op: {
                            type: 'string',
                            enum: [
                                'summary',
                                'answer',
                                'ask',
                                'ensurePr',
                                'reportPublished',
                                'park',
                                'artifact',
                            ],
                        },
                        jobId: { type: 'string' },
                        body: { type: 'string' },
                        title: { type: 'string' },
                        question: { type: 'string' },
                        operationId: { type: 'string' },
                        targetType: { type: 'string', enum: ['issue', 'pr'] },
                        number: { type: 'number' },
                        reason: { type: 'string' },
                        name: { type: 'string' },
                        mediaType: { type: 'string' },
                        contentBase64: { type: 'string' },
                    },
                    required: ['op', 'jobId'],
                    additionalProperties: false,
                },
                output: OUTPUT,
                execute: async (args, exec) => {
                    const sessionId = exec.agent?.id;
                    if (typeof sessionId !== 'string')
                        throw new Error('active session is unavailable');
                    return await engine.publish(sessionId, args);
                },
            }));
        });
        whenService('commands', (owner) => {
            const commands = owner.get('commands');
            if (commands === undefined || typeof commands.register !== 'function')
                return;
            const handler = commandHandler({ engine, reconciler });
            useEffect(owner, () => commands.register({
                definitionId: COMMAND_DEFINITION_ID,
                name: 'openspec-issues',
                description: 'Inspect or operate issue-driven OpenSpec orchestration',
                input: { hint: COMMAND_USAGE.replace('usage: /openspec-issues ', '') },
                handler,
            }));
        });
        const on = host.on;
        const off = on?.call(ctx, 'session/event', (session) => {
            const id = session?.id;
            if (typeof id === 'string')
                void engine.syncSession(id);
        });
        if (off !== undefined)
            dispose.push(off);
        host.provide?.('openspecIssues', Object.freeze({ status: () => engine.status() }));
        ctx.effect(() => {
            reconciler.start();
            return () => {
                reconciler.stop();
                for (const disposer of dispose.splice(0))
                    disposer();
                lease.release();
            };
        });
        handedOff = true;
    }
    finally {
        if (!handedOff)
            lease.release();
    }
}
