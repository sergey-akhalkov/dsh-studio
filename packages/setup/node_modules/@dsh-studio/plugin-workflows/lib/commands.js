import { parseArchiveCommand } from './command-parse.js';
const MAX_TEXT = 1200;
function bounded(text) {
    return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1)}…`;
}
function confirmed(asked) {
    return asked.timedOut !== true && (asked.answer ?? '').trim().toLowerCase() === 'yes';
}
async function confirm(host, question) {
    if (host.questions === undefined)
        return false;
    try {
        return confirmed(await host.questions.ask({ question, accepted: ['yes'], timeoutAction: 'cancel' }));
    }
    catch {
        return false;
    }
}
/**
 * Run one `/workflows` command line. Installation and adoption ask the user
 * first; a non-affirmative answer writes nothing.
 */
export async function runWorkflowCommand(input, host) {
    const trimmed = input.trim();
    const [verb, ...rest] = trimmed.split(/\s+/u);
    const action = (verb ?? '').toLowerCase();
    if (action === '' || action === '/workflows') {
        return { kind: 'view', text: host.openView() };
    }
    if (action === 'status') {
        // The review status names every due lane and its live run; a delivery bound
        // here would silently drop the last lanes, so the status is delivered whole.
        return { kind: 'result', text: await host.status() };
    }
    if (action === 'integration') {
        if (host.integrationQueueStatus === undefined) {
            return { kind: 'error', text: 'the integration queue is unavailable on this Host' };
        }
        if (rest.length > 0 && !(rest.length === 1 && rest[0]?.toLowerCase() === 'status')) {
            return { kind: 'error', text: 'usage: /workflows integration [status]' };
        }
        try {
            return { kind: 'result', text: await host.integrationQueueStatus() };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    if (action === 'run') {
        const id = rest[0];
        if (id === undefined || rest.length !== 1) {
            return { kind: 'error', text: 'usage: /workflows run <definitionId>' };
        }
        try {
            const started = await host.run(id);
            return { kind: 'result', text: `run ${started.runId} started at step "${started.firstStep}"` };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    if (action === 'resume') {
        const runId = rest[0];
        if (runId === undefined || rest.length !== 1) {
            return { kind: 'error', text: 'usage: /workflows resume <runId>' };
        }
        try {
            const resumed = await host.resume(runId);
            return { kind: 'result', text: `run ${runId} resumed at step "${resumed.stepId}"` };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    if (action === 'install') {
        const path = rest[0];
        if (path === undefined || rest.length !== 1) {
            return { kind: 'error', text: 'usage: /workflows install <path>' };
        }
        if (!(await confirm(host, `Install and approve the definition at "${path}"?`))) {
            return { kind: 'error', text: 'installation was not confirmed; nothing was installed' };
        }
        try {
            const installed = await host.install(path);
            return { kind: 'result', text: `definition "${installed.id}" installed and approved` };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    if (action === 'adopt') {
        const name = rest[0];
        if (name === undefined || rest.length !== 1) {
            return { kind: 'error', text: 'usage: /workflows adopt <name>' };
        }
        try {
            const adopted = await host.adopt(name);
            return adopted.ok
                ? { kind: 'result', text: `change "${name}" adopted` }
                : { kind: 'error', text: bounded(adopted.reason ?? 'the adoption was refused') };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    if (action === 'retry-policy') {
        const runId = rest[0];
        if (runId === undefined || rest.length !== 1) {
            return { kind: 'error', text: 'usage: /workflows retry-policy <runId>' };
        }
        if (host.retryPolicyQuestion === undefined || host.retryPolicy === undefined) {
            return { kind: 'error', text: 'policy recovery is unavailable on this Host' };
        }
        try {
            const request = await host.retryPolicyQuestion(runId);
            if ('error' in request)
                return { kind: 'error', text: bounded(request.error) };
            if (!(await confirm(host, request.question))) {
                return {
                    kind: 'error',
                    text: 'policy recovery was not confirmed; the refusal remains in effect',
                };
            }
            const result = await host.retryPolicy(runId, request.token);
            return result.ok
                ? {
                    kind: 'result',
                    text: bounded(result.text ?? `one policy recovery review authorized for run "${runId}"`),
                }
                : { kind: 'error', text: bounded(result.reason ?? 'the policy recovery was refused') };
        }
        catch (error) {
            return {
                kind: 'error',
                text: bounded(String(error instanceof Error ? error.message : error)),
            };
        }
    }
    return {
        kind: 'error',
        text: 'usage: /workflows [run <id> | resume <runId> | retry-policy <runId> | install <path> | adopt <name> | integration [status] | status]',
    };
}
/** A display-only archive parse seam used by the archive gate tests. */
export function isArchiveMove(command) {
    return parseArchiveCommand(command)?.kind === 'archive';
}
