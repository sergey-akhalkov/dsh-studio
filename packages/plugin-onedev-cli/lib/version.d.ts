/** Parse a stable `v<major>.<minor>.<patch>` release tag into its bare version. */
export declare function stableVersion(tag: string): string | undefined;
/** Compare two stable versions without a semver dependency. */
export declare function compareVersions(left: string, right: string): number;
export interface SiteBinary {
    directory: string;
    binary: string;
}
/** Official public-site directory for one OS/architecture pair. */
export declare function platformDirectory(platform: NodeJS.Platform, arch: string): string | undefined;
/** Executable file name for one platform. */
export declare function binaryName(platform: NodeJS.Platform): string;
/** Official public-site location of the latest tod binary, when the platform is supported. */
export declare function siteFor(platform: NodeJS.Platform, arch: string): SiteBinary | undefined;
