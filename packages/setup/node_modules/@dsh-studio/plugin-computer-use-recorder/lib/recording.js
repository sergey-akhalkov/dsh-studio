import { rename, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { CAPTURE_METHOD, frameDurationMs, REPORT_LEASE_MS, } from './contracts.js';
import { errorView, RecorderError } from './errors.js';
import { buildCaptureArgs, inspectStage } from './media.js';
import { choosePreview, eligiblePreviews, previewHealthy, samePreview, } from './preview.js';
import { qualifyRuntime } from './runtime.js';
import { discardPublished, discardStaging, newRecordingId, prepareRecordingDirs, publishRecording, recordingPaths, recoverAbandonedStaging, removeLosslessMaster, writeMetadata, } from './storage.js';
const TERMINAL_CACHE_MS = 15 * 60_000;
const MAX_TERMINAL_RECORDS = 128;
function ownerOf(exec) {
    const agent = exec?.agent;
    const ownerId = String(agent?.id ?? agent?.session?.id ?? '');
    const workspace = agent?.session?.header?.cwd;
    return { ownerId, workspace };
}
function sameArgs(a, b) {
    return (a.operation === b.operation &&
        a.target === b.target &&
        a.maxDurationSeconds === b.maxDurationSeconds &&
        a.maxOutputBytes === b.maxOutputBytes);
}
function sameWindowGeometry(a, b) {
    return (Math.abs(a.screenX - b.screenX) < 0.5 &&
        Math.abs(a.screenY - b.screenY) < 0.5 &&
        Math.abs(a.outerWidth - b.outerWidth) < 0.5 &&
        Math.abs(a.outerHeight - b.outerHeight) < 0.5 &&
        Math.abs(a.innerWidth - b.innerWidth) < 0.5 &&
        Math.abs(a.innerHeight - b.innerHeight) < 0.5 &&
        Math.abs(a.dpr - b.dpr) < 0.001);
}
export class RecordingManager {
    #deps;
    #records = new Map();
    #requests = new Map();
    #now;
    #sleep;
    #disposed = false;
    constructor(deps) {
        this.#deps = deps;
        this.#now = deps.now ?? Date.now;
        this.#sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    }
    #config() {
        const config = this.#deps.config;
        return typeof config === 'function' ? config() : config;
    }
    async execute(args, exec) {
        if (args.operation === 'start')
            return this.#start(args, exec);
        if (args.operation === 'status')
            return this.#status(args, exec);
        if (args.operation === 'stop')
            return this.#stop(args, exec);
        if (args.operation === 'cancel')
            return this.#cancel(args, exec);
        throw new RecorderError('invalid_operation', 'operation must be start, status, stop, or cancel');
    }
    async #start(args, exec) {
        if (this.#disposed)
            throw new RecorderError('plugin_disposed', 'Recorder plugin is disposed.');
        this.#prune(this.#now());
        const config = this.#config();
        if (typeof args.requestId !== 'string' ||
            args.requestId.trim() === '' ||
            args.requestId.length > 128) {
            throw new RecorderError('invalid_request', 'start requires a non-empty requestId.');
        }
        const { ownerId, workspace: headerCwd } = ownerOf(exec);
        if (ownerId === '')
            throw new RecorderError('no_session', 'Recording requires an invoking DSH session.');
        const workspace = this.#deps.workingDirectory?.(exec.agent) ?? headerCwd;
        if (!workspace)
            throw new RecorderError('no_workspace', 'Recording requires an invoking workspace.');
        const requestKey = `${ownerId}:${args.requestId}`;
        const prior = this.#requests.get(requestKey);
        if (prior) {
            if (!sameArgs(prior.args, args))
                throw new RecorderError('request_conflict', 'requestId was reused with different arguments.');
            const record = this.#records.get(prior.recordingId);
            if (record)
                return this.#view(record);
        }
        const configuredDuration = config.maxDurationSeconds;
        const requestedDuration = args.maxDurationSeconds;
        if (requestedDuration !== undefined &&
            (!Number.isInteger(requestedDuration) || requestedDuration < 1)) {
            throw new RecorderError('invalid_limit', 'maxDurationSeconds must be a positive integer.');
        }
        if (configuredDuration !== undefined &&
            requestedDuration !== undefined &&
            requestedDuration > configuredDuration) {
            throw new RecorderError('invalid_limit', `maxDurationSeconds cannot exceed the configured ${configuredDuration} seconds.`);
        }
        const duration = requestedDuration ?? configuredDuration;
        const maxBytes = args.maxOutputBytes ?? config.maxOutputBytes;
        if (!Number.isInteger(maxBytes) || maxBytes < 65536 || maxBytes > config.maxOutputBytes) {
            throw new RecorderError('invalid_limit', `maxOutputBytes must be from 65536 to ${config.maxOutputBytes}.`);
        }
        if (this.#active().some((item) => item.ownerId === ownerId)) {
            throw new RecorderError('already_active', 'This session already has an active recording.');
        }
        if (this.#active().length >= config.maxConcurrentRecordings) {
            throw new RecorderError('capacity_exhausted', 'The Host recording limit is reached.');
        }
        const runtime = await this.#deps.runtime.resolve();
        await qualifyRuntime(runtime, this.#deps.runner);
        await recoverAbandonedStaging(workspace).catch(() => undefined);
        const selected = await this.#waitForPreflight(ownerId, args.target);
        const geometry = await this.#resolveGeometry(selected);
        if (this.#active().some((item) => item.rendererId === selected.report.rendererId)) {
            throw new RecorderError('renderer_busy', 'This DSH Desktop renderer already has an active recording.');
        }
        const id = newRecordingId();
        const paths = recordingPaths(workspace, id);
        await prepareRecordingDirs(paths);
        const stagePart = join(paths.stagingDir, 'capture.mkv.part');
        const record = {
            id,
            ownerId,
            sessionId: ownerId,
            rendererId: selected.report.rendererId,
            targetSelector: selected.preview.selector,
            targetLabel: selected.preview.label,
            state: 'starting',
            createdAt: this.#now(),
            paths,
            runtime,
            geometry,
            preview: selected.preview,
            window: { ...selected.report.window },
            config,
            cleanup: [],
            cadence: {
                presentedFps: selected.preview.presentedFps ?? 0,
                maxGapMs: selected.preview.maxGapMs ?? 0,
            },
            durationMs: duration,
            attempts: [],
        };
        this.#records.set(id, record);
        this.#requests.set(requestKey, { args: { ...args }, recordingId: id });
        try {
            const argsFfmpeg = buildCaptureArgs(geometry.hwnd, geometry.crop, stagePart, config, duration);
            record.process = this.#deps.runner.spawn(runtime.ffmpeg, argsFfmpeg, { cwd: paths.workspace });
            void record.process.exited.then((result) => {
                record.exitStatus = result;
            });
            record.process.stderr?.resume?.();
            await this.#waitCaptureReady(record, stagePart);
            record.startedAt = this.#now();
            record.state = 'recording';
            record.monitor = setInterval(() => {
                void this.#tick(record);
            }, 250);
            record.monitor.unref?.();
            return this.#view(record);
        }
        catch (error) {
            await this.#fail(record, errorView(error));
            throw error;
        }
    }
    async #status(args, exec) {
        const { ownerId } = ownerOf(exec);
        if (args.recordingId !== undefined) {
            const record = this.#owned(args.recordingId, ownerId);
            return record
                ? this.#view(record)
                : {
                    error: {
                        code: 'access_denied',
                        message: 'Recording is unknown or owned by another session.',
                    },
                };
        }
        const now = this.#now();
        let runtimeReason;
        try {
            await this.#deps.runtime.resolve();
        }
        catch (error) {
            runtimeReason = error instanceof Error ? error.message : String(error);
        }
        const reports = this.#deps.reports.latest(ownerId, REPORT_LEASE_MS, now);
        const eligible = eligiblePreviews(reports, ownerId, now);
        const previews = eligible.map((item) => ({
            selector: item.preview.selector,
            label: item.preview.label,
            width: item.preview.rect.width,
            height: item.preview.rect.height,
            presentedFps: item.preview.presentedFps,
        }));
        const available = runtimeReason === undefined && eligible.length > 0;
        return {
            operation: 'status',
            availability: {
                available,
                platform: this.#deps.runtime.platform,
                ...(runtimeReason !== undefined
                    ? { reason: runtimeReason }
                    : eligible.length === 0
                        ? {
                            reason: 'A visible, stable, unobscured preview for the invoking session is required.',
                        }
                        : {}),
            },
            previews,
            targets: previews,
            limits: {
                ...(this.#config().maxDurationSeconds === undefined
                    ? {}
                    : { maxDurationSeconds: this.#config().maxDurationSeconds }),
                maxOutputBytes: this.#config().maxOutputBytes,
            },
        };
    }
    async #stop(args, exec) {
        if (args.recordingId === undefined)
            throw new RecorderError('invalid_request', 'stop requires recordingId.');
        const { ownerId } = ownerOf(exec);
        const record = this.#owned(args.recordingId, ownerId);
        if (!record)
            throw new RecorderError('access_denied', 'Recording is unknown or owned by another session.');
        if (record.stopPromise)
            return record.stopPromise;
        if (record.state === 'saved' || record.state === 'cancelled' || record.state === 'failed')
            return this.#view(record);
        record.stopPromise = this.#finalize(record);
        return record.stopPromise;
    }
    async #cancel(args, exec) {
        if (args.recordingId === undefined)
            throw new RecorderError('invalid_request', 'cancel requires recordingId.');
        const { ownerId } = ownerOf(exec);
        const record = this.#owned(args.recordingId, ownerId);
        if (!record)
            throw new RecorderError('access_denied', 'Recording is unknown or owned by another session.');
        if (record.state === 'saved')
            return this.#view(record);
        if (record.state === 'cancelled' || record.state === 'failed')
            return this.#view(record);
        this.#requestCancel(record);
        await this.#awaitCancel(record);
        this.#prune(this.#now());
        return this.#view(record);
    }
    #requestCancel(record) {
        if (record.state === 'saved')
            return false;
        record.state = 'cancelled';
        record.finalizeAbort?.abort();
        if (record.monitor)
            clearInterval(record.monitor);
        return true;
    }
    async #awaitCancel(record) {
        const pending = record.stopPromise;
        await this.#stopCapture(record);
        if (pending)
            await pending.catch(() => undefined);
        record.cleanup.push(...(await discardStaging(record.paths)));
        record.finishedAt ??= this.#now();
    }
    async #discardCancelled(record) {
        if (record.monitor)
            clearInterval(record.monitor);
        await this.#stopCapture(record);
        record.cleanup.push(...(await discardStaging(record.paths)));
        record.finishedAt ??= this.#now();
        this.#prune(this.#now());
        return this.#view(record);
    }
    async #finalize(record) {
        const abort = new AbortController();
        record.finalizeAbort = abort;
        try {
            record.state = 'finalizing';
            if (record.monitor)
                clearInterval(record.monitor);
            const capture = await this.#stopCapture(record);
            if (record.state === 'cancelled' || abort.signal.aborted)
                return await this.#discardCancelled(record);
            if (!capture || capture.code !== 0) {
                throw new RecorderError('capture_failed', capture?.stderr.trim() || 'Capture process ended without a complete file.');
            }
            const finalReports = this.#deps.reports.latest(record.sessionId, REPORT_LEASE_MS, this.#now());
            const finalStored = finalReports.find((item) => item.report.rendererId === record.rendererId);
            const finalPreview = finalStored?.report.previews.find((item) => item.selector === record.targetSelector);
            if (!finalStored ||
                !finalStored.report.documentVisible ||
                (record.window !== undefined &&
                    !sameWindowGeometry(record.window, finalStored.report.window)) ||
                !finalPreview ||
                !previewHealthy(finalPreview) ||
                (record.preview !== undefined && !samePreview(record.preview, finalPreview))) {
                throw new RecorderError('preview_changed', 'Preview health could not be confirmed before finalization.');
            }
            const stagePart = join(record.paths.stagingDir, 'capture.mkv.part');
            const stage = join(record.paths.stagingDir, 'capture.mkv');
            const info = await stat(stagePart).catch(() => undefined);
            if (!info || info.size === 0)
                throw new RecorderError('capture_empty', 'No captured video was written.');
            if (info.size > record.config.maxStagingBytes) {
                throw new RecorderError('staging_limit', 'Captured staging exceeds its byte limit.');
            }
            await rename(stagePart, stage);
            const elapsed = Math.max(frameDurationMs(record.config.frameRate), (record.finishedAt ?? this.#now()) - (record.startedAt ?? record.createdAt));
            const frameMs = frameDurationMs(record.config.frameRate);
            const inspection = await inspectStage(this.#deps.runner, record.runtime.ffmpeg, stage, record.config.frameRate, abort.signal);
            if (record.state === 'cancelled' || abort.signal.aborted)
                return await this.#discardCancelled(record);
            if (inspection.allBlack) {
                throw new RecorderError('capture_invalid', 'Capture contains only synthetic black or invalid frames.');
            }
            const trimStartMs = inspection.trimStartMs;
            const availableDurationMs = inspection.durationMs !== undefined
                ? inspection.durationMs - trimStartMs
                : elapsed - trimStartMs;
            const expectedDurationMs = Math.max(frameMs, Math.round(availableDurationMs / frameMs) * frameMs);
            const geometry = record.geometry;
            const fixed = record.config.outputSizeMode === 'fixed';
            const outputWidth = fixed
                ? record.config.outputWidth
                : Math.max(2, Math.floor(geometry.crop.width / 2) * 2);
            const outputHeight = fixed
                ? record.config.outputHeight
                : Math.max(2, Math.floor(geometry.crop.height / 2) * 2);
            const encoded = await this.#deps.encoder.encode({
                ffmpeg: record.runtime.ffmpeg,
                stagePath: stage,
                outputPath: record.paths.video,
                sourceWidth: Math.round(geometry.crop.width),
                sourceHeight: Math.round(geometry.crop.height),
                expectedDurationMs,
                trimStartMs,
                frameRate: record.config.frameRate,
                maxOutputBytes: record.config.maxOutputBytes,
                outputWidth,
                outputHeight,
                maxAttempts: record.config.maxEncodeAttempts,
                deadlineMs: record.config.finalizationTimeoutMs,
                signal: abort.signal,
            });
            if (record.state === 'cancelled' || abort.signal.aborted)
                return await this.#discardCancelled(record);
            record.attempts = encoded.attempts;
            const metadata = {
                schemaVersion: 2,
                recordingId: record.id,
                captureMethod: CAPTURE_METHOD,
                artifact: 'recording.mp4',
                mimeType: 'video/mp4',
                codec: 'h264',
                width: encoded.width,
                height: encoded.height,
                fps: record.config.frameRate,
                logicalFrames: Math.max(1, Math.round(encoded.durationMs / frameMs)),
                frames: encoded.frames,
                durationMs: encoded.durationMs,
                bytes: encoded.bytes,
                maxOutputBytes: record.config.maxOutputBytes,
                sourceWidth: Math.round(geometry.crop.width),
                sourceHeight: Math.round(geometry.crop.height),
                adaptation: encoded.attempts,
                cadence: record.cadence,
                completionReason: 'stopped',
                pluginVersion: this.#deps.version ?? '0.0.0',
                dshVersion: this.#deps.dshVersion ?? 'unknown',
            };
            await writeMetadata(record.paths, metadata);
            await removeLosslessMaster(record.paths);
            if (record.state === 'cancelled' || abort.signal.aborted)
                return await this.#discardCancelled(record);
            const publish = this.#deps.publish ?? publishRecording;
            const video = await publish(record.paths, abort.signal);
            if (record.state === 'cancelled' || abort.signal.aborted) {
                const errors = await discardPublished(record.paths);
                if (errors.length > 0) {
                    record.cleanup.push(...errors);
                    record.error = {
                        code: 'publication_cleanup_failed',
                        message: `Cancelled publication could not be removed: ${errors.join('; ')}`,
                    };
                }
                return await this.#discardCancelled(record);
            }
            record.state = 'saved';
            record.finishedAt = this.#now();
            record.view = {
                recordingId: record.id,
                state: 'saved',
                operation: 'stop',
                elapsedMs: encoded.durationMs,
                output: {
                    video,
                    metadata: join(record.paths.finalDir, 'recording.json'),
                    bytes: encoded.bytes,
                    width: encoded.width,
                    height: encoded.height,
                    durationMs: encoded.durationMs,
                    frames: encoded.frames,
                    attempts: encoded.attempts,
                },
            };
            this.#prune(this.#now());
            return record.view;
        }
        catch (error) {
            const failure = errorView(error);
            if (record.state === 'cancelled') {
                if (failure.code === 'cleanup_failed' ||
                    failure.code === 'master_cleanup_failed' ||
                    failure.code === 'publication_cleanup_failed') {
                    record.error = failure;
                    if (failure.code === 'publication_cleanup_failed') {
                        record.cleanup.push(record.paths.finalDir);
                    }
                }
                return await this.#discardCancelled(record);
            }
            await this.#fail(record, failure);
            return this.#view(record);
        }
        finally {
            if (record.finalizeAbort === abort)
                record.finalizeAbort = undefined;
        }
    }
    async #fail(record, error) {
        if (record.state === 'saved')
            return;
        record.error = error;
        if (record.state !== 'cancelled')
            record.state = 'failed';
        record.finalizeAbort?.abort();
        if (record.monitor)
            clearInterval(record.monitor);
        await this.#stopCapture(record);
        record.cleanup.push(...(await discardStaging(record.paths)));
        record.finishedAt = this.#now();
        this.#prune(this.#now());
    }
    async #stopCapture(record) {
        if (!record.process)
            return undefined;
        if (!record.capturePromise) {
            const process = record.process;
            record.capturePromise = (async () => {
                try {
                    process.stdin?.write('q');
                    process.stdin?.end();
                }
                catch {
                    // The process may already be gone.
                }
                const stopped = await Promise.race([
                    process.exited,
                    this.#sleep(5_000).then(() => undefined),
                ]);
                if (stopped === undefined) {
                    process.kill();
                    await process.exited;
                }
            })();
        }
        await record.capturePromise;
        return record.exitStatus ?? record.process.exited.catch(() => undefined);
    }
    async #waitCaptureReady(record, stagePart) {
        const deadline = this.#now() + 5_000;
        const stdout = record.process?.stdout;
        if (stdout) {
            await new Promise((resolve, reject) => {
                let text = '';
                let settled = false;
                const finish = (error) => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    stdout.removeListener('data', onData);
                    stdout.resume?.();
                    if (error)
                        reject(error);
                    else
                        resolve();
                };
                const onData = (chunk) => {
                    text = (text + String(chunk)).slice(-8_192);
                    if (/frame=\s*[1-9]\d*/u.test(text))
                        finish();
                };
                const timer = setTimeout(() => {
                    finish(new RecorderError('capture_timeout', 'Capture did not produce a first frame in time.'));
                }, Math.max(1, deadline - this.#now()));
                stdout.setEncoding?.('utf8');
                stdout.on('data', onData);
                stdout.resume?.();
                void record.process?.exited.then((result) => {
                    if (!settled) {
                        finish(new RecorderError('capture_failed', result.stderr.trim() || 'Capture process exited before recording began.'));
                    }
                });
            });
            return;
        }
        while (this.#now() < deadline) {
            await this.#sleep(100);
            if (record.exitStatus) {
                throw new RecorderError('capture_failed', record.exitStatus.stderr.trim() || 'Capture process exited before recording began.');
            }
            const info = await stat(stagePart).catch(() => undefined);
            if (info && info.size > 0)
                return;
        }
        throw new RecorderError('capture_timeout', 'Capture did not produce a first frame in time.');
    }
    async #waitForPreflight(sessionId, target) {
        const deadline = this.#now() + this.#config().preflightTimeoutMs;
        let first;
        while (this.#now() < deadline) {
            const reports = this.#deps.reports.latest(sessionId, REPORT_LEASE_MS, this.#now());
            const selection = choosePreview(reports, sessionId, this.#now(), target);
            if (selection.kind === 'target_required') {
                const choices = selection.choices
                    .map((item) => `${item.selector} (${item.label})`)
                    .join(', ');
                throw new RecorderError('target_required', `Several previews are eligible; pass target as one of: ${choices}`);
            }
            if (selection.kind === 'selected') {
                if (!first) {
                    first = selection.value;
                }
                else if (first.report.rendererId === selection.value.report.rendererId &&
                    samePreview(first.preview, selection.value.preview) &&
                    previewHealthy(selection.value.preview)) {
                    await this.#sleep(500);
                    const again = this.#deps.reports.latest(sessionId, REPORT_LEASE_MS, this.#now());
                    const confirmed = choosePreview(again, sessionId, this.#now(), first.preview.selector);
                    if (confirmed.kind === 'selected' &&
                        confirmed.value.report.rendererId === first.report.rendererId &&
                        samePreview(first.preview, confirmed.value.preview) &&
                        previewHealthy(confirmed.value.preview)) {
                        return confirmed.value;
                    }
                    first = undefined;
                }
                else {
                    first = selection.value;
                }
            }
            await this.#sleep(100);
        }
        throw new RecorderError(this.#deps.runtime.platform !== 'win32' ? 'unsupported_platform' : 'preview_unavailable', 'A visible, stable, unobscured, streaming preview for the invoking session with adequate cadence is required.');
    }
    async #resolveGeometry(selected) {
        const windows = await this.#deps.locator.listWindows();
        const report = selected.report;
        const dpr = report.window.dpr > 0 ? report.window.dpr : 1;
        const rect = selected.preview.rect;
        const expectedOuterW = report.window.outerWidth * dpr;
        const expectedOuterH = report.window.outerHeight * dpr;
        const expectedX = report.window.screenX * dpr;
        const expectedY = report.window.screenY * dpr;
        const expectedExe = basename(process.execPath).toLowerCase();
        const isDshExecutable = (window) => {
            const exe = basename(window.executablePath).toLowerCase();
            return exe === expectedExe || exe.includes('deepseek');
        };
        const matches = (window) => {
            if (!window.visible || window.minimized)
                return false;
            if (window.clientWidth < rect.x * dpr + rect.width * dpr - 2)
                return false;
            if (window.clientHeight < rect.y * dpr + rect.height * dpr - 2)
                return false;
            const chrome = window.className.includes('Chrome_WidgetWin');
            const sizeOk = Math.abs(window.clientWidth - expectedOuterW) <= Math.max(80, expectedOuterW * 0.25) ||
                Math.abs(window.clientHeight - expectedOuterH) <= Math.max(80, expectedOuterH * 0.25) ||
                Math.abs(window.clientWidth - report.window.innerWidth * dpr) <=
                    Math.max(80, report.window.innerWidth * dpr * 0.25) ||
                Math.abs(window.clientHeight - report.window.innerHeight * dpr) <=
                    Math.max(80, report.window.innerHeight * dpr * 0.25);
            const positionOk = Math.abs(window.clientX - expectedX) <= 160 && Math.abs(window.clientY - expectedY) <= 160;
            return chrome && sizeOk && positionOk && isDshExecutable(window);
        };
        let candidates = windows.filter(matches);
        if (candidates.length === 0) {
            candidates = windows.filter((window) => window.visible &&
                !window.minimized &&
                window.className.includes('Chrome_WidgetWin') &&
                isDshExecutable(window) &&
                Math.abs(window.clientX - expectedX) <= 160 &&
                Math.abs(window.clientY - expectedY) <= 160 &&
                window.clientWidth >= rect.width * dpr &&
                window.clientHeight >= rect.height * dpr);
        }
        if (candidates.length !== 1) {
            throw new RecorderError('window_mapping_unavailable', candidates.length === 0
                ? 'No capturable DSH Desktop window matched the renderer.'
                : 'Several DSH windows are ambiguous.');
        }
        const window = candidates[0];
        const previewCrop = {
            x: Math.max(0, Math.round(rect.x * dpr)),
            y: Math.max(0, Math.round(rect.y * dpr)),
            width: Math.max(2, Math.round(rect.width * dpr)),
            height: Math.max(2, Math.round(rect.height * dpr)),
        };
        if (previewCrop.x + previewCrop.width > window.clientWidth + 2 ||
            previewCrop.y + previewCrop.height > window.clientHeight + 2) {
            throw new RecorderError('geometry_unverifiable', 'Preview lies outside the DSH client area.');
        }
        const crop = {
            x: 0,
            y: 0,
            width: window.clientWidth,
            height: window.clientHeight,
        };
        const pixels = crop.width * crop.height;
        if (pixels > this.#config().maxCapturePixels) {
            throw new RecorderError('capture_too_large', 'Window exceeds the capture pixel limit.');
        }
        return {
            hwnd: window.hwnd,
            crop,
            sourceWidth: crop.width,
            sourceHeight: crop.height,
        };
    }
    async #tick(record) {
        if (record.state !== 'recording' || record.checking || this.#disposed)
            return;
        record.checking = true;
        try {
            const now = this.#now();
            if (record.durationMs !== undefined &&
                record.startedAt !== undefined &&
                now - record.startedAt > record.durationMs * 1000) {
                await this.#fail(record, {
                    code: 'duration_limit',
                    message: 'Recording exceeded its duration limit.',
                });
                return;
            }
            if (record.exitStatus && record.state === 'recording') {
                await this.#fail(record, {
                    code: 'capture_failed',
                    message: record.exitStatus.stderr.trim() || 'Capture process exited unexpectedly.',
                });
                return;
            }
            const reports = this.#deps.reports.latest(record.sessionId, REPORT_LEASE_MS, now);
            const stored = reports.find((item) => item.report.rendererId === record.rendererId);
            if (!stored || !stored.report.documentVisible) {
                await this.#fail(record, {
                    code: 'preview_unavailable',
                    message: 'The DSH preview observer stopped reporting.',
                });
                return;
            }
            if (record.window && !sameWindowGeometry(record.window, stored.report.window)) {
                await this.#fail(record, {
                    code: 'geometry_changed',
                    message: 'The DSH window moved, resized, or changed display scale during recording.',
                });
                return;
            }
            const preview = stored.report.previews.find((item) => item.selector === record.targetSelector);
            if (!preview || !previewHealthy(preview)) {
                await this.#fail(record, {
                    code: 'preview_changed',
                    message: 'The preview is hidden, obscured, changed, hovered, or has insufficient cadence.',
                });
                return;
            }
            if (record.preview && !samePreview(record.preview, preview)) {
                await this.#fail(record, {
                    code: 'geometry_changed',
                    message: 'The preview moved or resized during recording.',
                });
                return;
            }
            record.cadence = {
                presentedFps: Math.min(record.cadence.presentedFps, preview.presentedFps ?? 0),
                maxGapMs: Math.max(record.cadence.maxGapMs, preview.maxGapMs ?? 0),
            };
        }
        finally {
            record.checking = false;
        }
    }
    #active() {
        return [...this.#records.values()].filter((item) => ['starting', 'recording', 'finalizing'].includes(item.state));
    }
    #prune(now) {
        const terminal = [...this.#records.values()]
            .filter((item) => item.state === 'saved' || item.state === 'cancelled' || item.state === 'failed')
            .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt));
        let excess = this.#records.size - MAX_TERMINAL_RECORDS;
        for (const record of terminal) {
            const expired = now - (record.finishedAt ?? record.createdAt) > TERMINAL_CACHE_MS;
            if (excess <= 0 && !expired)
                continue;
            this.#records.delete(record.id);
            for (const [key, request] of this.#requests) {
                if (request.recordingId === record.id)
                    this.#requests.delete(key);
            }
            excess -= 1;
        }
    }
    #owned(recordingId, ownerId) {
        const record = this.#records.get(recordingId);
        return record && record.ownerId === ownerId ? record : undefined;
    }
    #view(record) {
        if (record.view)
            return record.view;
        return {
            recordingId: record.id,
            state: record.state,
            ...(record.startedAt !== undefined
                ? { elapsedMs: Math.max(0, this.#now() - record.startedAt) }
                : {}),
            limits: {
                ...(record.durationMs === undefined ? {} : { maxDurationSeconds: record.durationMs }),
                maxOutputBytes: record.config.maxOutputBytes,
            },
            ...(record.error !== undefined ? { error: record.error } : {}),
            ...(record.cleanup.length > 0 ? { cleanup: record.cleanup } : {}),
        };
    }
    async cancelSession(sessionId) {
        const records = [];
        for (const record of this.#active()) {
            if (record.sessionId !== sessionId && record.ownerId !== sessionId)
                continue;
            if (this.#requestCancel(record))
                records.push(record);
        }
        await Promise.all(records.map((record) => this.#awaitCancel(record)));
    }
    async dispose() {
        this.#disposed = true;
        const records = [];
        for (const record of this.#active()) {
            if (this.#requestCancel(record))
                records.push(record);
        }
        await Promise.all(records.map((record) => this.#awaitCancel(record)));
    }
}
