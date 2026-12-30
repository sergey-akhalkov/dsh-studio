/**
 * HTTP routes the Client uses through DSH `connection.fetch`.
 *
 * The Client talks only to its local Host; this Host reads peers over the
 * authenticated mesh and owns the loopback owner verification ceremony.
 */
import { randomUUID } from 'node:crypto';
import { ownerTrustCommandBinding } from '@dsh-studio/mesh-core';
import { LOCAL_OWNER_UI, membershipProofBinding, nodeRevokeProofBinding } from './cluster.js';
import { REMOTE_AGENTS_RPC_METHODS } from './network.js';
import { assertHostAddress, remoteInteractionProofBinding, } from './read-model.js';
import { rootSessionOwnerCommandBinding } from './root-session-transport.js';
export const API_BASE = '/api/plugins/dsh-studio-remote-agents';
export const ROUTES = {
    state: `${API_BASE}/state`,
    catalog: `${API_BASE}/catalog`,
    session: `${API_BASE}/session`,
    stream: `${API_BASE}/stream`,
    prompt: `${API_BASE}/prompt`,
    stop: `${API_BASE}/stop`,
    action: `${API_BASE}/action`,
    decision: `${API_BASE}/decision`,
    sessionUi: `${API_BASE}/session-ui`,
    owner: `${API_BASE}/owner`,
    ownerBegin: `${API_BASE}/owner/begin`,
    ownerFail: `${API_BASE}/owner/fail`,
    relations: `${API_BASE}/relations`,
    admin: `${API_BASE}/admin`,
    adminBegin: `${API_BASE}/admin/begin`,
    sessionTools: `${API_BASE}/session-tools`,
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
    const status = code === 'invalid-request' ||
        code === 'invalid-decision' ||
        code === 'invalid-delegation' ||
        code === 'grant-required' ||
        code === 'operation-not-allowed' ||
        code === 'target-not-allowed'
        ? 400
        : code === 'forbidden' ||
            code === 'not-trusted' ||
            code === 'node-revoked' ||
            code === 'unknown-node' ||
            code === 'owner-proof-required' ||
            code === 'invalid-proof' ||
            code === 'proof-replayed' ||
            code === 'trust-unconfirmed' ||
            code === 'unknown-owner-device'
            ? 403
            : code === 'session-not-found' ||
                code === 'interaction-not-found' ||
                code === 'workspace-not-found'
                ? 404
                : code === 'interaction-closed' ||
                    code === 'request-id-conflict' ||
                    code === 'address-mismatch'
                    ? 409
                    : 503;
    return json(status, {
        ok: false,
        error: { code, message, ...(nodeId === undefined ? {} : { nodeId }) },
    });
}
const DEFINITE_COMMAND_REFUSALS = new Set([
    'invalid-request',
    'forbidden',
    'not-trusted',
    'node-revoked',
    'session-not-found',
    'owner-proof-required',
    'invalid-proof',
    'interaction-not-found',
    'interaction-closed',
    'request-id-conflict',
    'unconfigured',
    'node-offline',
    'unknown-owner-device',
    'origin-mismatch',
    'address-mismatch',
    'payload-too-large',
]);
function transportOutcome(error, requestId, sessionId) {
    const code = typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : 'delivery-unknown';
    const definite = DEFINITE_COMMAND_REFUSALS.has(code);
    return {
        requestId,
        sessionId,
        outcome: definite ? 'refused' : 'unknown',
        code: definite ? code : 'delivery-unknown',
        message: error instanceof Error ? error.message : 'the addressed command outcome is unknown',
    };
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
function parseEndpoint(value) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw Object.assign(new Error('endpoint must include host and port'), {
            code: 'invalid-request',
        });
    }
    const host = value.host;
    const port = value.port;
    if (typeof host !== 'string' ||
        host.trim() === '' ||
        typeof port !== 'number' ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535) {
        throw Object.assign(new Error('endpoint must include host and port'), {
            code: 'invalid-request',
        });
    }
    return { host, port };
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
    const roleEndpoint = (nodeId, value) => parseEndpoint(value) ?? runtime.cluster.peerEndpoint(nodeId);
    const expectedAddress = (values) => ({
        ...(typeof values.nodeId === 'string' && values.nodeId !== '' ? { nodeId: values.nodeId } : {}),
        ...(typeof values.clusterId === 'string' && values.clusterId !== ''
            ? { clusterId: values.clusterId }
            : {}),
        ...(typeof values.profileId === 'string' && values.profileId !== ''
            ? { profileId: values.profileId }
            : {}),
        ...(typeof values.instanceId === 'string' && values.instanceId !== ''
            ? { instanceId: values.instanceId }
            : {}),
    });
    const queryAddress = (url, nodeId) => expectedAddress({
        nodeId,
        clusterId: url.searchParams.get('clusterId') ?? undefined,
        profileId: url.searchParams.get('profileId') ?? undefined,
        instanceId: url.searchParams.get('instanceId') ?? undefined,
    });
    const bodyAddress = (body, nodeId) => expectedAddress({
        nodeId,
        clusterId: body.clusterId,
        profileId: body.profileId,
        instanceId: body.instanceId,
    });
    const verifySessionResult = (result, expected) => {
        if (typeof result !== 'object' || result === null) {
            throw Object.assign(new Error('session address could not be verified'), {
                code: 'address-mismatch',
            });
        }
        const mismatch = (value, actual) => value !== undefined && value !== actual;
        if (mismatch(expected.nodeId, result.nodeId) ||
            mismatch(expected.clusterId, result.clusterId) ||
            mismatch(expected.profileId, result.profileId) ||
            mismatch(expected.instanceId, result.instanceId)) {
            throw Object.assign(new Error('session address no longer matches the selected PC, profile or instance'), { code: 'address-mismatch' });
        }
    };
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
                ...(typeof runtime.onboarding?.joinStatus === 'function'
                    ? { join: runtime.onboarding.joinStatus() }
                    : {}),
                ...(typeof runtime.onboarding?.joinTargetsView === 'function'
                    ? { joinTargets: runtime.onboarding.joinTargetsView() }
                    : {}),
                ...(typeof runtime.onboarding?.admissionViews === 'function'
                    ? { joinAdmissions: runtime.onboarding.admissionViews() }
                    : {}),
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
                    const catalog = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteCatalog, {}, 15_000);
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
            let local;
            try {
                local = await runtime.readModel.catalog();
            }
            catch {
                local = undefined;
            }
            return json(200, {
                ok: true,
                configured: true,
                localNodeId: self,
                peers,
                ...(local === undefined ? {} : { local }),
            });
        },
    };
    const relationsRoute = {
        path: ROUTES.relations,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            const url = new URL(request.url);
            const sessionId = url.searchParams.get('sessionId') ?? '';
            try {
                const status = runtime.cluster.status();
                if (!status.configured || status.nodeId === undefined) {
                    return json(200, { ok: true, kind: 'none', rows: [] });
                }
                const self = status.nodeId;
                const requestedNode = url.searchParams.get('node') ?? self;
                const requestedProfile = url.searchParams.get('profileId') ?? undefined;
                const requestedInstance = url.searchParams.get('instanceId') ?? undefined;
                const catalogs = [];
                try {
                    catalogs.push(await runtime.readModel.catalog());
                }
                catch {
                    // Local catalog failure still lets paired catalogs answer.
                }
                const trusted = runtime.cluster.adminStatus(LOCAL_OWNER_UI).trustedNodes;
                await Promise.all(trusted
                    .filter((node) => node.nodeId !== self &&
                    runtime.cluster.isNodeTrusted(node.nodeId) &&
                    !runtime.cluster.isNodeRevoked(node.nodeId))
                    .map(async (node) => {
                    try {
                        catalogs.push(await runtime.requestPeer(node.nodeId, REMOTE_AGENTS_RPC_METHODS.remoteCatalog, {}, 15_000));
                    }
                    catch {
                        // An offline PC contributes no rows but does not break the section.
                    }
                }));
                const allRows = catalogs.flatMap((catalog) => [...catalog.sessions, ...catalog.subagents]);
                const own = allRows.find((row) => row.nodeId === requestedNode &&
                    row.sessionId === sessionId &&
                    (requestedProfile === undefined || row.profileId === requestedProfile) &&
                    (requestedInstance === undefined || row.instanceId === requestedInstance));
                if (own === undefined)
                    return json(200, { ok: true, kind: 'none', rows: [] });
                const sameEndpoint = (row, nodeId, targetSessionId, profileId, instanceId) => nodeId !== undefined &&
                    targetSessionId !== undefined &&
                    row.nodeId === nodeId &&
                    row.sessionId === targetSessionId &&
                    (profileId === undefined || row.profileId === profileId) &&
                    (instanceId === undefined || row.instanceId === instanceId);
                const helpers = allRows.filter((row) => row.role === 'helper' &&
                    row.leadSessionId === own.sessionId &&
                    (row.leadNodeId === undefined || row.leadNodeId === own.nodeId) &&
                    (row.leadProfileId === undefined || row.leadProfileId === own.profileId) &&
                    (row.leadInstanceId === undefined || row.leadInstanceId === own.instanceId));
                if (helpers.length > 0 || own.role === 'lead') {
                    return json(200, { ok: true, kind: 'lead', rows: helpers });
                }
                if (own.leadSessionId !== undefined) {
                    const lead = allRows.find((row) => sameEndpoint(row, own.leadNodeId ?? own.nodeId, own.leadSessionId, own.leadProfileId, own.leadInstanceId));
                    return json(200, {
                        ok: true,
                        kind: 'helper',
                        rows: lead === undefined
                            ? [
                                {
                                    nodeId: own.leadNodeId ?? self,
                                    sessionId: own.leadSessionId,
                                    title: own.leadSessionId.slice(0, 12),
                                    profileId: own.leadProfileId ?? own.profileId,
                                    instanceId: own.leadInstanceId ?? own.instanceId,
                                    role: 'lead',
                                    status: 'completed',
                                    running: false,
                                    archived: false,
                                    attention: false,
                                    attentionCount: 0,
                                },
                            ]
                            : [lead],
                    });
                }
                return json(200, { ok: true, kind: 'none', rows: [] });
            }
            catch (error) {
                return errorResponse(error);
            }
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
                const beforeSeq = url.searchParams.get('beforeSeq');
                const limit = url.searchParams.get('limit');
                const self = localNodeId();
                const expected = queryAddress(url, nodeId);
                let result;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    result = await runtime.readModel.openSession(sessionId, {
                        ...(afterSeq !== null ? { afterSeq: Number(afterSeq) } : {}),
                        ...(beforeSeq !== null ? { beforeSeq: Number(beforeSeq) } : {}),
                        ...(limit !== null ? { limit: Number(limit) } : {}),
                    });
                }
                else {
                    result = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionOpen, {
                        sessionId,
                        ...expected,
                        ...(afterSeq !== null ? { afterSeq: Number(afterSeq) } : {}),
                        ...(beforeSeq !== null ? { beforeSeq: Number(beforeSeq) } : {}),
                        ...(limit !== null ? { limit: Number(limit) } : {}),
                    }, 15_000);
                }
                verifySessionResult(result, expected);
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
                const interactionCursor = url.searchParams.get('interactionCursor');
                const interactionIncarnation = url.searchParams.get('interactionIncarnation');
                const self = localNodeId();
                const expected = queryAddress(url, nodeId);
                let result;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    result = await runtime.readModel.stream(sessionId, cursor === null ? undefined : Number(cursor), {
                        ...(limit === null ? {} : { limit: Number(limit) }),
                        ...(interactionCursor === null
                            ? {}
                            : { interactionCursor: Number(interactionCursor) }),
                        ...(interactionIncarnation === null ? {} : { interactionIncarnation }),
                    });
                }
                else {
                    result = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionStream, {
                        sessionId,
                        ...expected,
                        ...(cursor === null ? {} : { cursor: Number(cursor) }),
                        ...(limit === null ? {} : { limit: Number(limit) }),
                        ...(interactionCursor === null
                            ? {}
                            : { interactionCursor: Number(interactionCursor) }),
                        ...(interactionIncarnation === null ? {} : { interactionIncarnation }),
                    }, 10_000);
                }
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
                const expected = bodyAddress(body, nodeId);
                let outcome;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    outcome = await runtime.readModel.prompt(sessionId, text, requestId);
                }
                else {
                    try {
                        outcome = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remotePrompt, { sessionId, text, requestId, ...expected }, 10_000);
                    }
                    catch (error) {
                        outcome = transportOutcome(error, requestId, sessionId);
                    }
                }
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
                const expected = bodyAddress(body, nodeId);
                let outcome;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    outcome = await runtime.readModel.stop(sessionId, requestId);
                }
                else {
                    try {
                        outcome = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteStop, { sessionId, requestId, ...expected }, 5000);
                    }
                    catch (error) {
                        outcome = transportOutcome(error, requestId, sessionId);
                    }
                }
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
                const requestId = typeof body.requestId === 'string' && body.requestId.trim() !== ''
                    ? body.requestId
                    : randomUUID();
                const self = localNodeId();
                if (nodeId === self) {
                    const decided = runtime.readModel.decide(interactionId, body.value, 'local-owner-ui', requestId);
                    return json(200, { ok: true, nodeId, interaction: decided });
                }
                if (body.proof === undefined || body.proof === null) {
                    throw Object.assign(new Error('owner-device proof is required'), {
                        code: 'owner-proof-required',
                    });
                }
                let decided;
                try {
                    decided = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteDecision, { interactionId, value: body.value, proof: body.proof, requestId }, 8000);
                }
                catch (error) {
                    const code = typeof error === 'object' && error !== null && 'code' in error
                        ? String(error.code)
                        : 'delivery-unknown';
                    if (DEFINITE_COMMAND_REFUSALS.has(code))
                        throw error;
                    return json(200, {
                        ok: true,
                        nodeId,
                        outcome: {
                            requestId,
                            interactionId,
                            outcome: 'unknown',
                            code: 'delivery-unknown',
                            message: error instanceof Error ? error.message : 'decision delivery could not be confirmed',
                        },
                    });
                }
                return json(200, { ok: true, nodeId, interaction: decided });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const actionRoute = {
        path: ROUTES.action,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const nodeId = resolveNode(body.node);
                const action = stringField(body, 'action');
                const requestId = stringField(body, 'requestId');
                const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
                const self = localNodeId();
                const expected = bodyAddress(body, nodeId);
                let outcome;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    outcome = await runtime.readModel.action({ ...body, action, requestId });
                }
                else {
                    try {
                        outcome = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionAction, { ...body, action, requestId, ...expected }, 30_000);
                    }
                    catch (error) {
                        outcome = transportOutcome(error, requestId, sessionId);
                    }
                }
                return json(200, { ok: true, nodeId, outcome });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const sessionUiRoute = {
        path: ROUTES.sessionUi,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            const url = new URL(request.url);
            try {
                const nodeId = resolveNode(url.searchParams.get('node'));
                const sessionId = url.searchParams.get('sessionId') ?? '';
                const kind = url.searchParams.get('kind');
                if (sessionId === '' || (kind !== 'forge' && kind !== 'worktree')) {
                    throw Object.assign(new Error('sessionId and kind are required'), {
                        code: 'invalid-request',
                    });
                }
                const revisit = url.searchParams.get('revisit') === '1';
                const self = localNodeId();
                const expected = queryAddress(url, nodeId);
                let snapshot;
                if (nodeId === self) {
                    assertHostAddress(runtime.readModel, expected);
                    snapshot = await runtime.readSessionUi(kind, sessionId, revisit);
                }
                else {
                    snapshot = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.remoteSessionUi, { sessionId, kind, revisit, ...expected }, 8000);
                }
                return json(200, { ok: true, nodeId, snapshot });
            }
            catch (error) {
                return errorResponse(error, url.searchParams.get('node') ?? undefined);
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
    const sessionToolsRoute = {
        path: ROUTES.sessionTools,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const command = body.command;
                if (typeof command !== 'object' || command === null || Array.isArray(command)) {
                    throw Object.assign(new Error('owner command is required'), { code: 'invalid-request' });
                }
                if (body.proof === undefined || body.proof === null) {
                    throw Object.assign(new Error('owner-device proof is required'), {
                        code: 'owner-proof-required',
                    });
                }
                const nodeId = typeof body.node === 'string' && body.node !== '' && body.node !== 'local'
                    ? body.node
                    : undefined;
                if (nodeId === undefined) {
                    const result = await runtime.applyRootSessionOwnerCommand(command, body.proof);
                    return json(200, { ok: true, nodeId: localNodeId(), result });
                }
                const status = runtime.cluster.status();
                if (!status.configured) {
                    throw Object.assign(new Error('remote agents cluster is not configured'), {
                        code: 'unconfigured',
                    });
                }
                const result = await runtime.requestPeer(nodeId, REMOTE_AGENTS_RPC_METHODS.rootSessionOwnerCommand, { command, proof: body.proof }, 8_000);
                return json(200, { ok: true, nodeId, result });
            }
            catch (error) {
                return errorResponse(error);
            }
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
                    let context;
                    if (body.interaction !== undefined && typeof body.node === 'string') {
                        const interaction = body.interaction;
                        const action = interaction.kind === 'approval'
                            ? body.value === 'allowed-once'
                                ? 'Approve'
                                : body.value === 'rejected'
                                    ? 'Deny'
                                    : 'Decide'
                            : 'Answer question';
                        if (interaction.kind === 'approval') {
                            context = {
                                title: `${action} remote action from ${body.node}`,
                                action,
                                targetNode: body.node,
                                sessionId: interaction.sessionId,
                                interactionId: interaction.id,
                                requestId: interaction.requestId,
                                question: `${interaction.toolName ?? 'tool'}${interaction.reason === undefined ? '' : ` — ${interaction.reason}`}`,
                                answer: body.value === 'allowed-once'
                                    ? 'Allow once'
                                    : body.value === 'rejected'
                                        ? 'Deny'
                                        : String(body.value),
                            };
                        }
                        else {
                            const questions = (interaction.questions ?? [])
                                .map((item) => typeof item === 'object' && item !== null && 'question' in item
                                ? `- ${String(item.question ?? '')}`
                                : '')
                                .filter((item) => item !== '')
                                .join('\n');
                            const answers = typeof body.value === 'object' &&
                                body.value !== null &&
                                'answers' in body.value &&
                                Array.isArray(body.value.answers)
                                ? body.value.answers
                                    .map((entry) => {
                                    const selected = Array.isArray(entry.selected)
                                        ? entry.selected.join(', ')
                                        : '';
                                    const custom = typeof entry.custom === 'string' && entry.custom !== ''
                                        ? `${selected === '' ? '' : ' / '}${entry.custom}`
                                        : '';
                                    return `${String(entry.id ?? '')}: ${selected}${custom}`;
                                })
                                    .join('\n')
                                : JSON.stringify(body.value);
                            context = {
                                title: `${action} remote action from ${body.node}`,
                                action,
                                targetNode: body.node,
                                sessionId: interaction.sessionId,
                                interactionId: interaction.id,
                                requestId: interaction.requestId,
                                question: questions || 'Unstructured question',
                                answer: answers,
                            };
                        }
                        binding = remoteInteractionProofBinding(interaction, body.value, body.node);
                    }
                    else {
                        binding = body.binding;
                        context =
                            typeof body.context === 'object' && body.context !== null
                                ? body.context
                                : undefined;
                    }
                    if (typeof binding !== 'object' || binding === null) {
                        throw Object.assign(new Error('proof binding is required'), { code: 'invalid-request' });
                    }
                    const handle = owner.beginAssertion({
                        device,
                        binding: binding,
                        ...(context === undefined ? {} : { context }),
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
    const ownerFailRoute = {
        path: ROUTES.ownerFail,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const requestId = stringField(body, 'requestId');
                const status = owner.failRequest(requestId, typeof body.code === 'string' ? body.code : 'invalid-request', typeof body.message === 'string' ? body.message : undefined);
                return json(200, { ok: true, request: status });
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const adminRoute = {
        path: ROUTES.admin,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const action = stringField(body, 'action');
                const proof = body.proof;
                switch (action) {
                    case 'configure': {
                        const status = await runtime.cluster.configureCluster(LOCAL_OWNER_UI, {
                            ...(typeof body.role === 'string' ? { role: body.role } : {}),
                            ...(typeof body.clusterId === 'string' ? { clusterId: body.clusterId } : {}),
                            ...(typeof body.label === 'string' ? { label: body.label } : {}),
                            ...(body.bootstrapOwner === undefined
                                ? {}
                                : { bootstrapOwner: body.bootstrapOwner }),
                        });
                        return json(200, { ok: true, status });
                    }
                    case 'disable': {
                        await runtime.cluster.disable();
                        return json(200, { ok: true, status: runtime.cluster.adminStatus(LOCAL_OWNER_UI) });
                    }
                    case 'reset': {
                        await runtime.cluster.resetLocalCluster(LOCAL_OWNER_UI);
                        return json(200, { ok: true, status: runtime.cluster.adminStatus(LOCAL_OWNER_UI) });
                    }
                    case 'invite': {
                        const invitation = runtime.cluster.createPairingInvitation(LOCAL_OWNER_UI, typeof body.ttlMs === 'number' ? { ttlMs: body.ttlMs } : {});
                        return json(200, { ok: true, invitation });
                    }
                    case 'pair.confirm': {
                        const invitationId = stringField(body, 'invitationId');
                        const code = stringField(body, 'code');
                        const pending = runtime.cluster.confirmPairingOnTrusted(LOCAL_OWNER_UI, invitationId, code);
                        return json(200, { ok: true, pending });
                    }
                    case 'pair.deny': {
                        const invitationId = stringField(body, 'invitationId');
                        if (typeof runtime.onboarding?.denyJoin === 'function') {
                            await runtime.onboarding.denyJoin(invitationId);
                        }
                        else {
                            runtime.cluster.denyPairingInvitation(LOCAL_OWNER_UI, invitationId);
                        }
                        return json(200, { ok: true, status: runtime.cluster.adminStatus(LOCAL_OWNER_UI) });
                    }
                    case 'join.scan': {
                        if (typeof runtime.onboarding?.startScan !== 'function') {
                            throw Object.assign(new Error('LAN discovery is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        return json(200, { ok: true, join: await runtime.onboarding.startScan(LOCAL_OWNER_UI) });
                    }
                    case 'join.scan.stop': {
                        if (typeof runtime.onboarding?.stopScan !== 'function') {
                            throw Object.assign(new Error('LAN discovery is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        return json(200, { ok: true, join: await runtime.onboarding.stopScan() });
                    }
                    case 'join.request': {
                        if (typeof runtime.onboarding?.requestJoin !== 'function') {
                            throw Object.assign(new Error('LAN join is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        const targetNodeId = stringField(body, 'targetNodeId');
                        return json(200, {
                            ok: true,
                            join: await runtime.onboarding.requestJoin(targetNodeId),
                        });
                    }
                    case 'join.confirm': {
                        if (typeof runtime.onboarding?.confirmJoin !== 'function') {
                            throw Object.assign(new Error('LAN join is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        const code = typeof body.code === 'string' && body.code.trim() !== '' ? body.code : undefined;
                        return json(200, { ok: true, join: await runtime.onboarding.confirmJoin(code) });
                    }
                    case 'join.poll': {
                        if (typeof runtime.onboarding?.pollJoin !== 'function') {
                            throw Object.assign(new Error('LAN join is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        return json(200, { ok: true, join: await runtime.onboarding.pollJoin() });
                    }
                    case 'join.cancel': {
                        if (typeof runtime.onboarding?.cancelJoin !== 'function') {
                            throw Object.assign(new Error('LAN join is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        return json(200, { ok: true, join: runtime.onboarding.cancelJoin() });
                    }
                    case 'pair.approve': {
                        if (typeof runtime.onboarding?.approveJoin !== 'function') {
                            throw Object.assign(new Error('LAN join is unavailable'), {
                                code: 'admin-unavailable',
                            });
                        }
                        const invitationId = stringField(body, 'invitationId');
                        const code = stringField(body, 'code');
                        const join = await runtime.onboarding.approveJoin(invitationId, code, proof);
                        return json(200, {
                            ok: true,
                            join,
                            status: runtime.cluster.adminStatus(LOCAL_OWNER_UI),
                        });
                    }
                    case 'pair.join': {
                        const invitation = body.invitation;
                        const inviterNodeId = stringField(body, 'inviterNodeId');
                        const invitationId = stringField(body, 'invitationId');
                        const code = stringField(body, 'code');
                        try {
                            await runtime.joinPairingInvitation(invitation, LOCAL_OWNER_UI);
                            await runtime.confirmPairingJoin(invitationId, code, inviterNodeId, LOCAL_OWNER_UI);
                        }
                        catch (cause) {
                            try {
                                const trusted = await runtime.finishPairingJoin(inviterNodeId, invitationId);
                                return json(200, { ok: true, trusted });
                            }
                            catch {
                                throw cause;
                            }
                        }
                        const trusted = await runtime.finishPairingJoin(inviterNodeId, invitationId);
                        return json(200, { ok: true, trusted });
                    }
                    case 'pair.join.begin': {
                        const invitation = body.invitation;
                        await runtime.joinPairingInvitation(invitation, LOCAL_OWNER_UI);
                        return json(200, {
                            ok: true,
                            code: runtime.cluster.pendingJoinCode(invitation.id),
                        });
                    }
                    case 'owner.add': {
                        const registration = body.registration;
                        const status = await runtime.cluster.addOwnerDevice(LOCAL_OWNER_UI, registration, proof);
                        return json(200, { ok: true, status });
                    }
                    case 'owner.remove': {
                        const credentialId = stringField(body, 'credentialId');
                        const status = await runtime.cluster.removeOwnerDevice(LOCAL_OWNER_UI, credentialId, proof);
                        return json(200, { ok: true, status });
                    }
                    case 'revoke': {
                        const nodeId = stringField(body, 'nodeId');
                        const status = await runtime.cluster.revokeNode(LOCAL_OWNER_UI, nodeId, proof);
                        return json(200, { ok: true, status });
                    }
                    case 'node.role': {
                        const nodeId = stringField(body, 'nodeId');
                        const role = stringField(body, 'role');
                        if (role !== 'voter' && role !== 'worker' && role !== 'both') {
                            throw Object.assign(new Error('node role must be voter, worker or both'), {
                                code: 'invalid-request',
                            });
                        }
                        const status = await runtime.cluster.changeNodeRole(LOCAL_OWNER_UI, nodeId, role, body.proofs, roleEndpoint(nodeId, body.endpoint));
                        return json(200, { ok: true, status });
                    }
                    default:
                        throw Object.assign(new Error(`unsupported admin action: ${action}`), {
                            code: 'invalid-request',
                        });
                }
            }
            catch (error) {
                return errorResponse(error);
            }
        },
    };
    const adminBeginRoute = {
        path: ROUTES.adminBegin,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
            try {
                const body = await readJson(request);
                const action = stringField(body, 'action');
                const credentialId = stringField(body, 'credentialId');
                const status = runtime.cluster.adminStatus(LOCAL_OWNER_UI);
                const device = status.owners.find((item) => item.credentialId === credentialId);
                if (device === undefined) {
                    throw Object.assign(new Error('owner device is not trusted'), {
                        code: 'unknown-owner-device',
                    });
                }
                if (status.clusterId === undefined) {
                    throw Object.assign(new Error('cluster is not configured'), { code: 'unconfigured' });
                }
                let binding;
                const roleStepActions = new Set([
                    'voter.add',
                    'voter.remove',
                    'worker.add',
                    'worker.remove',
                ]);
                if (action === 'owner.add') {
                    binding = ownerTrustCommandBinding({
                        clusterId: status.clusterId,
                        kind: 'owner.add',
                        targetNode: status.clusterId,
                        device: body.registration,
                    });
                }
                else if (action === 'owner.remove') {
                    binding = ownerTrustCommandBinding({
                        clusterId: status.clusterId,
                        kind: 'owner.remove',
                        targetNode: status.clusterId,
                        credentialId: stringField(body, 'targetCredentialId'),
                    });
                }
                else if (action === 'revoke') {
                    binding = nodeRevokeProofBinding(status.clusterId, stringField(body, 'nodeId'));
                }
                else if (roleStepActions.has(action)) {
                    const nodeId = stringField(body, 'nodeId');
                    const endpoint = roleEndpoint(nodeId, body.endpoint);
                    const kind = action;
                    if (kind === 'voter.add' && endpoint === undefined) {
                        throw Object.assign(new Error('voter addition requires a known node endpoint'), {
                            code: 'invalid-request',
                        });
                    }
                    binding = membershipProofBinding(status.clusterId, {
                        kind,
                        nodeId,
                        ...((kind === 'voter.add' || kind === 'worker.add') && endpoint !== undefined
                            ? { endpoint }
                            : {}),
                    });
                }
                else if (action === 'join.approve') {
                    if (typeof runtime.onboarding?.approvalTarget !== 'function') {
                        throw Object.assign(new Error('LAN join is unavailable'), {
                            code: 'admin-unavailable',
                        });
                    }
                    const target = runtime.onboarding.approvalTarget(stringField(body, 'invitationId'));
                    if (target === undefined) {
                        throw Object.assign(new Error('pairing session is not waiting for approval'), {
                            code: 'unknown-pairing',
                        });
                    }
                    binding = membershipProofBinding(status.clusterId, {
                        kind: 'worker.add',
                        nodeId: target.nodeId,
                        endpoint: target.endpoint,
                    });
                }
                else if (action === 'sessionTools.command') {
                    const targetNode = typeof body.node === 'string' && body.node !== '' && body.node !== 'local'
                        ? body.node
                        : status.nodeId;
                    if (targetNode === undefined) {
                        throw Object.assign(new Error('target node is required'), { code: 'unconfigured' });
                    }
                    binding = rootSessionOwnerCommandBinding(status.clusterId, targetNode, body.command);
                }
                else {
                    throw Object.assign(new Error(`unsupported admin verification action: ${action}`), {
                        code: 'invalid-request',
                    });
                }
                const registrationCredentialId = action === 'owner.add' &&
                    typeof body.registration === 'object' &&
                    body.registration !== null &&
                    'credentialId' in body.registration
                    ? String(body.registration.credentialId ?? '')
                    : '';
                const actionTarget = action === 'owner.remove'
                    ? stringField(body, 'targetCredentialId')
                    : action === 'revoke'
                        ? stringField(body, 'nodeId')
                        : roleStepActions.has(action)
                            ? stringField(body, 'nodeId')
                            : action === 'join.approve'
                                ? (runtime.onboarding?.approvalTarget?.(stringField(body, 'invitationId'))
                                    ?.nodeId ?? 'join-approval')
                                : action === 'sessionTools.command'
                                    ? typeof body.node === 'string' && body.node !== '' && body.node !== 'local'
                                        ? body.node
                                        : status.clusterId
                                    : registrationCredentialId || status.clusterId;
                const handle = owner.beginAssertion({
                    device,
                    binding,
                    context: {
                        title: `Owner verification for ${action} on ${status.nodeId ?? 'this PC'}`,
                        detail: `Target: ${actionTarget.slice(0, 120)}`,
                        action,
                        targetNode: actionTarget,
                    },
                });
                return json(200, { ok: true, handle });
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
        actionRoute,
        decisionRoute,
        sessionUiRoute,
        ownerRoute,
        ownerBeginRoute,
        ownerFailRoute,
        relationsRoute,
        adminRoute,
        adminBeginRoute,
        sessionToolsRoute,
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
