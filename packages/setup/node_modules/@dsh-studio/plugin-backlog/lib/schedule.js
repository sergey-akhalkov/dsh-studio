import { readTaskBinding, writeTaskBinding } from './state.js';
/** Stable prefix that identifies a backlog task by its job id. */
export const TASK_TITLE_PREFIX = 'Backlog: ';
/** The task title of one job. */
export function backlogTaskTitle(jobId) {
    return `${TASK_TITLE_PREFIX}${jobId}`;
}
const TASK_MARKER = /\[dsh-studio:backlog-task job=([a-z][a-z0-9-]*) checkout=([^\]\s]+)\]/u;
/** The private prompt marker that binds a task to this job and checkout. */
export function backlogTaskMarker(jobId, checkoutPath) {
    return `[dsh-studio:backlog-task job=${jobId} checkout=${encodeURIComponent(checkoutPath)}]`;
}
function markerOf(task) {
    const match = typeof task.prompt === 'string' ? TASK_MARKER.exec(task.prompt) : null;
    if (match === null || match[1] === undefined || match[2] === undefined)
        return undefined;
    try {
        return { job: match[1], checkout: decodeURIComponent(match[2]) };
    }
    catch {
        return undefined;
    }
}
/** The job prompt: the skill, its registry entry, its owner marker, and the shared boundaries. */
export function jobPrompt(job, checkoutPath) {
    const kindNote = job.kind === 'monitor'
        ? 'Process every open automation pull request through the monitor protocol.'
        : `Run its discovery or implementation protocol for kind "${job.kind}" and stop at the owner gate.`;
    return [
        `Run the "${job.skill}" skill in this checkout for the backlog job "${job.id}".`,
        kindNote,
        `Task marker: ${backlogTaskMarker(job.id, checkoutPath)}.`,
        'Read the registry from .dsh/backlog.json, mint the app token for each write, acquire the checkout lock through backlog_lock before any HEAD or index work, and never write to another checkout.',
    ].join(' ');
}
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
async function listAll(schedule, signal) {
    const tasks = [];
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
        signal?.throwIfAborted();
        const result = await schedule.list({ limit: PAGE_SIZE, offset });
        tasks.push(...result.items);
        offset += result.items.length;
        if (result.items.length < PAGE_SIZE)
            break;
        if (result.total !== undefined && offset >= result.total)
            break;
    }
    return tasks;
}
/**
 * Apply the registry to the schedule. `remove` deletes the tasks of a disabled
 * job and of a job the owner removed from the registry (sync); bootstrap leaves
 * those alone so a first run never deletes state it did not create.
 */
export async function applyBacklogTasks(input) {
    const existing = await listAll(input.schedule, input.signal);
    const binding = await readTaskBinding(input.stateRoot);
    const previousCheckout = binding?.checkout;
    const managedCheckouts = new Set([input.checkoutPath]);
    if (previousCheckout !== undefined)
        managedCheckouts.add(previousCheckout);
    const jobIds = new Set(input.config.jobs.map((job) => job.id));
    const owns = (task, jobId) => {
        if (binding?.jobs[jobId] === task.id)
            return true;
        const marker = markerOf(task);
        return marker !== undefined && marker.job === jobId && managedCheckouts.has(marker.checkout);
    };
    const created = [];
    const updated = [];
    const removed = [];
    const deleted = new Set();
    const next = {};
    const deleteTask = async (task, jobId) => {
        if (deleted.has(task.id))
            return;
        deleted.add(task.id);
        await input.schedule.edit({ id: task.id, action: 'delete' }, input.actorSessionId, input.signal);
        removed.push(jobId);
    };
    for (const job of input.config.jobs) {
        if (!job.enabled)
            continue;
        const title = backlogTaskTitle(job.id);
        const prompt = jobPrompt(job, input.checkoutPath);
        const owned = existing.filter((task) => owns(task, job.id));
        const task = owned.find((entry) => entry.id === binding?.jobs[job.id]) ?? owned[0];
        let taskId;
        if (task === undefined) {
            const delivered = await input.schedule.create({
                title,
                prompt,
                timing: { kind: 'rrule', rrule: job.rrule },
                target: { kind: 'new', create: { cwd: input.checkoutPath } },
            }, input.actorSessionId, input.signal);
            taskId = delivered.id;
            created.push(job.id);
        }
        else {
            taskId = task.id;
            for (const duplicate of owned) {
                if (duplicate.id !== task.id)
                    await deleteTask(duplicate, job.id);
            }
            if (task.title !== title || task.prompt !== prompt || task.rrule !== job.rrule) {
                // The list does not expose the delivery cwd, so an update restates the
                // target: a changed checkout path moves the task instead of leaving it
                // in the old checkout.
                await input.schedule.edit({
                    id: task.id,
                    action: 'update',
                    patch: {
                        title,
                        prompt,
                        timing: { kind: 'rrule', rrule: job.rrule },
                        target: { kind: 'new', create: { cwd: input.checkoutPath } },
                    },
                }, input.actorSessionId, input.signal);
                updated.push(job.id);
            }
        }
        next[job.id] = taskId;
    }
    if (input.remove) {
        for (const job of input.config.jobs) {
            if (job.enabled)
                continue;
            for (const task of existing) {
                if (!deleted.has(task.id) && owns(task, job.id))
                    await deleteTask(task, job.id);
            }
        }
        // A job the owner deleted from the registry leaves no task behind.
        for (const task of existing) {
            if (deleted.has(task.id))
                continue;
            const marker = markerOf(task);
            const jobId = marker !== undefined && managedCheckouts.has(marker.checkout) ? marker.job : undefined;
            const bound = Object.entries(binding?.jobs ?? {}).find(([, id]) => id === task.id)?.[0];
            const owner = jobId ?? bound;
            if (owner === undefined || jobIds.has(owner))
                continue;
            await deleteTask(task, owner);
        }
    }
    await writeTaskBinding(input.stateRoot, { checkout: input.checkoutPath, jobs: next });
    const tasks = await listAll(input.schedule, input.signal);
    return { created, updated, removed, tasks };
}
