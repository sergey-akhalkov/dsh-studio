/** Stable prefix that identifies a backlog task by its job id. */
export const TASK_TITLE_PREFIX = 'Backlog: ';
/** The task title of one job: the sync's one identity. */
export function backlogTaskTitle(jobId) {
    return `${TASK_TITLE_PREFIX}${jobId}`;
}
/** The job prompt: the skill, its registry entry, and the shared boundaries. */
export function jobPrompt(job) {
    const kindNote = job.kind === 'monitor'
        ? 'Process every open automation pull request through the monitor protocol.'
        : `Run its discovery or implementation protocol for kind "${job.kind}" and stop at the owner gate.`;
    return [
        `Run the "${job.skill}" skill in this checkout for the backlog job "${job.id}".`,
        kindNote,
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
 * Apply the registry to the schedule. `remove` deletes tasks whose job is no
 * longer enabled (sync); bootstrap leaves them alone so a first run never
 * deletes state it did not create.
 */
export async function applyBacklogTasks(input) {
    const existing = await listAll(input.schedule, input.signal);
    const backlog = new Map();
    for (const task of existing) {
        if (!task.title.startsWith(TASK_TITLE_PREFIX))
            continue;
        const title = task.title;
        const list = backlog.get(title) ?? [];
        list.push(task);
        backlog.set(title, list);
    }
    const created = [];
    const updated = [];
    const removed = [];
    const enabled = new Set();
    for (const job of input.config.jobs) {
        if (!job.enabled)
            continue;
        enabled.add(job.id);
        const title = backlogTaskTitle(job.id);
        const prompt = jobPrompt(job);
        const matches = backlog.get(title) ?? [];
        const task = matches[0];
        if (task === undefined) {
            await input.schedule.create({
                title,
                prompt,
                timing: { kind: 'rrule', rrule: job.rrule },
                target: { kind: 'new', create: { cwd: input.checkoutPath } },
            }, input.actorSessionId, input.signal);
            created.push(job.id);
            continue;
        }
        // One job owns one task; a duplicate left by an older install is removed.
        for (const duplicate of matches.slice(1)) {
            await input.schedule.edit({ id: duplicate.id, action: 'delete' }, input.actorSessionId, input.signal);
            removed.push(job.id);
        }
        if (task.prompt !== prompt || task.rrule !== job.rrule) {
            // shortcut: sync compares the prompt and rrule, not the delivery cwd;
            // recreate the task after changing the checkout path.
            await input.schedule.edit({
                id: task.id,
                action: 'update',
                patch: { prompt, timing: { kind: 'rrule', rrule: job.rrule } },
            }, input.actorSessionId, input.signal);
            updated.push(job.id);
        }
    }
    if (input.remove) {
        for (const job of input.config.jobs) {
            if (job.enabled)
                continue;
            const title = backlogTaskTitle(job.id);
            for (const task of backlog.get(title) ?? []) {
                await input.schedule.edit({ id: task.id, action: 'delete' }, input.actorSessionId, input.signal);
                removed.push(job.id);
            }
        }
    }
    const tasks = await listAll(input.schedule, input.signal);
    return { created, updated, removed, tasks };
}
