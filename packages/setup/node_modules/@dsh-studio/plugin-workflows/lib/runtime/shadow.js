export function normalizeShadowOutcome(outcome) {
    const sorted = (record) => {
        const result = {};
        for (const key of Object.keys(record).sort())
            result[key] = String(record[key]);
        return result;
    };
    return {
        triggers: sorted(outcome.triggers),
        decisions: sorted(outcome.decisions),
        obligations: [...new Set(outcome.obligations.map(String))].sort(),
    };
}
export function compareShadowOutcomes(eventId, legacy, runtime) {
    const left = normalizeShadowOutcome(legacy);
    const right = normalizeShadowOutcome(runtime);
    const differences = [];
    for (const section of ['triggers', 'decisions']) {
        const keys = new Set([...Object.keys(left[section]), ...Object.keys(right[section])]);
        for (const key of [...keys].sort()) {
            const a = left[section][key];
            const b = right[section][key];
            if (a !== b) {
                differences.push({
                    section,
                    key,
                    ...(a === undefined ? {} : { legacy: a }),
                    ...(b === undefined ? {} : { runtime: b }),
                });
            }
        }
    }
    const obligations = new Set([...left.obligations, ...right.obligations]);
    for (const item of [...obligations].sort()) {
        const a = left.obligations.includes(item);
        const b = right.obligations.includes(item);
        if (a !== b) {
            differences.push({
                section: 'obligations',
                key: item,
                legacy: String(a),
                runtime: String(b),
            });
        }
    }
    return { eventId, equal: differences.length === 0, differences, legacy: left, runtime: right };
}
export class ShadowComparisonRecorder {
    entries = [];
    capacity;
    constructor(options = {}) {
        this.capacity = Math.max(1, options.capacity ?? 256);
    }
    /** Compare pure outcomes; never executes legacy or runtime effects. */
    observe(eventId, legacy, runtime) {
        const comparison = compareShadowOutcomes(eventId, legacy, runtime);
        if (this.entries.length >= this.capacity)
            this.entries.shift();
        this.entries.push(comparison);
        return comparison;
    }
    report() {
        const compared = this.entries.length;
        const equal = this.entries.reduce((count, entry) => count + (entry.equal ? 1 : 0), 0);
        const mismatched = compared - equal;
        return {
            compared,
            equal,
            mismatched,
            parity: compared === 0 ? 1 : equal / compared,
            differences: this.entries.filter((entry) => !entry.equal),
        };
    }
    clear() {
        this.entries.length = 0;
    }
}
