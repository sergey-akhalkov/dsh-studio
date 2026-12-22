import { isMap, isScalar, parseDocument } from 'yaml';
/**
 * Pure version transforms shared by release preparation and cleanup ownership.
 *
 * Both the preparing script and the Host must derive the same expected bytes
 * from the pinned head, so ownership never depends on post-prepare timing.
 */
const DEPENDENCY_SECTIONS = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
];
const LOCKFILE_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** The exact manifest text after the release version and workspace refs are updated. */
export function transformManifestText(baseText, version, workspaceNames) {
    const parsed = JSON.parse(baseText);
    if (!isRecord(parsed))
        throw new Error('the manifest is not a JSON object');
    const manifest = structuredClone(parsed);
    manifest.version = version;
    for (const section of DEPENDENCY_SECTIONS) {
        const dependencies = manifest[section];
        if (!isRecord(dependencies))
            continue;
        for (const [name, specifier] of Object.entries(dependencies)) {
            if (workspaceNames.has(name) &&
                typeof specifier === 'string' &&
                EXACT_VERSION.test(specifier)) {
                dependencies[name] = version;
            }
        }
    }
    return `${JSON.stringify(manifest, null, 2)}\n`;
}
/** The exact lockfile text after workspace dependency specifiers move to the release version. */
export function transformLockfileText(baseText, version, workspaceNames) {
    const document = parseDocument(baseText);
    if (document.errors.length > 0) {
        throw new Error(`pnpm-lock.yaml is not valid YAML: ${document.errors[0]?.message ?? 'parse error'}`);
    }
    const importers = document.get('importers', true);
    if (!isMap(importers))
        throw new Error('pnpm-lock.yaml has no importers map');
    for (const importerPair of importers.items) {
        const importer = importerPair.value;
        if (!isMap(importer))
            continue;
        for (const section of LOCKFILE_SECTIONS) {
            const dependencies = importer.get(section, true);
            if (!isMap(dependencies))
                continue;
            for (const dependencyPair of dependencies.items) {
                const name = isScalar(dependencyPair.key) ? String(dependencyPair.key.value) : '';
                if (!workspaceNames.has(name))
                    continue;
                const entry = dependencyPair.value;
                if (!isMap(entry))
                    continue;
                const specifier = entry.get('specifier', true);
                if (!isScalar(specifier) || typeof specifier.value !== 'string')
                    continue;
                if (!EXACT_VERSION.test(specifier.value))
                    continue;
                specifier.value = version;
            }
        }
    }
    return document.toString({ lineWidth: 0, flowCollectionPadding: false });
}
