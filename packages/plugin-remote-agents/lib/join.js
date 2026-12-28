/**
 * Console-free LAN cluster onboarding.
 *
 * A configured trusted PC serves a narrow signed/encrypted join endpoint and
 * advertises a public join target. A fresh PC explicitly opts in to scan-only
 * discovery, performs a signed prepare/request/confirm handshake, and only
 * receives cluster network parameters after both human code confirmations and
 * trusted-owner admission. Discovery and join requests never grant trust.
 */
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, verify as verifySignature, } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, } from 'node:fs';
import { createServer, request as httpRequest, } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { join as joinPath } from 'node:path';
import { verifyNodeCredential, } from '@dsh-studio/mesh-core';
import { ClusterError, LOCAL_OWNER_UI, } from './cluster.js';
import { createHostJoinScanDiscovery } from './network.js';
const PROTOCOL = 'remote-agents-join-v1';
const JOIN_PATH = '/remote-agents/join';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_SESSIONS = 64;
const REQUEST_FRESHNESS_MS = 120_000;
const TARGET_STALE_MS = 120_000;
const DEFAULT_HTTP_TIMEOUT_MS = 4_000;
export class JoinError extends Error {
    code;
    name = 'JoinError';
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function canonical(tag, fields) {
    return [PROTOCOL, tag, ...fields.map((field) => String(field))].join('\n');
}
function prepareSigningText(input) {
    return canonical('prepare', [
        input.protocol,
        input.targetNodeId,
        input.targetPublicKey,
        input.joinerNodeId,
        input.joinerPublicKey,
        input.joinerLabel,
        input.joinerEphemeralPublicKey,
        input.meshPort,
        input.nonce,
        input.requestedAt,
        input.expiresAt,
    ]);
}
function preparedSigningText(input) {
    return canonical('prepared', [
        input.protocol,
        input.invitation.id,
        input.invitation.inviterNodeId,
        input.invitation.inviterPublicKey,
        input.invitation.createdAt,
        input.invitation.expiresAt,
        input.serverEphemeralPublicKey,
        input.serverNonce,
        input.joinerNodeId,
        input.joinerPublicKey,
        input.joinerEphemeralPublicKey,
        input.meshPort,
        input.preparedAt,
    ]);
}
function completeSigningText(input) {
    return canonical('complete', [
        input.invitationId,
        input.joinerNodeId,
        input.joinerPublicKey,
        input.timestamp,
        input.nonce,
    ]);
}
function sessionTranscript(input) {
    return [
        PROTOCOL,
        'session',
        input.targetNodeId,
        input.targetPublicKey,
        input.joinerNodeId,
        input.joinerPublicKey,
        input.joinerEphemeralPublicKey,
        input.serverEphemeralPublicKey,
        input.meshPort,
        input.joinerNonce,
        input.serverNonce,
        input.invitation.id,
        input.invitation.inviterNodeId,
        input.invitation.inviterPublicKey,
        input.invitation.createdAt,
        input.invitation.expiresAt,
    ].join('\n');
}
function sessionAad(invitationId, joinerNodeId) {
    return canonical('sealed', [invitationId, joinerNodeId]);
}
function deriveSessionKey(sharedSecret, transcript) {
    return Buffer.from(hkdfSync('sha256', sharedSecret, Buffer.from(transcript, 'utf8'), Buffer.from(`${PROTOCOL}:session-key`, 'utf8'), 32));
}
function parseNodePublicKey(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
        throw new JoinError('invalid-key', 'node public key is invalid');
    }
    try {
        const key = createPublicKey({
            key: Buffer.from(value, 'base64'),
            format: 'der',
            type: 'spki',
        });
        if (key.asymmetricKeyType !== 'ed25519')
            throw new Error('unsupported key');
        return key;
    }
    catch {
        throw new JoinError('invalid-key', 'node public key is invalid');
    }
}
function parseX25519PublicKey(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
        throw new JoinError('invalid-key', 'join session key is invalid');
    }
    try {
        const key = createPublicKey({
            key: Buffer.from(value, 'base64'),
            format: 'der',
            type: 'spki',
        });
        if (key.asymmetricKeyType !== 'x25519')
            throw new Error('unsupported key');
        return key;
    }
    catch {
        throw new JoinError('invalid-key', 'join session key is invalid');
    }
}
function verifySignedText(publicKey, text, signature) {
    if (typeof signature !== 'string' || signature.length === 0 || signature.length > 2048) {
        return false;
    }
    try {
        return verifySignature(null, Buffer.from(text, 'utf8'), parseNodePublicKey(publicKey), Buffer.from(signature, 'base64'));
    }
    catch {
        return false;
    }
}
function sealPayload(key, value, aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([
        cipher.update(Buffer.from(JSON.stringify(value), 'utf8')),
        cipher.final(),
    ]);
    return {
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: encrypted.toString('base64'),
    };
}
function openPayload(key, sealed, aad) {
    if (!isRecord(sealed) ||
        typeof sealed.iv !== 'string' ||
        typeof sealed.tag !== 'string' ||
        typeof sealed.data !== 'string') {
        throw new JoinError('invalid-response', 'join provisioning is invalid');
    }
    try {
        const iv = Buffer.from(sealed.iv, 'base64');
        const tag = Buffer.from(sealed.tag, 'base64');
        const data = Buffer.from(sealed.data, 'base64');
        if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
            throw new Error('invalid ciphertext');
        }
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
        return JSON.parse(plain);
    }
    catch {
        throw new JoinError('invalid-response', 'join provisioning could not be opened');
    }
}
function normalizeHost(value) {
    if (typeof value !== 'string' || value.trim() === '')
        return '127.0.0.1';
    const trimmed = value.trim();
    return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}
function validPort(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535;
}
function validId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);
}
function safeError(error) {
    if (error instanceof JoinError || error instanceof ClusterError) {
        return { code: error.code, message: error.message };
    }
    if (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string') {
        return {
            code: error.code,
            message: error instanceof Error ? error.message : 'join request failed',
        };
    }
    return { code: 'join-failed', message: 'join request failed' };
}
function isUncertainJoinError(code) {
    return !new Set([
        'confirmation-required',
        'confirmation-mismatch',
        'confirmation-invalid',
        'invitation-expired',
        'invitation-used',
        'invalid-invitation',
        'invalid-request',
        'invalid-config',
        'already-trusted',
        'already-configured',
        'owner-proof-required',
        'invalid-proof',
        'binding-mismatch',
        'unknown-owner-device',
        'proof-expired',
        'proof-not-yet-valid',
        'proof-replayed',
        'not-leader',
        'not-configured',
        'admin-forbidden',
        'admin-unavailable',
        'not-trusted',
        'owner-ui-required',
        'local-confirmation-required',
        'cluster-mismatch',
        'membership-failed',
        'invalid-credential',
        'invalid-identity',
    ]).has(code);
}
function ensurePrivateDir(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
        chmodSync(dir, 0o700);
    }
    catch {
        // Windows has no POSIX mode bits.
    }
}
function writePrivateJson(path, value) {
    const dir = joinPath(path, '..');
    ensurePrivateDir(dir);
    const temp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
        renameSync(temp, path);
    }
    catch (error) {
        try {
            unlinkSync(temp);
        }
        catch {
            // Best-effort temp cleanup.
        }
        throw error;
    }
    try {
        chmodSync(path, 0o600);
    }
    catch {
        // Windows has no POSIX mode bits.
    }
}
function postJoinJson(url, body, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const payload = Buffer.from(JSON.stringify(body), 'utf8');
        if (payload.length > MAX_BODY_BYTES) {
            reject(new JoinError('payload-too-large', 'join request is too large'));
            return;
        }
        const target = new URL(url);
        const hostname = target.hostname.replace(/^\[|\]$/g, '');
        const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)({
            host: hostname,
            port: target.port === '' ? 80 : Number(target.port),
            path: target.pathname,
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': payload.length,
                connection: 'close',
            },
            timeout: timeoutMs,
        }, (response) => {
            const chunks = [];
            let size = 0;
            response.on('data', (chunk) => {
                const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                size += buffer.length;
                if (size > MAX_BODY_BYTES) {
                    request.destroy();
                    reject(new JoinError('response-too-large', 'join response is too large'));
                    return;
                }
                chunks.push(buffer);
            });
            response.on('end', () => {
                let parsed;
                try {
                    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                }
                catch {
                    reject(new JoinError('invalid-response', 'join response is not valid JSON'));
                    return;
                }
                if (!isRecord(parsed)) {
                    reject(new JoinError('invalid-response', 'join response is invalid'));
                    return;
                }
                if (parsed.ok === true) {
                    resolve(parsed);
                    return;
                }
                const error = isRecord(parsed.error) ? parsed.error : {};
                reject(new JoinError(typeof error.code === 'string' ? error.code : 'join-failed', typeof error.message === 'string' ? error.message : 'join request failed'));
            });
            response.on('error', () => {
                reject(new JoinError('transport', 'join response failed'));
            });
        });
        request.on('timeout', () => {
            request.destroy();
            reject(new JoinError('timeout', 'join request timed out'));
        });
        request.on('error', () => {
            reject(new JoinError('transport', 'join request could not be sent'));
        });
        request.end(payload);
    });
}
async function freeMeshPort() {
    return await new Promise((resolve, reject) => {
        const server = createNetServer();
        server.once('error', reject);
        server.listen(0, '0.0.0.0', () => {
            const address = server.address();
            const port = typeof address === 'object' && address !== null ? address.port : 0;
            server.close(() => resolve(port));
        });
    });
}
export class RemoteJoinCoordinator {
    cluster;
    stateDir;
    discoveryConfig;
    now;
    timeoutMs;
    onAdmittedPeer;
    server;
    serverBoundPort = 0;
    scan;
    joinTargets = new Map();
    localJoin;
    admissions = new Map();
    sessions = new Map();
    sessionByJoiner = new Map();
    constructor(options) {
        this.cluster = options.cluster;
        this.stateDir = options.stateDir;
        this.discoveryConfig = options.discovery;
        this.now = options.now ?? Date.now;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
        this.onAdmittedPeer = options.onAdmittedPeer;
        this.loadAdmissions();
        this.loadLocalJoin();
    }
    get localJoinPath() {
        return joinPath(this.stateDir, 'join-session.json');
    }
    get admissionsPath() {
        return joinPath(this.stateDir, 'join-admissions.json');
    }
    loadAdmissions() {
        if (!existsSync(this.admissionsPath))
            return;
        try {
            const parsed = JSON.parse(readFileSync(this.admissionsPath, 'utf8'));
            if (!isRecord(parsed) || parsed.schema !== 1 || !Array.isArray(parsed.records))
                return;
            for (const raw of parsed.records) {
                if (!isRecord(raw))
                    continue;
                if (typeof raw.invitationId !== 'string' ||
                    !validId(raw.joinerNodeId) ||
                    typeof raw.joinerPublicKey !== 'string' ||
                    typeof raw.joinerLabel !== 'string' ||
                    !isRecord(raw.endpoint) ||
                    typeof raw.endpoint.host !== 'string' ||
                    !validPort(raw.endpoint.port) ||
                    typeof raw.sessionKey !== 'string' ||
                    (raw.state !== 'approving' &&
                        raw.state !== 'pairing-committed' &&
                        raw.state !== 'unresolved' &&
                        raw.state !== 'approved') ||
                    typeof raw.approvedAt !== 'number' ||
                    typeof raw.invitationExpiresAt !== 'number') {
                    continue;
                }
                const record = {
                    invitationId: raw.invitationId,
                    joinerNodeId: raw.joinerNodeId,
                    joinerPublicKey: raw.joinerPublicKey,
                    joinerLabel: raw.joinerLabel,
                    endpoint: { host: raw.endpoint.host, port: raw.endpoint.port },
                    sessionKey: raw.sessionKey,
                    ...(typeof raw.proofId === 'string' ? { proofId: raw.proofId } : {}),
                    state: raw.state,
                    approvedAt: raw.approvedAt,
                    invitationExpiresAt: raw.invitationExpiresAt,
                    ...(typeof raw.acknowledgedAt === 'number' ? { acknowledgedAt: raw.acknowledgedAt } : {}),
                    ...(isRecord(raw.credential)
                        ? { credential: raw.credential }
                        : {}),
                    ...(isRecord(raw.payload)
                        ? { payload: raw.payload }
                        : {}),
                };
                this.admissions.set(record.invitationId, record);
            }
        }
        catch {
            // A corrupt admission file must not break cluster startup.
        }
    }
    persistAdmissions() {
        if (this.admissions.size === 0) {
            try {
                if (existsSync(this.admissionsPath))
                    unlinkSync(this.admissionsPath);
            }
            catch {
                // Best-effort cleanup.
            }
            return;
        }
        writePrivateJson(this.admissionsPath, {
            schema: 1,
            records: [...this.admissions.values()],
        });
    }
    loadLocalJoin() {
        if (!existsSync(this.localJoinPath))
            return;
        try {
            const parsed = JSON.parse(readFileSync(this.localJoinPath, 'utf8'));
            if (!isRecord(parsed) || parsed.schema !== 1)
                return;
            const target = parsed.target;
            const invitation = parsed.invitation;
            const joinRequest = parsed.joinRequest;
            if (!isRecord(target) ||
                !validId(target.nodeId) ||
                typeof target.label !== 'string' ||
                typeof target.host !== 'string' ||
                !validPort(target.port) ||
                !validPort(target.joinPort) ||
                typeof target.publicKey !== 'string' ||
                typeof target.seenAt !== 'number' ||
                !isRecord(invitation) ||
                typeof invitation.id !== 'string' ||
                !validId(invitation.inviterNodeId) ||
                typeof invitation.inviterPublicKey !== 'string' ||
                typeof invitation.createdAt !== 'number' ||
                typeof invitation.expiresAt !== 'number' ||
                typeof parsed.sessionKey !== 'string' ||
                !isRecord(joinRequest) ||
                typeof joinRequest.invitationId !== 'string' ||
                typeof joinRequest.joinerNodeId !== 'string' ||
                typeof joinRequest.joinerPublicKey !== 'string' ||
                typeof joinRequest.proof !== 'string' ||
                !validPort(parsed.meshPort) ||
                typeof parsed.code !== 'string' ||
                typeof parsed.invitationId !== 'string' ||
                typeof parsed.expiresAt !== 'number' ||
                typeof parsed.createdAt !== 'number' ||
                (parsed.stage !== 'requested' &&
                    parsed.stage !== 'awaiting-approval' &&
                    parsed.stage !== 'confirmed' &&
                    parsed.stage !== 'syncing' &&
                    parsed.stage !== 'error')) {
                return;
            }
            const sessionKeyBytes = Buffer.from(parsed.sessionKey, 'base64');
            if (sessionKeyBytes.length !== 32)
                return;
            this.localJoin = {
                schema: 1,
                target: {
                    nodeId: target.nodeId,
                    label: target.label,
                    host: target.host,
                    port: target.port,
                    joinPort: target.joinPort,
                    publicKey: target.publicKey,
                    seenAt: target.seenAt,
                },
                invitation: {
                    id: invitation.id,
                    inviterNodeId: invitation.inviterNodeId,
                    inviterPublicKey: invitation.inviterPublicKey,
                    createdAt: invitation.createdAt,
                    expiresAt: invitation.expiresAt,
                },
                sessionKey: parsed.sessionKey,
                sessionKeyBytes,
                joinRequest: {
                    invitationId: joinRequest.invitationId,
                    inviterNodeId: String(joinRequest.inviterNodeId ?? ''),
                    inviterPublicKey: String(joinRequest.inviterPublicKey ?? ''),
                    expiresAt: Number(joinRequest.expiresAt ?? 0),
                    joinerNodeId: joinRequest.joinerNodeId,
                    joinerPublicKey: joinRequest.joinerPublicKey,
                    requestedAt: Number(joinRequest.requestedAt ?? 0),
                    proof: joinRequest.proof,
                },
                code: parsed.code,
                meshPort: parsed.meshPort,
                stage: parsed.stage,
                invitationId: parsed.invitationId,
                expiresAt: parsed.expiresAt,
                createdAt: parsed.createdAt,
            };
        }
        catch {
            // Ignore corrupt local join state.
        }
    }
    persistLocalJoin() {
        const current = this.localJoin;
        if (current === undefined ||
            current.stage === 'joined' ||
            current.stage === 'denied' ||
            current.stage === 'expired' ||
            current.stage === 'idle') {
            try {
                if (existsSync(this.localJoinPath))
                    unlinkSync(this.localJoinPath);
            }
            catch {
                // Best-effort cleanup.
            }
            return;
        }
        const stage = current.stage === 'error'
            ? 'error'
            : current.stage === 'syncing'
                ? 'syncing'
                : current.stage === 'awaiting-approval'
                    ? 'awaiting-approval'
                    : current.stage === 'confirmed'
                        ? 'confirmed'
                        : 'requested';
        writePrivateJson(this.localJoinPath, {
            schema: 1,
            target: current.target,
            invitation: current.invitation,
            sessionKey: current.sessionKey,
            joinRequest: current.joinRequest,
            meshPort: current.meshPort,
            code: current.code,
            stage,
            invitationId: current.invitationId,
            expiresAt: current.expiresAt,
            createdAt: current.createdAt,
        });
    }
    localView() {
        const local = this.localJoin;
        if (local === undefined) {
            return {
                active: false,
                stage: this.scan === undefined ? 'idle' : 'scanning',
                scanning: this.scan !== undefined,
            };
        }
        return {
            active: local.stage !== 'joined' &&
                local.stage !== 'denied' &&
                local.stage !== 'expired' &&
                local.stage !== 'idle',
            stage: local.stage,
            scanning: this.scan !== undefined,
            target: local.target,
            invitationId: local.invitationId,
            code: local.code,
            expiresAt: local.expiresAt,
            ...(local.error === undefined ? {} : { error: local.error }),
        };
    }
    joinStatus() {
        return this.localView();
    }
    admissionViews() {
        return [...this.admissions.values()].map((record) => ({
            invitationId: record.invitationId,
            joinerNodeId: record.joinerNodeId,
            joinerLabel: record.joinerLabel,
            state: record.state,
            endpoint: { ...record.endpoint },
        }));
    }
    joinTargetsView() {
        const at = this.now();
        const result = [];
        for (const [nodeId, target] of this.joinTargets) {
            if (at - target.seenAt > TARGET_STALE_MS) {
                this.joinTargets.delete(nodeId);
                continue;
            }
            result.push({ ...target });
        }
        return result.sort((left, right) => left.label.localeCompare(right.label));
    }
    async startScan(caller = LOCAL_OWNER_UI) {
        this.assertLocalCaller(caller);
        if (this.cluster.status().configured) {
            throw new JoinError('already-configured', 'this PC is already configured');
        }
        if (this.cluster.activationState === 'disabled') {
            throw new JoinError('admin-unavailable', 'cluster admin is unavailable while the plugin is disabled');
        }
        if (this.scan?.isListening === true)
            return this.localView();
        if (this.scan !== undefined) {
            await this.scan.stop().catch(() => undefined);
            this.scan = undefined;
        }
        const nodeId = this.cluster.status().nodeId ?? 'join-scan';
        const discovery = createHostJoinScanDiscovery(this.discoveryConfig, nodeId, (target) => {
            if (!validId(target.nodeId) || target.nodeId === nodeId)
                return;
            if (!validPort(target.port) || !validPort(target.joinPort))
                return;
            if (typeof target.publicKey !== 'string' || target.publicKey.length === 0)
                return;
            this.joinTargets.set(target.nodeId, {
                nodeId: target.nodeId,
                label: target.label,
                host: normalizeHost(target.host),
                port: target.port,
                joinPort: target.joinPort,
                publicKey: target.publicKey,
                seenAt: this.now(),
            });
        });
        this.scan = discovery;
        try {
            await discovery.start();
        }
        catch {
            this.scan = undefined;
            throw new JoinError('discovery-unavailable', 'LAN discovery could not start');
        }
        return this.localView();
    }
    async stopScan() {
        const scan = this.scan;
        this.scan = undefined;
        if (scan !== undefined)
            await scan.stop().catch(() => undefined);
        return this.localView();
    }
    async requestJoin(targetNodeId) {
        if (typeof targetNodeId !== 'string' || targetNodeId === '') {
            throw new JoinError('invalid-request', 'a discovered PC is required');
        }
        const target = this.joinTargets.get(targetNodeId);
        if (target === undefined) {
            throw new JoinError('target-not-found', 'the discovered PC is no longer available');
        }
        if (this.cluster.status().configured) {
            throw new JoinError('already-configured', 'this PC is already configured');
        }
        const identity = this.cluster.ensureLocalIdentity(LOCAL_OWNER_UI);
        const signing = this.cluster.nodeSigningInfo();
        if (signing.nodeId === target.nodeId) {
            throw new JoinError('invalid-request', 'cannot join this PC itself');
        }
        const ephemeral = generateKeyPairSync('x25519');
        const ephemeralPublicKey = Buffer.from(ephemeral.publicKey.export({ format: 'der', type: 'spki' })).toString('base64');
        const meshPort = await freeMeshPort();
        const nonce = randomBytes(16).toString('base64url');
        const now = this.now();
        const requestedAt = now;
        const expiresAt = now + REQUEST_FRESHNESS_MS;
        const prepare = {
            type: 'prepare',
            protocol: PROTOCOL,
            targetNodeId: target.nodeId,
            targetPublicKey: target.publicKey,
            joinerNodeId: identity.nodeId,
            joinerPublicKey: identity.publicKey,
            joinerLabel: signing.label,
            joinerEphemeralPublicKey: ephemeralPublicKey,
            meshPort,
            nonce,
            requestedAt,
            expiresAt,
        };
        const signature = this.cluster.signNodeMessage(prepareSigningText(prepare));
        const prepared = await postJoinJson(`http://${formatHttpHost(target.host)}:${target.joinPort}${JOIN_PATH}`, { ...prepare, signature }, this.timeoutMs);
        if (prepared.type !== 'prepared' ||
            !isRecord(prepared.invitation) ||
            typeof prepared.serverEphemeralPublicKey !== 'string' ||
            typeof prepared.serverNonce !== 'string' ||
            typeof prepared.preparedAt !== 'number' ||
            typeof prepared.signature !== 'string') {
            throw new JoinError('invalid-response', 'trusted PC returned an invalid join offer');
        }
        const rawInvitation = prepared.invitation;
        if (typeof rawInvitation.id !== 'string' ||
            rawInvitation.id === '' ||
            rawInvitation.id.length > 128 ||
            rawInvitation.inviterNodeId !== target.nodeId ||
            rawInvitation.inviterPublicKey !== target.publicKey ||
            typeof rawInvitation.createdAt !== 'number' ||
            typeof rawInvitation.expiresAt !== 'number') {
            throw new JoinError('invalid-response', 'join offer does not match the discovered PC');
        }
        const invitation = {
            id: rawInvitation.id,
            inviterNodeId: rawInvitation.inviterNodeId,
            inviterPublicKey: rawInvitation.inviterPublicKey,
            createdAt: rawInvitation.createdAt,
            expiresAt: rawInvitation.expiresAt,
        };
        if (!verifySignedText(target.publicKey, preparedSigningText({
            protocol: PROTOCOL,
            invitation,
            serverEphemeralPublicKey: prepared.serverEphemeralPublicKey,
            serverNonce: prepared.serverNonce,
            joinerNodeId: identity.nodeId,
            joinerPublicKey: identity.publicKey,
            joinerEphemeralPublicKey: ephemeralPublicKey,
            meshPort,
            preparedAt: prepared.preparedAt,
        }), prepared.signature)) {
            throw new JoinError('invalid-response', 'join offer signature is invalid');
        }
        if (invitation.expiresAt <= now) {
            throw new JoinError('invitation-expired', 'join offer has expired');
        }
        const serverEphemeral = parseX25519PublicKey(prepared.serverEphemeralPublicKey);
        const shared = diffieHellman({
            privateKey: ephemeral.privateKey,
            publicKey: serverEphemeral,
        });
        const transcript = sessionTranscript({
            targetNodeId: target.nodeId,
            targetPublicKey: target.publicKey,
            joinerNodeId: identity.nodeId,
            joinerPublicKey: identity.publicKey,
            joinerEphemeralPublicKey: ephemeralPublicKey,
            serverEphemeralPublicKey: prepared.serverEphemeralPublicKey,
            meshPort,
            joinerNonce: nonce,
            serverNonce: prepared.serverNonce,
            invitation,
        });
        const sessionKeyBytes = deriveSessionKey(shared, transcript);
        let joinRequest;
        try {
            joinRequest = this.cluster.beginJoin(LOCAL_OWNER_UI, invitation);
        }
        catch (error) {
            throw new JoinError('join-failed', safeError(error).message);
        }
        const requested = await postJoinJson(`http://${formatHttpHost(target.host)}:${target.joinPort}${JOIN_PATH}`, { type: 'request', protocol: PROTOCOL, invitationId: invitation.id, request: joinRequest }, this.timeoutMs);
        if (requested.type !== 'requested') {
            throw new JoinError('invalid-response', 'trusted PC did not accept the join request');
        }
        const code = this.cluster.pendingJoinCode(invitation.id);
        const join = {
            schema: 1,
            target: { ...target, seenAt: this.now() },
            invitation,
            sessionKey: sessionKeyBytes.toString('base64'),
            sessionKeyBytes,
            joinRequest,
            meshPort,
            code,
            stage: 'requested',
            invitationId: invitation.id,
            expiresAt: invitation.expiresAt,
            createdAt: now,
        };
        this.localJoin = join;
        this.persistLocalJoin();
        await this.stopScan();
        return this.localView();
    }
    async confirmJoin(enteredCode) {
        const local = this.localJoin;
        if (local === undefined || local.stage === 'joined') {
            throw new JoinError('no-join-session', 'no join request is active');
        }
        if (local.stage === 'denied' || local.stage === 'expired')
            return this.localView();
        if (this.now() >= local.expiresAt) {
            local.stage = 'expired';
            local.error = { code: 'invitation-expired', message: 'join request has expired' };
            this.persistLocalJoin();
            return this.localView();
        }
        if (!this.cluster.hasPendingJoin(local.invitationId)) {
            try {
                this.cluster.restorePendingJoin(local.invitation, local.joinRequest);
            }
            catch {
                // Fall through to confirmJoin which will surface the named error.
            }
        }
        let confirmation;
        try {
            confirmation = this.cluster.confirmJoin(LOCAL_OWNER_UI, local.invitationId, enteredCode === undefined ? local.code : enteredCode);
        }
        catch (error) {
            throw new JoinError(safeError(error).code, safeError(error).message);
        }
        let response;
        try {
            response = await postJoinJson(`http://${formatHttpHost(local.target.host)}:${local.target.joinPort}${JOIN_PATH}`, {
                type: 'confirm',
                protocol: PROTOCOL,
                invitationId: local.invitationId,
                confirmation,
            }, this.timeoutMs);
        }
        catch (error) {
            const failure = safeError(error);
            if (failure.code === 'pairing-denied' || failure.code === 'node-revoked') {
                local.stage = 'denied';
                local.error = failure;
                this.persistLocalJoin();
                return this.localView();
            }
            if (failure.code === 'invitation-expired') {
                local.stage = 'expired';
                local.error = failure;
                this.persistLocalJoin();
                return this.localView();
            }
            throw error;
        }
        if (response.type !== 'confirmed') {
            throw new JoinError('invalid-response', 'trusted PC did not confirm the join');
        }
        local.stage = 'awaiting-approval';
        local.error = undefined;
        this.persistLocalJoin();
        return this.localView();
    }
    async pollJoin() {
        const local = this.localJoin;
        if (local === undefined)
            return this.localView();
        if (local.stage === 'joined' || local.stage === 'denied' || local.stage === 'expired') {
            return this.localView();
        }
        if (local.stage === 'syncing') {
            if (this.isClusterSynced()) {
                local.stage = 'joined';
                this.persistLocalJoin();
                await this.acknowledge(local);
            }
            return this.localView();
        }
        if (local.stage === 'requested')
            return this.localView();
        const info = this.cluster.nodeSigningInfo();
        const timestamp = this.now();
        const nonce = randomBytes(12).toString('base64url');
        const signature = this.cluster.signNodeMessage(completeSigningText({
            invitationId: local.invitationId,
            joinerNodeId: info.nodeId,
            joinerPublicKey: info.publicKey,
            timestamp,
            nonce,
        }));
        let response;
        try {
            response = await postJoinJson(`http://${formatHttpHost(local.target.host)}:${local.target.joinPort}${JOIN_PATH}`, {
                type: 'complete',
                protocol: PROTOCOL,
                invitationId: local.invitationId,
                joinerNodeId: info.nodeId,
                joinerPublicKey: info.publicKey,
                timestamp,
                nonce,
                signature,
            }, this.timeoutMs);
        }
        catch (error) {
            const failure = safeError(error);
            if (failure.code === 'pairing-denied' ||
                failure.code === 'node-revoked' ||
                failure.code === 'invitation-expired' ||
                failure.code === 'unknown-pairing') {
                local.stage =
                    failure.code === 'pairing-denied' || failure.code === 'node-revoked'
                        ? 'denied'
                        : 'expired';
                local.error =
                    failure.code === 'unknown-pairing'
                        ? {
                            code: 'unknown-pairing',
                            message: 'the join request is no longer available; start a new request',
                        }
                        : failure;
                this.persistLocalJoin();
                return this.localView();
            }
            throw error;
        }
        if (response.type === 'pending') {
            local.stage = 'awaiting-approval';
            this.persistLocalJoin();
            return this.localView();
        }
        if (response.type !== 'provisioned' || !isRecord(response.sealed)) {
            throw new JoinError('invalid-response', 'trusted PC returned an invalid provisioning response');
        }
        const payload = openPayload(local.sessionKeyBytes, response.sealed, sessionAad(local.invitationId, info.nodeId));
        if (payload.schema !== 1 ||
            payload.invitationId !== local.invitationId ||
            payload.credential?.nodeId !== info.nodeId ||
            payload.credential?.publicKey !== info.publicKey ||
            !verifyNodeCredential(payload.credential, local.invitation.inviterPublicKey)) {
            throw new JoinError('invalid-response', 'join provisioning does not match this PC');
        }
        const peerIds = new Set(payload.peers.map((peer) => peer.id));
        const peers = payload.peers
            .filter((peer) => peer.id !== info.nodeId)
            .map((peer) => ({ ...peer }));
        if (!peerIds.has(local.target.nodeId)) {
            peers.push({
                id: local.target.nodeId,
                host: local.target.host,
                port: local.target.port,
            });
        }
        const endpoints = {
            ...payload.endpoints,
        };
        if (!this.cluster.hasPendingJoin(local.invitationId)) {
            this.cluster.restorePendingJoin(local.invitation, local.joinRequest);
        }
        try {
            await this.cluster.adoptManagedJoin(LOCAL_OWNER_UI, {
                clusterId: payload.clusterId,
                role: payload.role,
                invitationId: local.invitationId,
                credential: payload.credential,
                psk: payload.psk,
                meshPort: local.meshPort,
                peers,
                voters: payload.voters,
                workers: payload.workers,
                endpoints,
            });
        }
        catch (error) {
            const failure = safeError(error);
            local.stage = 'error';
            local.error = failure;
            this.persistLocalJoin();
            return this.localView();
        }
        local.stage = 'syncing';
        local.error = undefined;
        this.persistLocalJoin();
        if (this.isClusterSynced()) {
            local.stage = 'joined';
            this.persistLocalJoin();
            await this.acknowledge(local);
        }
        return this.localView();
    }
    async acknowledge(local) {
        try {
            const info = this.cluster.nodeSigningInfo();
            const timestamp = this.now();
            const nonce = randomBytes(12).toString('base64url');
            await postJoinJson(`http://${formatHttpHost(local.target.host)}:${local.target.joinPort}${JOIN_PATH}`, {
                type: 'complete',
                protocol: PROTOCOL,
                invitationId: local.invitationId,
                joinerNodeId: info.nodeId,
                joinerPublicKey: info.publicKey,
                timestamp,
                nonce,
                signature: this.cluster.signNodeMessage(completeSigningText({
                    invitationId: local.invitationId,
                    joinerNodeId: info.nodeId,
                    joinerPublicKey: info.publicKey,
                    timestamp,
                    nonce,
                })),
                acknowledge: true,
            }, this.timeoutMs);
        }
        catch {
            // Acknowledgement is best-effort; a retry of approval remains idempotent.
        }
    }
    cancelJoin() {
        this.localJoin = undefined;
        try {
            if (existsSync(this.localJoinPath))
                unlinkSync(this.localJoinPath);
        }
        catch {
            // Best-effort cleanup.
        }
        void this.stopScan();
        return this.localView();
    }
    isClusterSynced() {
        const status = this.cluster.status();
        if (!status.configured || status.nodeId === undefined)
            return false;
        if (!status.ownerConfigured)
            return false;
        const self = status.nodeId;
        if (!status.voters.includes(self) && !status.workers.includes(self))
            return false;
        return status.leaderId !== null && status.leaderId.length > 0;
    }
    async reconcileAdmissions() {
        let changed = false;
        for (const [invitationId, record] of [...this.admissions]) {
            if (this.cluster.isNodeRevoked(record.joinerNodeId)) {
                this.admissions.delete(invitationId);
                this.cluster.discardJoinTrust(record.joinerNodeId, record.joinerPublicKey);
                changed = true;
                continue;
            }
            if (record.state === 'approved')
                continue;
            if (this.cluster.hasCommittedMembership(record.joinerNodeId) &&
                record.credential !== undefined) {
                const snapshot = this.cluster.managedProvisioningSnapshot();
                if (snapshot !== undefined) {
                    const payload = {
                        schema: 1,
                        clusterId: snapshot.clusterId,
                        role: 'worker',
                        invitationId,
                        credential: record.credential,
                        psk: snapshot.psk,
                        peers: snapshot.peers.filter((peer) => peer.id !== record.joinerNodeId),
                        voters: snapshot.voters,
                        workers: snapshot.workers,
                        endpoints: snapshot.endpoints,
                    };
                    this.admissions.set(invitationId, { ...record, state: 'approved', payload });
                    changed = true;
                    continue;
                }
            }
            if (record.proofId === undefined) {
                this.cluster.discardJoinTrust(record.joinerNodeId, record.joinerPublicKey);
                this.admissions.delete(invitationId);
                changed = true;
                continue;
            }
            const operation = this.cluster.membershipOperationState(record.joinerNodeId, record.proofId);
            if (operation === 'absent' || operation === 'committed') {
                this.cluster.discardJoinTrust(record.joinerNodeId, record.joinerPublicKey);
                this.admissions.delete(invitationId);
                changed = true;
            }
            else if (record.state !== 'unresolved') {
                this.admissions.set(invitationId, { ...record, state: 'unresolved' });
                changed = true;
            }
        }
        if (changed)
            this.persistAdmissions();
    }
    approvalTarget(invitationId) {
        const session = this.sessions.get(invitationId);
        if (session === undefined)
            return undefined;
        return {
            nodeId: session.joinerNodeId,
            endpoint: { host: session.host, port: session.meshPort },
        };
    }
    async approveJoin(invitationId, code, proof) {
        if (typeof invitationId !== 'string' || invitationId === '') {
            throw new JoinError('invalid-request', 'join invitation is required');
        }
        const existing = this.admissions.get(invitationId);
        if (existing?.state === 'approved') {
            if (this.cluster.isNodeRevoked(existing.joinerNodeId)) {
                this.admissions.delete(invitationId);
                this.cluster.discardJoinTrust(existing.joinerNodeId, existing.joinerPublicKey);
                this.persistAdmissions();
                throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
            }
            return this.serverApprovedView(existing);
        }
        if (existing?.state === 'unresolved') {
            await this.reconcileAdmissions();
            const reconciled = this.admissions.get(invitationId);
            if (reconciled?.state === 'approved')
                return this.serverApprovedView(reconciled);
            if (reconciled === undefined) {
                throw new JoinError('unknown-pairing', 'join admission could not commit; start a new request');
            }
            throw new JoinError('admission-unresolved', 'join admission is awaiting cluster quorum confirmation');
        }
        const session = this.sessions.get(invitationId);
        if (session === undefined) {
            const recorded = this.admissions.get(invitationId);
            if (recorded?.state === 'approved')
                return this.serverApprovedView(recorded);
            throw new JoinError('unknown-pairing', 'pairing session not found');
        }
        if (this.cluster.isNodeRevoked(session.joinerNodeId)) {
            throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
        }
        if (session.state === 'denied')
            throw new JoinError('pairing-denied', 'join request was denied');
        if (session.state === 'expired' || this.now() >= session.expiresAt) {
            session.state = 'expired';
            try {
                this.cluster.denyPairingInvitation(LOCAL_OWNER_UI, invitationId);
            }
            catch {
                // The invitation may already have expired in the trust registry.
            }
            throw new JoinError('invitation-expired', 'join request has expired');
        }
        if (session.state === 'prepared') {
            throw new JoinError('invalid-request', 'the joining PC has not sent its join request yet');
        }
        const snapshot = this.cluster.managedProvisioningSnapshot();
        if (snapshot === undefined) {
            throw new JoinError('not-configured', 'managed cluster networking is not available');
        }
        const endpoint = { host: session.host, port: session.meshPort };
        this.onAdmittedPeer?.({
            id: session.joinerNodeId,
            host: endpoint.host,
            port: endpoint.port,
        });
        const baseRecord = {
            invitationId,
            joinerNodeId: session.joinerNodeId,
            joinerPublicKey: session.joinerPublicKey,
            joinerLabel: session.joinerLabel,
            endpoint,
            sessionKey: session.sessionKey.toString('base64'),
            ...(proof?.proofId === undefined ? {} : { proofId: proof.proofId }),
            state: 'approving',
            approvedAt: this.now(),
            invitationExpiresAt: session.expiresAt,
        };
        this.admissions.set(invitationId, baseRecord);
        this.persistAdmissions();
        try {
            const result = await this.cluster.approveJoinAdmission(LOCAL_OWNER_UI, {
                invitationId,
                code,
                endpoint,
                ...(proof === undefined ? {} : { proof }),
            }, {
                afterPairing: (pairing) => {
                    this.admissions.set(invitationId, {
                        ...baseRecord,
                        state: 'pairing-committed',
                        credential: pairing.credential,
                    });
                    this.persistAdmissions();
                },
            });
            const freshSnapshot = this.cluster.managedProvisioningSnapshot() ?? snapshot;
            const payload = {
                schema: 1,
                clusterId: freshSnapshot.clusterId,
                role: 'worker',
                invitationId,
                credential: result.credential,
                psk: freshSnapshot.psk,
                peers: freshSnapshot.peers.filter((peer) => peer.id !== session.joinerNodeId),
                voters: freshSnapshot.voters,
                workers: freshSnapshot.workers,
                endpoints: freshSnapshot.endpoints,
            };
            const approved = {
                ...baseRecord,
                state: 'approved',
                credential: result.credential,
                payload,
            };
            this.admissions.set(invitationId, approved);
            this.persistAdmissions();
            session.state = 'confirmed';
            return this.serverApprovedView(approved);
        }
        catch (error) {
            if (this.cluster.hasCommittedMembership(session.joinerNodeId)) {
                const recorded = this.admissions.get(invitationId);
                if (recorded?.credential !== undefined) {
                    let recoveredSnapshot;
                    try {
                        recoveredSnapshot = this.cluster.managedProvisioningSnapshot();
                    }
                    catch {
                        recoveredSnapshot = undefined;
                    }
                    if (recoveredSnapshot !== undefined) {
                        const payload = {
                            schema: 1,
                            clusterId: recoveredSnapshot.clusterId,
                            role: 'worker',
                            invitationId,
                            credential: recorded.credential,
                            psk: recoveredSnapshot.psk,
                            peers: recoveredSnapshot.peers.filter((peer) => peer.id !== session.joinerNodeId),
                            voters: recoveredSnapshot.voters,
                            workers: recoveredSnapshot.workers,
                            endpoints: recoveredSnapshot.endpoints,
                        };
                        const approved = {
                            ...recorded,
                            state: 'approved',
                            payload,
                        };
                        this.admissions.set(invitationId, approved);
                        this.persistAdmissions();
                        return this.serverApprovedView(approved);
                    }
                    this.admissions.set(invitationId, { ...recorded, state: 'unresolved' });
                    this.persistAdmissions();
                    throw new JoinError('admission-unresolved', 'join admission is awaiting cluster confirmation');
                }
            }
            const failure = safeError(error);
            if (isUncertainJoinError(failure.code)) {
                const current = this.admissions.get(invitationId) ?? baseRecord;
                this.admissions.set(invitationId, { ...current, state: 'unresolved' });
                this.persistAdmissions();
                throw new JoinError('admission-unresolved', 'join admission is awaiting cluster quorum confirmation');
            }
            this.admissions.delete(invitationId);
            this.persistAdmissions();
            throw error;
        }
    }
    serverApprovedView(record) {
        return {
            active: false,
            stage: 'joined',
            scanning: false,
            invitationId: record.invitationId,
        };
    }
    async denyJoin(invitationId) {
        const session = this.sessions.get(invitationId);
        if (session !== undefined)
            session.state = 'denied';
        try {
            this.cluster.denyPairingInvitation(LOCAL_OWNER_UI, invitationId);
        }
        catch {
            // Denying an unknown or already closed invitation is idempotent.
        }
    }
    async startServer() {
        if (this.server !== undefined)
            return;
        const view = this.cluster.managedNetworkView();
        if (view === undefined)
            return;
        const server = createServer((request, response) => {
            void this.handleHttp(request, response).catch(() => {
                this.sendError(response, 500, 'join-failed', 'join request failed');
            });
        });
        server.requestTimeout = 10_000;
        server.headersTimeout = 10_000;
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
            server.listen(view.joinPort, view.host);
        });
        server.on('error', () => undefined);
        const address = server.address();
        this.serverBoundPort =
            typeof address === 'object' && address !== null ? address.port : view.joinPort;
        this.server = server;
    }
    async stopServer() {
        const server = this.server;
        this.server = undefined;
        this.serverBoundPort = 0;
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
    serverPort() {
        return this.server === undefined ? undefined : this.serverBoundPort;
    }
    async handleHttp(request, response) {
        if (request.method !== 'POST' || request.url !== JOIN_PATH) {
            this.sendError(response, 404, 'not-found', 'join endpoint not found');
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
                if (size > MAX_BODY_BYTES) {
                    tooLarge = true;
                    chunks.length = 0;
                    this.sendError(response, 413, 'payload-too-large', 'join request is too large');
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
        if (tooLarge || response.writableEnded || response.destroyed)
            return;
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        }
        catch {
            this.sendError(response, 400, 'bad-json', 'join request is not valid JSON');
            return;
        }
        if (!isRecord(body) || body.protocol !== PROTOCOL) {
            this.sendError(response, 400, 'bad-request', 'join request is invalid');
            return;
        }
        try {
            if (!this.cluster.status().configured) {
                throw new JoinError('not-configured', 'join target is not configured');
            }
            const result = await this.dispatch(body, normalizeHost(request.socket.remoteAddress));
            this.sendJson(response, 200, { ok: true, ...result });
        }
        catch (error) {
            const failure = safeError(error);
            this.sendError(response, failure.code === 'not-configured' ? 404 : 400, failure.code, failure.message);
        }
    }
    async dispatch(body, remoteHost) {
        switch (body.type) {
            case 'prepare':
                return await this.handlePrepare(body, remoteHost);
            case 'request':
                return await this.handleRequest(body);
            case 'confirm':
                return await this.handleConfirm(body);
            case 'complete':
                return await this.handleComplete(body);
            default:
                throw new JoinError('invalid-request', 'unknown join request type');
        }
    }
    pruneSessions() {
        if (this.sessions.size < MAX_SESSIONS)
            return;
        const at = this.now();
        for (const [invitationId, session] of this.sessions) {
            if (session.expiresAt <= at || session.state === 'expired' || session.state === 'denied') {
                this.sessions.delete(invitationId);
                if (this.sessionByJoiner.get(session.joinerNodeId) === invitationId) {
                    this.sessionByJoiner.delete(session.joinerNodeId);
                }
            }
            if (this.sessions.size < MAX_SESSIONS)
                break;
        }
        if (this.sessions.size >= MAX_SESSIONS) {
            const oldest = this.sessions.keys().next().value;
            if (oldest !== undefined) {
                const session = this.sessions.get(oldest);
                this.sessions.delete(oldest);
                if (session !== undefined && this.sessionByJoiner.get(session.joinerNodeId) === oldest) {
                    this.sessionByJoiner.delete(session.joinerNodeId);
                }
            }
        }
    }
    async handlePrepare(body, remoteHost) {
        const info = this.cluster.nodeSigningInfo();
        if (body.targetNodeId !== info.nodeId ||
            body.targetPublicKey !== info.publicKey ||
            !validId(body.joinerNodeId) ||
            body.joinerNodeId === info.nodeId ||
            typeof body.joinerPublicKey !== 'string' ||
            typeof body.joinerEphemeralPublicKey !== 'string' ||
            typeof body.joinerLabel !== 'string' ||
            !validPort(body.meshPort) ||
            typeof body.nonce !== 'string' ||
            body.nonce.length < 8 ||
            body.nonce.length > 128 ||
            typeof body.requestedAt !== 'number' ||
            typeof body.expiresAt !== 'number' ||
            typeof body.signature !== 'string') {
            throw new JoinError('invalid-request', 'join prepare request is invalid');
        }
        const joinerNodeId = body.joinerNodeId;
        const joinerPublicKey = body.joinerPublicKey;
        const joinerEphemeralPublicKey = body.joinerEphemeralPublicKey;
        if (body.joinerLabel.length > 200) {
            throw new JoinError('invalid-request', 'join prepare request is invalid');
        }
        const joinerLabelRaw = body.joinerLabel;
        const joinerLabel = joinerLabelRaw.trim().slice(0, 80) || joinerNodeId;
        const meshPort = body.meshPort;
        const nonce = body.nonce;
        const requestedAt = body.requestedAt;
        const expiresAt = body.expiresAt;
        const text = prepareSigningText({
            protocol: PROTOCOL,
            targetNodeId: info.nodeId,
            targetPublicKey: info.publicKey,
            joinerNodeId,
            joinerPublicKey,
            joinerLabel: joinerLabelRaw,
            joinerEphemeralPublicKey,
            meshPort,
            nonce,
            requestedAt,
            expiresAt,
        });
        if (!verifySignedText(joinerPublicKey, text, body.signature)) {
            throw new JoinError('invalid-signature', 'join prepare signature is invalid');
        }
        parseNodePublicKey(joinerPublicKey);
        parseX25519PublicKey(joinerEphemeralPublicKey);
        const now = this.now();
        if (!Number.isFinite(requestedAt) ||
            !Number.isFinite(expiresAt) ||
            Math.abs(now - requestedAt) > REQUEST_FRESHNESS_MS ||
            expiresAt <= now ||
            expiresAt - requestedAt > 10 * 60_000) {
            throw new JoinError('invitation-expired', 'join prepare request has expired');
        }
        await this.reconcileAdmissions();
        if (this.cluster.isNodeRevoked(joinerNodeId)) {
            throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
        }
        for (const record of this.admissions.values()) {
            if (record.joinerNodeId === joinerNodeId && record.state !== 'approved') {
                throw new JoinError('admission-unresolved', 'join admission is awaiting cluster quorum confirmation');
            }
        }
        if (this.cluster.isNodeTrusted(joinerNodeId)) {
            throw new JoinError('already-trusted', 'this PC is already part of the cluster');
        }
        const existingId = this.sessionByJoiner.get(joinerNodeId);
        if (existingId !== undefined) {
            const existing = this.sessions.get(existingId);
            if (existing !== undefined) {
                if (existing.state === 'denied' ||
                    existing.state === 'expired' ||
                    existing.expiresAt <= now) {
                    this.sessions.delete(existingId);
                    this.sessionByJoiner.delete(joinerNodeId);
                }
                else if (existing.joinerPublicKey === joinerPublicKey &&
                    existing.joinerEphemeralPublicKey === joinerEphemeralPublicKey &&
                    existing.meshPort === meshPort &&
                    existing.nonce === nonce) {
                    return existing.preparedResponse;
                }
                else {
                    try {
                        this.cluster.denyPairingInvitation(LOCAL_OWNER_UI, existing.invitation.id);
                    }
                    catch {
                        // Superseding an older pending request is best-effort.
                    }
                    existing.state = 'denied';
                    this.sessions.delete(existingId);
                    this.sessionByJoiner.delete(joinerNodeId);
                }
            }
        }
        this.pruneSessions();
        const invitation = this.cluster.createPairingInvitation(LOCAL_OWNER_UI, {});
        if (invitation.expiresAt <= now) {
            throw new JoinError('invitation-expired', 'pairing invitation could not be created');
        }
        const serverEphemeral = generateKeyPairSync('x25519');
        const serverEphemeralPublicKey = Buffer.from(serverEphemeral.publicKey.export({ format: 'der', type: 'spki' })).toString('base64');
        const serverNonce = randomBytes(16).toString('base64url');
        const shared = diffieHellman({
            privateKey: serverEphemeral.privateKey,
            publicKey: parseX25519PublicKey(joinerEphemeralPublicKey),
        });
        const transcript = sessionTranscript({
            targetNodeId: info.nodeId,
            targetPublicKey: info.publicKey,
            joinerNodeId,
            joinerPublicKey,
            joinerEphemeralPublicKey,
            serverEphemeralPublicKey,
            meshPort,
            joinerNonce: nonce,
            serverNonce,
            invitation,
        });
        const sessionKey = deriveSessionKey(shared, transcript);
        const preparedAt = now;
        const preparedText = preparedSigningText({
            protocol: PROTOCOL,
            invitation,
            serverEphemeralPublicKey,
            serverNonce,
            joinerNodeId,
            joinerPublicKey,
            joinerEphemeralPublicKey,
            meshPort,
            preparedAt,
        });
        const response = {
            type: 'prepared',
            invitation,
            serverEphemeralPublicKey,
            serverNonce,
            preparedAt,
            signature: this.cluster.signNodeMessage(preparedText),
        };
        const session = {
            invitation,
            joinerNodeId,
            joinerPublicKey,
            joinerLabel,
            joinerEphemeralPublicKey,
            meshPort,
            nonce,
            host: remoteHost,
            sessionKey,
            state: 'prepared',
            preparedResponse: response,
            createdAt: now,
            expiresAt: invitation.expiresAt,
        };
        this.sessions.set(invitation.id, session);
        this.sessionByJoiner.set(joinerNodeId, invitation.id);
        return response;
    }
    async handleRequest(body) {
        if (typeof body.invitationId !== 'string' ||
            !isRecord(body.request) ||
            body.request.invitationId !== body.invitationId) {
            throw new JoinError('invalid-request', 'join request is invalid');
        }
        if (this.admissions.get(body.invitationId)?.state === 'approved') {
            return { type: 'requested', state: 'awaiting-approval' };
        }
        const session = this.sessions.get(body.invitationId);
        if (session === undefined)
            throw new JoinError('unknown-pairing', 'pairing session not found');
        if (this.cluster.isNodeRevoked(session.joinerNodeId)) {
            throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
        }
        if (session.state === 'denied')
            throw new JoinError('pairing-denied', 'join request was denied');
        if (session.state === 'expired' || this.now() >= session.expiresAt) {
            session.state = 'expired';
            throw new JoinError('invitation-expired', 'pairing invitation has expired');
        }
        try {
            const pending = this.cluster.registerJoinRequest(body.request);
            if (pending.invitationId !== session.invitation.id) {
                throw new JoinError('confirmation-mismatch', 'join request does not match the session');
            }
        }
        catch (error) {
            throw new JoinError(safeError(error).code, safeError(error).message);
        }
        session.state = 'pending';
        return { type: 'requested', state: 'pending' };
    }
    async handleConfirm(body) {
        if (typeof body.invitationId !== 'string' || !isRecord(body.confirmation)) {
            throw new JoinError('invalid-request', 'join confirmation is invalid');
        }
        const invitationId = body.invitationId;
        const admission = this.admissions.get(invitationId);
        if (admission?.state === 'approved') {
            return { type: 'confirmed', state: 'approved' };
        }
        const session = this.sessions.get(invitationId);
        if (session === undefined)
            throw new JoinError('unknown-pairing', 'pairing session not found');
        if (this.cluster.isNodeRevoked(session.joinerNodeId)) {
            throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
        }
        if (session.state === 'denied')
            throw new JoinError('pairing-denied', 'join request was denied');
        if (session.state === 'expired' || this.now() >= session.expiresAt) {
            session.state = 'expired';
            throw new JoinError('invitation-expired', 'pairing invitation has expired');
        }
        if (body.confirmation.invitationId !== invitationId ||
            body.confirmation.joinerNodeId !== session.joinerNodeId ||
            body.confirmation.joinerPublicKey !== session.joinerPublicKey) {
            throw new JoinError('confirmation-mismatch', 'join confirmation does not match the session');
        }
        try {
            this.cluster.acceptJoinerConfirmation(invitationId, body.confirmation);
        }
        catch (error) {
            throw new JoinError(safeError(error).code, safeError(error).message);
        }
        session.state = 'confirmed';
        return { type: 'confirmed', state: 'awaiting-approval' };
    }
    async handleComplete(body) {
        if (typeof body.invitationId !== 'string' ||
            !validId(body.joinerNodeId) ||
            typeof body.joinerPublicKey !== 'string' ||
            typeof body.timestamp !== 'number' ||
            typeof body.nonce !== 'string' ||
            typeof body.signature !== 'string') {
            throw new JoinError('invalid-request', 'join completion request is invalid');
        }
        const invitationId = body.invitationId;
        const joinerNodeId = body.joinerNodeId;
        const joinerPublicKey = body.joinerPublicKey;
        if (!verifySignedText(joinerPublicKey, completeSigningText({
            invitationId,
            joinerNodeId,
            joinerPublicKey,
            timestamp: body.timestamp,
            nonce: body.nonce,
        }), body.signature)) {
            throw new JoinError('invalid-signature', 'join completion signature is invalid');
        }
        if (this.cluster.isNodeRevoked(joinerNodeId)) {
            const revoked = this.admissions.get(invitationId);
            if (revoked !== undefined &&
                revoked.joinerNodeId === joinerNodeId &&
                revoked.joinerPublicKey === joinerPublicKey) {
                this.admissions.delete(invitationId);
                this.cluster.discardJoinTrust(revoked.joinerNodeId, revoked.joinerPublicKey);
                this.persistAdmissions();
            }
            throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
        }
        let admission = this.admissions.get(invitationId);
        if (admission !== undefined) {
            if (admission.joinerNodeId !== joinerNodeId ||
                admission.joinerPublicKey !== joinerPublicKey) {
                throw new JoinError('admin-forbidden', 'join admission belongs to another PC');
            }
            if (this.cluster.isNodeRevoked(joinerNodeId)) {
                this.admissions.delete(invitationId);
                this.cluster.discardJoinTrust(admission.joinerNodeId, admission.joinerPublicKey);
                this.persistAdmissions();
                throw new JoinError('node-revoked', 'this PC has been revoked from the cluster');
            }
            if (admission.state !== 'approved') {
                await this.reconcileAdmissions();
                admission = this.admissions.get(invitationId);
            }
            if (admission?.state === 'approved' && !this.cluster.hasCommittedMembership(joinerNodeId)) {
                this.admissions.delete(invitationId);
                this.cluster.discardJoinTrust(admission.joinerNodeId, admission.joinerPublicKey);
                this.persistAdmissions();
                throw new JoinError('not-trusted', 'joining PC is not a cluster member');
            }
            if (admission === undefined) {
                throw new JoinError('unknown-pairing', 'join admission was not committed; start a new request');
            }
            if (admission?.state === 'approved' && admission.payload !== undefined) {
                if (body.acknowledge === true) {
                    const { payload: _payload, ...rest } = admission;
                    this.admissions.set(invitationId, {
                        ...rest,
                        sessionKey: '',
                        acknowledgedAt: this.now(),
                    });
                    this.persistAdmissions();
                    return { type: 'acknowledged' };
                }
                const key = Buffer.from(admission.sessionKey, 'base64');
                return {
                    type: 'provisioned',
                    sealed: sealPayload(key, admission.payload, sessionAad(invitationId, joinerNodeId)),
                };
            }
            return { type: 'pending', state: 'awaiting-approval' };
        }
        const session = this.sessions.get(invitationId);
        if (session === undefined) {
            throw new JoinError('unknown-pairing', 'join request is no longer available');
        }
        if (session.joinerNodeId !== joinerNodeId || session.joinerPublicKey !== joinerPublicKey) {
            throw new JoinError('admin-forbidden', 'join session belongs to another PC');
        }
        if (session.state === 'denied')
            throw new JoinError('pairing-denied', 'join request was denied');
        if (session.state === 'expired' || this.now() >= session.expiresAt) {
            session.state = 'expired';
            throw new JoinError('invitation-expired', 'join request has expired');
        }
        return {
            type: 'pending',
            state: session.state === 'confirmed' ? 'awaiting-approval' : 'requested',
        };
    }
    assertLocalCaller(caller) {
        if (!isRecord(caller) || caller.kind !== 'local-owner-ui') {
            throw new JoinError('admin-forbidden', 'this action requires the local owner UI');
        }
    }
    sendJson(response, status, payload) {
        if (response.writableEnded || response.destroyed)
            return;
        const text = JSON.stringify(payload);
        response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(text),
            connection: 'close',
            'cache-control': 'no-store',
        });
        response.end(text);
    }
    sendError(response, status, code, message) {
        this.sendJson(response, status, { ok: false, error: { code, message } });
    }
}
function formatHttpHost(host) {
    return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}
