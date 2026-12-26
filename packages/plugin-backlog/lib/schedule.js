import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { samePath } from './checkout.js';
import { parsePerformanceRrule } from './config.js';
import { readTaskBinding, writeTaskBinding } from './state.js';
/** Stable prefix that identifies a backlog task by its job id. */
export const TASK_TITLE_PREFIX = 'Backlog: ';
/** The task title of one job. */
export function backlogTaskTitle(jobId) {
    return `${TASK_TITLE_PREFIX}${jobId}`;
}
const TASK_MARKER = /\[dsh-studio:backlog-task registry=([0-9a-f]{16}) job=([a-z][a-z0-9-]*) checkout=([^\]\s]+)\]/u;
/**
 * A stable id for the main checkout whose registry owns the tasks. The
 * automation checkout path may change; the main checkout does not.
 */
export function registryIdOf(root) {
    const normalized = resolve(root).replaceAll('\\', '/');
    return createHash('sha256')
        .update(process.platform === 'win32' ? normalized.toLowerCase() : normalized)
        .digest('hex')
        .slice(0, 16);
}
/** The private prompt marker that binds a task to its registry, job, and checkout. */
export function backlogTaskMarker(jobId, checkoutPath, registry) {
    return `[dsh-studio:backlog-task registry=${registry} job=${jobId} checkout=${encodeURIComponent(checkoutPath)}]`;
}
/** Parse the private backlog task marker from prompt or message text. */
export function parseBacklogTaskMarker(text) {
    const match = TASK_MARKER.exec(text);
    if (match === null ||
        match[1] === undefined ||
        match[2] === undefined ||
        match[3] === undefined) {
        return undefined;
    }
    try {
        return { registry: match[1], job: match[2], checkout: decodeURIComponent(match[3]) };
    }
    catch {
        return undefined;
    }
}
/**
 * Parse the one-shot reminder emitted for a fresh per-delivery Session. The
 * producer source kind is checked separately: prompt text alone never proves
 * that the scheduler delivered the message.
 */
export function parseScheduledReminderText(text) {
    const lines = text.split(/\r?\n/u);
    if (lines[0]?.trim() !== '[SCHEDULE REMINDER]')
        return undefined;
    if (!lines.some((line) => line.trim() === 'This is a scheduled message from the user'))
        return undefined;
    const idLine = lines.find((line) => line.startsWith('schedule_id_json: '));
    const promptLine = lines.find((line) => line.startsWith('reminder_prompt_json: '));
    if (idLine === undefined || promptLine === undefined)
        return undefined;
    try {
        const taskId = JSON.parse(idLine.slice('schedule_id_json: '.length));
        const prompt = JSON.parse(promptLine.slice('reminder_prompt_json: '.length));
        if (typeof taskId !== 'string' || taskId.trim() === '' || typeof prompt !== 'string')
            return undefined;
        return { taskId: taskId.trim(), prompt };
    }
    catch {
        return undefined;
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * Read the opening non-context user message of a fresh Session. Only a
 * schedule-produced message can carry the trusted one-shot task payload.
 */
export function scheduledReminderFromEvents(events) {
    for (const event of events) {
        if (!isRecord(event) || event.type !== 'user/message')
            continue;
        const data = event.data;
        if (!isRecord(data) || !Array.isArray(data.content))
            continue;
        const source = isRecord(data.source) ? data.source : undefined;
        if (source !== undefined &&
            (source.kind === 'runtime-context' ||
                source.kind === 'notification' ||
                source.kind === 'subagent-settlement')) {
            continue;
        }
        if (source === undefined || source.kind !== 'schedule')
            return undefined;
        const text = data.content
            .flatMap((part) => (isRecord(part) && typeof part.text === 'string' ? [part.text] : []))
            .join('\n');
        return parseScheduledReminderText(text);
    }
    return undefined;
}
/**
 * Accept a scheduled delivery only when it names the task bound to the job,
 * that task is active in the schedule service, and its stored prompt matches
 * the delivered reminder and carries the expected registry/job/checkout marker.
 */
export function scheduledReminderMatches(input) {
    if (!samePath(input.binding.checkout, input.checkoutPath))
        return false;
    if (input.binding.jobs[input.jobId] !== input.delivery.taskId)
        return false;
    const task = input.tasks.find((entry) => entry.id === input.delivery.taskId);
    if (task === undefined || (task.status !== undefined && task.status !== 'active'))
        return false;
    if (task.prompt !== input.delivery.prompt)
        return false;
    const marker = parseBacklogTaskMarker(task.prompt ?? '');
    return (marker !== undefined &&
        marker.job === input.jobId &&
        marker.registry === registryIdOf(input.mainRoot) &&
        samePath(marker.checkout, input.checkoutPath));
}
function markerOf(task) {
    return typeof task.prompt === 'string' ? parseBacklogTaskMarker(task.prompt) : undefined;
}
/**
 * The job prompt: the skill, its registry entry, its owner marker, and the shared
 * boundaries. The retro job also names the owner main checkout, because its
 * evidence and publisher progress stay there while the job runs in the
 * automation checkout.
 */
export function jobPrompt(job, checkoutPath, registry, options = {}) {
    const kindNote = job.kind === 'monitor'
        ? 'Process every open automation pull request through the monitor protocol.'
        : job.kind === 'release'
            ? 'Run its scheduled release protocol through backlog_release only: plan, then prepare, publish, and status under the Host guards; stop without initiating a release when the registry disables the release job at task entry.'
            : job.kind === 'dependency-update'
                ? 'Run its scheduled dependency update protocol through backlog_dependency only: let backlog_dependency acquire and release the checkout lock for check, prepare, and open, record the upstream assessments for every selected row, and stop at the owner review gate.'
                : `Run its discovery or implementation protocol for kind "${job.kind}" and stop at the owner gate.`;
    const lines = [
        `Run the "${job.skill}" skill in this checkout for the backlog job "${job.id}".`,
        kindNote,
        `Task marker: ${backlogTaskMarker(job.id, checkoutPath, registry)}.`,
        job.kind === 'release'
            ? 'Read the registry from .dsh/backlog.json, mint the app token for each write, let backlog_release acquire and release the checkout lock for prepare, publish, and status, and never write to another checkout.'
            : job.kind === 'dependency-update'
                ? 'Read the registry from .dsh/backlog.json, mint the app token for each write, let backlog_dependency acquire and release the checkout lock for check, prepare, and open, and never write to another checkout.'
                : 'Read the registry from .dsh/backlog.json, mint the app token for each write, acquire the checkout lock through backlog_lock before any HEAD or index work, and never write to another checkout.',
    ];
    if (job.id === 'retro' && options.mainRoot !== undefined) {
        lines.push(`Evidence root and publisher progress: ${options.mainRoot}. Read the owner's sessions there and pass that path as "root" to session_retro_evidence and session_retro_publish.`);
    }
    if (job.id === 'performance-tuning' && options.mainRoot !== undefined) {
        lines.push(`Evidence root: ${options.mainRoot}. Read the bound main project's sessions there and pass that path as "root" to performance_evidence; claim and freeze the derived scheduled window with performance_window only.`);
    }
    if (job.id === 'tokenomics' && options.mainRoot !== undefined) {
        lines.push(`Evidence root: ${options.mainRoot}. Read the bound main project's sessions there and pass that path as "root" to tokenomics_evidence; claim and freeze the derived scheduled window with tokenomics_window only.`);
    }
    if (job.kind === 'release') {
        lines.push('Never create tags or GitHub Releases, never push outside backlog_release, never override the Host version or the validated notes, and stop with the reported reason on a deferred, blocked, or breaking decision.');
    }
    return lines.join(' ');
}
/** The one remedy for the retro job's migration gate. */
export const OLD_RETRO_REMEDY = "Disable the owner's old weekly session-retro task; the daily retro job starts once that schedule is inactive";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
export async function listAllTasks(schedule, signal) {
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
const listAll = listAllTasks;
/** A task the Host still runs; a paused or ended task is not active. */
function isActiveTask(task) {
    return task.status === undefined || task.status === 'active';
}
/**
 * The owner's old weekly session-retro task: an active schedule this registry
 * does not manage that explicitly invokes the method (or carries its title as
 * identifier) and whose cadence is weekly. A schedule that merely mentions the
 * package or method in passing is not the old task and must not block the new
 * cadence.
 */
function isOldRetroTask(task, managed) {
    if (!isActiveTask(task) || managed(task))
        return false;
    const text = `${task.title}\n${task.prompt ?? ''}`;
    const prompt = task.prompt ?? '';
    const directMethod = /\b(?:run|execute|invoke|load|use|follow)\s+(?:(?:the|a)\s+)?(?:weekly\s+)?(?:[`"']?skill[`"']?\s+)?[`"']?\/?session-retro(?![A-Za-z0-9_-])[`"']?(?:\s+(?:skill|method)\b)?/iu;
    const methodFile = /\b(?:run|execute|invoke|load|follow)\s+(?:the\s+)?[`"']?(?:[A-Za-z0-9._~@+:-]+[\\/])+[\\/]?session-retro(?![A-Za-z0-9_-])(?:[\\/][^\s`"']*)?[`"']?(?:\s+(?:skill|method)\b)?/iu;
    const explicit = /^(?:weekly\s+)?session-retro$/iu.test(task.title.trim()) ||
        directMethod.test(prompt) ||
        methodFile.test(prompt);
    if (!explicit)
        return false;
    return weeklyCadence(task.rrule ?? '') || /\bweekly\b/iu.test(text);
}
/**
 * Whether an rrule runs weekly: FREQ=WEEKLY, or the equivalent seven-day daily
 * rule. The RRULE parameters are read by name, so their order does not matter
 * (`FREQ=DAILY;COUNT=52;INTERVAL=7` is the same cadence).
 */
function weeklyCadence(rrule) {
    const line = rrule
        .split(/\r?\n/u)
        .map((entry) => entry.trim())
        .find((entry) => /^RRULE:/iu.test(entry));
    if (line === undefined)
        return false;
    const params = new Map();
    for (const part of line.replace(/^RRULE:/iu, '').split(';')) {
        const [key = '', value = ''] = part.split('=');
        params.set(key.trim().toUpperCase(), value.trim());
    }
    const frequency = params.get('FREQ');
    return frequency === 'WEEKLY' || (frequency === 'DAILY' && params.get('INTERVAL') === '7');
}
/**
 * Apply the registry to the schedule. A task of a job that is disabled or was
 * removed from the registry is deleted on bootstrap and sync alike: the
 * registry marker proves it is ours even after a checkout move, so a disabled
 * or removed job can never leave a task running in the previous checkout.
 */
export async function applyBacklogTasks(input) {
    const existing = await listAll(input.schedule, input.signal);
    const binding = await readTaskBinding(input.checkoutPath);
    const registry = registryIdOf(input.registryRoot);
    const isManaged = (task) => markerOf(task)?.registry === registry || Object.values(binding?.jobs ?? {}).includes(task.id);
    const blocked = new Set();
    const retro = input.config.jobs.find((job) => job.id === 'retro');
    if (retro?.enabled === true && existing.some((task) => isOldRetroTask(task, isManaged))) {
        blocked.add('retro');
    }
    const enabledJobs = new Map(input.config.jobs
        .filter((job) => job.enabled && !blocked.has(job.id))
        .map((job) => [job.id, job]));
    const owns = (task, jobId) => {
        if (binding?.jobs[jobId] === task.id)
            return true;
        const marker = markerOf(task);
        return marker !== undefined && marker.registry === registry && marker.job === jobId;
    };
    const ownerOf = (task) => {
        const marker = markerOf(task);
        if (marker !== undefined && marker.registry === registry)
            return marker.job;
        return Object.entries(binding?.jobs ?? {}).find(([, id]) => id === task.id)?.[0];
    };
    for (const job of enabledJobs.values()) {
        if ((job.id === 'performance-tuning' || job.id === 'tokenomics') &&
            parsePerformanceRrule(job.rrule) === undefined) {
            throw new Error(`"jobs.${job.id}.rrule" supports only FREQ=DAILY with optional positive INTERVAL; fix the registry before syncing the ${job.id} task`);
        }
    }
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
        if (!removed.includes(jobId))
            removed.push(jobId);
    };
    for (const job of enabledJobs.values()) {
        const title = backlogTaskTitle(job.id);
        const prompt = jobPrompt(job, input.checkoutPath, registry, { mainRoot: input.registryRoot });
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
    // A job the owner disabled or removed from the registry leaves no task
    // behind. The binding is written only after every move and removal
    // succeeded, so a failed run keeps the previous ids recoverable.
    for (const task of existing) {
        if (deleted.has(task.id))
            continue;
        const owner = ownerOf(task);
        if (owner === undefined || enabledJobs.has(owner))
            continue;
        await deleteTask(task, owner);
    }
    await writeTaskBinding(input.checkoutPath, {
        checkout: input.checkoutPath,
        mainRoot: input.registryRoot,
        jobs: next,
    });
    const tasks = await listAll(input.schedule, input.signal);
    return {
        created,
        updated,
        removed,
        blocked: [...blocked],
        tasks,
    };
}
