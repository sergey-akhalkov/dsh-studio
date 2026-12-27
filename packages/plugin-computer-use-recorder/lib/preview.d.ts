import { type ClientReport, type PreviewReport, type StoredReport } from './contracts.js';
export interface SelectedPreview {
    report: ClientReport;
    preview: PreviewReport;
    receivedAt: number;
}
export type Selection = {
    kind: 'selected';
    value: SelectedPreview;
} | {
    kind: 'none';
} | {
    kind: 'target_required';
    choices: Array<{
        selector: string;
        label: string;
    }>;
};
export declare function previewHealthy(preview: PreviewReport): boolean;
export declare function eligiblePreviews(reports: readonly StoredReport[], sessionId: string, now: number, maxAgeMs?: number): SelectedPreview[];
export declare function choosePreview(reports: readonly StoredReport[], sessionId: string, now: number, target?: string): Selection;
export declare function samePreview(a: PreviewReport, b: PreviewReport): boolean;
