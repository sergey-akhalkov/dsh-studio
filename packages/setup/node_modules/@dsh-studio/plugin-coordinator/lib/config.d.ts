import z from '@deepseek-ai/schemastery';
/**
 * The coordinator's owner defaults, also restated by the complete
 * `dsh-studio-coordinator` row in `packages/setup/defaults.yml`. Every
 * threshold takes effect when its value is reached.
 */
export declare const DEFAULT_CONFIG: {
    /** Context pressure percentage for quiet-point rotation. */
    readonly quietPressurePercent: 60;
    /** Context pressure percentage for immediate rotation. */
    readonly immediatePressurePercent: 85;
    /** Manager turns for quiet-point rotation. */
    readonly quietTurns: 40;
    /** Manager idle minutes for quiet-point rotation. */
    readonly idleMinutes: 120;
    /** Consecutive manager failures for immediate rotation. */
    readonly consecutiveFailures: 2;
    /** Minutes an open topic waits for a coordinator decision before fallback. */
    readonly answerMinutes: 30;
};
export interface CoordinatorConfig {
    readonly quietPressurePercent: number;
    readonly immediatePressurePercent: number;
    readonly quietTurns: number;
    readonly idleMinutes: number;
    readonly consecutiveFailures: number;
    readonly answerMinutes: number;
}
/**
 * Project one rendered row config onto the resolved configuration. An omitted
 * value takes its default and an invalid value fails the load instead of
 * silently falling back.
 */
export declare function resolveConfig(raw?: unknown): CoordinatorConfig;
/** Cordis's schema hook; `apply` reads the resolved values once at mount. */
export declare const Config: ReturnType<typeof z.object>;
