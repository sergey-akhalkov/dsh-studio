import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Unique provider name in the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-onedev-cli';
/** Bundled skill rank from @deepseek-ai/dsh-skill, kept runtime-dependency free. */
const BUNDLED_SKILL_RANK = 600;
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const assetsDirectory = existsSync(join(moduleDirectory, '..', 'assets'))
    ? join(moduleDirectory, '..', 'assets')
    : join(moduleDirectory, '..', '..', 'assets');
const skillDirectory = join(assetsDirectory, 'onedev-cli');
const skillFile = join(skillDirectory, 'SKILL.md');
export const SKILL_NAME = 'onedev-cli';
export const SKILL_DESCRIPTION = "Use for OneDev work through the plugin's tod_status, tod_help, and tod_run tools: discover installed tod commands, choose safe non-interactive invocations, query and edit issues, pull requests and builds, run jobs, configure the tod config file through the owner's terminal, and recover uncertain writes.";
const invocation = { modelInvocable: true, userInvocable: true };
/** Build the provider that lists one candidate and reads its body on demand. */
export function createSkillProvider() {
    const resourceBase = { kind: 'directory', path: skillDirectory.replaceAll('\\', '/') };
    const candidate = {
        name: SKILL_NAME,
        description: SKILL_DESCRIPTION,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase,
        rank: BUNDLED_SKILL_RANK,
        locator: skillFile,
    };
    return {
        name: PROVIDER_NAME,
        list: () => Promise.resolve([candidate]),
        async get(loaded, options) {
            if (loaded.name !== SKILL_NAME)
                return undefined;
            const content = await readFile(skillFile, { encoding: 'utf8', signal: options.signal });
            return {
                name: candidate.name,
                description: candidate.description,
                invocation,
                provider: PROVIDER_NAME,
                source: 'bundled',
                resourceBase,
                content,
            };
        },
    };
}
