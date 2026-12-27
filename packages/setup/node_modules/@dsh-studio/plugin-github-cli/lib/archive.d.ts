export declare const MAX_ARCHIVE_BYTES: number;
export declare const MAX_UNPACKED_BYTES: number;
export declare const MAX_ARCHIVE_ENTRIES = 4096;
/**
 * Extract only the verified platform executable from an official GitHub CLI
 * archive. Links, unsafe paths, ambiguous matches, and size violations reject.
 */
export declare function extractGhArchive(assetName: string, archive: Uint8Array): Uint8Array;
