function headerRecord(headers) {
    const result = {};
    headers.forEach((value, key) => {
        result[key.toLowerCase()] = value;
    });
    return result;
}
/** Production transport. Tests inject their own transport and never reach this. */
export function fetchTransport() {
    return async (request) => {
        const response = await fetch(request.url, {
            method: request.method,
            headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        });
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
    };
}
