import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBoardTool } from './board.js';
import { defaultCommandRunner } from './command.js';
import { readBacklogConfig } from './config.js';
import { fetchGithubApi, mintInstallationToken, readPrivateKey, } from './github.js';
import { buildProposalTool } from './proposal.js';
import { buildPublishTool } from './publisher.js';
import { buildAdminTool, buildClaimTool, buildConfigTool, buildLockTool, } from './tools.js';
/**
 * Backlog-automation plugin: registers the machine-local job registry and the
 * shared Host machinery. Nothing runs at registration: no scan, timer, GitHub
 * call, or scheduled task, so a disabled row costs nothing.
 */
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-backlog';
/** Services the registrations depend on. */
export const inject = ['credentials', 'skills', 'tools'];
/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-backlog';
/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.2-rc.2`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600;
/** Catalog text; a test keeps each one identical to its asset's frontmatter. */
const SKILLS = [
    {
        name: 'backlog',
        directory: 'backlog',
        description: 'Backlog automation: run the configured nightly jobs through one machine-local registry and the GitHub App identity. Use for the backlog bootstrap, sync, preflight, dedicated checkout, claims, checkout lock, owner board, and issue publication; the jobs themselves are separate skills.',
    },
    {
        name: 'backlog-proposal',
        directory: 'backlog-proposal',
        description: 'Backlog proposal job: turn owner-approved issues into one plan-only OpenSpec change pull request per change. Use for the approved-only selection, the proposal branch and plan date, the strict validation and whole-spec PASS gate, and the app-authored Refs-only pull request the owner approves with a standard GitHub review.',
    },
    {
        name: 'backlog-exploratory',
        directory: 'backlog-exploratory',
        description: 'Backlog exploratory discovery job: run one bounded, read-only exploration and file at most the configured number of app-authored bug issues with the exploratory testing and priority labels. Use for the read-only focus, the P0-P3 severity, the evidence, the timebox, and the publication through backlog_publish; it writes no code and opens no change.',
    },
    {
        name: 'backlog-refactoring',
        directory: 'backlog-refactoring',
        description: 'Backlog refactoring discovery job: run one bounded, read-only audit, rank candidate paths with evidence, risk, and the proposed class, and file at most the configured number of app-authored refactoring issues. Use for the read-only register and its publication through backlog_publish; it makes no production edit and opens no change.',
    },
    {
        name: 'backlog-retro',
        directory: 'backlog-retro',
        description: 'Backlog retrospective job: run the existing session-retro method on the configured cadence from the owner main checkout. Use for the main-checkout evidence root, the preserved .dsh/session-retro publisher progress, the bundled session_retro_publish tool, and the migration from the old weekly task; it creates no change.',
    },
];
const skillsRoot = fileURLToPath(new URL('../assets', import.meta.url));
const invocation = { modelInvocable: true, userInvocable: true };
function skillAdapterNote() {
    return [
        '',
        '',
        '---',
        '',
        'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-backlog as first-party guidance for this Harness; it is not pinned upstream text. The registry is the machine-local `.dsh/backlog.json` and every public write goes through the bundled Host tools.',
    ].join('\n');
}
/** Build the provider that lists every shipped skill and reads each body on demand. */
function createSkillProvider(note) {
    const candidates = SKILLS.map((skill) => {
        const directory = join(skillsRoot, skill.directory);
        return {
            name: skill.name,
            description: skill.description,
            invocation,
            provider: PROVIDER_NAME,
            source: 'bundled',
            resourceBase: { kind: 'directory', path: directory.replaceAll('\\', '/') },
            rank: BUNDLED_SKILL_RANK,
            locator: join(directory, 'SKILL.md'),
        };
    });
    return {
        name: PROVIDER_NAME,
        list: () => Promise.resolve(candidates),
        async get(loaded, options) {
            const index = candidates.findIndex((candidate) => candidate.name === loaded.name);
            const candidate = candidates[index];
            const skill = SKILLS[index];
            if (candidate === undefined || skill === undefined || typeof candidate.locator !== 'string') {
                return undefined;
            }
            const body = await readFile(candidate.locator, { encoding: 'utf8', signal: options.signal });
            return {
                name: skill.name,
                description: skill.description,
                invocation,
                provider: PROVIDER_NAME,
                source: 'bundled',
                resourceBase: candidate.resourceBase,
                content: `${body}${note}`,
            };
        },
    };
}
/** The session's effective working directory, or the process directory as a fallback. */
function workspaceOf(exec) {
    const agent = exec.agent;
    const cwd = agent?.session?.header?.cwd;
    return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd();
}
/** Register the on-demand skill and the shared Host tools; no scan runs at registration. */
export function apply(ctx) {
    ctx.skills.registerProvider(() => createSkillProvider(skillAdapterNote()));
    const credentials = ctx.get('credentials');
    const api = fetchGithubApi();
    const readConfig = readBacklogConfig;
    const seams = {
        resolveRoot: workspaceOf,
        gh: defaultCommandRunner,
        openspec: defaultCommandRunner,
        git: defaultCommandRunner,
        api,
        credentials: credentials ?? { readRecord: () => Promise.resolve(undefined) },
        schedule: () => ctx.get('schedule'),
        tools: { get: (toolName) => ctx.tools.get(toolName) },
        readConfig,
        now: () => Date.now(),
    };
    const token = async (root, signal) => {
        const config = readConfig(root);
        const privateKey = await readPrivateKey(seams.credentials, config.app.privateKeySecret);
        return (await mintInstallationToken({
            appId: config.app.appId,
            installationId: config.app.installationId,
            privateKey,
            api,
            ...(signal === undefined ? {} : { signal }),
        })).token;
    };
    const tools = [
        buildConfigTool(seams),
        buildAdminTool(seams),
        buildClaimTool(seams),
        buildLockTool(seams),
        buildBoardTool({
            resolveRoot: workspaceOf,
            gh: defaultCommandRunner,
            token,
            readConfig,
        }),
        buildPublishTool({ resolveRoot: workspaceOf, gh: defaultCommandRunner, token }),
        buildProposalTool({
            resolveRoot: workspaceOf,
            gh: defaultCommandRunner,
            git: defaultCommandRunner,
            openspec: defaultCommandRunner,
            token,
            reviews: () => {
                try {
                    return ctx.get('workflowsReviewStatus');
                }
                catch {
                    return undefined;
                }
            },
            readConfig,
        }),
    ];
    for (const tool of tools)
        ctx.tools.register(tool);
}
