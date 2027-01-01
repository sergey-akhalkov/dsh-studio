export const COMMAND_DEFINITION_ID = '@dsh-studio/plugin-openspec-issues/command';
export const COMMAND_USAGE = 'usage: /openspec-issues status | reconcile [binding] | retry <item> | rebind <item> <session>';
export function commandHandler(deps) {
    return async (invocation) => {
        const [action, first, second] = (invocation.rawInput ?? '').trim().split(/\s+/u);
        try {
            if (action === 'status' || action === undefined) {
                return { kind: 'success', text: JSON.stringify(deps.engine.status(), null, 2) };
            }
            if (action === 'reconcile') {
                deps.reconciler.trigger(first);
                return { kind: 'success', text: 'reconciliation requested' };
            }
            if (action === 'retry' && first !== undefined) {
                await deps.engine.retry(first);
                deps.reconciler.trigger();
                return { kind: 'success', text: 'retry requested' };
            }
            if (action === 'rebind' && first !== undefined && second !== undefined) {
                await deps.engine.rebind(first, second);
                return { kind: 'success', text: 'work item rebound to the existing session' };
            }
            return { kind: 'success', text: COMMAND_USAGE };
        }
        catch (error) {
            const message = error instanceof Error && error.name === 'OrchestratorError'
                ? error.message
                : 'operation failed';
            return { kind: 'success', text: message.slice(0, 200) };
        }
    };
}
