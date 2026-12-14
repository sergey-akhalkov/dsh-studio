/**
 * The frozen shared contracts of performance tuning. The evidence collector,
 * the ranking register, the window record, the publication decision, and the
 * synthetic fixtures all speak these shapes; the observability plugin and the
 * backlog plugin stay runtime-independent and only share this vocabulary.
 */
/** The registry id and required draft label of the performance job. */
export const PERFORMANCE_JOB = 'performance-tuning';
export const PERFORMANCE_LABEL = 'performance-optimization';
const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** The four observation selectors, anchored to the scheduled occurrence. */
export const WINDOW_LABELS = ['current', 'previous', 'recent', 'historical'];
/** The seven read-only sources the investigation combines. */
export const SOURCE_NAMES = [
    'sessions',
    'workflows',
    'reviews',
    'builds',
    'tests',
    'ci',
    'interactions',
];
/** The seven ranking factors; `E`, `R`, and `F` also form the cost. */
export const FACTOR_NAMES = ['Q', 'A', 'S', 'G', 'E', 'R', 'F'];
/** Higher-priority baselines first; a budget is last and must be attainable. */
export const BASELINE_PRECEDENCE = [
    'controlled',
    'comparable',
    'historical',
    'budget',
];
/** Observed-cost materiality floor shared by automatic and provided measurement gaps. */
export const SUBSTANTIVE_GAP_MS = 5 * 60_000;
/** The Cordis service name observability provides and backlog reads optionally. */
export const PROJECT_EVIDENCE_SERVICE = 'observabilityEvidence';
/** The `performance_window` Host tool actions. */
export const WINDOW_ACTIONS = ['claim', 'freeze', 'complete', 'recover', 'read'];
