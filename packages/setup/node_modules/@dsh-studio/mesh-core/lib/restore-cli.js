#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runRestoreCli } from './restore.js';
function isEntryPoint() {
    if (process.argv[1] === undefined)
        return false;
    try {
        return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
    }
    catch {
        return import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
    }
}
if (isEntryPoint()) {
    void runRestoreCli(process.argv.slice(2)).then((code) => {
        process.exitCode = code;
    }, (error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
