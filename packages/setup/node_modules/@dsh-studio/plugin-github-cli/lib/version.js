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
/** Official GitHub CLI archive for one OS/architecture pair. */
export function releaseAsset(platform, arch) {
    if (platform === 'win32' && arch === 'x64')
        return 'gh_VERSION_windows_amd64.zip';
    if (platform === 'win32' && arch === 'arm64')
        return 'gh_VERSION_windows_arm64.zip';
    if (platform === 'linux' && arch === 'x64')
        return 'gh_VERSION_linux_amd64.tar.gz';
    if (platform === 'linux' && arch === 'arm64')
        return 'gh_VERSION_linux_arm64.tar.gz';
    if (platform === 'darwin' && arch === 'x64')
        return 'gh_VERSION_macOS_amd64.zip';
    if (platform === 'darwin' && arch === 'arm64')
        return 'gh_VERSION_macOS_arm64.zip';
    return undefined;
}
/** Stable release asset name for a concrete version. */
export function assetFor(platform, arch, version) {
    return releaseAsset(platform, arch)?.replace('VERSION', version);
}
