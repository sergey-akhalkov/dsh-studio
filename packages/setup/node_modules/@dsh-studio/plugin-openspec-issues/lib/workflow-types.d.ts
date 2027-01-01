export type Phase = 'explore' | 'propose' | 'apply' | 'archive';
export declare const PHASES: readonly Phase[];
export declare const INTENT_LABELS: Readonly<Record<Phase, string>>;
export declare const REVIEW_LABEL: Readonly<Record<Phase, string>>;
export declare const DONE_LABEL: Readonly<Record<Phase, string>>;
export declare const ATTENTION_LABEL = "openspec-attention";
export declare const SKILL_BY_PHASE: Readonly<Record<Phase, string>>;
