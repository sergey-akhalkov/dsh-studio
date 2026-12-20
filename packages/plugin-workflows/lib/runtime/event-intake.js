import { randomUUID } from 'node:crypto';
import { MAX_EVENT_PAYLOAD_BYTES, MAX_EVENT_TEXT_LENGTH, RUNTIME_CONTRACT_VERSION, validateWorkflowEvent, } from './contracts.js';
export const DEFAULT_EVENT_QUEUE_MAX_ITEMS = 1024;
export const DEFAULT_EVENT_QUEUE_MAX_BYTES = 1024 * 1024;
export const DEFAULT_MANDATORY_RESERVE_ITEMS = 32;
export const DEFAULT_MANDATORY_RESERVE_BYTES = 64 * 1024;
export const DEFAULT_MAX_RECEIPTS = 4096;
export const DEFAULT_PRODUCER_ID = 'host';
export const DEFAULT_PRODUCER_EPOCH = 1;
export const WORKFLOW_EVENT_KINDS = [
    'session/opened',
    'turn/started',
    'step/started',
    'tool/requested',
    'tool/completed',
    'workspace/invalidated',
    'owner/intent',
    'owner/milestone',
    'record/submitted',
    'turn/stopping',
    'run/requested',
    'run/admitted',
    'inputs/prepared',
    'reviewer/activated',
    'reviewer/completed',
    'evidence/published',
    'gate/requested',
    'gate/invalidated',
    'lease/expired',
    'recovery/requested',
    'timer/due',
];
const EVENT_KINDS = new Set(WORKFLOW_EVENT_KINDS);
const COALESCIBLE_INVALIDATIONS = new Set([
    'workspace/invalidated',
    'gate/invalidated',
]);
const ZERO_WATERMARKS = Object.freeze({
    observedSequence: 0,
    submittedSequence: 0,
    persistedSequence: 0,
    appliedSequence: 0,
    settledSequence: 0,
});
/** Area identity for per-area watermarks: workspace plus optional session. */
export function eventArea(event) {
    return event.sessionId === undefined
        ? event.workspaceId
        : `${event.workspaceId}::${event.sessionId}`;
}
/**
 * Synchronous, bounded in-memory event intake. It never awaits I/O; persistence,
 * application and settlement are acknowledged later through mark* methods.
 */
export class EventIntake {
    defaultProducerId;
    defaultProducerEpoch;
    maxItems;
    maxBytes;
    reserveItems;
    reserveBytes;
    maxReceipts;
    now;
    idFactory;
    onOverflow;
    producers = new Map();
    pending = [];
    pendingIds = new Set();
    receipts = new Map();
    areas = new Map();
    listeners = new Set();
    pendingBytes = 0;
    coalescedCount = 0;
    overflowCount = 0;
    mandatoryOverflowCount = 0;
    rejectedCount = 0;
    mandatoryInvalidated = false;
    constructor(options = {}) {
        this.defaultProducerId = options.producerId ?? DEFAULT_PRODUCER_ID;
        if (!nonEmptyText(this.defaultProducerId)) {
            throw new RangeError('producerId must be a non-empty bounded string');
        }
        this.defaultProducerEpoch = options.producerEpoch ?? DEFAULT_PRODUCER_EPOCH;
        if (!nonNegativeInteger(this.defaultProducerEpoch)) {
            throw new RangeError('producerEpoch must be a non-negative integer');
        }
        this.maxItems = options.maxItems ?? DEFAULT_EVENT_QUEUE_MAX_ITEMS;
        this.maxBytes = options.maxBytes ?? DEFAULT_EVENT_QUEUE_MAX_BYTES;
        if (!positiveInteger(this.maxItems))
            throw new RangeError('maxItems must be a positive integer');
        if (!positiveInteger(this.maxBytes))
            throw new RangeError('maxBytes must be a positive integer');
        this.reserveItems = Math.min(Math.max(0, options.mandatoryReserveItems ?? DEFAULT_MANDATORY_RESERVE_ITEMS), this.maxItems);
        this.reserveBytes = Math.min(Math.max(0, options.mandatoryReserveBytes ?? DEFAULT_MANDATORY_RESERVE_BYTES), this.maxBytes);
        if (!Number.isInteger(this.reserveItems) || !Number.isInteger(this.reserveBytes)) {
            throw new RangeError('mandatory reserve bounds must be integers');
        }
        this.maxReceipts = options.maxReceipts ?? Math.max(DEFAULT_MAX_RECEIPTS, this.maxItems * 4);
        if (!positiveInteger(this.maxReceipts)) {
            throw new RangeError('maxReceipts must be a positive integer');
        }
        this.now = options.now ?? (() => Date.now());
        this.idFactory = options.idFactory ?? (() => `evt_${randomUUID()}`);
        this.onOverflow = options.onOverflow;
    }
    submit(input) {
        if (typeof input !== 'object' || input === null || Array.isArray(input)) {
            return this.reject('invalid_event', 'event input must be an object');
        }
        const fields = input;
        if (fields.v !== undefined && fields.v !== RUNTIME_CONTRACT_VERSION) {
            return this.reject('invalid_event', 'unsupported runtime contract version');
        }
        const explicitEventId = fields.eventId;
        if (explicitEventId !== undefined) {
            if (!nonEmptyText(explicitEventId)) {
                return this.reject('invalid_event', 'eventId must be a non-empty bounded string');
            }
            const tracked = this.receipts.get(explicitEventId);
            if (tracked !== undefined) {
                const signature = contentSignature(fields);
                if (signature === undefined)
                    return this.reject('invalid_event', 'event content is not compact');
                if (tracked.signature !== signature) {
                    return this.reject('event_id_conflict', 'eventId was already submitted with different content', {
                        eventId: explicitEventId,
                    });
                }
                return { ok: true, receipt: tracked.receipt, entry: tracked.entry };
            }
        }
        const requestedProducer = fields.producerId;
        const producerId = requestedProducer === undefined ? this.defaultProducerId : requestedProducer;
        if (!nonEmptyText(producerId)) {
            return this.reject('invalid_event', 'producerId must be a non-empty bounded string');
        }
        const requestedEpoch = fields.producerEpoch;
        if (requestedEpoch !== undefined && !nonNegativeInteger(requestedEpoch)) {
            return this.reject('invalid_event', 'producerEpoch must be a non-negative integer');
        }
        const producer = this.producers.get(producerId);
        if (producer !== undefined &&
            requestedEpoch !== undefined &&
            requestedEpoch !== producer.epoch) {
            return this.reject('producer_epoch_mismatch', `producer ${producerId} is assigned epoch ${producer.epoch}`, {
                ...(typeof explicitEventId === 'string' ? { eventId: explicitEventId } : {}),
            });
        }
        const producerEpoch = producer?.epoch ?? requestedEpoch ?? this.defaultProducerEpoch;
        const requestedSequence = fields.sequence;
        if (requestedSequence !== undefined && !nonNegativeInteger(requestedSequence)) {
            return this.reject('invalid_event', 'sequence must be a non-negative integer');
        }
        if (requestedSequence !== undefined &&
            producer !== undefined &&
            requestedSequence <= producer.lastSequence) {
            return this.reject('sequence_regression', `sequence ${requestedSequence} is not greater than ${producer.lastSequence}`, { ...(typeof explicitEventId === 'string' ? { eventId: explicitEventId } : {}) });
        }
        const sequence = requestedSequence ?? (producer?.lastSequence ?? 0) + 1;
        const eventId = explicitEventId !== undefined ? explicitEventId : this.idFactory();
        const workspaceId = fields.workspaceId;
        if (!nonEmptyText(workspaceId)) {
            return this.reject('invalid_event', 'workspaceId must be a non-empty bounded string');
        }
        const kind = fields.kind;
        if (typeof kind !== 'string' || !EVENT_KINDS.has(kind)) {
            return this.reject('invalid_event', 'kind must be a known workflow event kind');
        }
        const observedAt = fields.observedAt === undefined ? this.now() : fields.observedAt;
        if (typeof observedAt !== 'number' || !Number.isFinite(observedAt)) {
            return this.reject('invalid_event', 'observedAt must be a finite number');
        }
        const mandatoryField = fields.mandatory;
        if (mandatoryField !== undefined && typeof mandatoryField !== 'boolean') {
            return this.reject('invalid_event', 'mandatory must be a boolean');
        }
        const mandatory = mandatoryField === true;
        const payload = fields.payload;
        if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
            return this.reject('invalid_event', 'payload must be a compact object');
        }
        const candidate = {
            v: RUNTIME_CONTRACT_VERSION,
            eventId,
            producerId,
            producerEpoch,
            sequence,
            workspaceId,
            ...(fields.sessionId === undefined ? {} : { sessionId: fields.sessionId }),
            ...(fields.turnId === undefined ? {} : { turnId: fields.turnId }),
            ...(fields.stepId === undefined ? {} : { stepId: fields.stepId }),
            kind,
            observedAt,
            payload,
            ...(mandatoryField === undefined ? {} : { mandatory }),
            ...(fields.dedupeKey === undefined ? {} : { dedupeKey: fields.dedupeKey }),
        };
        const validated = validateWorkflowEvent(candidate);
        if (validated === undefined) {
            return this.reject('invalid_event', 'event does not match the compact workflow event contract', {
                ...(typeof explicitEventId === 'string' ? { eventId: explicitEventId } : {}),
            });
        }
        const payloadBytes = Buffer.byteLength(JSON.stringify(validated.payload), 'utf8');
        if (payloadBytes > MAX_EVENT_PAYLOAD_BYTES) {
            return this.reject('payload_too_large', `payload exceeds ${MAX_EVENT_PAYLOAD_BYTES} bytes`, {
                ...(typeof explicitEventId === 'string' ? { eventId: explicitEventId } : {}),
            });
        }
        const signature = contentSignature(validated);
        if (signature === undefined) {
            return this.reject('invalid_event', 'event content is not compact');
        }
        const area = eventArea({
            workspaceId: validated.workspaceId,
            ...(validated.sessionId === undefined ? {} : { sessionId: validated.sessionId }),
        });
        const coalesceKey = !mandatory && COALESCIBLE_INVALIDATIONS.has(validated.kind)
            ? canonicalJson({
                workspaceId: validated.workspaceId,
                sessionId: validated.sessionId ?? null,
                kind: validated.kind,
                dedupeKey: validated.dedupeKey ?? null,
                payload: validated.dedupeKey === undefined ? validated.payload : null,
            })
            : undefined;
        if (coalesceKey !== undefined) {
            const existing = this.pending.find((entry) => entry.coalesceKey === coalesceKey);
            if (existing !== undefined) {
                this.coalescedCount += 1;
                const receipt = Object.freeze({ ...existing.receipt, coalesced: true });
                if (typeof explicitEventId === 'string') {
                    this.trackReceipt(explicitEventId, receipt, existing, signature);
                }
                return { ok: true, receipt, entry: existing };
            }
        }
        const bytes = Buffer.byteLength(JSON.stringify(validated), 'utf8');
        const itemCap = mandatory ? this.maxItems : this.maxItems - this.reserveItems;
        const byteCap = mandatory ? this.maxBytes : this.maxBytes - this.reserveBytes;
        if (this.pending.length + 1 > itemCap || this.pendingBytes + bytes > byteCap) {
            this.overflowCount += 1;
            if (mandatory) {
                this.mandatoryOverflowCount += 1;
                this.mandatoryInvalidated = true;
            }
            const rejection = this.reject(mandatory ? 'mandatory_overflow' : 'queue_full', mandatory
                ? 'mandatory event reserve exhausted; protected authority invalidated'
                : 'event intake queue is full', {
                retryable: true,
                invalidatedMandatory: mandatory,
                ...(typeof explicitEventId === 'string' ? { eventId: explicitEventId } : {}),
                area,
            });
            this.notifyOverflow(rejection);
            return rejection;
        }
        const event = Object.freeze({
            ...validated,
            payload: freezePayload(validated.payload),
        });
        const receipt = Object.freeze({
            ok: true,
            requestId: event.eventId,
            eventId: event.eventId,
            producerId: event.producerId,
            producerEpoch: event.producerEpoch,
            sequence: event.sequence,
            area,
            status: 'submitted',
            durable: false,
            phase: 'queued',
            queued: true,
            coalesced: false,
            mandatory,
        });
        const entry = Object.freeze({
            event,
            area,
            bytes,
            receivedAt: this.now(),
            mandatory,
            receipt,
            ...(coalesceKey === undefined ? {} : { coalesceKey }),
        });
        this.producers.set(producerId, { epoch: producerEpoch, lastSequence: sequence });
        this.pending.push(entry);
        this.pendingBytes += bytes;
        this.pendingIds.add(event.eventId);
        this.trackReceipt(event.eventId, receipt, entry, signature);
        this.advanceObserved(area, sequence);
        for (const listener of [...this.listeners]) {
            try {
                listener(entry, receipt);
            }
            catch {
                // Subscriber failures never break intake.
            }
        }
        return { ok: true, receipt, entry };
    }
    pendingForPersistence() {
        return [...this.pending];
    }
    markPersisted(area, sequence) {
        if (!nonNegativeInteger(sequence))
            return false;
        const current = this.areas.get(area);
        if (current === undefined)
            return false;
        if (sequence <= current.persistedSequence || sequence > current.submittedSequence)
            return false;
        this.areas.set(area, Object.freeze({ ...current, persistedSequence: sequence }));
        this.removePersisted(area, sequence);
        return true;
    }
    markApplied(area, sequence) {
        if (!nonNegativeInteger(sequence))
            return false;
        const current = this.areas.get(area);
        if (current === undefined)
            return false;
        if (sequence <= current.appliedSequence || sequence > current.persistedSequence)
            return false;
        this.areas.set(area, Object.freeze({ ...current, appliedSequence: sequence }));
        return true;
    }
    markSettled(area, sequence) {
        if (!nonNegativeInteger(sequence))
            return false;
        const current = this.areas.get(area);
        if (current === undefined)
            return false;
        if (sequence <= current.settledSequence || sequence > current.appliedSequence)
            return false;
        this.areas.set(area, Object.freeze({ ...current, settledSequence: sequence }));
        return true;
    }
    watermarks(area) {
        return this.areas.get(area) ?? ZERO_WATERMARKS;
    }
    allWatermarks() {
        return new Map(this.areas);
    }
    metrics(now = this.now()) {
        const oldest = this.pending[0];
        let mandatoryDepth = 0;
        for (const entry of this.pending)
            if (entry.mandatory)
                mandatoryDepth += 1;
        return Object.freeze({
            depth: this.pending.length,
            bytes: this.pendingBytes,
            maxItems: this.maxItems,
            maxBytes: this.maxBytes,
            mandatoryDepth,
            oldestAgeMs: oldest === undefined ? 0 : Math.max(0, now - oldest.receivedAt),
            coalescedCount: this.coalescedCount,
            overflowCount: this.overflowCount,
            mandatoryOverflowCount: this.mandatoryOverflowCount,
            rejectedCount: this.rejectedCount,
            receiptsTracked: this.receipts.size,
            mandatoryInvalidated: this.mandatoryInvalidated,
        });
    }
    isMandatoryInvalidated() {
        return this.mandatoryInvalidated;
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    advanceObserved(area, sequence) {
        const current = this.areas.get(area) ?? ZERO_WATERMARKS;
        this.areas.set(area, Object.freeze({
            ...current,
            observedSequence: Math.max(current.observedSequence, sequence),
            submittedSequence: Math.max(current.submittedSequence, sequence),
        }));
    }
    removePersisted(area, throughSequence) {
        if (this.pending.length === 0)
            return;
        const remaining = [];
        let removedBytes = 0;
        for (const entry of this.pending) {
            if (entry.area === area && entry.event.sequence <= throughSequence) {
                removedBytes += entry.bytes;
                this.pendingIds.delete(entry.event.eventId);
            }
            else {
                remaining.push(entry);
            }
        }
        if (remaining.length === this.pending.length)
            return;
        this.pending.length = 0;
        this.pending.push(...remaining);
        this.pendingBytes -= removedBytes;
    }
    trackReceipt(eventId, receipt, entry, signature) {
        if (this.receipts.size >= this.maxReceipts && !this.receipts.has(eventId)) {
            let evicted = false;
            for (const key of this.receipts.keys()) {
                if (this.pendingIds.has(key))
                    continue;
                this.receipts.delete(key);
                evicted = true;
                break;
            }
            if (!evicted) {
                const first = this.receipts.keys().next().value;
                if (first !== undefined)
                    this.receipts.delete(first);
            }
        }
        this.receipts.set(eventId, { receipt, entry, signature });
    }
    reject(reason, message, options = {}) {
        this.rejectedCount += 1;
        const retryable = options.retryable ?? (reason === 'queue_full' || reason === 'mandatory_overflow');
        return Object.freeze({
            ok: false,
            reason,
            retryable,
            invalidatedMandatory: options.invalidatedMandatory ?? false,
            message,
            ...(options.eventId === undefined ? {} : { eventId: options.eventId }),
            ...(options.area === undefined ? {} : { area: options.area }),
        });
    }
    notifyOverflow(rejection) {
        if (this.onOverflow === undefined)
            return;
        try {
            this.onOverflow(rejection);
        }
        catch {
            // Overflow observers are diagnostic; the structured refusal still returns.
        }
    }
}
function contentSignature(fields) {
    try {
        return canonicalJson({
            workspaceId: fields.workspaceId ?? null,
            sessionId: fields.sessionId ?? null,
            turnId: fields.turnId ?? null,
            stepId: fields.stepId ?? null,
            kind: fields.kind ?? null,
            payload: fields.payload ?? null,
            mandatory: fields.mandatory === true,
            dedupeKey: fields.dedupeKey ?? null,
        });
    }
    catch {
        return undefined;
    }
}
function canonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        const encoded = JSON.stringify(value);
        return encoded === undefined ? 'null' : encoded;
    }
    if (Array.isArray(value))
        return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
    const record = value;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}
function freezePayload(payload) {
    const entries = Object.entries(payload).map(([key, value]) => {
        const copied = Array.isArray(value)
            ? Object.freeze([...value])
            : value;
        return [key, copied];
    });
    return Object.freeze(Object.fromEntries(entries));
}
function nonEmptyText(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_EVENT_TEXT_LENGTH;
}
function nonNegativeInteger(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
function positiveInteger(value) {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
