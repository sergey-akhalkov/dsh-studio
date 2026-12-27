import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { RecorderError } from './errors.js';
export function newRecordingId() {
    return randomUUID();
}
export function recordingPaths(workspaceInput, recordingId) {
    if (!/^[0-9a-f-]{36}$/u.test(recordingId)) {
        throw new RecorderError('invalid_recording_id', 'Recording identifier is invalid.');
    }
    const workspace = resolve(workspaceInput);
    const recordingsRoot = join(workspace, '.dsh', 'design', 'recordings');
    const stagingDir = join(recordingsRoot, `.${recordingId}.staging`);
    const finalDir = join(recordingsRoot, recordingId);
    return {
        workspace,
        recordingsRoot,
        stagingDir,
        finalDir,
        gif: join(stagingDir, 'recording.gif'),
        metadata: join(stagingDir, 'recording.json'),
    };
}
function inside(root, child) {
    const rel = relative(resolve(root), resolve(child));
    return rel !== '' && !rel.startsWith('..') && !rel.includes(`..${sep}`);
}
export async function prepareRecordingDirs(paths) {
    if (!inside(paths.workspace, paths.stagingDir) || !inside(paths.workspace, paths.finalDir)) {
        throw new RecorderError('unsafe_output', 'Recording path escaped the invoking workspace.');
    }
    await mkdir(paths.recordingsRoot, { recursive: true });
    const rootStat = await lstat(paths.recordingsRoot);
    if (rootStat.isSymbolicLink()) {
        throw new RecorderError('unsafe_output', 'Recording root is a symbolic link.');
    }
    await mkdir(paths.stagingDir, { recursive: false });
    try {
        await access(paths.finalDir, constants.F_OK);
        throw new RecorderError('output_collision', 'Recording output directory already exists.');
    }
    catch (error) {
        if (error instanceof RecorderError)
            throw error;
        if (error.code !== 'ENOENT')
            throw error;
    }
}
export async function writeMetadata(paths, metadata) {
    await writeFile(paths.metadata, `${JSON.stringify(metadata, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
    });
}
export async function publishRecording(paths) {
    const header = await readFile(paths.gif);
    if (header.length < 13 || header.subarray(0, 3).toString('ascii') !== 'GIF') {
        throw new RecorderError('invalid_gif', 'Staged GIF is missing or malformed.');
    }
    await lstat(paths.metadata);
    try {
        await access(paths.finalDir, constants.F_OK);
        throw new RecorderError('output_collision', 'Recording output directory already exists.');
    }
    catch (error) {
        if (error instanceof RecorderError)
            throw error;
        if (error.code !== 'ENOENT')
            throw error;
    }
    await rename(paths.stagingDir, paths.finalDir);
    return join(paths.finalDir, 'recording.gif');
}
export async function discardStaging(paths) {
    if (!inside(paths.workspace, paths.stagingDir))
        return [];
    const errors = [];
    try {
        await access(paths.stagingDir);
    }
    catch {
        return errors;
    }
    try {
        await import('node:fs/promises').then(({ rm }) => rm(paths.stagingDir, { recursive: true, force: true }));
    }
    catch (error) {
        errors.push(`${paths.stagingDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return errors;
}
