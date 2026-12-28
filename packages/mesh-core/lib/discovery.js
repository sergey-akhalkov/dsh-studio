/**
 * Generic UDP LAN discovery hints.
 *
 * Discovery only reports candidates and authenticated members to callbacks; it
 * never trusts, enrolls or elects anyone. Callers still need pairing or roster
 * state to act on a reported identity.
 */
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { isRecord } from './guards.js';
export const DISCOVERY_PROTOCOL_VERSION = 1;
export const MAX_DISCOVERY_PACKET_BYTES = 2048;
export const DEFAULT_DISCOVERY_INTERVAL_MS = 1500;
export const DEFAULT_DISCOVERY_STALE_AFTER_MS = 120_000;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const PROTOCOL_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const LABEL_MAX_LENGTH = 80;
function isPort(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535;
}
function isValidPublicKey(value) {
    return (typeof value === 'string' &&
        value.trim().length >= 32 &&
        value.length <= MAX_DISCOVERY_PACKET_BYTES);
}
export function discoveryMemberProofInput(fields) {
    return [
        'member',
        fields.protocol,
        String(DISCOVERY_PROTOCOL_VERSION),
        fields.clusterId,
        fields.nodeId,
        fields.label,
        String(fields.port),
        String(fields.ts),
    ].join('\n');
}
function localIPv4() {
    const result = [];
    for (const entries of Object.values(networkInterfaces())) {
        for (const entry of entries ?? []) {
            if (entry.family !== 'IPv4' || entry.internal)
                continue;
            const addressParts = entry.address.split('.').map(Number);
            const maskParts = entry.netmask.split('.').map(Number);
            if (addressParts.length !== 4 || maskParts.length !== 4)
                continue;
            const broadcastParts = addressParts.map((part, index) => {
                const mask = maskParts[index] ?? 0;
                return (part & mask) | (~mask & 255);
            });
            result.push({ address: entry.address, broadcast: broadcastParts.join('.') });
        }
    }
    return result;
}
export class MeshDiscovery {
    socket;
    timer;
    startPromise;
    lifecycle = 0;
    protocol;
    nodeId;
    label;
    targets;
    targetPorts;
    intervalMs;
    staleAfterMs;
    now;
    options;
    constructor(options) {
        if (options.role !== 'member' &&
            options.role !== 'available' &&
            options.role !== 'join-target' &&
            options.role !== 'scan') {
            throw new Error('discovery role is invalid');
        }
        if (typeof options.protocol !== 'string' || !PROTOCOL_PATTERN.test(options.protocol)) {
            throw new Error('discovery protocol is invalid');
        }
        if (typeof options.nodeId !== 'string' || !ID_PATTERN.test(options.nodeId)) {
            throw new Error('discovery nodeId is invalid');
        }
        if (options.role !== 'scan' && !isPort(options.port)) {
            throw new Error('discovery port is invalid');
        }
        if (!isPort(options.discoveryPort))
            throw new Error('discovery discoveryPort is invalid');
        if (options.role === 'available' || options.role === 'join-target') {
            if (!isPort(options.joinPort))
                throw new Error('discovery joinPort is invalid');
            if (!isValidPublicKey(options.publicKey))
                throw new Error('discovery publicKey is invalid');
        }
        if (options.role === 'member') {
            const authenticator = options.authenticator;
            if (authenticator === undefined ||
                typeof authenticator.clusterId !== 'string' ||
                authenticator.clusterId.trim() === '' ||
                typeof authenticator.sign !== 'function' ||
                typeof authenticator.verify !== 'function') {
                throw new Error('discovery member authenticator is invalid');
            }
        }
        const intervalMs = options.announceIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS;
        if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
            throw new Error('discovery announceIntervalMs is invalid');
        }
        const staleAfterMs = options.staleAfterMs ?? DEFAULT_DISCOVERY_STALE_AFTER_MS;
        if (!Number.isFinite(staleAfterMs) || staleAfterMs <= 0) {
            throw new Error('discovery staleAfterMs is invalid');
        }
        const targets = options.targets ?? [
            ...localIPv4().map((entry) => entry.broadcast),
            '255.255.255.255',
        ];
        this.targets = [...new Set(targets.filter((target) => target.trim() !== ''))];
        const targetPorts = options.targetPorts ?? [options.discoveryPort];
        if (targetPorts.some((port) => !isPort(port))) {
            throw new Error('discovery targetPorts is invalid');
        }
        this.targetPorts = [...targetPorts];
        this.intervalMs = intervalMs;
        this.staleAfterMs = staleAfterMs;
        this.now = options.now ?? Date.now;
        this.protocol = options.protocol;
        this.nodeId = options.nodeId;
        this.label =
            (options.label ?? options.nodeId).trim().slice(0, LABEL_MAX_LENGTH) || options.nodeId;
        this.options = options;
    }
    async start() {
        if (this.startPromise !== undefined)
            return this.startPromise;
        const lifecycle = ++this.lifecycle;
        const promise = (async () => {
            const socket = createSocket({ type: 'udp4', reuseAddr: true });
            socket.on('message', (message, rinfo) => {
                if (this.socket === socket)
                    this.onMessage(message, rinfo);
            });
            socket.on('error', () => undefined);
            try {
                await new Promise((resolve, reject) => {
                    const onError = (error) => {
                        socket.off('listening', onListening);
                        reject(error);
                    };
                    const onListening = () => {
                        socket.off('error', onError);
                        resolve();
                    };
                    socket.once('error', onError);
                    socket.once('listening', onListening);
                    socket.bind(this.options.discoveryPort, '0.0.0.0');
                });
            }
            catch (error) {
                try {
                    socket.close();
                }
                catch {
                    // The socket may have failed before it was bound.
                }
                throw error;
            }
            if (lifecycle !== this.lifecycle) {
                try {
                    socket.close();
                }
                catch {
                    // The socket was already closed by stop().
                }
                return;
            }
            this.socket = socket;
            socket.setBroadcast(true);
            if (this.options.role !== 'scan') {
                this.announce();
                this.timer = setInterval(() => this.announce(), this.intervalMs);
                this.timer.unref?.();
            }
        })();
        this.startPromise = promise;
        try {
            await promise;
        }
        catch (error) {
            if (this.startPromise === promise)
                this.startPromise = undefined;
            throw error;
        }
    }
    get isListening() {
        return this.socket !== undefined;
    }
    async stop() {
        this.lifecycle += 1;
        this.startPromise = undefined;
        if (this.timer !== undefined)
            clearInterval(this.timer);
        this.timer = undefined;
        const socket = this.socket;
        this.socket = undefined;
        if (socket === undefined)
            return;
        await new Promise((resolve) => {
            try {
                socket.close(() => resolve());
            }
            catch {
                resolve();
            }
        });
    }
    /** Send an immediate announcement; safe to call while stopped. */
    announce() {
        const socket = this.socket;
        if (socket === undefined)
            return;
        if (this.options.role === 'scan')
            return;
        const ts = this.now();
        let packet;
        if (this.options.role === 'member') {
            const authenticator = this.options.authenticator;
            if (authenticator === undefined)
                return;
            let proof;
            try {
                proof = authenticator.sign(discoveryMemberProofInput({
                    protocol: this.protocol,
                    clusterId: authenticator.clusterId,
                    nodeId: this.nodeId,
                    label: this.label,
                    port: this.options.port,
                    ts,
                }));
            }
            catch {
                return;
            }
            if (typeof proof !== 'string' || proof.length === 0)
                return;
            packet = JSON.stringify({
                t: this.protocol,
                v: DISCOVERY_PROTOCOL_VERSION,
                kind: 'member',
                clusterId: authenticator.clusterId,
                nodeId: this.nodeId,
                label: this.label,
                port: this.options.port,
                ts,
                proof,
            });
        }
        else if (this.options.role === 'join-target') {
            packet = JSON.stringify({
                t: this.protocol,
                v: DISCOVERY_PROTOCOL_VERSION,
                kind: 'join-target',
                nodeId: this.nodeId,
                label: this.label,
                port: this.options.port,
                joinPort: this.options.joinPort,
                publicKey: this.options.publicKey,
                ts,
            });
        }
        else {
            packet = JSON.stringify({
                t: this.protocol,
                v: DISCOVERY_PROTOCOL_VERSION,
                kind: 'available',
                nodeId: this.nodeId,
                label: this.label,
                port: this.options.port,
                joinPort: this.options.joinPort,
                publicKey: this.options.publicKey,
                ts,
            });
        }
        const bytes = Buffer.from(packet, 'utf8');
        if (bytes.length > MAX_DISCOVERY_PACKET_BYTES)
            return;
        for (const target of this.targets) {
            for (const port of this.targetPorts) {
                try {
                    socket.send(bytes, port, target, () => undefined);
                }
                catch {
                    // A broadcast on an interface without a route must not stop discovery.
                }
            }
        }
    }
    /** Inject a packet without a network; it uses the same validation path. */
    handlePacket(raw, rinfo) {
        if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > MAX_DISCOVERY_PACKET_BYTES)
            return;
        let parsed;
        try {
            parsed = JSON.parse(raw.toString('utf8'));
        }
        catch {
            return;
        }
        if (!isRecord(parsed))
            return;
        if (parsed.t !== this.protocol || parsed.v !== DISCOVERY_PROTOCOL_VERSION)
            return;
        if (parsed.kind !== 'member' && parsed.kind !== 'available' && parsed.kind !== 'join-target')
            return;
        if (typeof parsed.nodeId !== 'string' || !ID_PATTERN.test(parsed.nodeId))
            return;
        if (parsed.nodeId === this.nodeId)
            return;
        if (!isPort(parsed.port))
            return;
        if (typeof parsed.ts !== 'number' || !Number.isFinite(parsed.ts))
            return;
        if (Math.abs(this.now() - parsed.ts) > this.staleAfterMs)
            return;
        const label = typeof parsed.label === 'string' && parsed.label.trim() !== ''
            ? parsed.label.trim().slice(0, LABEL_MAX_LENGTH)
            : parsed.nodeId;
        if (parsed.kind === 'member') {
            const authenticator = this.options.authenticator;
            if (authenticator === undefined)
                return;
            if (typeof parsed.clusterId !== 'string' || parsed.clusterId !== authenticator.clusterId) {
                return;
            }
            if (typeof parsed.proof !== 'string' ||
                parsed.proof.length === 0 ||
                parsed.proof.length > MAX_DISCOVERY_PACKET_BYTES) {
                return;
            }
            const input = discoveryMemberProofInput({
                protocol: this.protocol,
                clusterId: parsed.clusterId,
                nodeId: parsed.nodeId,
                label,
                port: parsed.port,
                ts: parsed.ts,
            });
            let valid = false;
            try {
                valid = authenticator.verify(input, parsed.proof) === true;
            }
            catch {
                valid = false;
            }
            if (!valid)
                return;
            try {
                this.options.onMember?.({
                    nodeId: parsed.nodeId,
                    label,
                    host: rinfo.address,
                    port: parsed.port,
                });
            }
            catch {
                // Listener failures must not break discovery.
            }
            return;
        }
        if (!isPort(parsed.joinPort) || !isValidPublicKey(parsed.publicKey))
            return;
        if (parsed.kind === 'join-target') {
            try {
                this.options.onJoinTarget?.({
                    nodeId: parsed.nodeId,
                    label,
                    host: rinfo.address,
                    port: parsed.port,
                    joinPort: parsed.joinPort,
                    publicKey: parsed.publicKey,
                    seenAt: this.now(),
                });
            }
            catch {
                // Listener failures must not break discovery.
            }
            return;
        }
        try {
            this.options.onCandidate?.({
                nodeId: parsed.nodeId,
                label,
                host: rinfo.address,
                port: parsed.port,
                joinPort: parsed.joinPort,
                publicKey: parsed.publicKey,
                seenAt: this.now(),
            });
        }
        catch {
            // Listener failures must not break discovery.
        }
    }
    onMessage(message, rinfo) {
        this.handlePacket(message, { address: rinfo.address });
    }
}
