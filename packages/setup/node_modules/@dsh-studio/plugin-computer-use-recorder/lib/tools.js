import { TOOL_NAME } from './contracts.js';
const JSON_OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
};
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : {};
}
const ALLOWED_KEYS = new Set([
    'operation',
    'requestId',
    'recordingId',
    'target',
    'maxDurationSeconds',
    'maxOutputBytes',
]);
export function parseRecorderArgs(raw) {
    const value = record(raw);
    for (const key of Object.keys(value)) {
        if (!ALLOWED_KEYS.has(key)) {
            throw new Error(`computer_recording does not accept ${key}`);
        }
    }
    const operation = value.operation;
    if (operation !== 'start' &&
        operation !== 'status' &&
        operation !== 'stop' &&
        operation !== 'cancel') {
        throw new Error('computer_recording operation must be start, status, stop, or cancel');
    }
    const parsed = { operation: operation };
    for (const key of ['requestId', 'recordingId', 'target']) {
        const item = value[key];
        if (item !== undefined && (typeof item !== 'string' || item.length > 256)) {
            throw new Error(`computer_recording ${key} must be a string of at most 256 characters`);
        }
        if (typeof item === 'string')
            parsed[key] = item;
    }
    for (const key of ['maxDurationSeconds', 'maxOutputBytes']) {
        const item = value[key];
        if (item !== undefined && (typeof item !== 'number' || !Number.isInteger(item))) {
            throw new Error(`computer_recording ${key} must be an integer`);
        }
        if (typeof item === 'number')
            parsed[key] = item;
    }
    return parsed;
}
/** One direct lifecycle tool; the preview observer and media helper stay private. */
export function createRecorderTool(manager) {
    return {
        name: TOOL_NAME,
        description: 'Record the visible Windows DSH Desktop window of the invoking session natively at the window pixel size as an MP4/H.264 video, including the DSH interface, preview and pointer/click drag feedback. Use status first to check eligibility, then start with a unique requestId, perform the demonstration in the same turn, and stop with the returned recordingId. No recording-consent dialog is shown. A visible, unobstructed, stable, streaming preview for the invoking session is required. Output defaults to native window size at 24 fps and at most 20,000,000 bytes; plugin settings may instead request a fixed width x height. There is no default duration cutoff, so record until stop. The lossless capture.mkv is removed after a successful save. Saving does not authorize upload or PR changes.',
        parameters: {
            type: 'object',
            properties: {
                operation: {
                    type: 'string',
                    enum: ['start', 'status', 'stop', 'cancel'],
                    description: 'Lifecycle operation.',
                },
                requestId: {
                    type: 'string',
                    description: 'Unique idempotency key for start, for example the calling turn and attempt.',
                },
                recordingId: {
                    type: 'string',
                    description: 'Recording id returned by start; required for stop and cancel.',
                },
                target: {
                    type: 'string',
                    description: 'Opaque selector from status, or the exact preview label, when several previews are eligible.',
                },
                maxDurationSeconds: {
                    type: 'integer',
                    minimum: 1,
                    description: 'Optional explicit duration limit in seconds; by default recording continues until stop.',
                },
                maxOutputBytes: {
                    type: 'integer',
                    minimum: 65536,
                    maximum: 20_000_000,
                    description: 'Optional lower MP4 byte limit; cannot exceed 20,000,000.',
                },
            },
            required: ['operation'],
            additionalProperties: false,
        },
        output: JSON_OUTPUT,
        async execute(raw, exec) {
            return manager.execute(parseRecorderArgs(raw), { agent: exec.agent });
        },
    };
}
