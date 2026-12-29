import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
export const name = '@dsh-studio/plugin-remote-agents/canary';
export const inject = ['schedule', 'automationPlacement'];
const LEADER_MARKER = '[automation-canary:leader]';
const ALL_MARKER = '[automation-canary:all]';
const LEADER_PROMPT = `${LEADER_MARKER}\nReply with exactly LEADER_OK. Do not call tools or change anything.`;
const ALL_PROMPT = `${ALL_MARKER}\nReply with exactly ALL_OK. Do not call tools or change anything.`;
const BINDING_FILE = 'canary.json';
const DEFAULT_INTERVAL_SECONDS = 60;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resolveConfig(raw) {
    const config = isRecord(raw) ? raw : {};
    const stateDir = typeof config['stateDir'] === 'string' && config['stateDir'].trim() !== ''
        ? config['stateDir']
        : join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'remote-agents');
    const interval = config['intervalSeconds'] ?? DEFAULT_INTERVAL_SECONDS;
    if (typeof interval !== 'number' ||
        !Number.isSafeInteger(interval) ||
        interval < 60 ||
        interval > 604_800) {
        throw new Error('automation canary intervalSeconds must be an integer from 60 through 604800');
    }
    return { stateDir, intervalSeconds: interval };
}
function readBinding(file) {
    if (!existsSync(file))
        return { version: 1 };
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(parsed) || parsed['version'] !== 1) {
        throw new Error(`automation canary binding at ${file} is invalid`);
    }
    const leader = parsed['leaderTaskId'];
    const all = parsed['allTaskId'];
    if (leader !== undefined && typeof leader !== 'string') {
        throw new Error(`automation canary binding at ${file} has an invalid leaderTaskId`);
    }
    if (all !== undefined && typeof all !== 'string') {
        throw new Error(`automation canary binding at ${file} has an invalid allTaskId`);
    }
    return {
        version: 1,
        ...(leader === undefined ? {} : { leaderTaskId: leader }),
        ...(all === undefined ? {} : { allTaskId: all }),
    };
}
function writeBinding(file, binding) {
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(temp, `${JSON.stringify(binding)}\n`, 'utf8');
        renameSync(temp, file);
    }
    catch (error) {
        try {
            unlinkSync(temp);
        }
        catch {
            // The temporary file may not exist when the directory or rename failed.
        }
        throw error;
    }
}
async function taskExists(schedule, taskId) {
    if (taskId === undefined)
        return false;
    const task = await schedule.view({ id: taskId });
    return !(isRecord(task) && task['code'] === 'schedule_not_found');
}
async function taskWithMarker(schedule, marker) {
    const matches = (await schedule.catalog()).filter((task) => typeof task['prompt'] === 'string' && task['prompt'].includes(marker));
    if (matches.length > 1) {
        throw new Error(`automation canary found more than one task with marker ${marker}`);
    }
    return matches[0]?.id;
}
function createRequest(markerPrompt, intervalSeconds) {
    return {
        title: markerPrompt.startsWith(LEADER_MARKER)
            ? 'Automation canary: leader only'
            : 'Automation canary: all PCs',
        prompt: markerPrompt,
        timing: { kind: 'every', every: { every_seconds: intervalSeconds } },
        target: { kind: 'new_once' },
    };
}
/** Test-only Host entry: mount in a throwaway profile, not in the shipped setup. */
export async function apply(rawCtx, rawConfig) {
    const ctx = rawCtx;
    const config = resolveConfig(rawConfig);
    const schedule = ctx.get('schedule');
    const placement = ctx.get('automationPlacement');
    if (schedule === undefined)
        throw new Error('automation canary requires the Schedule service');
    if (placement === undefined) {
        throw new Error('automation canary requires the automationPlacement service');
    }
    const bindingFile = join(config.stateDir, BINDING_FILE);
    const binding = readBinding(bindingFile);
    let leaderTaskId = binding.leaderTaskId;
    if (!(await taskExists(schedule, leaderTaskId))) {
        const existing = await taskWithMarker(schedule, LEADER_MARKER);
        leaderTaskId =
            existing ??
                (await placement.createLeaderTask(createRequest(LEADER_PROMPT, config.intervalSeconds))).id;
    }
    let allTaskId = binding.allTaskId;
    if (!(await taskExists(schedule, allTaskId))) {
        const existing = await taskWithMarker(schedule, ALL_MARKER);
        allTaskId =
            existing ?? (await schedule.create(createRequest(ALL_PROMPT, config.intervalSeconds))).id;
    }
    if (leaderTaskId === undefined || allTaskId === undefined) {
        throw new Error('automation canary could not resolve both task ids');
    }
    if (leaderTaskId !== binding.leaderTaskId || allTaskId !== binding.allTaskId) {
        writeBinding(bindingFile, { version: 1, leaderTaskId, allTaskId });
    }
}
