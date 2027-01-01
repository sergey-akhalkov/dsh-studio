import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveConfig } from './config.js';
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
export function apply(ctx, rawConfig = {}) {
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
        lease = acquireOwner(root, { ownerId: config.coordinatorId ?? 'openspec-issues' });
    }
    catch (error) {
        log(error instanceof Error ? error.message : 'ownership could not be acquired');
        return;
    }
    const store = new StateStore(join(root, 'state.json'));
    const get = (service) => {
        try {
            return ctx.get?.(service);
        }
        catch {
            return undefined;
        }
    };
    const credentials = get('credentials');
    const tokenFor = async (ref) => {
        const record = await credentials?.readRecord(ref);
        if (record?.kind !== 'api-key' || typeof record.key !== 'string' || record.key === '') {
            throw new Error('bot credential is unavailable');
        }
        return record.key;
    };
    const adapters = new Map();
    const github = config.bindings.find((binding) => binding.provider === 'github');
    if (github !== undefined) {
        adapters.set('github', new GitHubAdapter({
            transport: fetchTransport(),
            getToken: () => tokenFor(github.credentialRef),
        }));
    }
    const onedev = config.bindings.find((binding) => binding.provider === 'onedev');
    if (onedev !== undefined) {
        adapters.set('onedev', new OneDevAdapter(new OneDevHttpBackend({
            transport: fetchTransport(),
            getToken: () => tokenFor(onedev.credentialRef),
            server: onedev.server,
        })));
    }
    const sessions = new HostSessionDriver(get);
    const engine = new OpenspecIssuesEngine({
        store,
        adapters,
        bindings: config.bindings,
        sessions,
        coordinatorId: config.coordinatorId ?? 'openspec-issues',
        assertOwnerCurrent: () => lease.assertCurrent(),
    });
    const reconciler = new Reconciler({
        config,
        adapters,
        engine,
        store,
        assertOwnerCurrent: () => lease.assertCurrent(),
    });
    const dispose = [];
    const tools = get('tools');
    if (tools !== undefined) {
        dispose.push(tools.register({
            name: 'openspec_issues_publish',
            description: 'Publish the current tracker work item result as summary, answer, question, pull request, phase-ready report, or parked attention. Tracker-visible writes only; never merges, releases or approves.',
            parameters: {
                type: 'object',
                properties: {
                    op: {
                        type: 'string',
                        enum: ['summary', 'answer', 'ask', 'ensurePr', 'reportPublished', 'park', 'artifact'],
                    },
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
                required: ['op'],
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
    }
    const commands = get('commands');
    if (commands !== undefined) {
        dispose.push(commands.register({
            definitionId: '@dsh-studio/plugin-openspec-issues/command',
            name: 'openspec-issues',
            description: 'Inspect or operate issue-driven OpenSpec orchestration',
            input: { hint: 'status | reconcile [binding] | retry <item> | rebind <item> <session>' },
            handler: async (invocation) => {
                const [action, first, second] = (invocation.rawInput ?? '').trim().split(/\s+/u);
                try {
                    if (action === 'status' || action === undefined) {
                        return { kind: 'success', text: JSON.stringify(engine.status(), null, 2) };
                    }
                    if (action === 'reconcile') {
                        reconciler.trigger(first);
                        return { kind: 'success', text: 'reconciliation requested' };
                    }
                    if (action === 'retry' && first !== undefined) {
                        await engine.retry(first);
                        reconciler.trigger();
                        return { kind: 'success', text: 'retry requested' };
                    }
                    if (action === 'rebind' && first !== undefined && second !== undefined) {
                        await engine.rebind(first, second);
                        return { kind: 'success', text: 'work item rebound to the existing session' };
                    }
                    return {
                        kind: 'success',
                        text: 'usage: /openspec-issues status | reconcile [binding] | retry <item> | rebind <item> <session>',
                    };
                }
                catch (error) {
                    return {
                        kind: 'success',
                        text: error instanceof Error ? error.message : 'operation failed',
                    };
                }
            },
        }));
    }
    const on = ctx.on;
    const off = on?.call(ctx, 'session/event', (session) => {
        if (typeof session.id === 'string')
            void engine.syncSession(session.id);
    });
    if (off !== undefined)
        dispose.push(off);
    ctx.provide?.('openspecIssues', {
        status: () => engine.status(),
        reconcile: (bindingId) => reconciler.trigger(bindingId),
        retry: (key) => engine.retry(key),
        rebind: (key, sessionId) => engine.rebind(key, sessionId),
    });
    ctx.effect(() => {
        reconciler.start();
        return () => {
            reconciler.stop();
            for (const disposer of dispose.splice(0))
                disposer();
            lease.release();
        };
    });
}
