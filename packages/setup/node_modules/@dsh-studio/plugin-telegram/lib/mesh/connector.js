/** Connector half running on every DSH Host: local authority plus a durable event queue. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';
import { blockedShareReason, decodeVoiceToWav, inlineImageMediaTypeOf, MAX_INBOUND_MEDIA_BYTES, MAX_OUTBOUND_FILE_BYTES, MAX_VOICE_SECONDS, sanitizeFileName, truncateCaption, } from '../media.js';
import { assistantTextMessageOf, assistantTextMessageOfTurn, isRootSession, openTurnOf, ownerPromptMessageOf, turnEndOf, } from '../surfaces.js';
import { ConnectorInteractions } from './connector-interactions.js';
import { sessionDisplayTitle, sessionTitleOf } from './protocol.js';
import { MeshRpcError } from './raft-transport.js';
const MAX_EVENTS = 2000;
const MAX_COMMANDS = 500;
function emptyStore() {
    return { schema: 1, events: [], commands: {} };
}
function loadStore(path) {
    try {
        if (!existsSync(path))
            return emptyStore();
        const value = JSON.parse(readFileSync(path, 'utf8'));
        if (value.schema !== 1 ||
            !Array.isArray(value.events) ||
            typeof value.commands !== 'object' ||
            value.commands === null) {
            return emptyStore();
        }
        return { schema: 1, events: [...value.events], commands: { ...value.commands } };
    }
    catch {
        return emptyStore();
    }
}
function saveStore(path, store) {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    renameSync(temp, path);
}
function argKey(value) {
    return JSON.stringify(value);
}
function sessionIdFor(requestId) {
    const hex = createHash('sha256').update(`telegram-mesh:${requestId}`).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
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
    store;
    silentTurnNotices = new Map();
    activeTurns = new Set();
    typingSentAt = new Map();
    typingInFlight = new Set();
    promptsInFlight = new Map();
    ticking = false;
    stopped = false;
    constructor(options) {
        this.options = options;
        this.nodeId = options.nodeId;
        this.label = options.label ?? options.nodeId;
        this.store = loadStore(options.statePath);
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
    save() {
        const keys = Object.keys(this.store.commands);
        if (keys.length > MAX_COMMANDS) {
            for (const key of keys.slice(0, keys.length - MAX_COMMANDS))
                delete this.store.commands[key];
        }
        if (this.store.events.length > MAX_EVENTS)
            this.store.events = this.store.events.slice(-MAX_EVENTS);
        try {
            saveStore(this.options.statePath, this.store);
        }
        catch (error) {
            this.options.logger?.warn(`telegram mesh connector state write failed: ${messageOf(error)}`);
        }
    }
    /** A command whose ledger record was not persisted must not run. */
    saveCommand() {
        saveStore(this.options.statePath, this.store);
        const keys = Object.keys(this.store.commands);
        if (keys.length > MAX_COMMANDS) {
            for (const key of keys.slice(0, keys.length - MAX_COMMANDS))
                delete this.store.commands[key];
        }
    }
    /** Stage one command record; roll the in-memory change back when its durable write fails. */
    commitCommand(key, record) {
        const previous = this.store.commands[key];
        this.store.commands[key] = record;
        try {
            this.saveCommand();
        }
        catch (error) {
            if (previous === undefined)
                delete this.store.commands[key];
            else
                this.store.commands[key] = previous;
            throw error;
        }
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
    async statusAsync() {
        const base = this.status();
        if (this.options.agentPresets === undefined)
            return base;
        try {
            const presets = await this.options.agentPresets.list();
            return {
                ...base,
                presets: presets.filter((preset) => preset.broken === undefined).map((preset) => preset.id),
            };
        }
        catch (error) {
            this.options.logger?.warn(`telegram mesh preset listing failed: ${messageOf(error)}`);
            return base;
        }
    }
    titleOf(sessionId) {
        const live = this.options.sessions?.get(sessionId);
        if (live === undefined)
            return undefined;
        return sessionTitleOf(this.options.sessionTitle?.get(live)?.title);
    }
    /** Resolve one session title without walking every cold session in the workspace. */
    async sessionTitle(sessionId) {
        const liveTitle = this.titleOf(sessionId);
        if (liveTitle !== undefined)
            return { title: liveTitle };
        if (this.options.sessionQuery?.readTitle !== undefined) {
            try {
                const title = sessionTitleOf((await this.options.sessionQuery.readTitle(sessionId))?.title);
                if (title !== undefined)
                    return { title };
            }
            catch {
                // An unreadable cold title falls back to the caller's short session label.
            }
        }
        return {};
    }
    coldSession(sessionId, snapshot) {
        return {
            id: sessionId,
            header: {
                ...(snapshot.session.origin === undefined ? {} : { origin: snapshot.session.origin }),
                ...(snapshot.session.isSeeded === undefined ? {} : { isSeeded: snapshot.session.isSeeded }),
                ...(snapshot.session.parentSession === undefined
                    ? {}
                    : { parentSession: snapshot.session.parentSession }),
            },
            snapshotEvents: () => snapshot.events,
        };
    }
    /** List local root sessions, including cold persisted sessions through the real DSH query API. */
    async listSessions() {
        const controller = this.options.controller;
        if (controller === undefined)
            return [];
        const listed = await controller.list({});
        const archived = new Set(this.options.workspaceRegistry?.archivedSessionIds ?? []);
        const rows = [];
        for (const item of listed.items) {
            if (item.origin === 'subagent' || item.parentSessionId !== undefined)
                continue;
            const live = this.options.sessions?.get(item.sessionId);
            let title;
            let cwd;
            if (live !== undefined) {
                if (!isRootSession(live))
                    continue;
                title = this.options.sessionTitle?.get(live)?.title;
            }
            else if (this.options.sessionQuery !== undefined) {
                const query = this.options.sessionQuery;
                let snapshot;
                try {
                    snapshot = await query.readSession(item.sessionId);
                }
                catch (error) {
                    this.options.logger?.warn(`telegram mesh cold session read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`);
                    // Without positive header evidence a cold fork must not be published as root.
                    continue;
                }
                const session = this.coldSession(item.sessionId, snapshot);
                if (!isRootSession(session))
                    continue;
                if (query.readTitle !== undefined) {
                    try {
                        title = (await query.readTitle(item.sessionId))?.title;
                    }
                    catch (error) {
                        this.options.logger?.warn(`telegram mesh cold title read failed for ${item.sessionId.slice(0, 8)}: ${messageOf(error)}`);
                    }
                }
                else {
                    title = this.options.sessionTitle?.get(session)?.title;
                }
            }
            else {
                continue;
            }
            rows.push({
                sessionId: item.sessionId,
                title: sessionDisplayTitle(item.sessionId, title),
                running: item.running === true,
                archived: archived.has(item.sessionId),
                ...(cwd === undefined ? {} : { cwd }),
            });
        }
        return rows;
    }
    async sessionExists(sessionId) {
        if (this.options.sessions?.get(sessionId) !== undefined)
            return true;
        try {
            const listed = await this.options.controller?.list({});
            return listed?.items.some((item) => item.sessionId === sessionId) === true;
        }
        catch {
            return false;
        }
    }
    /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
    async create(request) {
        const controller = this.options.controller;
        if (controller?.create === undefined)
            throw new Error('sessionController.create is unavailable on this machine');
        if (request.workspaceId !== undefined && request.cwd !== undefined)
            throw new Error('choose workspaceId or cwd, not both');
        const key = `create:${request.requestId}`;
        const keyArgs = argKey({
            workspaceId: request.workspaceId,
            cwd: request.cwd,
            agentPreset: request.agentPreset,
        });
        const existing = this.store.commands[key];
        if (existing?.status === 'done' && existing.argKey === keyArgs)
            return existing.result;
        let sessionId = existing?.argKey === keyArgs ? existing.sessionId : undefined;
        if (sessionId === undefined) {
            sessionId = sessionIdFor(request.requestId);
            this.commitCommand(key, { status: 'attempted', argKey: keyArgs, sessionId });
        }
        if (existing?.status === 'attempted' && (await this.sessionExists(sessionId))) {
            const result = { sessionId };
            this.commitCommand(key, { status: 'done', argKey: keyArgs, sessionId, result });
            return result;
        }
        const created = await controller.create({
            sessionId,
            ...(request.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }),
            ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
            ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        });
        const result = { sessionId: created.sessionId };
        this.commitCommand(key, {
            status: 'done',
            argKey: keyArgs,
            sessionId: result.sessionId,
            result,
        });
        return result;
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
    /** Share one in-flight admission per request id so retries do not repeat media work. */
    async prompt(request) {
        const running = this.promptsInFlight.get(request.requestId);
        if (running !== undefined)
            return await running;
        const run = this.runPrompt(request).finally(() => {
            if (this.promptsInFlight.get(request.requestId) === run) {
                this.promptsInFlight.delete(request.requestId);
            }
        });
        this.promptsInFlight.set(request.requestId, run);
        return await run;
    }
    /** Admit one prompt with optional Telegram media, requiring a true durable flush. */
    async runPrompt(request) {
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
        if (this.options.workspaceRegistry?.archivedSessionIds.includes(request.sessionId) === true) {
            return {
                accepted: true,
                outcome: 'rejected',
                notice: 'This session is archived; unarchive it on its machine before sending new prompts.',
            };
        }
        const key = `prompt:${request.requestId}`;
        const keyArgs = argKey({
            sessionId: request.sessionId,
            text: request.text,
            ...(request.media === undefined ? {} : { media: request.media }),
        });
        const existing = this.store.commands[key];
        if (existing?.status === 'done' && existing.argKey === keyArgs)
            return existing.result;
        if (!(await this.sessionExists(request.sessionId))) {
            const result = {
                accepted: true,
                outcome: 'rejected',
                notice: 'The session no longer exists on this machine.',
            };
            this.commitCommand(key, { status: 'done', argKey: keyArgs, result });
            return result;
        }
        this.commitCommand(key, {
            ...(existing ?? { argKey: keyArgs }),
            status: 'attempted',
            argKey: keyArgs,
        });
        // Keep media work below the Hub's 180 s prompt RPC deadline.
        const signal = AbortSignal.timeout(170_000);
        let content;
        try {
            content = await this.promptContent(request.sessionId, request.text, request.media, signal);
        }
        catch (error) {
            const code = errorCode(error);
            if (code === 'network' ||
                code === 'server' ||
                code === 'rate-limited' ||
                code === 'timeout') {
                throw error;
            }
            const result = {
                accepted: true,
                outcome: 'rejected',
                notice: messageOf(error).slice(0, 1000),
            };
            this.commitCommand(key, { status: 'done', argKey: keyArgs, result });
            return result;
        }
        try {
            await controller.prompt({
                requestId: request.requestId,
                sessionId: request.sessionId,
                mode: 'queue',
                content,
            }, signal);
        }
        catch (error) {
            if (errorCode(error) === 'session/not-found') {
                const result = {
                    accepted: true,
                    outcome: 'rejected',
                    notice: 'The session no longer exists on this machine.',
                };
                this.commitCommand(key, { status: 'done', argKey: keyArgs, result });
                return result;
            }
            if (errorCode(error) === 'session/attachment-invalid') {
                const result = {
                    accepted: true,
                    outcome: 'rejected',
                    notice: messageOf(error).slice(0, 1000),
                };
                this.commitCommand(key, { status: 'done', argKey: keyArgs, result });
                return result;
            }
            throw error;
        }
        const session = sessions.get(request.sessionId);
        if (session === undefined)
            throw new Error('the admitted session detached before its flush');
        if (!(await sessions.flush(session)))
            throw new Error('the session flush did not commit');
        const result = { accepted: true, outcome: 'delivered' };
        this.commitCommand(key, { status: 'done', argKey: keyArgs, result });
        return result;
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
        const mimeType = name.toLowerCase().endsWith('.gif') ? 'image/gif' : undefined;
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
    async stopRun(request) {
        const controller = this.options.controller;
        if (controller === undefined)
            return { stopped: false, notice: 'The session service is unavailable.' };
        const key = `stop:${request.requestId}`;
        const keyArgs = argKey({ sessionId: request.sessionId });
        const existing = this.store.commands[key];
        if (existing?.status === 'done' && existing.argKey === keyArgs)
            return existing.result;
        const live = this.options.sessions?.get(request.sessionId);
        const currentTurn = live === undefined ? undefined : openTurnOf(live.snapshotEvents());
        const retryRecord = existing?.status === 'attempted' && existing.argKey === keyArgs ? existing : undefined;
        if (retryRecord !== undefined &&
            (retryRecord.turn === undefined || retryRecord.turn === null)) {
            const result = {
                stopped: false,
                notice: 'The earlier stop request observed no live turn.',
            };
            this.commitCommand(key, { status: 'done', argKey: keyArgs, turn: null, result });
            return result;
        }
        if (retryRecord !== undefined && retryRecord.turn !== currentTurn) {
            const result = {
                stopped: true,
                notice: 'Stop was already applied to the earlier turn.',
            };
            this.commitCommand(key, {
                status: 'done',
                argKey: keyArgs,
                turn: retryRecord.turn,
                result,
            });
            return result;
        }
        const turn = retryRecord === undefined ? (currentTurn ?? null) : retryRecord.turn;
        this.commitCommand(key, {
            status: 'attempted',
            argKey: keyArgs,
            turn,
        });
        let result;
        try {
            controller.cancel({ sessionId: request.sessionId });
            result = { stopped: true, notice: 'Stop requested for the current turn.' };
        }
        catch (error) {
            if (errorCode(error) === 'session/not-found' ||
                /not found|not attached/i.test(messageOf(error))) {
                result = { stopped: false, notice: 'No live turn on this machine.' };
            }
            else {
                throw error;
            }
        }
        this.commitCommand(key, {
            status: 'done',
            argKey: keyArgs,
            turn,
            result,
        });
        return result;
    }
    enqueue(event) {
        if (this.store.events.some((item) => item.id === event.id))
            return;
        this.store.events.push(event);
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
    async handle(method, params) {
        const p = (params ?? {});
        try {
            switch (method) {
                case 'connector.status':
                    return await this.statusAsync();
                case 'connector.title':
                    return typeof p.sessionId === 'string' && p.sessionId.length > 0
                        ? await this.sessionTitle(p.sessionId)
                        : {};
                case 'connector.list':
                    return { sessions: await this.listSessions() };
                case 'connector.create':
                    return await this.create(p);
                case 'connector.prompt':
                    return await this.prompt(p);
                case 'connector.stop':
                    return await this.stopRun(p);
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
