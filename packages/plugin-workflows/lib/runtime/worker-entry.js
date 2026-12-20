import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
class HeavyTaskError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function startCoordinator(port, workspaceId, initialGeneration) {
    let minGeneration = initialGeneration;
    let admittedEvents = 0;
    let actionSequence = 0;
    const pendingHeavy = new Map();
    const post = (message) => {
        port.postMessage(message);
    };
    port.on('message', (raw) => {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        switch (message.type) {
            case 'coordinator/event': {
                if (message.generation < minGeneration) {
                    post({
                        type: 'coordinator/ack',
                        commandId: message.commandId,
                        status: 'stale',
                        reason: 'event generation was fenced',
                    });
                    return;
                }
                admittedEvents += 1;
                post({
                    type: 'host/action',
                    action: {
                        id: `action-${++actionSequence}`,
                        workspaceId,
                        generation: message.generation,
                        name: 'event/admitted',
                        payload: {
                            eventId: message.event.eventId,
                            sequence: message.event.sequence,
                            kind: message.event.kind,
                        },
                        at: Date.now(),
                    },
                });
                post({ type: 'coordinator/ack', commandId: message.commandId, status: 'accepted' });
                return;
            }
            case 'coordinator/heavy': {
                if (message.generation < minGeneration) {
                    post({
                        type: 'coordinator/ack',
                        commandId: message.commandId,
                        status: 'stale',
                        reason: 'heavy job generation was fenced',
                    });
                    return;
                }
                pendingHeavy.set(message.jobId, { generation: message.generation, task: message.task });
                post({ type: 'coordinator/ack', commandId: message.commandId, status: 'accepted' });
                post({
                    type: 'heavy/request',
                    jobId: message.jobId,
                    workspaceId,
                    generation: message.generation,
                    task: message.task,
                    payload: message.payload,
                });
                return;
            }
            case 'coordinator/fence': {
                if (message.generation > minGeneration)
                    minGeneration = message.generation;
                for (const [jobId, job] of pendingHeavy) {
                    if (job.generation < minGeneration)
                        pendingHeavy.delete(jobId);
                }
                return;
            }
            case 'heavy/result': {
                const pending = pendingHeavy.get(message.jobId);
                if (pending === undefined)
                    return;
                pendingHeavy.delete(message.jobId);
                if (!message.ok || pending.generation < minGeneration)
                    return;
                post({
                    type: 'host/action',
                    action: {
                        id: `action-${++actionSequence}`,
                        workspaceId,
                        generation: pending.generation,
                        name: 'heavy/completed',
                        payload: { jobId: message.jobId, task: pending.task, value: message.value },
                        at: Date.now(),
                    },
                });
                post({ type: 'heavy/settled', jobId: message.jobId, ok: true, value: message.value });
                return;
            }
            case 'coordinator/ping': {
                post({
                    type: 'coordinator/pong',
                    pong: {
                        id: message.id,
                        workspaceId,
                        generation: minGeneration,
                        admittedEvents,
                        pendingHeavy: pendingHeavy.size,
                    },
                });
                return;
            }
            case 'coordinator/shutdown': {
                pendingHeavy.clear();
                port.removeAllListeners();
                port.close();
                return;
            }
        }
    });
}
function waitOnShared(payload) {
    if (typeof payload !== 'object' || payload === null) {
        throw new HeavyTaskError('invalid-request', 'wait payload must be an object');
    }
    const record = payload;
    const shared = record.shared;
    const started = record.started;
    const index = record.index ?? 0;
    const expected = record.expected ?? 0;
    const timeoutMs = record.timeoutMs ?? 1000;
    if (!(shared instanceof SharedArrayBuffer)) {
        throw new HeavyTaskError('invalid-request', 'wait.shared must be a SharedArrayBuffer');
    }
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        throw new HeavyTaskError('invalid-request', 'wait.index must be a non-negative integer');
    }
    if (typeof expected !== 'number' || !Number.isInteger(expected)) {
        throw new HeavyTaskError('invalid-request', 'wait.expected must be an integer');
    }
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new HeavyTaskError('invalid-request', 'wait.timeoutMs must be a non-negative number');
    }
    const view = new Int32Array(shared);
    if (index >= view.length) {
        throw new HeavyTaskError('invalid-request', 'wait.index is outside the shared buffer');
    }
    if (started !== undefined) {
        if (!(started instanceof SharedArrayBuffer)) {
            throw new HeavyTaskError('invalid-request', 'wait.started must be a SharedArrayBuffer');
        }
        const marker = new Int32Array(started);
        if (marker.length > 0) {
            Atomics.store(marker, 0, 1);
            Atomics.notify(marker, 0, 1);
        }
    }
    const result = Atomics.wait(view, index, expected, timeoutMs);
    return { result, value: Atomics.load(view, index) };
}
function executeTask(task, payload) {
    switch (task) {
        case 'echo':
            return payload;
        case 'sha256': {
            if (typeof payload !== 'string') {
                throw new HeavyTaskError('invalid-request', 'sha256 payload must be a string');
            }
            return createHash('sha256').update(payload).digest('hex');
        }
        case 'wait':
            return waitOnShared(payload);
        default:
            throw new HeavyTaskError('unknown-task', `unknown heavy task: ${task}`);
    }
}
function startHeavyWorker(port) {
    const post = (message) => {
        port.postMessage(message);
    };
    post({ type: 'heavy/ready' });
    port.on('message', (raw) => {
        if (typeof raw !== 'object' || raw === null)
            return;
        const message = raw;
        if (message.type === 'heavy/shutdown') {
            port.removeAllListeners();
            port.close();
            return;
        }
        if (message.type !== 'heavy/execute')
            return;
        try {
            const value = executeTask(message.task, message.payload);
            post({ type: 'heavy/result', jobId: message.jobId, ok: true, value });
        }
        catch (error) {
            const code = error instanceof HeavyTaskError ? error.code : 'task-failed';
            post({
                type: 'heavy/result',
                jobId: message.jobId,
                ok: false,
                error: { code, message: errorMessage(error) },
            });
        }
    });
}
const port = parentPort;
if (port !== null) {
    const init = workerData;
    if (init?.role === 'coordinator' &&
        typeof init.workspaceId === 'string' &&
        init.workspaceId.length > 0) {
        startCoordinator(port, init.workspaceId, init.generation ?? 1);
    }
    else if (init?.role === 'heavy') {
        startHeavyWorker(port);
    }
}
