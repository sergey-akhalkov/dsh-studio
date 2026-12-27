/**
 * Mutual-TLS JSON RPC transport for the static mesh peers.
 *
 * The server requires a client certificate signed by the configured CA
 * (`requestCert: true`, `rejectUnauthorized: true`), then binds the request to
 * the authenticated certificate CN: the CN must be a configured peer id and
 * the envelope `from` must equal that CN. The client verifies the server chain
 * against the configured CA and pins the server certificate CN to the peer id.
 * Private keys and certificate paths stay in machine-local configuration; this
 * module never logs request bodies, keys or raw TLS errors.
 */
import { createServer, request as httpsRequest, } from 'node:https';
export const MESH_RPC_PATH = '/mesh/rpc';
export const RAFT_REQUEST_VOTE_METHOD = 'raft.requestVote';
export const RAFT_APPEND_ENTRIES_METHOD = 'raft.appendEntries';
export const MESH_PSK_CIPHERS = 'ECDHE-PSK-CHACHA20-POLY1305:ECDHE-PSK-AES128-CBC-SHA256:PSK-AES128-GCM-SHA256';
// Electron's BoringSSL rejects PSK-only TLS 1.3 handshakes without a certificate.
const MESH_PSK_TLS_VERSIONS = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };
export class MeshRpcError extends Error {
    code;
    status;
    name = 'MeshRpcError';
    constructor(code, message, status, options) {
        super(message, options);
        this.code = code;
        this.status = status;
    }
}
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_SERVER_TIMEOUT_MS = 30_000;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isPositiveInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function normalizeTls(tls) {
    const ca = Array.isArray(tls.ca) ? [...tls.ca] : tls.ca;
    return { ca, cert: tls.cert, key: tls.key };
}
export class MeshTransport {
    nodeId;
    host;
    configuredPort;
    tls;
    psk;
    pskIdentities = new WeakMap();
    peers = new Map();
    handlers = new Map();
    requestTimeoutMs;
    maxBodyBytes;
    maxResponseBytes;
    serverTimeoutMs;
    server;
    boundPort;
    listening = false;
    started = false;
    stopped = false;
    startPromise;
    stopPromise;
    pendingOutbound = new Set();
    constructor(options) {
        const { nodeId, host, port, tls, psk, peers, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, maxResponseBytes = maxBodyBytes, serverTimeoutMs = DEFAULT_SERVER_TIMEOUT_MS, } = options;
        if (typeof nodeId !== 'string' || nodeId.length === 0) {
            throw new MeshRpcError('invalid-config', 'MeshTransport nodeId is required');
        }
        if (typeof host !== 'string' || host.length === 0) {
            throw new MeshRpcError('invalid-config', 'MeshTransport listen host is required');
        }
        if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
            throw new MeshRpcError('invalid-config', 'MeshTransport listen port is invalid');
        }
        if ((tls === undefined) === (psk === undefined)) {
            throw new MeshRpcError('invalid-config', 'MeshTransport requires exactly one of TLS or PSK authentication');
        }
        if (tls !== undefined) {
            if (tls === null || typeof tls !== 'object' || !tls.ca || !tls.cert || !tls.key) {
                throw new MeshRpcError('invalid-config', 'MeshTransport requires TLS ca, cert and key');
            }
        }
        if (psk !== undefined) {
            if (psk === null ||
                typeof psk !== 'object' ||
                !Buffer.isBuffer(psk.key) ||
                psk.key.length < 16 ||
                typeof psk.identity !== 'string' ||
                psk.identity.length === 0) {
                throw new MeshRpcError('invalid-config', 'MeshTransport PSK requires a key of at least 16 bytes and an identity');
            }
        }
        if (!Array.isArray(peers))
            throw new MeshRpcError('invalid-config', 'MeshTransport peers must be an array');
        for (const peer of peers) {
            if (!isRecord(peer) || typeof peer.id !== 'string' || peer.id.length === 0) {
                throw new MeshRpcError('invalid-config', 'MeshTransport peer id is required');
            }
            if (typeof peer.host !== 'string' || peer.host.length === 0) {
                throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} host is required`);
            }
            if (!isPositiveInteger(peer.port) || peer.port > 65535) {
                throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} port is invalid`);
            }
            if (this.peers.has(peer.id)) {
                throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} is duplicated`);
            }
            this.peers.set(peer.id, { id: peer.id, host: peer.host, port: peer.port });
        }
        if (!isPositiveInteger(requestTimeoutMs) || !isPositiveInteger(maxBodyBytes)) {
            throw new MeshRpcError('invalid-config', 'MeshTransport timeout and body limits must be positive integers');
        }
        if (!isPositiveInteger(maxResponseBytes) || !isPositiveInteger(serverTimeoutMs)) {
            throw new MeshRpcError('invalid-config', 'MeshTransport response and server limits must be positive integers');
        }
        this.nodeId = nodeId;
        this.host = host;
        this.configuredPort = port;
        this.boundPort = port;
        this.tls = tls === undefined ? undefined : normalizeTls(tls);
        this.psk = psk;
        this.requestTimeoutMs = requestTimeoutMs;
        this.maxBodyBytes = maxBodyBytes;
        this.maxResponseBytes = maxResponseBytes;
        this.serverTimeoutMs = serverTimeoutMs;
    }
    /** Actual bound port after `start()` (useful when configured with port 0). */
    get port() {
        return this.boundPort;
    }
    get isListening() {
        return this.listening;
    }
    /** Add or replace an authorized peer after start; used for approved cluster growth. */
    upsertPeer(peer) {
        if (!isRecord(peer) || typeof peer.id !== 'string' || peer.id.length === 0) {
            throw new MeshRpcError('invalid-config', 'MeshTransport peer id is required');
        }
        if (peer.id === this.nodeId) {
            throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} is the local node`);
        }
        if (typeof peer.host !== 'string' || peer.host.length === 0) {
            throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} host is required`);
        }
        if (!isPositiveInteger(peer.port) || peer.port > 65535) {
            throw new MeshRpcError('invalid-config', `MeshTransport peer ${peer.id} port is invalid`);
        }
        this.peers.set(peer.id, { id: peer.id, host: peer.host, port: peer.port });
    }
    /** Revoke and forget a peer endpoint. */
    removePeer(id) {
        this.peers.delete(id);
    }
    /** Currently authorized peer ids. */
    peerIds() {
        return [...this.peers.keys()];
    }
    /** Register an RPC method. Registering the same method again replaces the handler. */
    register(method, handler) {
        if (this.stopped)
            throw new MeshRpcError('stopped', 'MeshTransport is stopped');
        if (typeof method !== 'string' || method.length === 0) {
            throw new MeshRpcError('invalid-config', 'MeshTransport RPC method must be a non-empty string');
        }
        if (typeof handler !== 'function') {
            throw new MeshRpcError('invalid-config', 'MeshTransport RPC handler must be a function');
        }
        this.handlers.set(method, handler);
    }
    start() {
        if (this.stopped)
            return Promise.reject(new MeshRpcError('stopped', 'MeshTransport is stopped'));
        if (this.started)
            return Promise.resolve();
        if (this.startPromise !== undefined)
            return this.startPromise;
        this.startPromise = this.doStart();
        return this.startPromise;
    }
    stop() {
        if (this.stopPromise !== undefined)
            return this.stopPromise;
        this.stopped = true;
        for (const cancel of [...this.pendingOutbound])
            cancel();
        this.handlers.clear();
        this.stopPromise = this.closeServer();
        return this.stopPromise;
    }
    /**
     * Generic authenticated RPC to a configured peer. Rejects with `MeshRpcError`;
     * supports a whole-request deadline, an AbortSignal and stop cancellation.
     */
    request(peerId, method, params = null, options = {}) {
        return new Promise((resolve, reject) => {
            if (this.stopped) {
                reject(new MeshRpcError('stopped', 'MeshTransport is stopped'));
                return;
            }
            if (!this.listening) {
                reject(new MeshRpcError('not-started', 'MeshTransport is not started'));
                return;
            }
            const peer = this.peers.get(peerId);
            if (peer === undefined) {
                reject(new MeshRpcError('unknown-peer', `Unknown mesh peer ${peerId}`));
                return;
            }
            if (typeof method !== 'string' || method.length === 0) {
                reject(new MeshRpcError('bad-request', 'RPC method must be a non-empty string'));
                return;
            }
            const signal = options.signal;
            if (signal?.aborted) {
                reject(new MeshRpcError('aborted', 'RPC was aborted'));
                return;
            }
            const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
            if (!isPositiveInteger(timeoutMs)) {
                reject(new MeshRpcError('bad-request', 'RPC timeoutMs must be a positive integer'));
                return;
            }
            let body;
            try {
                body = JSON.stringify({
                    from: this.nodeId,
                    method,
                    params: params === undefined ? null : params,
                });
            }
            catch (error) {
                reject(new MeshRpcError('bad-request', 'RPC params are not JSON-serializable', undefined, {
                    cause: error,
                }));
                return;
            }
            const bodyBytes = Buffer.byteLength(body);
            if (bodyBytes > this.maxBodyBytes) {
                reject(new MeshRpcError('payload-too-large', 'RPC request exceeds maxBodyBytes'));
                return;
            }
            let settled = false;
            let request;
            let timer;
            let cancelForStop = () => undefined;
            const finish = (error, value) => {
                if (settled)
                    return;
                settled = true;
                if (timer !== undefined)
                    clearTimeout(timer);
                timer = undefined;
                signal?.removeEventListener('abort', onAbort);
                this.pendingOutbound.delete(cancelForStop);
                if (error !== undefined) {
                    if (request !== undefined && !request.destroyed)
                        request.destroy();
                    reject(error);
                }
                else {
                    resolve(value);
                }
            };
            const onAbort = () => finish(new MeshRpcError('aborted', 'RPC was aborted'));
            cancelForStop = () => finish(new MeshRpcError('stopped', 'MeshTransport was stopped'));
            this.pendingOutbound.add(cancelForStop);
            signal?.addEventListener('abort', onAbort, { once: true });
            timer = setTimeout(() => {
                finish(new MeshRpcError('timeout', `RPC to peer ${peerId} timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            const onResponse = (response) => {
                const chunks = [];
                let size = 0;
                response.on('data', (chunk) => {
                    if (settled)
                        return;
                    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                    size += buffer.length;
                    if (size > this.maxResponseBytes) {
                        finish(new MeshRpcError('response-too-large', `RPC response from peer ${peerId} exceeds limit`));
                        return;
                    }
                    chunks.push(buffer);
                });
                response.on('end', () => {
                    if (settled)
                        return;
                    const status = response.statusCode ?? 0;
                    const text = Buffer.concat(chunks).toString('utf8');
                    let parsed;
                    try {
                        parsed = JSON.parse(text);
                    }
                    catch {
                        finish(new MeshRpcError('bad-response', `Peer ${peerId} returned invalid JSON (HTTP ${status})`, status));
                        return;
                    }
                    if (!isRecord(parsed)) {
                        finish(new MeshRpcError('bad-response', `Peer ${peerId} returned a malformed RPC envelope`, status));
                        return;
                    }
                    if (parsed.ok === true) {
                        if (status < 200 || status >= 300) {
                            finish(new MeshRpcError('bad-response', `Peer ${peerId} returned ok with HTTP ${status}`, status));
                            return;
                        }
                        finish(undefined, parsed.result);
                        return;
                    }
                    const details = isRecord(parsed.error) ? parsed.error : {};
                    const code = typeof details.code === 'string' ? details.code : 'rpc';
                    const message = typeof details.message === 'string' ? details.message : `RPC failed with HTTP ${status}`;
                    finish(new MeshRpcError(code, message, status));
                });
                response.on('error', (error) => {
                    finish(new MeshRpcError('transport', `Response from peer ${peerId} failed`, undefined, {
                        cause: error,
                    }));
                });
                response.on('aborted', () => {
                    finish(new MeshRpcError('transport', `Response from peer ${peerId} was aborted`));
                });
            };
            try {
                const common = {
                    host: peer.host,
                    port: peer.port,
                    path: MESH_RPC_PATH,
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'content-length': bodyBytes,
                        connection: 'close',
                    },
                    agent: false,
                };
                const psk = this.psk;
                if (psk !== undefined) {
                    request = httpsRequest({
                        ...common,
                        ciphers: MESH_PSK_CIPHERS,
                        ...MESH_PSK_TLS_VERSIONS,
                        rejectUnauthorized: false,
                        pskCallback: () => ({ psk: psk.key, identity: this.nodeId }),
                    }, onResponse);
                }
                else {
                    const tls = this.tls;
                    if (tls === undefined) {
                        finish(new MeshRpcError('invalid-config', 'MeshTransport has no TLS configuration'));
                        return;
                    }
                    request = httpsRequest({
                        ...common,
                        ca: tls.ca,
                        cert: tls.cert,
                        key: tls.key,
                        rejectUnauthorized: true,
                        servername: peer.id,
                        checkServerIdentity: (_hostname, cert) => {
                            const subject = cert?.subject;
                            return subject?.CN === peer.id
                                ? undefined
                                : new Error(`Server certificate CN does not match mesh peer ${peer.id}`);
                        },
                    }, onResponse);
                }
            }
            catch (error) {
                finish(new MeshRpcError('transport', `Request to peer ${peerId} could not be created`, undefined, { cause: error }));
                return;
            }
            request.on('error', (error) => {
                const code = error.code;
                finish(new MeshRpcError('transport', `Request to peer ${peerId} failed (${typeof code === 'string' ? code : 'socket error'})`, undefined, { cause: error }));
            });
            request.end(body);
        });
    }
    async doStart() {
        const requestListener = (request, response) => {
            void this.handleRequest(request, response).catch(() => {
                this.sendError(response, 500, 'internal', 'RPC handler failed');
            });
        };
        let server;
        if (this.psk !== undefined) {
            const psk = this.psk;
            server = createServer({
                ciphers: MESH_PSK_CIPHERS,
                ...MESH_PSK_TLS_VERSIONS,
                pskCallback: (socket, identity) => {
                    if (typeof identity !== 'string' ||
                        identity.length === 0 ||
                        identity === this.nodeId ||
                        !this.peers.has(identity)) {
                        return null;
                    }
                    this.pskIdentities.set(socket, identity);
                    return psk.key;
                },
            }, requestListener);
        }
        else {
            const tls = this.tls;
            if (tls === undefined) {
                throw new MeshRpcError('invalid-config', 'MeshTransport has no TLS configuration');
            }
            server = createServer({
                ca: tls.ca,
                cert: tls.cert,
                key: tls.key,
                requestCert: true,
                rejectUnauthorized: true,
                minVersion: 'TLSv1.2',
            }, requestListener);
        }
        server.requestTimeout = this.serverTimeoutMs;
        server.headersTimeout = this.serverTimeoutMs;
        server.on('tlsClientError', () => undefined);
        this.server = server;
        try {
            await new Promise((resolve, reject) => {
                const onError = (error) => {
                    server.off('listening', onListening);
                    reject(error);
                };
                const onListening = () => {
                    server.off('error', onError);
                    resolve();
                };
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(this.configuredPort, this.host);
            });
        }
        catch (error) {
            this.server = undefined;
            throw new MeshRpcError('listen', 'MeshTransport could not listen', undefined, {
                cause: error,
            });
        }
        server.on('error', () => undefined);
        if (this.stopped) {
            await this.closeServer();
            throw new MeshRpcError('stopped', 'MeshTransport was stopped while starting');
        }
        const address = server.address();
        this.boundPort =
            typeof address === 'object' && address !== null ? address.port : this.configuredPort;
        this.listening = true;
        this.started = true;
    }
    async closeServer() {
        const server = this.server;
        this.server = undefined;
        this.listening = false;
        if (server === undefined)
            return;
        await new Promise((resolve) => {
            if (!server.listening) {
                resolve();
                return;
            }
            server.close(() => resolve());
            server.closeAllConnections();
        });
    }
    sendRaw(response, status, payload) {
        if (response.writableEnded || response.destroyed)
            return;
        response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(payload),
            connection: 'close',
            'cache-control': 'no-store',
        });
        response.end(payload);
    }
    sendError(response, status, code, message) {
        this.sendRaw(response, status, JSON.stringify({ ok: false, error: { code, message } }));
    }
    sendResult(response, result) {
        let payload;
        try {
            payload = JSON.stringify({ ok: true, result: result === undefined ? null : result });
        }
        catch {
            this.sendError(response, 500, 'internal', 'RPC result is not serializable');
            return;
        }
        if (Buffer.byteLength(payload) > this.maxResponseBytes) {
            this.sendError(response, 500, 'response-too-large', 'RPC response exceeds maxResponseBytes');
            return;
        }
        this.sendRaw(response, 200, payload);
    }
    async handleRequest(request, response) {
        let peerId;
        if (this.psk !== undefined) {
            peerId = this.pskIdentities.get(request.socket);
        }
        else {
            const socket = request.socket;
            let certificate;
            try {
                certificate = socket.getPeerCertificate();
            }
            catch {
                certificate = undefined;
            }
            const claimedCn = certificate?.subject?.CN;
            if (socket.authorized === true && typeof claimedCn === 'string')
                peerId = claimedCn;
        }
        if (peerId === undefined || peerId === this.nodeId || !this.peers.has(peerId)) {
            this.sendError(response, 403, 'unauthenticated', 'Peer certificate is not authorized');
            request.resume();
            return;
        }
        if (request.method !== 'POST' || request.url !== MESH_RPC_PATH) {
            this.sendError(response, 404, 'not-found', 'RPC endpoint not found');
            request.resume();
            return;
        }
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        await new Promise((resolve) => {
            const done = () => resolve();
            request.on('data', (chunk) => {
                if (tooLarge)
                    return;
                const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                size += buffer.length;
                if (size > this.maxBodyBytes) {
                    tooLarge = true;
                    chunks.length = 0;
                    this.sendError(response, 413, 'payload-too-large', 'RPC body exceeds maxBodyBytes');
                    request.resume();
                    return;
                }
                chunks.push(buffer);
            });
            request.on('end', done);
            request.on('error', done);
            request.on('aborted', done);
            request.on('close', done);
        });
        if (tooLarge)
            return;
        if (!request.complete || response.writableEnded || response.destroyed)
            return;
        let envelope;
        try {
            envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        }
        catch {
            this.sendError(response, 400, 'bad-json', 'RPC body is not valid JSON');
            return;
        }
        if (!isRecord(envelope) ||
            typeof envelope.from !== 'string' ||
            typeof envelope.method !== 'string' ||
            envelope.method.length === 0) {
            this.sendError(response, 400, 'bad-envelope', 'RPC envelope requires from and method strings');
            return;
        }
        if (envelope.from !== peerId) {
            this.sendError(response, 403, 'peer-mismatch', 'Envelope from does not match the authenticated certificate CN');
            return;
        }
        const handler = this.handlers.get(envelope.method);
        if (handler === undefined) {
            this.sendError(response, 404, 'method-not-found', 'RPC method is not registered');
            return;
        }
        let result;
        try {
            result = await handler(envelope.params, peerId);
        }
        catch (error) {
            if (error instanceof MeshRpcError) {
                this.sendError(response, error.status ?? 500, error.code, error.message);
            }
            else {
                this.sendError(response, 500, 'internal', 'RPC handler failed');
            }
            return;
        }
        this.sendResult(response, result);
    }
}
/** Typed Raft RPC adapter over MeshTransport using the registered raft.* methods. */
export function createMeshRaftTransport(mesh, options = {}) {
    const requestOptions = (signal) => options.timeoutMs === undefined ? { signal } : { signal, timeoutMs: options.timeoutMs };
    return {
        requestVote: (peer, request, signal) => mesh.request(peer, RAFT_REQUEST_VOTE_METHOD, request, requestOptions(signal)),
        appendEntries: (peer, request, signal) => mesh.request(peer, RAFT_APPEND_ENTRIES_METHOD, request, requestOptions(signal)),
    };
}
/** Register the two Raft RPC methods on a transport for this Raft node. */
export function registerRaftHandlers(mesh, raft) {
    mesh.register(RAFT_REQUEST_VOTE_METHOD, (params) => raft.handleRequestVote(params));
    mesh.register(RAFT_APPEND_ENTRIES_METHOD, (params) => raft.handleAppendEntries(params));
}
