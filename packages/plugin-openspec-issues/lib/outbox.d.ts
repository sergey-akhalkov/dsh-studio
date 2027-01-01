import type { OutboxRecord, WorkItemRecord } from './store.js';
import type { Phase } from './workflow-types.js';
export declare const SUPERSEDED_REASON = "superseded by a newer command";
export declare function beginOutbox(item: WorkItemRecord, record: OutboxRecord): OutboxRecord;
export declare function finishOutbox(item: WorkItemRecord, id: string, patch: Partial<Pick<OutboxRecord, 'state' | 'remoteId' | 'url' | 'attempts' | 'reason'>>): void;
export declare function isSupersededOutbox(record: OutboxRecord): boolean;
export declare function isUnresolvedOutbox(record: OutboxRecord): boolean;
export declare function outboxTarget(record: OutboxRecord): {
    target: 'issue' | 'pr';
    number: number;
} | undefined;
export declare function labelFromOutboxId(id: string): {
    label: string;
    present: boolean;
} | undefined;
export declare function prFromOutboxId(id: string): {
    phase: Phase;
    iteration: number;
} | undefined;
