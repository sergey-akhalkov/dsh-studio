/**
 * Distinguish live row disable and bundle removal from Host shutdown or HMR
 * replacement using the Loader entry/tree shape.
 */
export function classifyDisposal(entry) {
    if (entry?.parent === undefined)
        return 'unknown';
    const tree = entry.parent.tree;
    const rootUid = tree?.ctx?.fiber?.uid ?? entry.parent.ctx?.fiber?.uid;
    if (rootUid === null || rootUid === undefined)
        return 'shutdown';
    const id = entry.options?.id;
    const registered = typeof id === 'string' && tree?.store?.[id] === entry;
    if (registered) {
        const disabled = entry.options?.disabled === true || entry.disabled === true;
        return disabled ? 'row-disabled' : 'replacement';
    }
    return 'bundle-removed';
}
