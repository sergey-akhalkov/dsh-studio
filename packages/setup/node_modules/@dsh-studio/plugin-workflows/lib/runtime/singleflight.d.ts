/** Keyed in-memory single-flight for background workspace/history/snapshot work. */
export declare class SingleFlight {
    private readonly flights;
    private joins;
    private completed;
    joinCount(): number;
    completedCount(): number;
    pending(): number;
    has(key: string): boolean;
    run<T>(key: string, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
    cancel(key: string): boolean;
    clear(): void;
}
