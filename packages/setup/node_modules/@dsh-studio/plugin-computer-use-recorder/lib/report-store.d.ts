import { type ClientReport, type ReportStoreLike, type StoredReport } from './contracts.js';
/** Validate the bounded observer payload without trusting Client-supplied shapes. */
export declare function parseReport(value: unknown): ClientReport | undefined;
export declare class ReportStore implements ReportStoreLike {
    #private;
    ingest(report: ClientReport, now: number): void;
    latest(sessionId: string, maxAgeMs: number, now: number): StoredReport[];
    all(): StoredReport[];
}
