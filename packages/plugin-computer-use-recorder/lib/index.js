import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveConfig } from './config.js';
import { PACKAGE_NAME, REPORT_PATH } from './contracts.js';
import { errorView } from './errors.js';
import { WindowsNativeLocator } from './locator.js';
import { NativeEncoder } from './media.js';
import { packageRootFrom } from './paths.js';
import { NodeProcessRunner } from './process.js';
import { RecordingManager } from './recording.js';
import { parseReport, ReportStore } from './report-store.js';
import { PackagedRuntimeProvider } from './runtime.js';
import { createRecorderSkillProvider } from './skill.js';
import { createRecorderTool } from './tools.js';
export const name = PACKAGE_NAME;
export const inject = ['tools', 'skills'];
function json(res, status, value) {
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });
    res.end(JSON.stringify(value));
}
function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new Error('report body is too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}
function packageVersion(packageDir) {
    try {
        return String(JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
            .version ?? '0.0.0');
    }
    catch {
        return '0.0.0';
    }
}
function dshVersion() {
    const install = process.env.DSH_INSTALL_DIR;
    if (!install)
        return 'unknown';
    try {
        return String(JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'))
            .version ?? 'unknown');
    }
    catch {
        return 'unknown';
    }
}
/** Register the recorder tool, lazy skill, preview report sink, and lifecycle cleanup. */
export function apply(ctx, rawConfig) {
    let config;
    try {
        config = resolveConfig(rawConfig);
    }
    catch (error) {
        config = resolveConfig({});
        ctx.logger?.warn?.(`computer-use-recorder config ignored: ${error instanceof Error ? error.message : String(error)}`);
    }
    const packageDir = packageRootFrom(import.meta.url);
    const reports = new ReportStore();
    const manager = new RecordingManager({
        config,
        reports,
        locator: new WindowsNativeLocator(),
        runtime: new PackagedRuntimeProvider(packageDir, config),
        runner: new NodeProcessRunner(),
        encoder: new NativeEncoder(),
        version: packageVersion(packageDir),
        dshVersion: dshVersion(),
    });
    ctx.effect(() => ctx.tools.register(createRecorderTool(manager)));
    ctx.effect(() => ctx.skills.registerProvider(() => createRecorderSkillProvider()));
    const context = ctx;
    const webServer = context.get?.('webServer');
    const connection = context.get?.('connection');
    if (webServer && connection) {
        const route = {
            kind: 'exact',
            path: REPORT_PATH,
            handler: async (req, res) => {
                if (req.method !== 'POST') {
                    res.writeHead(405, { allow: 'POST' });
                    res.end();
                    return;
                }
                const rejection = connection.requestRejection({ headers: req.headers });
                if (rejection !== undefined) {
                    json(res, rejection, { error: rejection === 401 ? 'Unauthorized' : 'Forbidden' });
                    return;
                }
                try {
                    const body = await readBody(req, 256 * 1024);
                    const report = parseReport(JSON.parse(body));
                    if (!report) {
                        json(res, 400, { error: 'Invalid preview report' });
                        return;
                    }
                    reports.ingest(report, Date.now());
                    res.writeHead(204);
                    res.end();
                }
                catch (error) {
                    json(res, 400, errorView(error));
                }
            },
        };
        ctx.effect(() => webServer.register(route));
    }
    if (typeof context.on === 'function') {
        const turnEnd = context.on('session/event', (session, event) => {
            if (event?.type === 'turn/end' && session?.id)
                void manager.cancelSession(String(session.id));
        });
        const disposed = context.on('agent/disposed', (payload) => {
            const id = payload?.agent?.id ?? payload?.agent?.session?.id;
            if (id)
                void manager.cancelSession(String(id));
        });
        ctx.effect(() => () => {
            turnEnd();
            disposed();
        });
    }
    ctx.effect(() => () => {
        void manager.dispose();
    });
}
