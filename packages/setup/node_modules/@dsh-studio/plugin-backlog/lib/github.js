import { createSign } from 'node:crypto';
const API_BASE = 'https://api.github.com';
function base64url(value) {
    return Buffer.from(value).toString('base64url');
}
/** The app JWT: ten minutes minus one minute of clock skew, RS256. */
export function appJwt(appId, privateKey, now = Date.now()) {
    if (appId.trim() === '')
        throw new Error('backlog: the GitHub App id is not configured');
    const seconds = Math.floor(now / 1000);
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    signer.end();
    return `${header}.${payload}.${base64url(signer.sign(privateKey))}`;
}
/** The private key carried by a record: a grant payload or an api-key value. */
export function privateKeyOf(record, secretKey) {
    if (record === undefined) {
        throw new Error(`backlog: the GitHub App private key secret "${secretKey}" is missing; store the app private key in that profile secret`);
    }
    if (record.kind === 'grant') {
        const payload = record.payload;
        if (typeof payload === 'object' &&
            payload !== null &&
            typeof payload.privateKey === 'string' &&
            payload.privateKey.includes('PRIVATE KEY')) {
            return payload.privateKey;
        }
        throw new Error(`backlog: the profile secret "${secretKey}" must be a grant record with a "privateKey" PEM payload`);
    }
    if (typeof record.key === 'string' && record.key.includes('PRIVATE KEY'))
        return record.key;
    throw new Error(`backlog: the profile secret "${secretKey}" does not carry a GitHub App private key`);
}
/** Read and validate the private key from the profile secret at call time. */
export async function readPrivateKey(credentials, secretKey) {
    return privateKeyOf(await credentials.readRecord(secretKey), secretKey);
}
/** The HTTP API over `fetch`; a structured response is data, a network failure throws. */
export function fetchGithubApi(baseUrl = API_BASE) {
    return {
        async request(request) {
            const response = await fetch(`${baseUrl}${request.path}`, {
                method: request.method,
                headers: {
                    accept: 'application/vnd.github+json',
                    authorization: `Bearer ${request.token}`,
                    'x-github-api-version': '2022-11-28',
                    ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
                },
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
                ...(request.signal === undefined ? {} : { signal: request.signal }),
            });
            const text = await response.text();
            let data = {};
            if (text.trim() !== '') {
                try {
                    data = JSON.parse(text);
                }
                catch {
                    data = { message: text.slice(0, 500) };
                }
            }
            return { status: response.status, data: data };
        },
    };
}
/** Mint one installation token; the token is returned and never logged. */
export async function mintInstallationToken(input) {
    if (input.installationId.trim() === '') {
        throw new Error('backlog: the GitHub App installation id is not configured');
    }
    const jwt = appJwt(input.appId, input.privateKey, input.now ?? Date.now());
    const response = await input.api.request({
        method: 'POST',
        path: `/app/installations/${encodeURIComponent(input.installationId)}/access_tokens`,
        token: jwt,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if ((response.status !== 201 && response.status !== 200) ||
        typeof response.data.token !== 'string') {
        throw new Error(`backlog: the GitHub App installation token was refused (HTTP ${String(response.status)}); install the app on the repository and check the app id and installation id`);
    }
    return {
        token: response.data.token,
        expiresAt: typeof response.data.expires_at === 'string'
            ? response.data.expires_at
            : new Date().toISOString(),
    };
}
/** The app bot login (`<slug>[bot]`) from the authenticated app record. */
export async function appLoginOf(input) {
    const jwt = appJwt(input.appId, input.privateKey, input.now ?? Date.now());
    const response = await input.api.request({
        method: 'GET',
        path: '/app',
        token: jwt,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (response.status !== 200 || typeof response.data.slug !== 'string') {
        throw new Error(`backlog: the GitHub App identity was refused (HTTP ${String(response.status)}); check the app id and private key secret`);
    }
    return `${response.data.slug}[bot]`;
}
/**
 * Whether a GitHub-reported login is the configured app. The API identifies the
 * bot as `<slug>[bot]`, while the GitHub CLI serializes the same app as
 * `app/<slug>`. A bare `<slug>` is accepted only when the caller independently
 * knows the author is a bot: a human account can carry the same login, so the
 * name alone never proves that the app wrote it.
 */
export function isAppLogin(login, appLogin, isBot) {
    const app = appLogin.trim();
    if (app === '')
        return false;
    const slug = app.endsWith('[bot]') ? app.slice(0, -5) : app;
    if (login === app || login === `app/${slug}`)
        return true;
    return isBot === true && (login === slug || login === `app/${slug}`);
}
/**
 * `gh` environment for an app-authored write. Both token variables are set so
 * `gh` cannot fall back to the owner's stored login; the token is never passed
 * as an argument.
 */
export function appTokenEnv(token, base = process.env) {
    return { ...base, GH_TOKEN: token, GITHUB_TOKEN: token };
}
