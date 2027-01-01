import type { BindingConfig } from './config.js';
import type { WorkItemRecord } from './store.js';
import type { Phase } from './workflow-types.js';
export declare function phasePrompt(input: {
    readonly binding: BindingConfig;
    readonly item: WorkItemRecord;
    readonly phase: Phase;
    readonly jobId: string;
    readonly reason: string;
}): string;
export declare function summaryBody(item: WorkItemRecord, title: string): string;
