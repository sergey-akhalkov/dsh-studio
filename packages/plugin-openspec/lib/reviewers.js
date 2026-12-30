/** Reviewer choices, Host-effective fallback order and generated routing guidance. */
export const REVIEWER_IDS = ['codex', 'claude', 'subagent'];
export const REVIEW_KINDS = ['spec', 'lane', 'integration'];
export const DEFAULT_REVIEWER_PREFERENCES = Object.freeze({
    spec: 'codex',
    lane: 'codex',
    integration: 'codex',
});
export const REVIEWER_TOOLS = {
    codex: 'subagent_codex',
    claude: 'subagent_claude_code',
    subagent: 'subagent',
};
/** Backing subagent provider names for the native and external reviewer tools. */
export const REVIEWER_PROVIDERS = {
    codex: 'codex',
    claude: 'claude-code',
    subagent: 'spawn',
};
export const REVIEWER_LABELS = {
    codex: 'Codex',
    claude: 'Claude',
    subagent: 'Subagent',
};
const REVIEW_LABELS = {
    spec: 'Spec review',
    lane: 'Lane review',
    integration: 'Integration review',
};
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function isReviewerId(value) {
    return typeof value === 'string' && REVIEWER_IDS.includes(value);
}
/** Unwrap a live volatile config reference; plain values pass through unchanged. */
function unwrapVolatile(value) {
    if (typeof value === 'object' &&
        value !== null &&
        'get' in value &&
        typeof value.get === 'function') {
        return value.get();
    }
    return value;
}
/** Fill missing review kinds with Codex; reject an unknown configured value. */
export function normalizeReviewerPreferences(input = {}) {
    const raw = unwrapVolatile(input);
    if (!isRecord(raw))
        throw new Error('reviewer preferences must be an object');
    const read = (kind) => {
        const value = unwrapVolatile(raw[kind]);
        if (value === undefined)
            return DEFAULT_REVIEWER_PREFERENCES[kind];
        if (!isReviewerId(value)) {
            throw new Error(`Unknown reviewer "${String(value)}" for ${kind} review`);
        }
        return value;
    };
    return { spec: read('spec'), lane: read('lane'), integration: read('integration') };
}
/** The preferred reviewer, then the fixed Codex, Claude, Subagent tail without duplicates. */
export function reviewerCandidates(preferred) {
    return [preferred, ...REVIEWER_IDS.filter((id) => id !== preferred)];
}
export function availableReviewers(isRegistered) {
    return REVIEWER_IDS.filter((id) => isRegistered(REVIEWER_TOOLS[id]));
}
/** Read-only view for the rulebook route and settings page. */
export function buildReviewerSettingsView(preferences, isRegistered) {
    const routes = resolveReviewerRouting(preferences, isRegistered ?? (() => false));
    if (isRegistered === undefined)
        return { status: 'unavailable', available: [], routes };
    return { status: 'ready', available: availableReviewers(isRegistered), routes };
}
function hostEffectiveRoute(kind, preferred, isRegistered) {
    const candidates = reviewerCandidates(preferred);
    const effective = candidates.find((id) => isRegistered(REVIEWER_TOOLS[id])) ?? null;
    return {
        kind,
        preferred,
        candidates,
        effective,
        fallback: effective !== null && effective !== preferred,
    };
}
/**
 * Resolve the Host-effective reviewer for every kind from registered tool names.
 * Registration is observational: it does not prove a tool is callable in a session.
 */
export function resolveReviewerRouting(preferences, isRegistered) {
    const saved = normalizeReviewerPreferences(preferences);
    return {
        spec: hostEffectiveRoute('spec', saved.spec, isRegistered),
        lane: hostEffectiveRoute('lane', saved.lane, isRegistered),
        integration: hostEffectiveRoute('integration', saved.integration, isRegistered),
    };
}
function reviewerDescription(id) {
    return `${REVIEWER_LABELS[id]} (\`${REVIEWER_TOOLS[id]}\`)`;
}
/** Build the short generated block appended to loaded task skills. */
export function formatReviewerRouting(preferences) {
    const saved = normalizeReviewerPreferences(preferences);
    const lines = [
        '### Reviewer routing (dsh-studio)',
        '',
        'Use this order for each OpenSpec review kind. Host registration alone does not prove a tool is callable in this session.',
        '',
        ...REVIEW_KINDS.map((kind) => {
            const order = reviewerCandidates(saved[kind]).map(reviewerDescription).join(', ');
            return `- **${REVIEW_LABELS[kind]}**: preferred ${reviewerDescription(saved[kind])}; fallback order: ${order}.`;
        }),
        '',
        '- If the preferred tool is not callable in this session or fails technically before a verdict, use the next callable tool in that order. State the preferred reviewer, the actual reviewer and the reason in the result and review record; never attribute the work to the reviewer that was not used.',
        '- A valid verdict, including findings, keeps the same reviewer for the repair round. Repair the cause and do not switch reviewers to seek PASS.',
        '- Return PASS or FINDINGS; classify each finding as must-fix or optional. Call a finding a blocker only when the defect itself is a user-only dependency.',
        '- If no reviewer tool is callable, report the review as not completed; never self-review or write PASS for an incomplete review.',
        '- Before every reviewer call, including Claude, Subagent, a fallback and a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and name the redacted categories without exposing values.',
    ];
    return `${lines.join('\n')}\n`;
}
