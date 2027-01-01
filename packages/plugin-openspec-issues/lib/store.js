import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync as nodeRenameSync, unlinkSync, writeFileSync, } from 'node:fs';
import { dirname } from 'node:path';
export function emptyState() {
    return { version: 1, bindings: {}, items: {} };
}
const FORBIDDEN_KEYS = /^(?:body|commentbody|text|content|token|accesstoken|secret|password|authorization|privatekey|apikey)$/iu;
function findForbidden(value, path = []) {
    if (Array.isArray(value)) {
        for (const [index, entry] of value.entries()) {
            const hit = findForbidden(entry, [...path, String(index)]);
            if (hit !== undefined)
                return hit;
        }
        return undefined;
    }
    if (typeof value !== 'object' || value === null)
        return undefined;
    for (const [key, entry] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.test(key))
            return [...path, key].join('.');
        const hit = findForbidden(entry, [...path, key]);
        if (hit !== undefined)
            return hit;
    }
    return undefined;
}
function assertState(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('openspec-issues: state is not an object');
    }
    const record = value;
    if (record.version !== 1) {
        throw new Error('openspec-issues: unsupported state version');
    }
    if (typeof record.bindings !== 'object' || record.bindings === null || Array.isArray(record.bindings)) {
        throw new Error('openspec-issues: state bindings are invalid');
    }
    if (typeof record.items !== 'object' || record.items === null || Array.isArray(record.items)) {
        throw new Error('openspec-issues: state items are invalid');
    }
    const forbidden = findForbidden(record.items);
    if (forbidden !== undefined) {
        throw new Error('openspec-issues: state contains a forbidden raw-content or secret field');
    }
}
const LOCKS_KEY = Symbol.for('dsh-studio.openspec-issues.store-locks.v1');
function lockTable() {
    const host = globalThis;
    let locks = host[LOCKS_KEY];
    if (locks === undefined) {
        locks = new Map();
        host[LOCKS_KEY] = locks;
    }
    return locks;
}
export class StateStore {
    #file;
    #hooks;
    constructor(file, hooks = {}) {
        this.#file = file;
        this.#hooks = hooks;
    }
    get file() {
        return this.#file;
    }
    read() {
        let text;
        try {
            text = readFileSync(this.#file, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return emptyState();
            throw new Error('openspec-issues: state file cannot be read');
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            throw new Error('openspec-issues: state file is not valid JSON');
        }
        assertState(parsed);
        return parsed;
    }
    update(mutate) {
        const state = structuredClone(this.read());
        const result = mutate(state);
        assertState(state);
        this.#write(state);
        return result;
    }
    async withItemLock(itemKey, run) {
        const key = `${this.#file}\0${itemKey}`;
        const lock = lockTable();
        const previous = lock.get(key) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        const tail = previous.catch(() => undefined).then(() => current);
        lock.set(key, tail);
        await previous.catch(() => undefined);
        try {
            return await run();
        }
        finally {
            release();
            if (lock.get(key) === tail) {
                void tail.finally(() => {
                    if (lock.get(key) === tail)
                        lock.delete(key);
                });
            }
        }
    }
    #write(state) {
        mkdirSync(dirname(this.#file), { recursive: true });
        const text = `${JSON.stringify(state, null, 2)}\n`;
        const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`;
        const write = this.#hooks.writeFileSync ?? ((file, data) => writeFileSync(file, data, 'utf8'));
        const rename = this.#hooks.renameSync ?? nodeRenameSync;
        try {
            write(temporary, text);
            rename(temporary, this.#file);
        }
        catch (error) {
            try {
                unlinkSync(temporary);
            }
            catch {
                // The previous durable file is still authoritative.
            }
            throw error;
        }
    }
}
