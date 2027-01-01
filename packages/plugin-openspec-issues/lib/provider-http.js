const DEFAULT_TIMEOUT_MS = 30_000;
function headerRecord(headers) {
    const result = {};
    headers.forEach((value, key) => {
        result[key.toLowerCase()] = value;
    });
    return result;
}
/** Production transport. Tests inject their own transport and never reach this. */
export function fetchTransport(options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
    return async (request) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('request timed out')), timeoutMs);
        const external = request.signal;
        const abort = () => controller.abort(external?.reason);
        if (external !== undefined) {
            if (external.aborted)
                abort();
            else
                external.addEventListener('abort', abort, { once: true });
        }
        try {
            const binary = request.body instanceof Uint8Array || request.body instanceof ArrayBuffer;
            const requestBody = request.body === undefined
                ? undefined
                : binary || typeof request.body === 'string'
                    ? request.body
                    : JSON.stringify(request.body);
            const response = await doFetch(request.url, {
                method: request.method,
                headers: request.headers,
                ...(requestBody === undefined ? {} : { body: requestBody }),
                signal: controller.signal,
            });
            if (request.responseType === 'bytes') {
                const bytes = new Uint8Array(await response.arrayBuffer());
                return { status: response.status, headers: headerRecord(response.headers), body: bytes };
            }
            const text = await response.text();
            let body;
            if (text !== '') {
                try {
                    body = JSON.parse(text);
                }
                catch {
                    body = text;
                }
            }
            return { status: response.status, headers: headerRecord(response.headers), body };
        }
        finally {
            clearTimeout(timer);
            external?.removeEventListener('abort', abort);
        }
    };
}
