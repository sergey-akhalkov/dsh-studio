export interface HttpRequest {
    readonly method: string;
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: unknown;
    readonly signal?: AbortSignal;
    readonly responseType?: 'json' | 'text' | 'bytes';
}
export interface HttpResponse {
    readonly status: number;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly body: unknown;
}
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;
export interface FetchTransportOptions {
    readonly timeoutMs?: number;
    readonly fetch?: typeof fetch;
}
/** Production transport. Tests inject their own transport and never reach this. */
export declare function fetchTransport(options?: FetchTransportOptions): HttpTransport;
