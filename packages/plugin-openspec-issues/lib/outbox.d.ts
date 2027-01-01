import type { OutboxRecord, WorkItemRecord } from './store.js';
export declare function beginOutbox(item: WorkItemRecord, record: OutboxRecord): OutboxRecord;
export declare function finishOutbox(item: WorkItemRecord, id: string, patch: Partial<Pick<OutboxRecord, 'state' | 'remoteId' | 'url' | 'attempts' | 'reason'>>): void;
