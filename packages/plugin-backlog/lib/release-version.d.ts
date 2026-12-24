/** The exact manifest text after the release version and workspace refs are updated. */
export declare function transformManifestText(baseText: string, version: string, workspaceNames: ReadonlySet<string>): string;
/** The exact lockfile text after workspace dependency specifiers move to the release version. */
export declare function transformLockfileText(baseText: string, version: string, workspaceNames: ReadonlySet<string>): string;
