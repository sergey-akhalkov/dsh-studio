import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const candidates = [
    // Source layout: src/host -> package assets.
    fileURLToPath(new URL('../../assets/guidance/explore-context.md', import.meta.url)),
    // Built layout: lib -> package assets.
    fileURLToPath(new URL('../assets/guidance/explore-context.md', import.meta.url)),
];
/** Load the plugin-owned Explore context block from the shipped asset. */
export function loadExploreContextGuidance() {
    for (const file of candidates) {
        if (existsSync(file)) {
            const text = readFileSync(file, 'utf8').replace(/\r\n?/gu, '\n').trim();
            if (text !== '')
                return text;
        }
    }
    throw new Error('OpenSpec Explore context guidance asset is missing or empty.');
}
