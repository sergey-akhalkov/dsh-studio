import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const guidanceCandidates = [
    // Source layout: src/host -> package assets.
    fileURLToPath(new URL('../../assets/guidance/explore-context.md', import.meta.url)),
    // Built layout: lib -> package assets.
    fileURLToPath(new URL('../assets/guidance/explore-context.md', import.meta.url)),
];
const themeCandidates = [
    // Source layout: src/host -> package assets.
    fileURLToPath(new URL('../../assets/themes/design-diff.json', import.meta.url)),
    // Built layout: lib -> package assets.
    fileURLToPath(new URL('../assets/themes/design-diff.json', import.meta.url)),
];
function existingAsset(candidates) {
    return candidates.find((candidate) => existsSync(candidate));
}
/** Load the Explore context block and name the shipped Design diff theme asset. */
export function loadExploreContextGuidance() {
    const file = existingAsset(guidanceCandidates);
    if (file === undefined) {
        throw new Error('OpenSpec Explore context guidance asset is missing or empty.');
    }
    const text = readFileSync(file, 'utf8').replace(/\r\n?/gu, '\n').trim();
    if (text === '')
        throw new Error('OpenSpec Explore context guidance asset is missing or empty.');
    const theme = existingAsset(themeCandidates);
    if (theme === undefined) {
        throw new Error('OpenSpec Explore Design diff theme asset is missing.');
    }
    return `${text}\n\nDesign diff theme asset: \`${theme}\`.`;
}
