/** Reviewer choices, Host-effective fallback order and generated routing guidance. */
export declare const REVIEWER_IDS: readonly ['codex', 'claude', 'subagent'];
export type ReviewerId = (typeof REVIEWER_IDS)[number];
export declare const REVIEW_KINDS: readonly ['spec', 'lane', 'integration'];
export type ReviewKind = (typeof REVIEW_KINDS)[number];
export interface ReviewerPreferences {
    readonly spec: ReviewerId;
    readonly lane: ReviewerId;
    readonly integration: ReviewerId;
}
export declare const DEFAULT_REVIEWER_PREFERENCES: ReviewerPreferences;
export declare const REVIEWER_TOOLS: Readonly<Record<ReviewerId, string>>;
/** Backing subagent provider names for the native and external reviewer tools. */
export declare const REVIEWER_PROVIDERS: Readonly<Record<ReviewerId, string>>;
export declare const REVIEWER_LABELS: Readonly<Record<ReviewerId, string>>;
export interface ReviewerRoute {
    readonly kind: ReviewKind;
    readonly preferred: ReviewerId;
    /** Ordered candidate reviewer IDs, starting with the saved preference. */
    readonly candidates: readonly ReviewerId[];
    /** First registered candidate in the Host tool registry, or null. */
    readonly effective: ReviewerId | null;
    readonly fallback: boolean;
}
export type ReviewerRouting = Readonly<Record<ReviewKind, ReviewerRoute>>;
export declare function isReviewerId(value: unknown): value is ReviewerId;
/** Fill missing review kinds with Codex; reject an unknown configured value. */
export declare function normalizeReviewerPreferences(input?: unknown): ReviewerPreferences;
/** The preferred reviewer, then the fixed Codex, Claude, Subagent tail without duplicates. */
export declare function reviewerCandidates(preferred: ReviewerId): readonly ReviewerId[];
export declare function availableReviewers(isRegistered: (tool: string) => boolean): ReviewerId[];
export interface ReviewerSettingsView {
    readonly status: 'ready' | 'unavailable';
    readonly available: readonly ReviewerId[];
    readonly routes: ReviewerRouting;
}
/** Read-only view for the rulebook route and settings page. */
export declare function buildReviewerSettingsView(preferences: unknown, isRegistered?: (tool: string) => boolean): ReviewerSettingsView;
/**
 * Resolve the Host-effective reviewer for every kind from registered tool names.
 * Registration is observational: it does not prove a tool is callable in a session.
 */
export declare function resolveReviewerRouting(preferences: unknown, isRegistered: (tool: string) => boolean): ReviewerRouting;
/** Build the short generated block appended to loaded task skills. */
export declare function formatReviewerRouting(preferences: unknown): string;
