import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROVIDER_NAME, SKILL_NAME } from './contracts.js';
import { packageRootFrom } from './paths.js';
const assetsDirectory = join(packageRootFrom(import.meta.url), 'assets', 'computer-use-recording');
const skillFile = join(assetsDirectory, 'SKILL.md');
const invocation = { modelInvocable: true, userInvocable: true };
const DESCRIPTION = 'Record the visible DSH Computer Use preview on Windows as a smooth MP4/H.264 video with the DSH pointer, clicks and drag feedback, without screenshots or another permission prompt. Use when asked to record Computer Use, capture a UI demonstration, or attach visual proof to a PR.';
export function createRecorderSkillProvider() {
    const candidate = {
        name: SKILL_NAME,
        description: DESCRIPTION,
        invocation,
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: assetsDirectory.replaceAll('\\', '/') },
        rank: 600,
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
                description: DESCRIPTION,
                invocation,
                provider: PROVIDER_NAME,
                source: 'bundled',
                resourceBase: candidate.resourceBase,
                content,
            };
        },
    };
}
