/**
 * HTTP routes the Client uses through DSH `connection.fetch`.
 *
 * The Client talks only to its local Host; this Host reads peers over the
 * authenticated mesh and owns the loopback owner verification ceremony.
 */
import { LOCAL_OWNER_UI } from './cluster.js';
import { REMOTE_AGENTS_RPC_METHODS } from './network.js';
import { remoteInteractionProofBinding, } from './read-model.js';
export const API_BASE = '/api/plugins/dsh-studio-remote-agents';
export const ROUTES = {
    state: `${API_BASE}/state`,
    catalog: `${API_BASE}/catalog`,
    session: `${API_BASE}/session`,
    stream: `${API_BASE}/stream`,
    prompt: `${API_BASE}/prompt`,
    stop: `${API_BASE}/stop`,
    decision: `${API_BASE}/decision`,
    owner: `${API_BASE}/owner`,
    ownerBegin: `${API_BASE}/owner/begin`,
};
function json(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
}
function errorResponse(error, nodeId) {
    const code = typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : 'remote-agents-error';
    const message = error instanceof Error ? error.message : 'remote-agents request failed';
    const status = code === 'invalid-request' || code === 'invalid-decision'
        ? 400
        : code === 'forbidden' || code === 'not-trusted' || code === 'owner-proof-required'
            ? 403
            : code === 'session-not-found' || code === 'interaction-not-found'
                ? 404
                : code === 'interaction-closed'
                    ? 409
                    : 503;
    return json(status, {
        ok: false,
        error: { code, message, ...(nodeId === undefined ? {} : { nodeId }) },
    });
}
async function readJson(request) {
    try {
        const value = await request.json();
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            return value;
        }
    }
    catch {
        // Invalid body is reported below.
    }
    throw Object.assign(new Error('request body must be a JSON object'), { code: 'invalid-request' });
}
function stringField(body, key) {
    const value = body[key];
    if (typeof value !== 'string' || value.trim() === '') {
        throw Object.assign(new Error(`${key} is required`), { code: 'invalid-request' });
    }
    return value;
}
/** Register all local Host routes; returns the disposer list. */
export function registerRemoteAgentsRoutes(ctx, runtime, owner) {
    const connection = ctx.get('connection');
    const register = connection?.fetch?.register;
    if (typeof register !== 'function')
        return [];
    const catalogCache = new Map();
    const lastContact = new Map();
    const now = () => Date.now();
    const localNodeId = () => runtime.cluster.status().nodeId;
    const stateRoute = {
        path: ROUTES.state,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch() {
            const status = runtime.cluster.status();
            let admin;
            try {
                admin = runtime.cluster.adminStatus(LOCAL_OWNER_UI);
            }
            catch {
                admin = undefined;
            }
            return json(200, {
                ok: true,
                configured: status.configured,
                activation: status.state,
                cluster: status,
                admin,
                owner: owner.currentStatus(),
                localNodeId: status.nodeId ?? null,
            });
        },
    };
    const catalogRoute = {
        path: ROUTES.catalog,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch() {
            const status = runtime.cluster.status();
            if (!status.configured || status.nodeId === undefined) {
                return json(200, { ok: true, configured: false, localNodeId: null, peers: [] });
            }
            let admin;
            try {
                admin = runtime.cluster.adminStatus(LOCAL_OWNER_UI);
            }
            catch {
                admin = undefined;
            }
            const self = status.nodeId;
            const trusted = admin?.trustedNodes ?? [];
            const peerIds = new Set();
            for (const nodeId of [...status.voters, ...status.workers]) {
                if (nodeId !== self)
                    peerIds.add(nodeId);
            }
            for (const node of trusted) {
                if (node.nodeId !== self)
                    peerIds.add(node.nodeId);
            }
            const peers = await Promise.all([...peerIds].map(async (nodeId) => {
                const label = nodeId;
                const roles = {
                    voter: status.voters.includes(nodeId),
                    worker: status.workers.includes(nodeId),
                };
                if (!runtime.cluster.isNodeTrusted(nodeId) || runtime.cluster.isNodeRevoked(nodeId)) {
                    return {
                        nodeId,
                        label,
                        roles,
                        reachable: false,
                        lastContact: lastContact.get(nodeId) ?? null,
                    };
                }
                try {
                    const catalog = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteCatalog, {}, 1500);
                    const contact = now();
                    lastContact.set(nodeId, contact);
                    catalogCache.set(nodeId, { catalog, lastContact: contact });
                    return { nodeId, label, roles, reachable: true, lastContact: contact, catalog };
                }
                catch (error) {
                    const cached = catalogCache.get(nodeId);
                    return {
                        nodeId,
                        label,
                        roles,
                        reachable: false,
                        lastContact: lastContact.get(nodeId) ?? null,
                        ...(cached === undefined ? {} : { catalog: cached.catalog, stale: true }),
                        error: {
                            code: typeof error === 'object' && error !== null && 'code' in error
                                ? String(error.code)
                                : 'node-offline',
                            message: error instanceof Error ? error.message : 'the PC did not answer',
                        },
                    };
                }
            }));
            return json(200, { ok: true, configured: true, localNodeId: self, peers });
        },
    };
    const resolveNode = (requested) => {
        const self = localNodeId();
        if (self === undefined) {
            throw Object.assign(new Error('remote agents cluster is not configured'), {
                code: 'unconfigured',
            });
        }
        if (requested === undefined ||
            requested === null ||
            requested === '' ||
            requested === 'local') {
            return self;
        }
        if (typeof requested !== 'string') {
            throw Object.assign(new Error('node id is invalid'), { code: 'invalid-request' });
        }
        return requested;
    };
    const sessionRoute = {
        path: ROUTES.session,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            const url = new URL(request.url);
            try {
                const nodeId = resolveNode(url.searchParams.get('node'));
                const sessionId = url.searchParams.get('sessionId') ?? '';
                if (sessionId === '') {
                    throw Object.assign(new Error('sessionId is required'), { code: 'invalid-request' });
                }
                const afterSeq = url.searchParams.get('afterSeq');
                const limit = url.searchParams.get('limit');
                const self = localNodeId();
                const result = nodeId === self
                    ? await runtime.readModel.openSession(sessionId, {
                        ...(afterSeq !== null ? { afterSeq: Number(afterSeq) } : {}),
                        ...(limit !== null ? { limit: Number(limit) } : {}),
                    })
                    : await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionOpen, {
                        sessionId,
                        ...(afterSeq !== null ? { afterSeq: Number(afterSeq) } : {}),
                        ...(limit !== null ? { limit: Number(limit) } : {}),
                    }, 4000);
                return json(200, { ok: true, nodeId, result });
            }
            catch (error) {
                return errorResponse(error, url.searchParams.get('node') ?? undefined);
            }
        },
    };
    const streamRoute = {
        path: ROUTES.stream,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            const url = new URL(request.url);
            try {
                const nodeId = resolveNode(url.searchParams.get('node'));
                const sessionId = url.searchParams.get('sessionId') ?? '';
                if (sessionId === '') {
                    throw Object.assign(new Error('sessionId is required'), { code: 'invalid-request' });
                }
                const cursor = url.searchParams.get('cursor');
                const limit = url.searchParams.get('limit');
                const self = localNodeId();
                const result = nodeId === self
                    ? await runtime.readModel.stream(sessionId, cursor === null ? undefined : Number(cursor), limit === null ? {} : { limit: Number(limit) })
                    : await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionStream, {
                        sessionId,
                        ...(cursor === null ? {} : { cursor: Number(cursor) }),
                        ...(limit === null ? {} : { limit: Number(limit) }),
                    }, 4000);
                return json(200, { ok: true, nodeId, result });
            }
            catch (error) {
                return errorResponse(error, url.searchParams.get('node') ?? undefined);
            }
        },
    };
    const promptRoute = {
        path: ROUTES.prompt,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const nodeId = resolveNode(body.node);
                const sessionId = stringField(body, 'sessionId');
                const text = stringField(body, 'text');
                const requestId = stringField(body, 'requestId');
                const self = localNodeId();
                const outcome = nodeId === self
                    ? await runtime.readModel.prompt(sessionId, text, requestId)
                    : await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remotePrompt, { sessionId, text, requestId }, 10_000);
                return json(200, { ok: true, nodeId, outcome });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const stopRoute = {
        path: ROUTES.stop,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const nodeId = resolveNode(body.node);
                const sessionId = stringField(body, 'sessionId');
                const requestId = stringField(body, 'requestId');
                const self = localNodeId();
                const outcome = nodeId === self
                    ? await runtime.readModel.stop(sessionId, requestId)
                    : await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteStop, { sessionId, requestId }, 5000);
                return json(200, { ok: true, nodeId, outcome });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const decisionRoute = {
        path: ROUTES.decision,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const nodeId = resolveNode(body.node);
                const interactionId = stringField(body, 'interactionId');
                if (body.value === undefined) {
                    throw Object.assign(new Error('value is required'), { code: 'invalid-request' });
                }
                const self = localNodeId();
                if (nodeId === self) {
                    const decided = runtime.readModel.decide(interactionId, body.value, 'local-owner-ui');
                    return json(200, { ok: true, nodeId, interaction: decided });
                }
                if (body.proof === undefined || body.proof === null) {
                    throw Object.assign(new Error('owner-device proof is required'), {
                        code: 'owner-proof-required',
                    });
                }
                const decided = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteDecision, { interactionId, value: body.value, proof: body.proof }, 8000);
                return json(200, { ok: true, nodeId, interaction: decided });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const ownerRoute = {
        path: ROUTES.owner,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            const url = new URL(request.url);
            const id = url.searchParams.get('id');
            if (id === null || id === '') {
                return json(200, { ok: true, status: owner.currentStatus() });
            }
            const view = owner.getRequest(id);
            if (view === undefined)
                return json(404, {
                    ok: false,
                    error: { code: 'invalid-request', message: 'verification request is unknown' },
                });
            return json(200, { ok: true, request: view });
        },
    };
    const ownerBeginRoute = {
        path: ROUTES.ownerBegin,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const kind = stringField(body, 'kind');
                if (kind === 'registration') {
                    const handle = owner.beginRegistration(typeof body.label === 'string' ? { label: body.label } : {});
                    return json(200, { ok: true, handle });
                }
                if (kind === 'assertion') {
                    const credentialId = stringField(body, 'credentialId');
                    const status = runtime.cluster.adminStatus(LOCAL_OWNER_UI);
                    const device = status.owners.find((item) => item.credentialId === credentialId);
                    if (device === undefined) {
                        throw Object.assign(new Error('owner device is not trusted'), {
                            code: 'unknown-owner-device',
                        });
                    }
                    let binding;
                    if (body.interaction !== undefined && typeof body.node === 'string') {
                        const interaction = body.interaction;
                        binding = remoteInteractionProofBinding(interaction, body.value, body.node);
                    }
                    else {
                        binding = body.binding;
                    }
                    if (typeof binding !== 'object' || binding === null) {
                        throw Object.assign(new Error('proof binding is required'), { code: 'invalid-request' });
                    }
                    const handle = owner.beginAssertion({
                        device,
                        binding: binding,
                    });
                    return json(200, { ok: true, handle });
                }
                throw Object.assign(new Error('verification kind must be registration or assertion'), {
                    code: 'invalid-request',
                });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const routes = [
        stateRoute,
        catalogRoute,
        sessionRoute,
        streamRoute,
        promptRoute,
        stopRoute,
        decisionRoute,
        ownerRoute,
        ownerBeginRoute,
    ];
    const disposers = [];
    for (const route of routes) {
        let dispose;
        const registerOne = () => {
            dispose = register(route);
            return () => dispose?.();
        };
        if (typeof ctx.effect === 'function')
            ctx.effect(registerOne, `remote agents route ${route.path}`);
        else
            disposers.push(registerOne());
    }
    return disposers;
}
