/** Connector half running on every DSH Host: local authority plus a durable event queue. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';
import { MeshRpcError, NodeAdapter, } from '@dsh-studio/mesh-core';
import { blockedShareReason, decodeVoiceToWav, inlineImageMediaTypeOf, MAX_INBOUND_MEDIA_BYTES, MAX_OUTBOUND_FILE_BYTES, MAX_VOICE_SECONDS, sanitizeFileName, truncateCaption, } from '../media.js';
import { assistantTextMessageOf, assistantTextMessageOfTurn, isRootSession, openTurnOf, ownerPromptMessageOf, turnEndOf, } from '../surfaces.js';
import { ConnectorInteractions } from './connector-interactions.js';
import { sessionTitleOf } from './protocol.js';
const MAX_EVENTS = 2000;
export const CONNECTOR_EVENT_OVERFLOW_POLICY = 'drop-oldest';
function eventsPathFor(statePath) {
    const base = statePath.toLowerCase().endsWith('.json') ? statePath.slice(0, -5) : statePath;
    return `${base}.events.json`;
}
function parseEvents(path) {
    try {
        if (!existsSync(path))
            return undefined;
        const value = JSON.parse(readFileSync(path, 'utf8'));
        if (value.schema !== 1 || !Array.isArray(value.events))
            return undefined;
        return [...value.events];
    }
    catch {
        return undefined;
    }
}
/** Events live beside the shared adapter's command ledger, never in the same file. */
function loadEventStore(path, legacyPath) {
    const events = parseEvents(path) ?? parseEvents(legacyPath) ?? [];
    return { schema: 1, events };
}
function saveEventStore(path, events) {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ schema: 1, events }, null, 2)}\n`, 'utf8');
    renameSync(temp, path);
}
const MEDIA_PLACEHOLDER = 'telegram-media:';
function canonicalMedia(media) {
    return {
        kind: media.kind,
        fileId: media.fileId,
        ...(media.fileName === undefined ? {} : { fileName: media.fileName }),
        ...(media.mimeType === undefined ? {} : { mimeType: media.mimeType }),
        ...(media.fileSize === undefined ? {} : { fileSize: media.fileSize }),
        ...(media.duration === undefined ? {} : { duration: media.duration }),
        ...(media.caption === undefined ? {} : { caption: media.caption }),
    };
}
function encodeMedia(media) {
    return `${MEDIA_PLACEHOLDER}${Buffer.from(JSON.stringify(canonicalMedia(media)), 'utf8').toString('base64')}`;
}
function decodeMedia(placeholder) {
    return JSON.parse(Buffer.from(placeholder.slice(MEDIA_PLACEHOLDER.length), 'base64').toString('utf8'));
}
function errorCode(error) {
    if (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string') {
        return error.code;
    }
    return undefined;
}
function messageOf(error) {
    return error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
            ? String(error.message)
            : 'unknown error';
}
/** Every machine runs this service; it never calls Telegram and never decides a relayed prompt itself. */
export class Connector {
    options;
    nodeId;
    label;
    interactions;
    adapter;
    eventsPath;
    store;
    silentTurnNotices = new Map();
    activeTurns = new Set();
    typingSentAt = new Map();
    typingInFlight = new Set();
    lastWriteError;
    writeFailures = 0;
    eventQueueOverflowed = false;
    ticking = false;
    stopped = false;
    constructor(options) {
        this.options = options;
        this.nodeId = options.nodeId;
        this.label = options.label ?? options.nodeId;
        this.eventsPath = eventsPathFor(options.statePath);
        this.store = loadEventStore(this.eventsPath, options.statePath);
        const controller = options.controller;
        const create = controller?.create?.bind(controller);
        const adapterController = controller === undefined
            ? undefined
            : {
                list: (request) => controller.list(request),
                prompt: async (request, signal) => {
                    const mediaPart = request.content.find((part) => part.type === 'file' && part.receiptId.startsWith(MEDIA_PLACEHOLDER));
                    if (mediaPart === undefined)
                        return await controller.prompt(request, signal);
                    const media = decodeMedia(mediaPart.receiptId);
                    const text = request.content
                        .filter((part) => part.type === 'text')
                        .map((part) => part.text)
                        .join('');
                    let content;
                    try {
                        content = await this.promptContent(request.sessionId, text, media, signal);
                    }
                    catch (error) {
                        const code = errorCode(error);
                        if (code === 'network' ||
                            code === 'server' ||
                            code === 'rate-limited' ||
                            code === 'timeout') {
                            throw error;
                        }
                        throw Object.assign(new Error(messageOf(error).slice(0, 1000)), {
                            code: 'session/attachment-invalid',
                        });
                    }
                    return await controller.prompt({ ...request, content }, signal);
                },
                cancel: (request) => controller.cancel(request),
                ...(create === undefined
                    ? {}
                    : {
                        create: (request) => create(request),
                    }),
            };
        this.adapter = new NodeAdapter({
            nodeId: options.nodeId,
            label: this.label,
            statePath: options.statePath,
            controller: adapterController,
            sessions: options.sessions,
            sessionTitle: options.sessionTitle,
            sessionQuery: options.sessionQuery,
            workspaceRegistry: options.workspaceRegistry,
            agentPresets: options.agentPresets,
            sessionIdNamespace: 'telegram-mesh:',
            limits: { maxPromptCharacters: 4096 },
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        this.interactions =
            options.interactions ??
                new ConnectorInteractions({
                    hub: options.hub,
                    nodeId: options.nodeId,
                    questionTtlMs: options.questionTtlMs ?? 900_000,
                    approvalWaitMs: options.approvalWaitMs ?? 120_000,
                    ...(options.now === undefined ? {} : { now: options.now }),
                    titleFor: (sessionId) => this.titleOf(sessionId),
                });
    }
    caller(from) {
        return { peerId: from ?? this.nodeId };
    }
    save() {
        if (this.store.events.length > MAX_EVENTS) {
            this.eventQueueOverflowed = true;
            this.options.logger?.warn(`telegram mesh connector event queue exceeded ${MAX_EVENTS}; policy ${CONNECTOR_EVENT_OVERFLOW_POLICY}`);
            this.store.events = this.store.events.slice(-MAX_EVENTS);
        }
        try {
            saveEventStore(this.eventsPath, this.store.events);
            this.lastWriteError = undefined;
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = messageOf(error);
            this.options.logger?.warn(`telegram mesh connector state write failed: ${this.lastWriteError}`);
        }
    }
    recoveryStatus() {
        return {
            eventCount: this.store.events.length,
            eventMaximum: MAX_EVENTS,
            eventOverflowPolicy: CONNECTOR_EVENT_OVERFLOW_POLICY,
            eventQueueOverflowed: this.eventQueueOverflowed,
            writeFailures: this.writeFailures,
            ...(this.lastWriteError === undefined ? {} : { lastWriteError: this.lastWriteError }),
            ...(this.options.recovery === undefined ? {} : { recovery: this.options.recovery.status() }),
        };
    }
    /** Current local capabilities advertised to the Hub picker. */
    status() {
        let workspaces = [];
        try {
            workspaces = (this.options.workspaceRegistry?.list?.() ?? []).map((workspace) => ({
                id: workspace.id,
                title: workspace.title,
                ...(workspace.path === undefined ? {} : { path: workspace.path }),
            }));
        }
        catch (error) {
            this.options.logger?.warn(`telegram mesh workspace listing failed: ${messageOf(error)}`);
        }
        return { nodeId: this.nodeId, label: this.label, workspaces, presets: [] };
    }
    /** Async capabilities include the preset roster when the Host exposes it. */
    async statusAsync(from) {
        const status = await this.adapter.status(this.caller(from));
        return {
            nodeId: status.nodeId,
            label: status.label,
            workspaces: status.workspaces,
            presets: status.presets,
        };
    }
    titleOf(sessionId) {
        const live = this.options.sessions?.get(sessionId);
        if (live === undefined)
            return undefined;
        return sessionTitleOf(this.options.sessionTitle?.get(live)?.title);
    }
    /** Resolve one session title without walking every cold session in the workspace. */
    async sessionTitle(sessionId, from) {
        return await this.adapter.sessionTitle(this.caller(from), sessionId);
    }
    /** List local root sessions, including cold persisted sessions through the real DSH query API. */
    async listSessions(from) {
        return await this.adapter.listSessions(this.caller(from));
    }
    /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
    async create(request, from) {
        return await this.adapter.create(this.caller(from), request);
    }
    /** Build the Host prompt content, downloading and staging Telegram media when present. */
    async promptContent(sessionId, text, media, signal) {
        const parts = [];
        const plain = text?.trim() ?? '';
        if (plain !== '')
            parts.push({ type: 'text', text: plain });
        if (media === undefined)
            return parts;
        const lazy = this.options.services?.();
        const speechService = this.options.speechToText ?? lazy?.speechToText;
        const caption = media.caption?.trim() ?? '';
        if (caption !== '')
            parts.push({ type: 'text', text: caption });
        if (media.fileId.trim() === '')
            throw new Error('Telegram media reference is empty.');
        if (media.kind === 'voice' &&
            media.duration !== undefined &&
            media.duration > MAX_VOICE_SECONDS) {
            throw new Error(`The voice message is longer than ${MAX_VOICE_SECONDS} seconds.`);
        }
        if (media.kind === 'voice' && speechService === undefined) {
            throw new Error('Voice transcription is unavailable on this machine. Enable the built-in Voice Input bundle and its DeepSeek speech recognition on the session host.');
        }
        if (media.fileSize !== undefined && media.fileSize > MAX_INBOUND_MEDIA_BYTES) {
            throw new Error('Telegram media exceeds the 20 MiB download limit.');
        }
        const source = this.options.media;
        if (source === undefined) {
            throw new Error('Telegram media download is unavailable on this machine.');
        }
        let file;
        let bytes;
        try {
            file = await source.getFile(media.fileId, signal);
            if (file.file_path === undefined || file.file_path === '') {
                throw new Error('Telegram returned no download path for the media.');
            }
            if (file.file_size !== undefined && file.file_size > MAX_INBOUND_MEDIA_BYTES) {
                throw new Error('Telegram media exceeds the 20 MiB download limit.');
            }
            bytes = await source.downloadFile(file.file_path, {
                signal,
                maxBytes: MAX_INBOUND_MEDIA_BYTES,
            });
        }
        catch (error) {
            if (signal.aborted)
                throw new Error('Telegram media download timed out.');
            throw error;
        }
        if (bytes.byteLength === 0)
            throw new Error('Telegram media is empty.');
        if (media.kind === 'voice') {
            const wav = await decodeVoiceToWav(bytes);
            const speech = speechService;
            if (speech === undefined) {
                throw new Error('Voice transcription is unavailable on this machine.');
            }
            let transcript;
            try {
                const spec = speech.resolve({ audio: wav });
                transcript = (await speech.transcribe(spec, signal)).text.trim();
            }
            catch (error) {
                throw new Error(`Voice transcription failed: ${messageOf(error)}`);
            }
            if (transcript === '')
                throw new Error('No speech was recognized in the voice message.');
            if ([...transcript].length > 4096) {
                throw new Error('The voice transcript is longer than 4096 characters.');
            }
            parts.push({ type: 'text', text: transcript });
            return parts;
        }
        const name = sanitizeFileName(media.fileName, 'attachment');
        const imageType = inlineImageMediaTypeOf(bytes);
        if (imageType !== undefined) {
            parts.push({
                type: 'image',
                mediaType: imageType,
                data: Buffer.from(bytes).toString('base64'),
                name,
            });
            return parts;
        }
        const uploads = this.options.fileUploads ?? lazy?.fileUploads;
        if (uploads === undefined) {
            throw new Error('File attachments are unavailable on this machine: the Host file-upload service is not available.');
        }
        let receiptId;
        try {
            const staged = await uploads.uploadStream({
                sessionId,
                name,
                signal,
                data: (async function* () {
                    yield bytes;
                })(),
            });
            receiptId = staged.receiptId;
        }
        catch (error) {
            throw new Error(`Could not attach the downloaded file: ${messageOf(error)}`);
        }
        if (typeof receiptId !== 'string' || receiptId === '') {
            throw new Error('The Host file upload returned no receipt.');
        }
        parts.push({ type: 'file', receiptId });
        return parts;
    }
    /** Admit one prompt with optional Telegram media through the shared node adapter. */
    async prompt(request, from) {
        const controller = this.options.controller;
        const sessions = this.options.sessions;
        if (controller === undefined || sessions === undefined) {
            return { accepted: true, outcome: 'unavailable', notice: 'The session service is not ready.' };
        }
        const text = request.text?.trim() ?? '';
        if (request.media === undefined && (text === '' || [...text].length > 4096)) {
            return {
                accepted: true,
                outcome: 'rejected',
                notice: 'The prompt must contain 1–4096 characters.',
            };
        }
        if (text !== '' && [...text].length > 4096) {
            return {
                accepted: true,
                outcome: 'rejected',
                notice: 'The prompt text must contain at most 4096 characters.',
            };
        }
        const content = request.media === undefined
            ? undefined
            : [{ type: 'file', receiptId: encodeMedia(request.media) }];
        return await this.adapter.prompt(this.caller(from), {
            requestId: request.requestId,
            sessionId: request.sessionId,
            ...(request.text === undefined ? {} : { text: request.text }),
            ...(content === undefined ? {} : { content }),
        });
    }
    /** Send one local file to the owner's Telegram topic through the active Hub. */
    async shareFile(request) {
        request.signal?.throwIfAborted();
        const session = this.options.sessions?.get(request.sessionId);
        if (session === undefined || !isRootSession(session)) {
            throw new Error('Only a live root session can share files to Telegram.');
        }
        if (this.options.workspaceRegistry?.archivedSessionIds.includes(request.sessionId) === true) {
            throw new Error('This session is archived; unarchive it before sharing files.');
        }
        if (!isAbsolute(request.path))
            throw new Error('The file path must be absolute.');
        let info;
        try {
            info = await stat(request.path);
        }
        catch {
            throw new Error('The file does not exist or cannot be read.');
        }
        if (!info.isFile())
            throw new Error('Only a regular file can be shared.');
        if (info.size > MAX_OUTBOUND_FILE_BYTES) {
            throw new Error('The file exceeds Telegram’s 50 MiB upload limit.');
        }
        const rawName = basename(request.path);
        const blocked = blockedShareReason(rawName);
        if (blocked !== undefined)
            throw new Error(`Cannot share ${rawName}: ${blocked}.`);
        const name = sanitizeFileName(rawName, 'file');
        let bytes;
        try {
            bytes = await readFile(request.path, { signal: request.signal });
        }
        catch (error) {
            if (request.signal?.aborted === true)
                throw error;
            throw new Error('The file could not be read.');
        }
        if (bytes.byteLength > MAX_OUTBOUND_FILE_BYTES) {
            throw new Error('The file exceeds Telegram’s 50 MiB upload limit.');
        }
        const caption = request.caption?.trim();
        const normalizedCaption = caption === undefined || caption === '' ? undefined : truncateCaption(caption);
        const lowerName = name.toLowerCase();
        const mimeType = lowerName.endsWith('.gif')
            ? 'image/gif'
            : lowerName.endsWith('.mp4')
                ? 'video/mp4'
                : undefined;
        const transferId = randomUUID();
        const chunkSize = 384 * 1024;
        const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));
        for (let index = 0; index < totalChunks; index += 1) {
            request.signal?.throwIfAborted();
            const chunk = bytes.subarray(index * chunkSize, Math.min(bytes.byteLength, (index + 1) * chunkSize));
            const params = {
                transferId,
                sessionId: request.sessionId,
                name,
                ...(mimeType === undefined ? {} : { mimeType }),
                ...(normalizedCaption === undefined ? {} : { caption: normalizedCaption }),
                index,
                totalChunks,
                totalBytes: bytes.byteLength,
                data: chunk.toString('base64'),
            };
            let result;
            try {
                result = await this.options.hub.call('hub.fileShare', params, {
                    timeoutMs: 130_000,
                    ...(request.signal === undefined ? {} : { signal: request.signal }),
                });
            }
            catch (error) {
                throw new Error(`Telegram file transfer failed: ${messageOf(error)}`);
            }
            if (result.done) {
                if (typeof result.messageId !== 'number' || result.messageId <= 0) {
                    throw new Error('Telegram finished the file transfer without a valid receipt.');
                }
                return { messageId: result.messageId, name, bytes: bytes.byteLength };
            }
            if (index === totalChunks - 1) {
                throw new Error('Telegram did not confirm the final file chunk.');
            }
        }
        throw new Error('Telegram did not confirm the file transfer.');
    }
    /** Stop the current turn once per requestId; the DSH controller keeps the queued inbox. */
    async stopRun(request, from) {
        return await this.adapter.stopRun(this.caller(from), request);
    }
    enqueue(event) {
        if (this.store.events.some((item) => item.id === event.id))
            return;
        this.store.events.push(event);
        if (this.options.recovery !== undefined) {
            try {
                this.options.recovery.addLocalEvent(event);
            }
            catch (error) {
                this.options.logger?.warn(`telegram mesh connector recovery event not durably stored: ${messageOf(error)}`);
            }
        }
        this.save();
    }
    /** Capture root-session assistant output, errors, empty-turn completions and creation notices. */
    observeEvent(session, event) {
        if (this.stopped || !isRootSession(session))
            return;
        if (event.type === 'turn/end')
            this.activeTurns.delete(session.id);
        else if (event.type === 'turn/start' || openTurnOf(session.snapshotEvents()) !== undefined)
            this.activeTurns.add(session.id);
        const title = sessionTitleOf(this.options.sessionTitle?.get(session)?.title);
        const prompt = ownerPromptMessageOf(event, 'mesh-');
        if (prompt !== undefined) {
            if (!this.options.workspaceRegistry?.archivedSessionIds.includes(session.id)) {
                this.enqueue({
                    id: `${this.nodeId}:${session.id}:seq:${event.seq}:prompt`,
                    nodeId: this.nodeId,
                    kind: 'prompt',
                    sessionId: session.id,
                    seq: event.seq,
                    text: prompt.text,
                    ...(title === undefined ? {} : { title }),
                    createdAt: event.time,
                });
            }
            return;
        }
        const assistant = assistantTextMessageOf(event);
        if (assistant !== undefined) {
            this.enqueue({
                id: `${this.nodeId}:${session.id}:seq:${event.seq}:assistant`,
                nodeId: this.nodeId,
                kind: 'assistant',
                sessionId: session.id,
                seq: event.seq,
                text: assistant.text,
                turn: assistant.turn,
                ...(title === undefined ? {} : { title }),
                createdAt: event.time,
            });
            return;
        }
        const end = turnEndOf(event);
        if (end !== undefined) {
            if (end.kind === 'error') {
                this.enqueue({
                    id: `${this.nodeId}:${session.id}:turn:${end.turn}:error:${event.seq}`,
                    nodeId: this.nodeId,
                    kind: 'error',
                    sessionId: session.id,
                    seq: event.seq,
                    text: end.errorText ?? 'Session error',
                    turn: end.turn,
                    ...(title === undefined ? {} : { title }),
                    createdAt: event.time,
                });
            }
            else {
                const final = assistantTextMessageOfTurn(session.snapshotEvents(), end.turn);
                if (final !== undefined) {
                    this.enqueue({
                        id: `${this.nodeId}:${session.id}:turn:${end.turn}:done`,
                        nodeId: this.nodeId,
                        kind: 'turn-end',
                        sessionId: session.id,
                        seq: event.seq,
                        text: 'Turn completed.',
                        turn: end.turn,
                        notify: false,
                        final: { seq: final.seq, text: final.text },
                        ...(title === undefined ? {} : { title }),
                        createdAt: event.time,
                    });
                }
                else {
                    const now = this.options.now?.() ?? Date.now();
                    const previous = this.silentTurnNotices.get(session.id);
                    if (previous === undefined || now - previous >= 30_000) {
                        this.silentTurnNotices.set(session.id, now);
                        this.enqueue({
                            id: `${this.nodeId}:${session.id}:turn:${end.turn}:done`,
                            nodeId: this.nodeId,
                            kind: 'turn-end',
                            sessionId: session.id,
                            seq: event.seq,
                            text: 'Turn completed.',
                            turn: end.turn,
                            ...(title === undefined ? {} : { title }),
                            createdAt: event.time,
                        });
                    }
                }
            }
        }
    }
    /** Announce a newly created root session once; restored sessions are not re-announced. */
    sessionStarted(session) {
        if (this.stopped || !isRootSession(session))
            return;
        if (session.snapshotEvents().some((event) => event.type === 'session/end-seed'))
            return;
        const title = sessionTitleOf(this.options.sessionTitle?.get(session)?.title);
        this.enqueue({
            id: `${this.nodeId}:${session.id}:created`,
            nodeId: this.nodeId,
            kind: 'session-created',
            sessionId: session.id,
            seq: 0,
            ...(title === undefined ? {} : { title }),
            createdAt: this.options.now?.() ?? Date.now(),
        });
    }
    /** Mark a topic archived for its mapping without touching local data. */
    sessionArchived(sessionId) {
        if (this.stopped)
            return;
        this.enqueue({
            id: `${this.nodeId}:${sessionId}:archived`,
            nodeId: this.nodeId,
            kind: 'session-archived',
            sessionId,
            seq: 0,
            createdAt: this.options.now?.() ?? Date.now(),
        });
    }
    /** Flush events and interaction updates to the active Hub. */
    async tick() {
        if (this.stopped || this.ticking)
            return;
        this.ticking = true;
        try {
            this.pushTyping();
            await this.interactions.sync();
            if (this.store.events.length === 0)
                return;
            const batch = this.store.events.slice(0, 50);
            const response = await this.options.hub.call('hub.events', {
                nodeId: this.nodeId,
                events: batch,
            });
            const accepted = new Set(response.accepted);
            if (accepted.size > 0) {
                if (this.options.recovery !== undefined) {
                    try {
                        this.options.recovery.markAccepted([...accepted], 'active-hub');
                    }
                    catch (error) {
                        this.options.logger?.warn(`telegram mesh connector could not record event acknowledgement: ${messageOf(error)}`);
                    }
                }
                this.store.events = this.store.events.filter((event) => !accepted.has(event.id));
                this.save();
            }
        }
        catch {
            // No active Hub or a leader change: the durable local queue retries on the next tick.
        }
        finally {
            this.ticking = false;
        }
    }
    pushTyping() {
        if (this.stopped || this.options.controller === undefined)
            return;
        const now = this.options.now?.() ?? Date.now();
        for (const sessionId of this.activeTurns) {
            if (this.typingInFlight.has(sessionId))
                continue;
            const previous = this.typingSentAt.get(sessionId);
            if (previous !== undefined && now - previous < 4000)
                continue;
            this.typingSentAt.set(sessionId, now);
            this.typingInFlight.add(sessionId);
            void this.options.hub
                .call('hub.typing', { nodeId: this.nodeId, sessionId })
                .catch(() => undefined)
                .finally(() => this.typingInFlight.delete(sessionId));
        }
    }
    onQuestion(request, next) {
        return this.interactions.onQuestion(request, next);
    }
    onApproval(request, next) {
        return this.interactions.onApproval(request, next);
    }
    /** RPC entry point for local connector operations. */
    async handle(method, params, from) {
        const p = (params ?? {});
        try {
            switch (method) {
                case 'connector.status':
                    return await this.statusAsync(from);
                case 'connector.title':
                    return typeof p.sessionId === 'string' && p.sessionId.length > 0
                        ? await this.sessionTitle(p.sessionId, from)
                        : {};
                case 'connector.list':
                    return { sessions: await this.listSessions(from) };
                case 'connector.create':
                    return await this.create(p, from);
                case 'connector.prompt':
                    return await this.prompt(p, from);
                case 'connector.stop':
                    return await this.stopRun(p, from);
                default:
                    throw new MeshRpcError('unknown-method', `unknown connector method: ${method}`);
            }
        }
        catch (error) {
            if (error instanceof MeshRpcError)
                throw error;
            throw new MeshRpcError(errorCode(error) ?? 'connector-error', messageOf(error));
        }
    }
    stop() {
        this.stopped = true;
        this.interactions.stop();
    }
}
