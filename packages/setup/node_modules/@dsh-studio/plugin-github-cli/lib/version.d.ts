/** Parse a stable `v<major>.<minor>.<patch>` release tag into its bare version. */
export declare function stableVersion(tag: string): string | undefined;
/** Compare two stable versions without a semver dependency. */
export declare function compareVersions(left: string, right: string): number;
/** Official GitHub CLI archive for one OS/architecture pair. */
export declare function releaseAsset(platform: NodeJS.Platform, arch: string): string | undefined;
/** Stable release asset name for a concrete version. */
export declare function assetFor(platform: NodeJS.Platform, arch: string, version: string): string | undefined;
