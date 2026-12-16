/**
 * The machine-local backlog registry. `.dsh/backlog.json` is never tracked, so
 * this module owns the one place a job list, cadence, app identity, and label
 * map come from, and fails loudly on a bad key before any task or write.
 */
/** Repository-relative path of the registry document. */
export declare const CONFIG_RELATIVE_PATH: string;
/** The six job kinds; a monitor is one registry entry of its own kind. */
export declare const JOB_KINDS: readonly ["proposal", "discovery", "implementation", "dependency-update", "monitor", "release"];
export type JobKind = (typeof JOB_KINDS)[number];
/** One configured job; the scheduler, publisher, and monitor share its rules. */
export interface JobConfig {
    readonly id: string;
    readonly kind: JobKind;
    readonly skill: string;
    readonly enabled: boolean;
    readonly rrule: string;
    readonly cap: number;
}
/** GitHub App identity; the private key stays in the profile secret it names. */
export interface AppSettings {
    readonly appId: string;
    readonly installationId: string;
    readonly privateKeySecret: string;
}
/** The labels the automation reads or applies; it never applies the approval label. */
export interface LabelMap {
    readonly approval: string;
    readonly automation: string;
    readonly dependencies: string;
    readonly exploratory: string;
    readonly refactoring: string;
    readonly priorityPrefix: string;
    readonly explore: string;
    readonly exploreDone: string;
    readonly propose: string;
    readonly proposeDone: string;
    readonly changeProposal: string;
    readonly applyReady: string;
    readonly apply: string;
    readonly changeApplying: string;
    readonly applyDone: string;
}
/** The resolved registry: defaults already merged with the machine-local file. */
export interface BacklogConfig {
    readonly tracker: string;
    readonly repository?: string;
    readonly checkoutPath: string;
    readonly app: AppSettings;
    readonly labels: LabelMap;
    readonly jobs: readonly JobConfig[];
}
/** Default labels; a file may override any of them. */
export declare const DEFAULT_LABELS: LabelMap;
/** Default profile secret that carries the GitHub App private key PEM. */
export declare const DEFAULT_SECRET_KEY = "dsh-studio-backlog/github-app";
/** Suffix of the default automation checkout, a sibling of the main checkout. */
export declare const DEFAULT_CHECKOUT_SUFFIX = "-automation";
/**
 * Proposed defaults, one entry per job. A job entry in `.dsh/backlog.json`
 * overrides matching fields by id; a new id is appended. Disable a default job
 * with `"enabled": false`.
 */
export declare const DEFAULT_JOBS: readonly JobConfig[];
/** One parser for the performance schedule, used before config copy and before schedule sync. */
export declare function parsePerformanceRrule(rrule: string): {
    readonly first: number;
    readonly intervalMs: number;
} | undefined;
/** Resolve the automation checkout: absolute as given, or relative to the main checkout. */
export declare function resolveCheckoutPath(root: string, configured?: string): string;
/** Parse the registry; `undefined` means no file, so the proposed defaults apply. */
export declare function parseBacklogConfig(text: string | undefined, root: string): BacklogConfig;
/** Read the registry from `<root>/.dsh/backlog.json`; an absent file means defaults. */
export declare function readBacklogConfig(root: string): BacklogConfig;
/**
 * The one remedy line when the configured tracker has no adapter. The tracker
 * boundary is checked before any token mint or tracker call.
 */
export declare function trackerBoundaryError(config: Pick<BacklogConfig, 'tracker'>): string | undefined;
/**
 * Copy the machine-local registry into the automation checkout, whose `.dsh/`
 * is not tracked and so is not cloned. The copy is private runtime data; the
 * main checkout stays the place the owner edits. Returns whether a copy exists.
 */
export declare function copyRegistryToCheckout(mainRoot: string, checkout: string): Promise<boolean>;
/** The one job with this id, or undefined. */
export declare function jobById(config: BacklogConfig, id: string): JobConfig | undefined;
/** Every enabled job, in registry order. */
export declare function enabledJobs(config: BacklogConfig): JobConfig[];
