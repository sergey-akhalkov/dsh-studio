/** How a live Loader entry looked during plugin disposal. */
export type DisposalKind = 'shutdown' | 'replacement' | 'row-disabled' | 'bundle-removed' | 'unknown';
/** The subset of Cordis Loader Entry/Fiber state read during disposal. */
export interface LoaderEntryLike {
    readonly options?: {
        readonly id?: unknown;
        readonly disabled?: unknown;
    };
    readonly disabled?: unknown;
    readonly parent?: {
        readonly tree?: {
            readonly store?: Readonly<Record<string, unknown>>;
            readonly ctx?: {
                readonly fiber?: {
                    readonly uid?: unknown;
                };
            };
        };
        readonly ctx?: {
            readonly fiber?: {
                readonly uid?: unknown;
            };
        };
    };
}
/**
 * Distinguish live row disable and bundle removal from Host shutdown or HMR
 * replacement using the Loader entry/tree shape.
 */
export declare function classifyDisposal(entry: LoaderEntryLike | undefined): DisposalKind;
