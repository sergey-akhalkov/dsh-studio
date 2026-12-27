const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/u;
/** Parse a stable `v<major>.<minor>.<patch>` release tag into its bare version. */
export function stableVersion(tag) {
    const match = STABLE_TAG.exec(tag);
    return match === null ? undefined : `${match[1]}.${match[2]}.${match[3]}`;
}
/** Compare two stable versions without a semver dependency. */
export function compareVersions(left, right) {
    const a = left.split('.').map(Number);
    const b = right.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
        const delta = (a[index] ?? 0) - (b[index] ?? 0);
        if (delta !== 0)
            return delta;
    }
    return 0;
}
/** Official public-site directory for one OS/architecture pair. */
export function platformDirectory(platform, arch) {
    const archName = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : undefined;
    if (archName === undefined)
        return undefined;
    if (platform === 'win32')
        return `windows-${archName}`;
    if (platform === 'linux')
        return `linux-${archName}`;
    if (platform === 'darwin')
        return `mac-${archName}`;
    if (platform === 'freebsd')
        return `freebsd-${archName}`;
    return undefined;
}
/** Executable file name for one platform. */
export function binaryName(platform) {
    return platform === 'win32' ? 'tod.exe' : 'tod';
}
/** Official public-site location of the latest tod binary, when the platform is supported. */
export function siteFor(platform, arch) {
    const directory = platformDirectory(platform, arch);
    return directory === undefined ? undefined : { directory, binary: binaryName(platform) };
}
