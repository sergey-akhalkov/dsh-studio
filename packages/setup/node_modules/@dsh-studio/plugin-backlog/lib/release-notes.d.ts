import type { ReleaseWindowPlan } from './release.js';
/**
 * Tracked release notes for an automated release.
 *
 * The Host builds the evidence from the plan, the release skill drafts the
 * summary, and this module renders the one tracked file: generated issue links,
 * a generated comparison link, and a Host-built inventory of every contribution
 * path. Repository and GitHub text is summary input only, so it cannot select a
 * version, link an unverified issue, or name another file.
 */
/** The directory and file the release commit carries. */
export declare const RELEASE_NOTES_DIRECTORY = "docs/release-notes";
export interface ReleaseNotesEvidence {
    readonly version: string;
    readonly repository: string;
    readonly baseline: {
        readonly tag: string;
        readonly commit: string;
        readonly version: string;
    };
    readonly head: string;
    readonly changes: readonly {
        readonly name: string;
        readonly directory: string;
        readonly issues: readonly number[];
        readonly summary: string;
    }[];
    readonly pullRequests: readonly {
        readonly number: number;
        readonly title: string;
        readonly automation: boolean;
    }[];
    readonly commits: readonly {
        readonly sha: string;
        readonly subject: string;
        readonly path: 'direct' | 'pull-request' | 'automation';
    }[];
    readonly changedFiles: readonly string[];
    readonly filesTruncated: boolean;
    readonly issues: readonly number[];
}
/** The repository-relative path of one release's notes. */
export declare function releaseNotesPath(version: string): string;
export declare function issueUrl(repository: string, issue: number): string;
export declare function compareUrl(repository: string, baselineTag: string, head: string): string;
/** The structured evidence the Host supplies to the release skill. */
export declare function releaseEvidence(plan: ReleaseWindowPlan, repository: string): ReleaseNotesEvidence;
/** The direct commits a notes file lists, in the window's reverse-chronological order. */
export declare function listedCommits(evidence: ReleaseNotesEvidence): ReleaseNotesEvidence['commits'];
/**
 * Render the tracked notes file from verified evidence and the skill's summary.
 * The function is deterministic: the same evidence and draft render the same bytes.
 */
export declare function renderReleaseNotes(evidence: ReleaseNotesEvidence, draft: string): string;
/** The planned release facts a canonical notes document is bound to. */
export interface ReleaseNotesDocumentExpectations {
    readonly version: string;
    readonly baselineTag: string;
    readonly head: string;
    readonly repository?: string;
    /** The exact eligible completed issue set the document must link. */
    readonly issues?: readonly number[];
}
/**
 * Validate the entire notes document against the canonical Host layout for the
 * release facts. No content may precede the version heading, and every section
 * and issue link must have its canonical shape.
 */
export declare function validateReleaseNotesDocument(text: string, expected: ReleaseNotesDocumentExpectations): string[];
/**
 * Check one notes file against the planned release. It returns the problems, so
 * the caller refuses a tree it cannot bind to the plan; an empty list accepts it.
 */
export declare function validateReleaseNotes(text: string, evidence: ReleaseNotesEvidence): string[];
