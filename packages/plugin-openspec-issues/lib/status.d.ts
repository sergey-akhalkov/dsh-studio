import type { PersistedState } from './store.js';
/** Read-only operator view: fixed reason codes, never raw provider or model text. */
export declare function projectStatus(state: PersistedState): Record<string, unknown>;
