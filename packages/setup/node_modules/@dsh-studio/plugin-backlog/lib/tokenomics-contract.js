/**
 * The frozen tokenomics vocabulary shared by evidence, accounting, ranking,
 * window ownership, publication, the bundled skill, and synthetic fixtures.
 * It carries no transcript, raw event, credential, or commercial value.
 */
export const TOKENOMICS_JOB = 'tokenomics';
export const TOKENOMICS_LABEL = 'tokenomics';
export const TOKENOMICS_SKILL = 'backlog-tokenomics';
export const TOKENOMICS_TARIFF_RELATIVE_PATH = '.dsh/tokenomics.json';
export const TOKENOMICS_WINDOW_LABELS = ['current', 'previous', 'recent', 'historical'];
export const TOKENOMICS_DAY_MS = 24 * 60 * 60_000;
/** The single tested initial policy; calibration edits this location only. */
export const TOKENOMICS_POLICY = {
    currentObservations: 1,
    directSamples: 3,
    comparativePerSide: 10,
    statisticalPerSide: 20,
    coverage: 0.8,
    uncertainty: 0.25,
    horizonDaysMin: 7,
    horizonDaysMax: 30,
    investigationBudgetMinutes: 30,
    maxExperiments: 1,
    maxRepetitions: 3,
    experimentBudgetMinutes: 5,
};
