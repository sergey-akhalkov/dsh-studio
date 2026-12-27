/** Authenticated Host route for the OneDev token stored in DSH credentials. */
import { describeStoredTodToken, storeTodToken } from './credentials.js';
import { isValidTodAccessToken, ONEDEV_TOKEN_PATH } from './shared.js';
const MAX_BODY_BYTES = 16 * 1024;
class RouteError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function writeJson(res, status, value) {
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });
    res.end(JSON.stringify(value));
}
async function readJsonBody(req) {
    const contentType = req.headers['content-type'];
    if (typeof contentType !== 'string' ||
        !contentType.toLowerCase().startsWith('application/json')) {
        throw new RouteError(415, 'Expected an application/json request');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        size += bytes.length;
        if (size > MAX_BODY_BYTES)
            throw new RouteError(413, 'Request body is too large');
        chunks.push(bytes);
    }
    if (size === 0)
        throw new RouteError(400, 'Invalid token request');
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    catch {
        throw new RouteError(400, 'Invalid token request');
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * Register only GET status and POST replacement. The route carries the
 * surrounding web server's required-peer authentication; no response or error
 * contains the token.
 */
export function createTodTokenRoute(serviceOf) {
    return {
        kind: 'exact',
        path: ONEDEV_TOKEN_PATH,
        auth: 'required',
        handler: async (req, res) => {
            if (req.method === 'GET') {
                const service = serviceOf();
                if (service === undefined) {
                    writeJson(res, 200, { configured: false, writable: false });
                    return;
                }
                try {
                    writeJson(res, 200, await describeStoredTodToken(service));
                }
                catch {
                    writeJson(res, 503, { error: 'The DSH credentials store is unavailable' });
                }
                return;
            }
            if (req.method === 'POST') {
                const service = serviceOf();
                if (service === undefined) {
                    writeJson(res, 503, { error: 'The DSH credentials service is unavailable' });
                    return;
                }
                let body;
                try {
                    body = await readJsonBody(req);
                }
                catch (error) {
                    if (error instanceof RouteError) {
                        writeJson(res, error.status, { error: error.message });
                    }
                    else {
                        writeJson(res, 400, { error: 'Invalid token request' });
                    }
                    return;
                }
                const token = isRecord(body) ? body.token : undefined;
                if (!isRecord(body) ||
                    Object.keys(body).length !== 1 ||
                    typeof token !== 'string' ||
                    !isValidTodAccessToken(token)) {
                    writeJson(res, 400, {
                        error: 'Enter a non-empty token without whitespace or control characters',
                    });
                    return;
                }
                try {
                    await storeTodToken(service, token);
                    res.writeHead(204, { 'cache-control': 'no-store' });
                    res.end();
                }
                catch {
                    writeJson(res, 503, { error: 'The DSH credentials store could not save the token' });
                }
                return;
            }
            res.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store' });
            res.end();
        },
    };
}
